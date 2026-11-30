import { compressVideo } from './compress.js';

const byId = (id) => document.getElementById(id);

const dropZone = byId('dropZone');
const fileInput = byId('fileInput');
const dropText = byId('dropText');
const fileInfo = byId('fileInfo');
const compressBtn = byId('compressBtn');
const progressWrap = byId('progressWrap');
const progressBar = byId('progressBar');
const result = byId('result');
const preview = byId('preview');
const errorEl = byId('error');

const EMPTY_DROP_TEXT = '<strong>Click or drag a video here</strong><br/><small>MP4, MOV, AVI, MKV, WebM</small>';
const COMPRESS_LABEL = compressBtn.textContent;

const state = { file: null, output: null };

const formatMB = (bytes) => `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
const outputName = (file) => `discord-${file.name.replace(/\.[^.]+$/, '')}.mp4`;

const showError = (message) => {
  errorEl.textContent = message;
  errorEl.classList.remove('hidden');
};
const hideError = () => errorEl.classList.add('hidden');

const setProgress = (fraction) => {
  progressBar.style.width = `${Math.round(fraction * 100)}%`;
  compressBtn.textContent = `Compressing… ${Math.round(fraction * 100)}%`;
};

const clearOutput = () => {
  if (state.output) URL.revokeObjectURL(state.output.url);
  state.output = null;
  result.classList.remove('show');
  preview.removeAttribute('src');
};

const selectFile = (file) => {
  if (!file) return;
  clearOutput();
  state.file = file;
  byId('fileName').textContent = file.name;
  byId('fileSize').textContent = formatMB(file.size);
  fileInfo.classList.remove('hidden');
  dropText.innerHTML = '<strong>File selected</strong><br/><small>Review below and press Compress</small>';
  compressBtn.disabled = false;
  hideError();
};

const resetUI = () => {
  clearOutput();
  state.file = null;
  fileInfo.classList.add('hidden');
  dropText.innerHTML = EMPTY_DROP_TEXT;
  compressBtn.disabled = true;
  progressWrap.classList.add('hidden');
  progressBar.classList.add('hidden');
  progressBar.style.width = '0%';
  hideError();
  fileInput.value = '';
};

const showResult = (file, { blob, durationSec, videoBitrate }) => {
  state.output = { url: URL.createObjectURL(blob), name: outputName(file) };
  byId('stOriginal').textContent = formatMB(file.size);
  byId('stCompressed').textContent = formatMB(blob.size);
  byId('stDuration').textContent = `${Math.round(durationSec)} s`;
  byId('stBitrate').textContent = `${Math.round(videoBitrate / 1000)} kbps`;
  preview.src = state.output.url;
  result.classList.add('show');
};

const compress = async () => {
  if (!state.file) return;
  clearOutput();
  compressBtn.disabled = true;
  compressBtn.textContent = 'Loading compressor (~30 MB, first time only)…';
  progressWrap.classList.remove('hidden');
  progressBar.classList.remove('hidden');
  progressBar.style.width = '0%';
  hideError();

  try {
    showResult(state.file, await compressVideo(state.file, setProgress));
    setProgress(1);
  } catch (err) {
    showError(String(err?.message ?? err ?? 'Something went wrong.'));
  } finally {
    compressBtn.disabled = false;
    compressBtn.textContent = COMPRESS_LABEL;
  }
};

const download = () => {
  if (!state.output) return;
  const link = Object.assign(document.createElement('a'), { href: state.output.url, download: state.output.name });
  link.click();
};

fileInput.addEventListener('change', (e) => selectFile(e.target.files?.[0]));
dropZone.addEventListener('dragover', (e) => {
  e.preventDefault();
  dropZone.classList.add('dragover');
});
dropZone.addEventListener('dragleave', () => dropZone.classList.remove('dragover'));
dropZone.addEventListener('drop', (e) => {
  e.preventDefault();
  dropZone.classList.remove('dragover');
  const file = e.dataTransfer.files?.[0];
  if (file?.type.startsWith('video/')) selectFile(file);
});

byId('clearBtn').addEventListener('click', (e) => {
  e.stopPropagation();
  resetUI();
});
byId('againBtn').addEventListener('click', resetUI);
compressBtn.addEventListener('click', compress);
byId('downloadBtn').addEventListener('click', download);
