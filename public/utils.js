export const byId = (id) => document.getElementById(id);

export const clamp = (value, min, max) => Math.max(min, Math.min(value, max));

// 65.5 -> "1:05.50"
export const formatTime = (sec) => {
  const rounded = Math.round(sec * 100) / 100;
  const minutes = Math.floor(rounded / 60);
  return `${minutes}:${(rounded - minutes * 60).toFixed(2).padStart(5, '0')}`;
};

// "5", "1:05.5" or "1:02:03" -> seconds, null when it isn't a time
export const parseTime = (text) =>
  /^\d+(:\d{1,2}){0,2}(\.\d+)?$/.test(text.trim())
    ? text.trim().split(':').reduce((total, part) => total * 60 + Number(part), 0)
    : null;
