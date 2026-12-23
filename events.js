// Pure helpers for supercalifragilisticex: no I/O, so they are unit-tested directly (test/events.test.js).
// Behaviour matches the Python bot (bot.py / extractor.py / gcal.py) it replaces.

export const TIMEZONE = 'Asia/Singapore';

export const FIELDS = {
  title: 'Title',
  date: 'Date (YYYY-MM-DD)',
  start_time: 'Start time (HH:MM)',
  end_time: 'End time (HH:MM, or - to clear)',
  location: 'Location (or - to clear)',
  description: 'Description (or - to clear)'
};
export const CLEARABLE = new Set(['end_time', 'location', 'description']);

export const SYSTEM_PROMPT = `You are a calendar event extractor. Extract all events from the provided content.
Return ONLY valid JSON with no preamble or markdown fences. Structure:
{
  "events": [
    {
      "id": "evt_001",
      "title": "Event title",
      "date": "YYYY-MM-DD",
      "start_time": "HH:MM",
      "end_time": "HH:MM",
      "location": null,
      "description": null,
      "is_all_day": false
    }
  ]
}
If no events found, return {"events": []}. Infer relative dates from the provided today's date.`;

export const escapeHtml = (s) => String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

// "2026-11-10 (Tuesday)" in Singapore time.
export function todayLabel(now = new Date()) {
  const f = (opts) => new Intl.DateTimeFormat('en-CA', { timeZone: TIMEZONE, ...opts });
  const date = f({ year: 'numeric', month: '2-digit', day: '2-digit' }).format(now); // en-CA gives YYYY-MM-DD
  const weekday = new Intl.DateTimeFormat('en-US', { timeZone: TIMEZONE, weekday: 'long' }).format(now);
  return `${date} (${weekday})`;
}

