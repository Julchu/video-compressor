import { FFmpeg } from 'https://cdn.jsdelivr.net/npm/@ffmpeg/ffmpeg@0.12.15/dist/esm/index.js';
import { clamp } from './utils.js';

const FFMPEG_BASE = 'https://cdn.jsdelivr.net/npm/@ffmpeg/ffmpeg@0.12.15/dist/esm';
const CORE_BASE = 'https://cdn.jsdelivr.net/npm/@ffmpeg/core@0.12.10/dist/esm';

// Aim below the limit to leave room for mp4 overhead and encoder drift
export const SIZES = [
  { limitMB: 50, aimMB: 47.5 },
  { limitMB: 8, aimMB: 7 },
];
const BYTES_PER_MB = 1000 * 1000; // decimal MB, the stricter reading of "50 MB"
const MAX_ATTEMPTS = 3;

const MIN_AUDIO_BPS = 32000;
const MAX_AUDIO_BPS = 128000;
const AUDIO_SHARE = 0.25; // keeps audio from eating the whole budget on long 8 MB videos
const MIN_VIDEO_BPS = 50000;
const MAX_VIDEO_BPS = 8000000; // no point spending more than this on 1080p

// Lower bitrates look better at lower resolutions
const HEIGHT_STEPS = [
  { minBitrate: 4000000, height: 1080 },
  { minBitrate: 2000000, height: 720 },
  { minBitrate: 0, height: 480 },
];

const PREVIEW_HEIGHT = 360;
const FALLBACK_SEC = 1; // when the video doesn't store its length

const INPUT_DIR = '/input';
const OUTPUT_FILE = 'output.mp4';
const PROBE_FILE = 'probe.json';

// Browsers block cross-origin worker scripts, so a same-origin blob worker imports the CDN one
const workerURL = () =>
  URL.createObjectURL(new Blob([`import '${FFMPEG_BASE}/worker.js';`], { type: 'text/javascript' }));

const createFFmpeg = async () => {
  const ffmpeg = new FFmpeg();
  await ffmpeg.load({
    classWorkerURL: workerURL(),
    coreURL: `${CORE_BASE}/ffmpeg-core.js`,
    wasmURL: `${CORE_BASE}/ffmpeg-core.wasm`,
  });
  await ffmpeg.createDir(INPUT_DIR);
  return ffmpeg;
};

const ffmpegLoader = { promise: null };
const loadFFmpeg = () => {
  ffmpegLoader.promise ??= createFFmpeg().catch((err) => {
    ffmpegLoader.promise = null;
    throw err;
  });
  return ffmpegLoader.promise;
};

// ffmpeg can't stop mid-run, so drop the worker and let the next job load a new one
export const cancelFFmpeg = () => {
  ffmpegLoader.promise?.then((ffmpeg) => ffmpeg.terminate()).catch(() => {});
  ffmpegLoader.promise = null;
};

const probe = async (ffmpeg, inputPath) => {
  await ffmpeg.ffprobe(['-v', 'error', '-show_entries', 'format=duration:stream=codec_type', '-of', 'json', inputPath, '-o', PROBE_FILE]);
  const { format, streams = [] } = JSON.parse(await ffmpeg.readFile(PROBE_FILE, 'utf8'));
  await ffmpeg.deleteFile(PROBE_FILE);
  const duration = parseFloat(format?.duration);
  return {
    durationSec: duration > 0 ? duration : null, // some recordings don't store a length
    hasAudio: streams.some((stream) => stream.codec_type === 'audio'),
    hasVideo: streams.some((stream) => stream.codec_type === 'video'),
  };
};

const clipFor = ({ startSec, endSec, speed }, info) => {
  const inputSec = (endSec ?? info.durationSec ?? FALLBACK_SEC) - startSec;
  return { startSec, inputSec, speed, durationSec: inputSec / speed };
};

// Split the size budget between audio and video
const bitratesFor = ({ durationSec }, hasAudio, { aimMB }) => {
  const totalBitrate = (aimMB * BYTES_PER_MB * 8) / durationSec;
  const audioBitrate = hasAudio ? Math.floor(clamp(totalBitrate * AUDIO_SHARE, MIN_AUDIO_BPS, MAX_AUDIO_BPS)) : 0;
  const videoBitrate = Math.floor(clamp(totalBitrate - audioBitrate, MIN_VIDEO_BPS, MAX_VIDEO_BPS));
  return { videoBitrate, audioBitrate };
};

const maxHeightFor = (videoBitrate) => HEIGHT_STEPS.find((step) => videoBitrate >= step.minBitrate).height;

// Fit inside a 16:9 box for that height, keep aspect ratio, never upscale, keep dimensions even
const scaleFilter = (height) => {
  const width = Math.round((height * 16) / 9);
  return `scale='min(iw,${width})':'min(ih,${height})':force_original_aspect_ratio=decrease:force_divisible_by=2:flags=lanczos`;
};

