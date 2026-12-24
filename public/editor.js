import { byId, clamp, formatTime, parseTime } from './utils.js';

const editor = byId('editor');
const previewError = byId('previewError');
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

const state = { url: null, durationSec: 0, edits: NO_EDITS };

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

const showPreview = (canPreview) => {
  editor.classList.toggle('hidden', !canPreview);
  byId('lengthField').classList.toggle('hidden', !canPreview);
  previewError.classList.toggle('hidden', canPreview);
};

const startEditing = () => {
  const { duration } = video;
  if (!Number.isFinite(duration)) {
    showPreview(false);
    return;
  }
  state.durationSec = duration;
  [playhead, startRange, endRange].forEach((range) => {
    range.max = duration;
  });
  showPreview(true);
  updateEdits({ endSec: duration });
  renderPlayhead();
  renderTicks();
};

export const pausePreview = () => video.pause();

export const closeEditor = () => {
  video.pause();
  video.removeAttribute('src');
  if (state.url) URL.revokeObjectURL(state.url);
  Object.assign(state, { url: null, durationSec: 0 });
  updateEdits(NO_EDITS);
  editor.classList.add('hidden');
  previewError.classList.add('hidden');
};

// TODO: show video frames along the timeline
export const openEditor = (file) => {
  closeEditor();
  state.url = URL.createObjectURL(file);
  video.src = state.url;
};

video.addEventListener('loadedmetadata', startEditing);
video.addEventListener('error', () => showPreview(false));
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
