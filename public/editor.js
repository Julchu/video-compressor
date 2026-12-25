import { cancelFFmpeg, convertForPreview, readVideoInfo } from './compress.js';
import { byId, clamp, formatTime, parseTime } from './utils.js';

const player = byId('player');
const previewOffer = byId('previewOffer');
const previewBtn = byId('previewBtn');
const previewNote = byId('previewNote');
const video = byId('editorVideo');
const playBtn = byId('playBtn');
const trim = byId('trim');
const timeline = byId('timeline');
const playhead = byId('playhead');
const startRange = byId('startRange');
const endRange = byId('endRange');
const startInput = byId('startInput');
const endInput = byId('endInput');
const speedRange = byId('speedRange');
const lengthField = byId('lengthField');

const TICKS = [0, 0.25, 0.5, 0.75, 1];
const MIN_CLIP_SEC = 0.1;
const NO_EDITS = { startSec: 0, endSec: null, speed: 1 }; // null means "to the end of the video"

const PREVIEW_LABEL = previewBtn.textContent;
const NOTES = {
  reading: 'Reading video…',
  unavailable: 'This video can’t be previewed.',
};

// job is the ffmpeg work the editor is waiting on, null when there is none
const CLOSED = { file: null, url: null, view: 'empty', job: null, isConverted: false, durationSec: 0 };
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
  if (video.ended || video.currentTime < startSec || video.currentTime >= endSec) seek(startSec);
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

const setVisible = (el, visible) => el.classList.toggle('hidden', !visible);

// view: empty, reading, offer, converting, ready or unavailable
const showView = (view) => {
  const canTrim = state.durationSec > 0;
  state.view = view;
  setVisible(player, view === 'ready');
  setVisible(playhead, view === 'ready');
  setVisible(previewOffer, view === 'offer' || view === 'converting');
  setVisible(previewNote, Boolean(NOTES[view]));
  setVisible(trim, canTrim);
  setVisible(lengthField, canTrim);
  previewNote.textContent = NOTES[view] ?? '';
  previewBtn.disabled = view === 'converting';
  previewBtn.textContent = PREVIEW_LABEL;
};

const setDuration = (durationSec) => {
  state.durationSec = durationSec;
  [playhead, startRange, endRange].forEach((range) => {
    range.max = durationSec;
  });
  updateEdits({ endSec: durationSec });
  renderTicks();
};

const loadSource = (blob) => {
  if (state.url) URL.revokeObjectURL(state.url);
  state.url = URL.createObjectURL(blob);
  video.src = state.url;
};

// Ignores results that arrive after the video was swapped, removed or cancelled
const runJob = async (view, run, onDone) => {
  const job = Symbol(view);
  const isCurrent = () => state.job === job;
  const finish = (action) => {
    if (!isCurrent()) return;
    state.job = null;
    action();
  };
  state.job = job;
  showView(view);
  try {
    const output = await run(isCurrent);
    finish(() => onDone(output));
  } catch {
    finish(() => showView('unavailable'));
  }
};

const readInfo = () =>
  runJob('reading', () => readVideoInfo(state.file), ({ durationSec, hasVideo }) => {
    if (hasVideo && durationSec) setDuration(durationSec);
    showView(hasVideo ? 'offer' : 'unavailable');
  });

const convert = () =>
  runJob(
    'converting',
    (isCurrent) =>
      convertForPreview(state.file, (fraction) => {
        if (isCurrent()) previewBtn.textContent = `Making preview… ${Math.round(fraction * 100)}%`;
      }),
    (blob) => {
      state.isConverted = true;
      loadSource(blob);
    },
  );

const handleUnplayable = () => {
  if (state.job) return;
  if (state.isConverted) showView('unavailable');
  else readInfo();
};

// A converted preview keeps the length and cuts already set
const startEditing = () => {
  const { duration, videoWidth } = video;
  if (!Number.isFinite(duration) || !videoWidth) {
    handleUnplayable();
    return;
  }
  if (!state.durationSec) setDuration(duration);
  showView('ready');
  renderEdits();
  seek(state.edits.startSec);
};

// Frees ffmpeg for compressing when a preview is still being made
export const stopPreview = () => {
  video.pause();
  if (!state.job || state.view !== 'converting') return;
  state.job = null;
  cancelFFmpeg();
  showView('offer');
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
previewBtn.addEventListener('click', convert);
playhead.addEventListener('input', () => seek(playhead.valueAsNumber));
startRange.addEventListener('input', () => setStart(startRange.valueAsNumber));
endRange.addEventListener('input', () => setEnd(endRange.valueAsNumber));
startInput.addEventListener('change', () => applyTyped(startInput, setStart));
endInput.addEventListener('change', () => applyTyped(endInput, setEnd));
speedRange.addEventListener('input', () => updateEdits({ speed: speedRange.valueAsNumber }));
