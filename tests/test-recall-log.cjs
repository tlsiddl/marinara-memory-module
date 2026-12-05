// node --test tests/test-recall-log.cjs
// The recall record: kept on disk per room, only the newest few, each cut to a size; the render note is added to the
// newest one. And the recalled scenes: one that does not fit is skipped, not the end of the list; the scene right after
// a chosen one never pushes a chosen scene out. And a reply asked for with no new message searches from that reply.
// Invented names and lines only.
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mm-recall-log-'));
process.env.DATA_DIR = dir;
process.env.MEMORY_MODULE_RECALL = 'off';
const S = require('../memory-module/lib/scenes.cjs');
const R = require('../memory-module/lib/recall.cjs');
const V = require('../memory-module/lib/vectors.cjs');
const X = require('../memory-module/lib/service.cjs')._test;
test.after(() => fs.rmSync(dir, { recursive: true, force: true }));

const entry = (i, extra = {}) => ({ at: `2026-01-0${(i % 9) + 1}T00:00:00Z`, key: `k${i}`, mode: 'model', used: 'model', ms: 10, picks: [{ id: `S${i}`, why: '이유' }], query: { text: `질문 ${i}`, continued: false }, ...extra });

test('only the newest ten recalls are kept, newest first, and a long one is cut to size', () => {
  const chat = 'room-log';
  for (let i = 1; i <= 12; i++) X.saveRecallLog(chat, entry(i));
  const runs = X.loadRecallLog(chat).runs;
  assert.equal(runs.length, 10);
  assert.deepEqual(runs.map((r) => r.key).slice(0, 3), ['k12', 'k11', 'k10']);
  X.saveRecallLog(chat, entry(13, { modelReply: 'x'.repeat(5000), queries: Array.from({ length: 5 }, () => 'q'.repeat(1000)), ranking: Array.from({ length: 20 }, (_, i) => ({ id: `S${i}`, score: 0.5 })) }));
  const big = X.loadRecallLog(chat).runs[0];
  assert.ok(JSON.stringify(big).length <= 16000, `kept small: ${JSON.stringify(big).length}`);
  assert.ok(big.queries.every((q) => q.length <= 300));
  assert.ok(fs.statSync(path.join(dir, 'memory-module', 'chats', `${chat}.recall-log.json`)).size < 200000);
  // The same turn again (a reroll that worked it out anew) replaces its record instead of adding one.
  X.saveRecallLog(chat, entry(13));
  assert.equal(X.loadRecallLog(chat).runs.filter((r) => r.key === 'k13').length, 1);
});

test('the render note goes on the newest record only while it is the recall in use', () => {
  const chat = 'room-note';
  const e = entry(1);
  X.saveRecallLog(chat, e);
  X.recalls.set(chat, e);
  X.noteRecallRender(chat, { at: 'a', room: 16000, shown: ['S1'], skipped: [{ id: 'S2', chars: 4000 }] });
  assert.deepEqual(X.loadRecallLog(chat).runs[0].render.skipped, [{ id: 'S2', chars: 4000 }]);
  X.recalls.set(chat, { ...e, key: 'other' });
  X.noteRecallRender(chat, { at: 'b', room: 1, shown: [], skipped: [] });
  assert.equal(X.loadRecallLog(chat).runs[0].render.room, 16000, 'a note for another recall is not written over it');
});

const ev = (text) => ({ text, importance: 'major', quotes: [] });
const sceneOf = (id, size) => ({ id, start: Number(id.slice(1)), end: Number(id.slice(1)), messages: [], title: id, summary: `${id} 요약 ${'가'.repeat(size)}`, events: [ev(`${id} 사건`)], recollections: [] });

