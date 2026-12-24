import { cancelFFmpeg, convertForPreview } from './compress.js';
import { byId, clamp, formatTime, parseTime } from './utils.js';

const editor = byId('editor');
const previewNote = byId('previewNote');
const video = byId('editorVideo');
const playBtn = byId('playBtn');
const timeline = byId('timeline');
const playhead = byId('playhead');
const startRange = byId('startRange');
const endRange = byId('endRange');
const startInput = byId('startInput');
const endInput = byId('endInput');
const speedRange = byId('speedRange');

const TICKS = [0, 0.25, 0.5, 0.75, 1];
const MIN_CLIP_SEC = 0.1;
const NO_EDITS = { startSec: 0, endSec: null, speed: 1 }; // null means "to the end of the video"

const NOTES = {
  converting: 'Preparing a preview for this video type. To skip trimming, compress without waiting.',
  unavailable: 'This video can’t be previewed, so it can’t be trimmed. Speed and size still work.',
};

// conversion is the running preview job, null when there isn't one
const CLOSED = { file: null, url: null, conversion: null, isConverted: false, durationSec: 0 };
const state = { ...CLOSED, edits: NO_EDITS };

export const getEdits = () => state.edits;

const renderPlayhead = () => {
  playhead.value = video.currentTime;
  byId('currentTime').textContent = `${formatTime(video.currentTime)} / ${formatTime(state.durationSec)}`;
};

const renderSpeed = () => {
  const { speed } = state.edits;
  speedRange.value = speed;
  byId('speedLabel').textContent = `${speed}×`;
  video.playbackRate = speed;
};

const renderTrim = () => {
  const { startSec, endSec, speed } = state.edits;
  startRange.value = startSec;
  endRange.value = endSec;
  startInput.value = formatTime(startSec);
  endInput.value = formatTime(endSec);
  timeline.style.setProperty('--start', startSec / state.durationSec);
  timeline.style.setProperty('--end', endSec / state.durationSec);
  byId('clipLength').textContent = formatTime((endSec - startSec) / speed);
};

const renderEdits = () => {
  renderSpeed();
  if (state.durationSec) renderTrim();
};

const updateEdits = (changes) => {
  state.edits = { ...state.edits, ...changes };
  renderEdits();
};

const seek = (sec) => {
  video.currentTime = sec;
  renderPlayhead();
};

const setStart = (sec) => {
  updateEdits({ startSec: clamp(sec, 0, state.edits.endSec - MIN_CLIP_SEC) });
  seek(state.edits.startSec);
};

const setEnd = (sec) => {
  updateEdits({ endSec: clamp(sec, state.edits.startSec + MIN_CLIP_SEC, state.durationSec) });
  seek(state.edits.endSec);
};

// Text that isn't a time goes back to the last good value
// TODO: show a hint when the typed time is invalid
const applyTyped = (input, setTime) => {
  const sec = parseTime(input.value);
  if (sec === null) renderEdits();
  else setTime(sec);
};

const togglePlay = () => {
  if (!video.paused) {
    video.pause();
    return;
  }
  const { startSec, endSec } = state.edits;
  if (video.currentTime < startSec || video.currentTime >= endSec) seek(startSec);
  video.play();
};

const stopAtEnd = () => {
  if (video.paused || video.currentTime < state.edits.endSec) return;
  video.pause();
  seek(state.edits.endSec);
};

const syncPlayback = () => {
  stopAtEnd();
  renderPlayhead();
};

// timeupdate only fires ~4 times a second, so follow each frame for a smooth playhead
const followPlayback = () => {
  syncPlayback();
  if (!video.paused) requestAnimationFrame(followPlayback);
};

const renderTicks = () =>
  byId('ticks').replaceChildren(
    ...TICKS.map((fraction) => {
      const tick = Object.assign(document.createElement('span'), { textContent: formatTime(fraction * state.durationSec) });
      tick.style.left = `${fraction * 100}%`;
      return tick;
    }),
  );

// view: empty, converting, ready or unavailable
const showView = (view) => {
  editor.classList.toggle('hidden', view !== 'ready');
  byId('lengthField').classList.toggle('hidden', view !== 'ready');
  previewNote.classList.toggle('hidden', !NOTES[view]);
  previewNote.textContent = NOTES[view] ?? '';
};

const loadSource = (blob) => {
  if (state.url) URL.revokeObjectURL(state.url);
  state.url = URL.createObjectURL(blob);
  video.src = state.url;
};

const convert = async (file) => {
  const conversion = Symbol('conversion');
  const isCurrent = () => state.conversion === conversion;
  state.conversion = conversion;
  showView('converting');
  try {
    const blob = await convertForPreview(file, (fraction) => {
      if (isCurrent()) previewNote.textContent = `${Math.round(fraction * 100)}% – ${NOTES.converting}`;
    });
    if (!isCurrent()) return;
    Object.assign(state, { conversion: null, isConverted: true });
    loadSource(blob);
  } catch {
    if (!isCurrent()) return;
    state.conversion = null;
    showView('unavailable');
  }
};

const handleUnplayable = () => {
  if (state.conversion) return;
  if (state.isConverted) showView('unavailable');
  else convert(state.file);
};

const startEditing = () => {
  const { duration, videoWidth } = video;
  if (!Number.isFinite(duration) || !videoWidth) {
    handleUnplayable();
    return;
  }
  state.durationSec = duration;
  [playhead, startRange, endRange].forEach((range) => {
    range.max = duration;
  });
  showView('ready');
  updateEdits({ endSec: duration });
  renderPlayhead();
  renderTicks();
};

// Frees ffmpeg for compressing when a preview is still being made
export const stopPreview = () => {
  video.pause();
  if (!state.conversion) return;
  state.conversion = null;
  cancelFFmpeg();
  showView('unavailable');
};

export const closeEditor = () => {
  stopPreview();
  video.removeAttribute('src');
  if (state.url) URL.revokeObjectURL(state.url);
  Object.assign(state, CLOSED);
  updateEdits(NO_EDITS);
  showView('empty');
};

// TODO: show video frames along the timeline
export const openEditor = (file) => {
  closeEditor();
  state.file = file;
  loadSource(file);
};

video.addEventListener('loadedmetadata', startEditing);
video.addEventListener('error', handleUnplayable);
video.addEventListener('click', togglePlay);
video.addEventListener('timeupdate', syncPlayback);
video.addEventListener('play', () => {
  playBtn.textContent = 'Pause';
  followPlayback();
});
video.addEventListener('pause', () => {
  playBtn.textContent = 'Play';
});

playBtn.addEventListener('click', togglePlay);
playhead.addEventListener('input', () => seek(playhead.valueAsNumber));
startRange.addEventListener('input', () => setStart(startRange.valueAsNumber));
endRange.addEventListener('input', () => setEnd(endRange.valueAsNumber));
startInput.addEventListener('change', () => applyTyped(startInput, setStart));
endInput.addEventListener('change', () => applyTyped(endInput, setEnd));
speedRange.addEventListener('input', () => updateEdits({ speed: speedRange.valueAsNumber }));
