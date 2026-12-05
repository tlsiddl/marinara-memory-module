// node --test tests/test-memory-trim.cjs
// Less said twice or past its time in the memory: exact details ("※") about a day gone by, a one-line scene summary
// also told in full below, and promises whose set period has ended. Invented names and lines only.
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const L = require('../memory-module/lib/ledger.cjs');
const S = require('../memory-module/lib/scenes.cjs');
const T = require('../memory-module/lib/translate.cjs');

const TODAY = '2026-12-05';

test('an exact detail is past only when every day it names has gone by; rules and undated details stay', () => {
  const past = (text, day) => S.detailPast(text, day, TODAY);
  assert.equal(past('The laundry comes to room 304 at 5:30 a.m. on 26-12-04.', '2026-12-04'), true, 'a written date gone by');
  assert.equal(past('Told the courier to come at ten tomorrow morning.', '2026-12-03'), true, '"tomorrow" counted from the chapter');
  assert.equal(past('내일 아침 10시에 조카가 온다.', '2026-12-03'), true, 'Korean too');
  assert.equal(past('Results at 5 p.m. today and the rest at 2 p.m. tomorrow.', '2026-12-04'), false, 'one of its days is today');
  assert.equal(past('A text arrives Saturday at 2.', '2026-12-04'), false, 'a weekday still ahead (the 4th is a Friday)');
  assert.equal(past('He will count the boxes at 9 a.m. Monday.', '2026-12-04'), false);
  assert.equal(past('The arrangement: he decides inside, she outside (26-12-04 02:01).', '2026-12-04'), false, 'a stamp of when it was set');
  assert.equal(past('Until she brings the dated test, nothing more.', '2026-12-03'), false, 'a rule');
  assert.equal(past('If she is late again tomorrow, he will wait no longer, from then on.', '2026-12-01'), false, 'a rule with a day');
  assert.equal(past('Her shoe size is 245.', '2026-12-04'), false, 'no day at all');
  assert.equal(past('The laundry comes at 5:30 a.m. on 26-12-04.', '2026-12-04') && S.detailPast('x on 26-12-04', null, null), false, 'no today: nothing is past');
});

test('the story flow leaves out the details whose day has gone by, and keeps the others', () => {
  const store = {
    ...S.emptyStore(),
    scenes: [{ id: 'S1', start: 1, end: 2, time: '26-12-03 (목) 22:00', place: '사무실', title: 'a', summary: 'b', events: [], recollections: [] }],
    chapters: [{ id: 'C1', scenes: ['S1'], title: 'The office', summary: 'They met at the office.', turns: [], keep: ['The courier comes at ten tomorrow morning.', 'He never takes calls after midnight.', 'The parcel goes out on 26-12-09.'] }],
  };
  const flow = S.renderChapters(store, 4000, '', TODAY);
  assert.doesNotMatch(flow, /courier/);
  assert.match(flow, /never takes calls/);
  assert.match(flow, /26-12-09/);
  assert.match(S.renderChapters(store, 4000, '', null), /courier/, 'with no story date nothing is left out');
});

const scene = (id, start, place) => ({ id, start, end: start, time: '26-12-04 (금) 18:00', place, title: `${id} title`, summary: `${id} summary sentence.`, events: [], recollections: [] });

test('a one-line scene that is told in full below keeps its head (time and place) and loses its summary', () => {
  const store = { ...S.emptyStore(), scenes: [scene('S1', 1, 'Room 1302'), scene('S2', 2, 'Room 1302'), scene('S3', 3, 'Room 1302'), scene('S4', 4, 'Lobby'), scene('S5', 5, 'Lobby')] };
  const out = S.renderScenes(store, 10, { expand: 0, toldBelow: new Set(['S2']) });
  assert.match(out, /S2 18:00 · 같은 곳 — S2 title \(아래 「지금 떠오르는 지난 장면」에 자세히\)/);
  assert.doesNotMatch(out, /S2 summary/);
  assert.match(out, /S3 18:00 · 같은 곳 — S3 title: S3 summary/, 'the next line\'s "같은 곳" still points at the same place');
  assert.match(out, /S1 summary/);
  // In an English memory the note is in English.
  const en = T.translateText(`[지난 장면들]\n${out.split('\n').find((l) => l.startsWith('S2'))}`, 'en', () => null).text;
  assert.match(en, /S2 title \(told in full below, under "Scenes coming to mind now"\)/, en);
});

test('a promise whose set period has ended is not told, unless it is marked 중요', () => {
  const ledger = {
    ...L.emptyLedger(), lastNumber: 10,
    threads: [
      { id: 'T1', kind: 'promise', status: 'open', title: 'Play the game together tonight', period: { from: '2026-12-04', to: '2026-12-04' }, evidence: [{ number: 9 }] },
      { id: 'T2', kind: 'promise', status: 'open', title: 'Change the door code', due: { date: '2026-12-05' }, evidence: [{ number: 9 }] },
      { id: 'T3', kind: 'promise', status: 'open', title: 'Call every day this week', period: { from: '2026-12-04', to: '2026-12-10' }, evidence: [{ number: 9 }] },
    ],
  };
  const out = L.renderCompact(ledger, { today: TODAY });
  assert.doesNotMatch(out, /Play the game/);
  assert.match(out, /Change the door code/);
  assert.match(out, /Call every day/);
  assert.match(L.renderCompact(ledger, { today: TODAY, pin: new Set(['T1']) }), /Play the game.*기간 지남/);
  assert.equal(L.periodOver(ledger.threads[0], TODAY), true);
  assert.equal(L.periodOver(ledger.threads[0], null), false);
});
