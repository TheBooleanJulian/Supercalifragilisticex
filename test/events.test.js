// node --test   Pure logic of events.js and the webhook flow of worker.js against fake Postgres + Telegram + gateway.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { applyEdit, calendarBody, formatEvent, missingField, normalizeEvent, parseEvents, toHHMM, todayLabel, todayWindow } from '../events.js';

const ev = { title: 'Dinner <b>', date: '2026-11-12', start_time: '19:00', end_time: null, location: 'Marina & Bay', description: null, is_all_day: false };

test('parseEvents handles fenced and bare JSON, and empty results', () => {
  const body = '{"events":[{"title":"A"}]}';
  assert.equal(parseEvents(body).length, 1);
  assert.equal(parseEvents('```json\n' + body + '\n```').length, 1);
  assert.deepEqual(parseEvents('{"events":[]}'), []);
  assert.deepEqual(parseEvents('{}'), []);
  assert.throws(() => parseEvents('not json'));
});

test('formatEvent escapes HTML from model output', () => {
  const text = formatEvent(ev);
  assert.match(text, /Dinner &lt;b&gt;/);
  assert.match(text, /Marina &amp; Bay/);
  assert.match(text, /19:00/);
});

test('applyEdit validates dates and times, and clears optional fields', () => {
  assert.ok(applyEdit(ev, 'date', '2026-02-30').error);
  assert.equal(applyEdit(ev, 'date', '2026-12-01').event.date, '2026-12-01');
  assert.ok(applyEdit(ev, 'start_time', '25:00').error);
  assert.equal(applyEdit(ev, 'start_time', '07:05').event.start_time, '07:05');
  assert.equal(applyEdit(ev, 'location', '-').event.location, null);
  assert.equal(applyEdit(ev, 'title', 'Lunch').event.title, 'Lunch');
  assert.equal(applyEdit(ev, 'title', '-').event.title, '-'); // title is not clearable
  assert.equal(ev.title, 'Dinner <b>'); // input not mutated
});

test('calendarBody: default one-hour end, wrap past midnight, all-day', () => {
  assert.equal(calendarBody(ev).end.dateTime, '2026-11-12T20:00:00');
  assert.equal(calendarBody({ ...ev, start_time: '23:30' }).end.dateTime, '2026-11-12T00:30:00');
  assert.equal(calendarBody({ ...ev, end_time: '21:15' }).end.dateTime, '2026-11-12T21:15:00');
  assert.deepEqual(calendarBody({ title: 'Hol', date: '2026-12-25', is_all_day: true }).start, { date: '2026-12-25' });
  assert.equal(calendarBody(ev).location, 'Marina & Bay');
});

test('Singapore day labels and window use UTC+8', () => {
  const t = new Date('2026-11-09T17:00:00Z'); // 01:00 SGT on Tuesday 10 Nov
  assert.equal(todayLabel(t), '2026-11-10 (Tuesday)');
  assert.deepEqual(todayWindow(t), { timeMin: '2026-11-09T16:00:00.000Z', timeMax: '2026-11-10T16:00:00.000Z' });
});

test('toHHMM reads the time formats models and people use', () => {
  for (const [input, want] of [['16:00', '16:00'], ['16:00:00', '16:00'], ['4pm', '16:00'], ['4:30 PM', '16:30'], ['530pm', '17:30'],
    ['4.30pm', '16:30'], ['1730', '17:30'], ['12am', '00:00'], ['12pm', '12:00'], ['9', '09:00']]) assert.equal(toHHMM(input), want, input);
  for (const bad of [null, '', 'noon', '25:00', '13pm', '4:75']) assert.equal(toHHMM(bad), null, String(bad));
});

test('normalizeEvent fills a missing start time with null instead of leaving it undefined', () => {
  const e = normalizeEvent({ title: 'Workshop', date: '2027-01-13', is_all_day: false });
  assert.equal(e.start_time, null);
  assert.equal(e.end_time, null);
  assert.equal(missingField(e), 'start_time');
  assert.equal(missingField(normalizeEvent({ title: 'x', start_time: '10:00' })), 'date');
  assert.equal(missingField(normalizeEvent({ title: 'x', date: '2027-01-13', is_all_day: true })), null);
  assert.equal(normalizeEvent({ date: '2027-01-13', start_time: '10:00' }).title, 'Untitled event');
});

test('normalizeEvent reads ranges and suffixes sensibly', () => {
  const r = (start) => { const e = normalizeEvent({ title: 't', date: '2027-01-13', start_time: start }); return [e.start_time, e.end_time]; };
  assert.deepEqual(r('4 - 530pm'), ['16:00', '17:30']);
  assert.deepEqual(r('16:00–17:30'), ['16:00', '17:30']);
  assert.deepEqual(r('11 to 1pm'), ['11:00', '13:00']);
  assert.deepEqual(r('2027-01-13T09:15:00+08:00'), ['09:15', null]);
});

test('calendarBody refuses a missing date or start time with a readable error, not a TypeError', () => {
  assert.throws(() => calendarBody({ title: 'Workshop', date: '2027-01-13', is_all_day: false }), /Missing Start time/);
  assert.throws(() => calendarBody({ title: 'Workshop', start_time: '16:00' }), /Missing Date/);
});

test('formatEvent flags a missing start time', () => {
  assert.match(formatEvent(normalizeEvent({ title: 'Workshop', date: '2027-01-13' })), /no start time found/);
});
