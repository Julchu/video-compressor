Compresses a video to ~50 MB for Discord, fully in the browser with [ffmpeg.wasm](https://ffmpegwasm.netlify.app). Nothing is uploaded; it deploys as a static site (`public/`).

Run
`pnpm install && pnpm dev`

Then open http://localhost:3003 and pick a video. The first run downloads the ffmpeg core (~30 MB), then the browser caches it.
