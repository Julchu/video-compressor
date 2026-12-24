Compresses a video to fit 50 MB or 8 MB for Discord, with optional trimming and speed change, fully in the browser with [ffmpeg.wasm](https://ffmpegwasm.netlify.app). Nothing is uploaded; it deploys as a static site (`public/`).

Run
`pnpm install && pnpm dev`

Then open http://localhost:3003 and pick a video. The first run downloads the ffmpeg core (~30 MB), then the browser caches it.