// Accepts the model's reply with or without ``` fences. Throws on invalid JSON.
// Each event is normalised, so a loose reply (camelCase keys, "4pm", a missing time) can't crash later steps.
export function parseEvents(raw) {
  let text = String(raw ?? '').trim();
  if (text.startsWith('```')) text = text.split('\n').slice(1).join('\n').replace(/`+\s*$/, '').trim();
  const events = JSON.parse(text).events;
  return Array.isArray(events) ? events.map(normalizeEvent) : [];
}

const validDate = (v) => /^\d{4}-\d{2}-\d{2}$/.test(v) && !Number.isNaN(Date.parse(`${v}T00:00:00Z`)) && new Date(`${v}T00:00:00Z`).toISOString().startsWith(v);
const validTime = (v) => /^([01]\d|2[0-3]):[0-5]\d$/.test(v);
const pad = (n) => String(n).padStart(2, '0');

// "16:00", "16:00:00", "4pm", "4:30 pm", "530pm", "1730", "4.30pm" -> "HH:MM"; anything else -> null.
export function toHHMM(value) {
  if (value == null) return null;
  const s = String(value).trim().toLowerCase().replace(/\s+/g, '').replace(/\./g, ':');
  const m = s.match(/^(\d{1,2})(?::?(\d{2}))?(?::\d{2})?(am|pm)?$/);
  if (!m) return null;
  let h = Number(m[1]);
  const min = Number(m[2] ?? 0);
  if (m[3]) {
    if (h < 1 || h > 12) return null;
    h = (h % 12) + (m[3] === 'pm' ? 12 : 0);
  }
  return h <= 23 && min <= 59 ? `${pad(h)}:${pad(min)}` : null;
}

// "4 - 530pm", "16:00-17:30", "4pm to 5:30pm" -> ["16:00", "17:30"]. A suffix on the end only ("4 - 530pm")
// is applied to the start too, unless that would put the start after the end ("11 - 1pm" is 11:00-13:00).
function splitRange(value) {
  const parts = String(value).split(/\s*(?:-|–|—|\bto\b)\s*/i).filter(Boolean);
  if (parts.length !== 2) return [toHHMM(value), null];
  const end = toHHMM(parts[1]);
  const suffix = parts[1].trim().toLowerCase().match(/(am|pm)$/)?.[1];
  let start = toHHMM(parts[0]);
  if (suffix && !/(am|pm)$/i.test(parts[0].trim())) {
    const withSuffix = toHHMM(parts[0] + suffix);
    start = withSuffix && (!end || withSuffix < end) ? withSuffix : start;
  }
  return [start, end];
}

// Shapes one model event into what the rest of the bot expects: date YYYY-MM-DD or null, times HH:MM or null.
// Tolerates camelCase keys, a time range in one field, and ISO datetimes in place of a date or time.
export function normalizeEvent(raw) {
  const e = raw && typeof raw === 'object' ? raw : {};
  const pick = (...keys) => keys.map((k) => e[k]).find((v) => v != null && String(v).trim() !== '');
  const isoTime = (v) => (/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/.test(String(v)) ? String(v).slice(11, 16) : null);
  const isoDate = (v) => (/^\d{4}-\d{2}-\d{2}/.test(String(v ?? '')) ? String(v).slice(0, 10) : null);

  const rawDate = pick('date', 'start_date', 'startDate');
  const rawStart = pick('start_time', 'startTime', 'start', 'time');
  const rawEnd = pick('end_time', 'endTime', 'end');

  let [start, end] = rawStart == null ? [null, null] : isoTime(rawStart) ? [isoTime(rawStart), null] : splitRange(rawStart);
  if (rawEnd != null) end = isoTime(rawEnd) || toHHMM(rawEnd) || end;
  if (!start) start = isoTime(rawDate);

  const date = isoDate(rawDate) || isoDate(rawStart);
  return {
    ...e,
    title: String(pick('title', 'summary', 'name') ?? 'Untitled event'),
    date: validDate(date) ? date : null,
    start_time: start,
    end_time: end,
    location: pick('location') ?? null,
    description: pick('description') ?? null,
    is_all_day: Boolean(e.is_all_day ?? e.isAllDay ?? e.all_day)
  };
}

// The first field that must be filled in before the event can go to Google Calendar, or null.
export function missingField(e) {
  if (!validDate(e?.date)) return 'date';
  if (!e.is_all_day && !validTime(e.start_time)) return 'start_time';
  return null;
}

export function formatEvent(e) {
  const lines = [`📅 <b>${escapeHtml(e.title)}</b>`];
  const date = e.date ? escapeHtml(e.date) : '⚠️ no date found';
  if (e.is_all_day) {
    lines.push(`🗓 ${date} (all day)`);
  } else if (!e.start_time) {
    lines.push(`🕐 ${date}  ⚠️ no start time found`);
  } else {
    let t = e.start_time;
    if (e.end_time) t += `–${e.end_time}`;
    lines.push(`🕐 ${date}  ${escapeHtml(t)}`);
  }
  if (e.location) lines.push(`📍 ${escapeHtml(e.location)}`);
  if (e.description) lines.push(`📝 ${escapeHtml(String(e.description).slice(0, 100))}`);
  return lines.join('\n');
}

// Time-of-day from a Google Calendar start value ("2026-11-10T09:30:00+08:00") without a Date round trip.
const hhmm = (iso) => iso.slice(11, 16);

export function formatBrief(events, now = new Date()) {
  const dayLabel = new Intl.DateTimeFormat('en-GB', { timeZone: TIMEZONE, weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' })
    .format(now).replace(/^(\w+),? /, '$1, ');
  if (!events.length) return `☀️ <b>Good morning!</b>\n${dayLabel}\n\nNothing on your calendar today. 🎉`;
  const lines = [`☀️ <b>Good morning!</b>\n${dayLabel}\n`, `You have <b>${events.length}</b> event(s) today:\n`];
  for (const e of events) {
    lines.push(e.is_all_day ? `🗓 <b>${escapeHtml(e.title)}</b> (all day)` : `🕐 <b>${hhmm(e.start)}</b> — ${escapeHtml(e.title)}`);
    if (e.location) lines.push(`    📍 ${escapeHtml(e.location)}`);
  }
  return lines.join('\n');
}

// Applies one edit to an event. Returns { event } or { error } (the user is asked to try again).
export function applyEdit(event, field, rawValue) {
  const value = String(rawValue ?? '').trim();
  const clear = CLEARABLE.has(field) && ['-', 'none', 'clear'].includes(value);
  const next = { ...event };
  if (field === 'date') {
    if (!validDate(value)) return { error: '❌ Invalid date, expected YYYY-MM-DD. Try again:' };
    next.date = value;
  } else if (field === 'start_time' || field === 'end_time') {
    if (clear) next[field] = null;
    else if (!validTime(value)) return { error: '❌ Invalid time, expected HH:MM. Try again:' };
    else next[field] = value;
  } else if (clear) {
    next[field] = null;
  } else {
    next[field] = value;
  }
  return { event: next };
}

const hourLater = (t) => {
  const [h, m] = t.split(':').map(Number);
  return `${String((h + 1) % 24).padStart(2, '0')}:${String(m).padStart(2, '0')}`;
};

// Google Calendar events.insert body. Throws a readable error (not a TypeError) if a required field is missing.
export function calendarBody(e) {
  const missing = missingField(e);
  if (missing) throw new Error(`Missing ${FIELDS[missing]}`);
  const body = e.is_all_day
    ? { summary: e.title, start: { date: e.date }, end: { date: e.date } }
    : {
        summary: e.title,
        start: { dateTime: `${e.date}T${e.start_time}:00`, timeZone: TIMEZONE },
        end: { dateTime: `${e.date}T${e.end_time || hourLater(e.start_time)}:00`, timeZone: TIMEZONE }
      };
  if (e.location) body.location = e.location;
  if (e.description) body.description = e.description;
  return body;
}

// Midnight-to-midnight window for "today" in Singapore (UTC+8, no DST), as RFC 3339 strings.
export function todayWindow(now = new Date()) {
  const day = new Intl.DateTimeFormat('en-CA', { timeZone: TIMEZONE, year: 'numeric', month: '2-digit', day: '2-digit' }).format(now);
  const start = new Date(`${day}T00:00:00+08:00`);
  return { timeMin: start.toISOString(), timeMax: new Date(start.getTime() + 864e5).toISOString() };
}