// One pass, with maxrate/bufsize keeping x264 from drifting over the average bitrate
const compressArgs = (inputPath, clip, { videoBitrate, audioBitrate }) => [
  '-y',
  '-ss', String(clip.startSec),
  '-t', String(clip.inputSec),
  '-i', inputPath,
  '-c:v', 'libx264',
  '-b:v', String(videoBitrate),
  '-maxrate', String(videoBitrate),
  '-bufsize', String(videoBitrate * 2),
  '-preset', 'veryfast',
  '-profile:v', 'high',
  '-pix_fmt', 'yuv420p',
  '-r', '30',
  '-vf', `setpts=PTS/${clip.speed},${scaleFilter(maxHeightFor(videoBitrate))}`,
  ...(audioBitrate ? ['-af', `atempo=${clip.speed}`, '-c:a', 'aac', '-b:a', String(audioBitrate)] : ['-an']),
  '-movflags', '+faststart',
  OUTPUT_FILE,
];

// Small and fast; frequent keyframes (-g) keep timeline dragging smooth
const previewArgs = (inputPath) => [
  '-y',
  '-i', inputPath,
  '-c:v', 'libx264',
  '-crf', '28',
  '-preset', 'ultrafast',
  '-g', '30',
  '-pix_fmt', 'yuv420p',
  '-r', '30',
  '-vf', scaleFilter(PREVIEW_HEIGHT),
  '-c:a', 'aac',
  '-movflags', '+faststart',
  OUTPUT_FILE,
];

const encode = async (ffmpeg, args) => {
  const exitCode = await ffmpeg.exec(args);
  if (exitCode !== 0) throw new Error('Compression failed.');
  const data = await ffmpeg.readFile(OUTPUT_FILE);
  await ffmpeg.deleteFile(OUTPUT_FILE);
  return data;
};

const toMp4Blob = (data) => new Blob([data], { type: 'video/mp4' });

// Encode, check the real size, and retry at a lower bitrate if it still came out too big
const encodeToTarget = async (ffmpeg, inputPath, clip, bitrates, size, attempt = 1) => {
  const data = await encode(ffmpeg, compressArgs(inputPath, clip, bitrates));
  const outputMB = data.byteLength / BYTES_PER_MB;
  if (outputMB <= size.limitMB) return { data, ...bitrates };
  if (attempt >= MAX_ATTEMPTS) throw new Error(`Could not get the video under ${size.limitMB} MB (it may be too long).`);

  const videoBitrate = Math.floor(bitrates.videoBitrate * (size.aimMB / outputMB));
  return encodeToTarget(ffmpeg, inputPath, clip, { ...bitrates, videoBitrate }, size, attempt + 1);
};

// ffmpeg's own progress is based on the full input, so work it out from the encoded time (microseconds)
const withProgress = async (ffmpeg, { durationSec }, onProgress, run) => {
  const handleProgress = ({ time }) => {
    // The first event can hold a huge placeholder instead of a time
    if (Number.isSafeInteger(time)) onProgress(clamp(time / 1e6 / durationSec, 0, 1));
  };
  ffmpeg.on('progress', handleProgress);
  try {
    return await run();
  } finally {
    ffmpeg.off('progress', handleProgress);
  }
};

// WORKERFS reads the file in place, so big inputs are never copied into wasm memory
const mountInput = async (file, run) => {
  const ffmpeg = await loadFFmpeg();
  const inputPath = `${INPUT_DIR}/${file.name}`;
  await ffmpeg.mount('WORKERFS', { files: [file] }, INPUT_DIR);
  try {
    return await run(ffmpeg, inputPath, await probe(ffmpeg, inputPath));
  } finally {
    await ffmpeg.unmount(INPUT_DIR);
  }
};

// ffmpeg does one job at a time, so each job waits for the one before it
const queue = { last: Promise.resolve() };
const withInput = (file, run) => {
  const job = queue.last.then(() => mountInput(file, run));
  queue.last = job.catch(() => {});
  return job;
};

export const readVideoInfo = (file) => withInput(file, async (ffmpeg, inputPath, info) => info);

export const compressVideo = (file, { size, edits }, onProgress) =>
  withInput(file, async (ffmpeg, inputPath, info) => {
    const clip = clipFor(edits, info);
    const bitrates = bitratesFor(clip, info.hasAudio, size);
    const { data, videoBitrate } = await withProgress(ffmpeg, clip, onProgress, () =>
      encodeToTarget(ffmpeg, inputPath, clip, bitrates, size),
    );
    return { blob: toMp4Blob(data), durationSec: clip.durationSec, videoBitrate };
  });

export const convertForPreview = (file, onProgress) =>
  withInput(file, async (ffmpeg, inputPath, info) => {
    const clip = clipFor({ startSec: 0, endSec: null, speed: 1 }, info);
    return toMp4Blob(await withProgress(ffmpeg, clip, onProgress, () => encode(ffmpeg, previewArgs(inputPath))));
  });
