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
const TARGET_BYTES = TARGET_MB * 1024 * 1024;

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

// Estimate bitrate for target size with quality-aware logic
function computeBitrate(durationSec, width, height, frameRate) {
  const audioRate = 128000; // 128 kbps AAC
  // Available bits for video
  const totalBits = TARGET_BYTES * 8;
  const availableVideoBits = totalBits - (audioRate * durationSec);
  let videoBitrate = Math.floor(availableVideoBits / durationSec);

  // Quality floor/ceiling
  const minBitrate = 500000;
  videoBitrate = Math.max(videoBitrate, minBitrate);

  // If resolution is very high, cap bitrate to avoid severe artifacting
  const pixels = width * height;
  if (pixels > 1920 * 1080 && videoBitrate < 3000000) {
    // too large for too low bitrate; scale down later in ffmpeg
    videoBitrate = Math.max(videoBitrate, 2500000);
  }

  return { videoBitrate, audioBitrate: audioRate };
}

function ffmpegCompress(inputPath, outputPath, targetBitrate) {
  return new Promise((resolve, reject) => {
    ffmpeg(inputPath)
      .videoCodec('libx264')
      .audioCodec('aac')
      .audioBitrate(128)
      .videoBitrate(Math.floor(targetBitrate / 1000))
      .fps(30)
      .addOption('-preset', 'slow')
      .addOption('-movflags', '+faststart')
      .addOption('-profile:v', 'high')
      .addOption('-pix_fmt', 'yuv420p')
      // Fit within 1920x1080, keep aspect ratio, no upscale, lanczos for quality, ensure even dimensions
      .addOption('-vf', "scale=1920:1080:force_original_aspect_ratio=decrease:flags=lanczos,scale=trunc(iw/2)*2:trunc(ih/2)*2")
      .on('end', () => {
        resolve(outputPath);
      })
      .on('error', (err) => {
        reject(err);
      })
      .save(outputPath);
  });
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
    const { width = 1920, height = 1080 } = (probe.streams.find(s => s.width) || {});
    const frameRate = eval(probe.streams.find(s => s.avg_frame_rate)?.avg_frame_rate || '30');

    const { videoBitrate, audioBitrate } = computeBitrate(duration, width, height, frameRate);

    await ffmpegCompress(inputPath, outputPath, videoBitrate);

    const outputStats = fs.statSync(outputPath);
    const outputSizeMB = (outputStats.size / (1024 * 1024)).toFixed(2);

    // Remove input after processing
    fs.unlink(inputPath, () => {});

    res.json({
      success: true,
      originalName: req.file.originalname,
      downloadUrl: `/download?file=${encodeURIComponent(path.basename(outputPath))}`,
      originalSizeMB: (req.file.size / (1024 * 1024)).toFixed(2),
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