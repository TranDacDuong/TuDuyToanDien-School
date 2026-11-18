'use strict';

function isLearningCommand(value) {
  return typeof value === 'string' && /^#(?:lichhoc|ketqua|diemdanh(?:\d{1,2})?)(?=\s|$)/i.test(value.trim());
}

function parseLearningCommand(value, now = new Date()) {
  if (!isLearningCommand(value)) return null;
  const text = value.trim().toLowerCase();
  if (text === '#lichhoc' || text === '#ketqua') return { kind: text.slice(1), month: null };
  const match = /^#diemdanh(?:(0?[1-9]|1[0-2])|\s+(0?[1-9]|1[0-2])\/(20\d{2}))?$/.exec(text);
  if (!match) return null;
  const parts = new Intl.DateTimeFormat('en', {
    timeZone: 'Asia/Ho_Chi_Minh', year: 'numeric', month: '2-digit',
  }).formatToParts(now);
  const year = match[3] || parts.find(part => part.type === 'year').value;
  const month = match[1] || match[2] || parts.find(part => part.type === 'month').value;
  return { kind: 'diemdanh', month: `${year}-${month.padStart(2, '0')}-01` };
}

module.exports = { isLearningCommand, parseLearningCommand };
