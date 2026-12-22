// IST (UTC+05:30, no DST) helpers. All booking dates are IST calendar dates "YYYY-MM-DD".
const IST_OFFSET_MS = 330 * 60 * 1000;
const WEEKDAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];

function istParts(now = new Date()) {
  const d = new Date(now.getTime() + IST_OFFSET_MS);
  return {
    date: d.toISOString().slice(0, 10),
    minutes: d.getUTCHours() * 60 + d.getUTCMinutes(),
    weekday: d.getUTCDay(),
  };
}

function addDays(dateStr, n) {
  const d = new Date(`${dateStr}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}

function weekdayOf(dateStr) {
  return new Date(`${dateStr}T00:00:00Z`).getUTCDay();
}

function spokenDate(dateStr) {
  const d = new Date(`${dateStr}T00:00:00Z`);
  return `${WEEKDAYS[d.getUTCDay()]}, ${d.getUTCDate()} ${MONTHS[d.getUTCMonth()]}`;
}

// "06:30" -> 390
function hhmmToMinutes(hhmm) {
  const [h, m] = hhmm.split(':').map(Number);
  return h * 60 + m;
}

// 390 -> "6:30 AM"
function spokenTime(minutes) {
  const h24 = Math.floor(minutes / 60) % 24;
  const m = minutes % 60;
  const suffix = h24 < 12 ? 'AM' : 'PM';
  const h12 = h24 % 12 === 0 ? 12 : h24 % 12;
  return m === 0 ? `${h12} ${suffix}` : `${h12}:${String(m).padStart(2, '0')} ${suffix}`;
}

/** Resolve "today", "tomorrow", "day after tomorrow", a weekday name or YYYY-MM-DD to an IST date. */
function resolveDate(input, now = new Date()) {
  if (!input) return null;
  const s = String(input).trim().toLowerCase();
  const today = istParts(now).date;
  if (/^\d{4}-\d{2}-\d{2}$/.test(s)) return s;
  if (s === 'today' || s === 'aaj') return today;
  if (s === 'tomorrow' || s === 'kal') return addDays(today, 1);
  if (s === 'day after tomorrow' || s === 'parson') return addDays(today, 2);
  const idx = WEEKDAYS.findIndex((w) => w.toLowerCase() === s);
  if (idx >= 0) {
    for (let i = 0; i < 7; i++) {
      const cand = addDays(today, i);
      if (weekdayOf(cand) === idx) return cand;
    }
  }
  return null;
}

module.exports = { istParts, addDays, weekdayOf, spokenDate, spokenTime, hhmmToMinutes, resolveDate, WEEKDAYS };