test('a scene that does not fit is skipped and the next one is tried; the scene right after never pushes a chosen one out', () => {
  const store = { ...S.emptyStore(), scenes: [sceneOf('S1', 900), sceneOf('S2', 600), sceneOf('S3', 2000), sceneOf('S4', 300), sceneOf('S5', 600)] };
  const skipped = [];
  const picks = [{ id: 'S1' }, { id: 'S2', follow: true, from: 'S1', next: true }, { id: 'S3' }, { id: 'S5' }];
  const shown = [];
  const text = R.renderRecalled(store, picks, { maxChars: 2000, trace: shown, skipped });
  // S1 (about 900) and S5 (about 600) are chosen; S3 (about 2000) does not fit and is skipped, not the end of the list;
  // S2, the scene right after S1 (about 650), only gets what is left, and here that is too little.
  assert.deepEqual(shown.map((p) => p.id), ['S1', 'S5']);
  assert.deepEqual(skipped.map((x) => x.id), ['S3', 'S2']);
  assert.ok(skipped[1].next);
  assert.ok(text.indexOf('S1 요약') < text.indexOf('S5 요약'));
  // With room left, the scene right after stays right after its scene.
  const roomy = [];
  R.renderRecalled(store, picks, { maxChars: 4300, trace: roomy });
  assert.deepEqual(roomy.map((p) => p.id), ['S1', 'S2', 'S3', 'S5']);
});

test('a chosen scene too long for the room left goes in briefly before it is skipped', () => {
  // S3 is long by its events and lines; told briefly it is its summary and two main events.
  const long = { ...sceneOf('S3', 10), events: Array.from({ length: 8 }, (_, i) => ({ text: `S3 사건 ${i} ${'나'.repeat(150)}`, importance: 'major', quotes: [{ number: 1, sentence: i, text: `"대사 ${i} ${'다'.repeat(80)}"`, by: '도윤', to: '서아' }] })) };
  const store = { ...S.emptyStore(), scenes: [sceneOf('S1', 900), sceneOf('S2', 600), long, sceneOf('S4', 300), sceneOf('S5', 300)] };
  const picks = [{ id: 'S1' }, { id: 'S3' }, { id: 'S5' }];
  const shown = [];
  const skipped = [];
  const text = R.renderRecalled(store, picks, { maxChars: 2000, trace: shown, skipped });
  assert.deepEqual(shown.map((p) => p.id), ['S1', 'S3', 'S5']);
  assert.equal(skipped.length, 1);
  assert.equal(skipped[0].id, 'S3');
  assert.ok(skipped[0].shortened < skipped[0].chars, JSON.stringify(skipped));
  assert.match(text, /S3 사건 0/);
  assert.doesNotMatch(text, /S3 사건 2|대사 0/, 'told briefly: two main events, no lines');
  assert.ok(text.length <= 2000 + 40);
});

test('a reply asked for with no new message searches from the end of the reply before, not the old user message', () => {
  const recent = [
    { role: 'user', speaker: '서아', content: '채 다 웃지도 못한 소리가 방을 울렸다.' },
    { role: 'assistant', speaker: '도윤', content: '도윤은 잠든 서아를 두고 일어났다. 아침이 되면 창고 일을 정리해야 했다.' },
  ];
  const turn = R.latestUser(recent, '');
  assert.equal(turn.continued, true);
  assert.match(turn.text, /창고 일을 정리/);
  assert.match(V.queryText(recent, ''), /창고 일을 정리/);
  const [, user] = R.buildRecallPrompt([sceneOf('S1', 10)], null, recent, '');
  assert.match(user.content, /새 메시지 없이 이어 쓰는 차례/);
  assert.doesNotMatch(user.content, /방금 들어온 메시지/);
  // A new message, or a reroll (the chat ends on the user's message), is as before.
  assert.equal(R.latestUser(recent, '새 말').text, '새 말');
  assert.equal(R.latestUser(recent.slice(0, 1), '').continued, undefined);
  assert.match(V.queryText(recent.slice(0, 1), ''), /방을 울렸다/);
});

test('the names of a room count as words, a three-letter name also by its given name', () => {
  const names = X.recallNames({ ...S.emptyStore(), cast: ['오성호', '하은'], personas: ['Mina Park'] });
  for (const n of ['오성호', '성호', '하은', 'mina', 'park']) assert.ok(names.has(n), n);
});

test('the whole memory size is the one chosen in the settings, else the server default', () => {
  const before = X.settings();
  try {
    X.saveSettings({ ...before, memoryChars: 25000 });
    assert.equal(X.memoryMaxChars(), 25000);
    X.saveSettings({ ...before, memoryChars: 12345 });
    assert.equal(X.memoryMaxChars(), 40000, 'a size that is not offered is not used');
    X.saveSettings({ ...before, memoryChars: undefined });
    assert.equal(X.memoryMaxChars(), 40000);
  } finally {
    X.saveSettings(before);
  }
});

