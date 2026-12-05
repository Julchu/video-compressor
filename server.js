const express = require('express');
const multer = require('multer');
const ffmpeg = require('fluent-ffmpeg');
const cors = require('cors');
const fs = require('fs');
const path = require('path');
const os = require('os');

const app = express();
const PORT = process.env.PORT || 3003;

const TARGET_MB = 50;
const TARGET_BYTES = TARGET_MB * 1000 * 1000; // decimal MB, the stricter reading of "50 MB"
const SIZE_HEADROOM = 0.95; // room for mp4 container overhead and encoder drift
const MAX_ATTEMPTS = 3;

const AUDIO_BITRATE = 128000;
const MIN_VIDEO_BITRATE = 100000;
const MAX_VIDEO_BITRATE = 8000000; // no point spending more than this on 1080p

// Lower bitrates look better at lower resolutions
const HEIGHT_STEPS = [
  { minBitrate: 4000000, height: 1080 },
  { minBitrate: 2000000, height: 720 },
  { minBitrate: 0, height: 480 },
];

// Ensure uploads directory exists
const uploadsDir = path.join(__dirname, 'uploads');
if (!fs.existsSync(uploadsDir)) fs.mkdirSync(uploadsDir);

app.use(cors());
app.use(express.static('public'));
app.use(express.json());

// Cleanup old files older than 1 hour
function cleanupOldFiles(dir, maxAgeMs = 3600000) {
  fs.readdir(dir, (err, files) => {
    if (err) return;
    const now = Date.now();
    files.forEach(file => {
      const filePath = path.join(dir, file);
      fs.stat(filePath, (err, stats) => {
        if (err) return;
        if (now - stats.mtimeMs > maxAgeMs) {
          fs.unlink(filePath, () => {});
        }
      });
    });
  });
}

// Multer: store in temp with original name
const storage = multer.diskStorage({
  destination: uploadsDir,
  filename: (_req, file, cb) => {
    const uniqueId = Date.now() + '-' + Math.round(Math.random() * 1e9);
    cb(null, `input-${uniqueId}-${file.originalname}`);
  }
});
const upload = multer({ storage, limits: { fileSize: 2 * 1024 * 1024 * 1024 } }); // 2GB limit

const clamp = (value, min, max) => Math.min(Math.max(value, min), max);

// Split the size budget between audio and video
function computeBitrates(durationSec, hasAudio) {
  const audioBitrate = hasAudio ? AUDIO_BITRATE : 0;
  const totalBitrate = (TARGET_BYTES * 8 * SIZE_HEADROOM) / durationSec;
  const videoBitrate = Math.floor(clamp(totalBitrate - audioBitrate, MIN_VIDEO_BITRATE, MAX_VIDEO_BITRATE));
  return { videoBitrate, audioBitrate };
}

const maxHeightFor = (videoBitrate) => HEIGHT_STEPS.find(step => videoBitrate >= step.minBitrate).height;

// Fit inside a 16:9 box for that height, keep aspect ratio, never upscale, keep dimensions even
function scaleFilter(videoBitrate) {
  const height = maxHeightFor(videoBitrate);
  const width = Math.round((height * 16) / 9);
  return `scale='min(iw,${width})':'min(ih,${height})':force_original_aspect_ratio=decrease:force_divisible_by=2:flags=lanczos`;
}

const runFfmpeg = (command) =>
  new Promise((resolve, reject) => command.on('end', resolve).on('error', reject).run());

// Two-pass x264: pass 1 studies the video, pass 2 spends the bitrate where needed and lands on target size
async function encodeTwoPass(inputPath, outputPath, { videoBitrate, audioBitrate }) {
  const passLogFile = outputPath.replace(/\.mp4$/, '-pass');
  const videoOptions = [
    '-c:v', 'libx264',
    '-b:v', String(videoBitrate),
    '-preset', 'slow',
    '-profile:v', 'high',
    '-pix_fmt', 'yuv420p',
    '-r', '30',
    '-vf', scaleFilter(videoBitrate),
    '-passlogfile', passLogFile,
  ];
  const audioOptions = audioBitrate ? ['-c:a', 'aac', '-b:a', String(audioBitrate)] : ['-an'];

  try {
    await runFfmpeg(ffmpeg(inputPath).outputOptions([...videoOptions, '-pass', '1', '-an', '-f', 'null']).output(os.devNull));
    await runFfmpeg(ffmpeg(inputPath).outputOptions([...videoOptions, '-pass', '2', ...audioOptions, '-movflags', '+faststart']).output(outputPath));
  } finally {
    ['-0.log', '-0.log.mbtree'].forEach(suffix => fs.unlink(passLogFile + suffix, () => {}));
  }
}

// Encode, check the real size, and retry at a lower bitrate if it still came out too big
async function compressToTarget(inputPath, outputPath, bitrates, attempt = 1) {
  await encodeTwoPass(inputPath, outputPath, bitrates);
  const { size } = fs.statSync(outputPath);
  if (size <= TARGET_BYTES) return { size, ...bitrates };
  if (attempt >= MAX_ATTEMPTS) throw new Error(`Could not get the video under ${TARGET_MB} MB (it may be too long).`);

  const videoBitrate = Math.floor(bitrates.videoBitrate * (TARGET_BYTES / size) * SIZE_HEADROOM);
  return compressToTarget(inputPath, outputPath, { ...bitrates, videoBitrate }, attempt + 1);
}

// Upload and compress endpoint
app.post('/compress', upload.single('video'), async (req, res) => {
  if (!req.file) return res.status(400).json({ error: 'No video uploaded.' });

  const inputPath = req.file.path;
  const uniqueId = Date.now() + '-' + Math.round(Math.random() * 1e9);
  const outputPath = path.join(uploadsDir, `compressed-${uniqueId}.mp4`);

  try {
    // Cleanup old uploads periodically
    cleanupOldFiles(uploadsDir);

    const probe = await new Promise((resolve, reject) => {
      ffmpeg.ffprobe(inputPath, (err, data) => {
        if (err) reject(err);
        else resolve(data);
      });
    });

    const duration = parseFloat(probe.format.duration) || 1;
    const hasAudio = probe.streams.some(s => s.codec_type === 'audio');

    const { size, videoBitrate } = await compressToTarget(inputPath, outputPath, computeBitrates(duration, hasAudio));
    const outputSizeMB = (size / (1000 * 1000)).toFixed(2);

    // Remove input after processing
    fs.unlink(inputPath, () => {});

    res.json({
      success: true,
      originalName: req.file.originalname,
      downloadUrl: `/download?file=${encodeURIComponent(path.basename(outputPath))}`,
      originalSizeMB: (req.file.size / (1000 * 1000)).toFixed(2),
      compressedSizeMB: outputSizeMB,
      durationSec: Math.round(duration),
      targetBitrateKbps: Math.round(videoBitrate / 1000)
    });
  } catch (err) {
    console.error(err);
    // Cleanup on error
    fs.unlink(inputPath, () => {});
    if (fs.existsSync(outputPath)) fs.unlink(outputPath, () => {});
    res.status(500).json({ error: 'Compression failed.', detail: err.message });
  }
});

// Download endpoint
app.get('/download', (req, res) => {
  const fileName = path.basename(req.query.file || '');
  const filePath = path.join(uploadsDir, fileName);
  if (!filePath.startsWith(uploadsDir) || !fs.existsSync(filePath)) {
    return res.status(404).json({ error: 'File not found.' });
  }
  res.download(filePath, `discord-${fileName}`);
});

app.listen(PORT, () => {
  console.log(`Discord Video Compressor running at http://localhost:${PORT}`);
});