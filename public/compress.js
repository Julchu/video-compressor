import { FFmpeg } from 'https://cdn.jsdelivr.net/npm/@ffmpeg/ffmpeg@0.12.15/dist/esm/index.js';

const FFMPEG_BASE = 'https://cdn.jsdelivr.net/npm/@ffmpeg/ffmpeg@0.12.15/dist/esm';
const CORE_BASE = 'https://cdn.jsdelivr.net/npm/@ffmpeg/core@0.12.10/dist/esm';

const TARGET_BYTES = 50 * 1024 * 1024;
const AUDIO_BPS = 128000;
const MIN_VIDEO_BPS = 500000;
const INPUT_DIR = '/input';
const OUTPUT_FILE = 'output.mp4';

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

const probeDurationSec = async (ffmpeg, inputPath) => {
  await ffmpeg.ffprobe(['-v', 'error', '-show_entries', 'format=duration', '-of', 'default=nw=1:nk=1', inputPath, '-o', 'duration.txt']);
  const duration = parseFloat(await ffmpeg.readFile('duration.txt', 'utf8'));
  await ffmpeg.deleteFile('duration.txt');
  return duration > 0 ? duration : 1;
};

// shortcut: the 500 kbps floor overshoots 50 MB for videos longer than ~13 min, add a warning or lower floor if that matters
const videoBitrateFor = (durationSec) =>
  Math.max(MIN_VIDEO_BPS, Math.floor((TARGET_BYTES * 8 - AUDIO_BPS * durationSec) / durationSec));

const compressArgs = (inputPath, videoBitrate) => [
  '-y',
  '-i', inputPath,
  '-c:v', 'libx264',
  '-b:v', `${Math.floor(videoBitrate / 1000)}k`,
  '-preset', 'veryfast',
  '-profile:v', 'high',
  '-pix_fmt', 'yuv420p',
  '-r', '30',
  // Fit within 1920x1080, keep aspect ratio, no upscale, even dimensions
  '-vf', 'scale=1920:1080:force_original_aspect_ratio=decrease:flags=lanczos,scale=trunc(iw/2)*2:trunc(ih/2)*2',
  '-c:a', 'aac',
  '-b:a', `${AUDIO_BPS / 1000}k`,
  '-movflags', '+faststart',
  OUTPUT_FILE,
];

// WORKERFS reads the file in place, so big inputs are never copied into wasm memory
export const compressVideo = async (file, onProgress) => {
  const ffmpeg = await loadFFmpeg();
  const inputPath = `${INPUT_DIR}/${file.name}`;
  const handleProgress = ({ progress }) => onProgress(Math.min(Math.max(progress, 0), 1));

  await ffmpeg.mount('WORKERFS', { files: [file] }, INPUT_DIR);
  ffmpeg.on('progress', handleProgress);
  try {
    const durationSec = await probeDurationSec(ffmpeg, inputPath);
    const videoBitrate = videoBitrateFor(durationSec);
    const exitCode = await ffmpeg.exec(compressArgs(inputPath, videoBitrate));
    if (exitCode !== 0) throw new Error('Compression failed.');

    const data = await ffmpeg.readFile(OUTPUT_FILE);
    await ffmpeg.deleteFile(OUTPUT_FILE);
    return { blob: new Blob([data], { type: 'video/mp4' }), durationSec, videoBitrate };
  } finally {
    ffmpeg.off('progress', handleProgress);
    await ffmpeg.unmount(INPUT_DIR);
  }
};