test('the tokens a provider served from its prompt cache are counted when it says, and kept on the call', async () => {
  assert.equal(X.cachedTokens({ promptTokens: 9000, cachedPromptTokens: 8000 }), 8000, 'as Marinara passes it on');
  assert.equal(X.cachedTokens({ prompt_tokens: 9000, prompt_tokens_details: { cached_tokens: 7000 } }), 7000);
  assert.equal(X.cachedTokens({ prompt_tokens: 9000, prompt_cache_hit_tokens: 6000 }), 6000, 'DeepSeek style');
  assert.equal(X.cachedTokens({ prompt_tokens: 9000 }), null, 'not said: unknown, not zero');
  assert.equal(X.cachedTokens({ cachedPromptTokens: 0 }), 0);
  const model = { name: 't', model: 'm', provider: { chatComplete: async () => ({ content: '{"recall":[]}', usage: { promptTokens: 1000, completionTokens: 10, cachedPromptTokens: 900 } }) } };
  const before = JSON.parse(JSON.stringify(X.loadUsage().days));
  await X.askModel(model, [{ role: 'system', content: 'x' }, { role: 'user', content: 'y' }], { maxTokens: 50 });
  assert.equal(model.lastUsage.cachedPromptTokens, 900);
  const day = Object.values(X.loadUsage().days).at(-1);
  const was = Object.values(before).at(-1) || {};
  assert.equal((day.cached || 0) - (was.cached || 0), 900);
  assert.equal((day.cacheReported || 0) - (was.cacheReported || 0), 1);
});

test('a site that tells its cache by another name (DeepSeek style) is still counted, from the usage as it sent it', async () => {
  // A provider like Marinara's: its parser keeps only prompt_tokens_details.cached_tokens.
  class Provider {
    static extractChatCompletionsUsage(usage) {
      return usage ? { promptTokens: usage.prompt_tokens ?? 0, completionTokens: usage.completion_tokens ?? 0, cachedPromptTokens: usage.prompt_tokens_details?.cached_tokens } : undefined;
    }
    constructor(raw) { this.rawUsage = raw; }
    async chatComplete() { return { content: '{"recall":[]}', usage: Provider.extractChatCompletionsUsage(this.rawUsage) }; }
  }
  class Site extends Provider {}
  const raw = { prompt_tokens: 50000, completion_tokens: 40, prompt_cache_hit_tokens: 48000, prompt_cache_miss_tokens: 2000 };
  const model = { name: 't', model: 'm', provider: new Site(raw) };
  const before = JSON.parse(JSON.stringify(X.loadUsage().days));
  await X.askModel(model, [{ role: 'system', content: 'x' }, { role: 'user', content: 'y' }], { maxTokens: 50 });
  assert.equal(X.cachedTokens(model.lastUsage), 48000);
  assert.deepEqual(model.lastUsage.raw, raw);
  assert.deepEqual(X.loadUsage().lastRaw.numbers, raw);
  const day = Object.values(X.loadUsage().days).at(-1);
  const was = Object.values(before).at(-1) || {};
  assert.equal((day.cached || 0) - (was.cached || 0), 48000);
  // Marinara's own calls (outside the memory's) get exactly what they got before, with nothing added.
  assert.deepEqual(Provider.extractChatCompletionsUsage(raw), { promptTokens: 50000, completionTokens: 40, cachedPromptTokens: undefined });
  // A site that says nothing about its cache: unknown, not zero.
  const quiet = { name: 'q', model: 'm', provider: new Site({ prompt_tokens: 100, completion_tokens: 5 }) };
  await X.askModel(quiet, [{ role: 'user', content: 'y' }], { maxTokens: 50 });
  assert.equal(X.cachedTokens(quiet.lastUsage), null);
  assert.deepEqual(X.usageNumbers({ a: 1, b: { c: 2, d: 'x' }, e: [3] }), { a: 1, 'b.c': 2 });
});
