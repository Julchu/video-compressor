import { compressVideo, SIZES } from './compress.js';
import { closeEditor, getEdits, openEditor, pausePreview } from './editor.js';
import { byId } from './utils.js';

const dropZone = byId('dropZone');
const fileInput = byId('fileInput');
const controls = byId('controls');
const compressBtn = byId('compressBtn');
const sizeSelect = byId('sizeSelect');
const progressWrap = byId('progressWrap');
const progressBar = byId('progressBar');
const result = byId('result');
const preview = byId('preview');
const errorEl = byId('error');

const COMPRESS_LABEL = compressBtn.textContent;

const state = { file: null, output: null };

const formatMB = (bytes) => `${(bytes / (1000 * 1000)).toFixed(2)} MB`;
const outputName = (file) => `discord-${file.name.replace(/\.[^.]+$/, '')}.mp4`;

const showError = (message) => {
  errorEl.textContent = message;
  errorEl.classList.remove('hidden');
};
const hideError = () => errorEl.classList.add('hidden');

const isBusy = () => controls.disabled;
const setBusy = (busy) => {
  controls.disabled = busy;
};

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

const setFile = (file) => {
  clearOutput();
  hideError();
  state.file = file;
  dropZone.classList.toggle('hidden', Boolean(file));
  controls.classList.toggle('hidden', !file);
  progressWrap.classList.add('hidden');
};

const selectFile = (file) => {
  if (!file || isBusy()) return;
  setFile(file);
  openEditor(file);
  byId('fileName').textContent = file.name;
  byId('fileSize').textContent = formatMB(file.size);
};

const resetUI = () => {
  setFile(null);
  closeEditor();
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
  pausePreview();
  setBusy(true);
  compressBtn.textContent = 'Loading compressor (~30 MB, first time only)…';
  progressWrap.classList.remove('hidden');
  progressBar.style.width = '0%';
  hideError();

  try {
    const size = SIZES[sizeSelect.value];
    showResult(state.file, await compressVideo(state.file, { size, edits: getEdits() }, setProgress));
    setProgress(1);
  } catch (err) {
    showError(String(err?.message ?? err ?? 'Something went wrong.'));
  } finally {
    setBusy(false);
    compressBtn.textContent = COMPRESS_LABEL;
  }
};

const download = () => {
  if (!state.output) return;
  const link = Object.assign(document.createElement('a'), { href: state.output.url, download: state.output.name });
  link.click();
};

sizeSelect.append(...SIZES.map(({ limitMB }, index) => new Option(`${limitMB} MB`, index)));

fileInput.addEventListener('change', (e) => selectFile(e.target.files?.[0]));
window.addEventListener('dragover', (e) => {
  e.preventDefault();
  document.body.classList.add('dragover');
});
window.addEventListener('dragleave', (e) => {
  if (!e.relatedTarget) document.body.classList.remove('dragover');
});
window.addEventListener('drop', (e) => {
  e.preventDefault();
  document.body.classList.remove('dragover');
  const file = e.dataTransfer.files?.[0];
  if (file?.type.startsWith('video/')) selectFile(file);
});

byId('clearBtn').addEventListener('click', resetUI);
byId('againBtn').addEventListener('click', resetUI);
compressBtn.addEventListener('click', compress);
byId('downloadBtn').addEventListener('click', download);
preview.addEventListener('loadedmetadata', () => result.scrollIntoView({ behavior: 'smooth', block: 'nearest' }));
