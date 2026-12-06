// node --test tests/test-recall-flow.cjs
// 회상 흐름 전체를 가짜 모델로: 건너뛰기는 기억 모델을 부르지 않고, 함께 고르기는 뜻 찾기와 겹치는 그럴듯한 장면만 남긴다. (Invented names.)
'use strict';
const { test, after, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mm-flow-'));
process.env.DATA_DIR = dir;
// A short recall limit, so a model that runs out of time can be tried here (the fake model otherwise answers at once).
process.env.MEMORY_MODULE_RECALL_TIMEOUT_MS = '4500';
const V = require('../memory-module/lib/vectors.cjs');
const S = require('../memory-module/lib/scenes.cjs');
const service = require('../memory-module/lib/service.cjs');
const X = service._test;
after(() => fs.rmSync(dir, { recursive: true, force: true }));

const CHAT = 'flowroom';
const handlers = {};
const app = { register(fn) { fn(app); }, addHook() {}, get(p, f) { handlers['GET ' + p] = f; }, post(p, a, b) { handlers['POST ' + p] = b || a; }, patch() {}, delete() {}, inject() {} };
const scene = (n, title) => ({ id: `S${n}`, start: n, end: n, messages: [], time: null, place: null, title, summary: `${title} 요약`, present: [], events: [], recollections: [], edited: false });
// Forty scenes, so the meaning search has ranks past 25.
const SCENES = Array.from({ length: 40 }, (_, i) => scene(i + 1, `장면${i + 1}`));
const ROWS = Array.from({ length: 60 }, (_, i) => ({ id: `m${i + 1}`, role: i % 2 ? 'assistant' : 'user', content: `메시지 ${i + 1}`, characterId: null, activeSwipeIndex: 0, extra: '{}' }));
let score = 0.9;
let asked = 0;
let respond = null; // when set: how the model answers this time (given the call's options)
let embedDelay = 0; // how long the meaning search takes this time
let lastPrompt = null;
let reply = { recall: [{ scene: 'S1', sure: 'high' }, { scene: 'S2', sure: 'mid' }, { scene: 'S38', sure: 'mid' }] };
const provider = {
  async chatComplete(messages, options) { asked++; lastPrompt = messages; if (respond) return respond(options); return { content: JSON.stringify(reply), usage: {} }; },
  // The question points along the first axis; scene n's vector leans to it less as n grows, so S1 is closest.
  async embed(texts) { if (embedDelay) await new Promise((r) => setTimeout(r, embedDelay)); return texts.map(() => [1, 0]); },
};
X.setEngine({
  chats: { async getById(id) { return { id, name: '방', metadata: '{}' }; }, async listMessages() { return ROWS; } },
  characters: { async getById() { return null; } },
  connections: { async list() { return [{ id: 'c1', name: '기억' }, { id: 'c2', name: '예비' }]; }, async getWithKey(id) { return { id, name: id === 'c2' ? '예비' : '기억', model: id === 'c2' ? 'spare/y' : 'deepseek/x', provider: 'nanogpt', apiKey: 'k' }; } },
  createLLMProvider: () => provider,
  resolveBaseUrl: () => 'https://example.test/v1',
});
service.attach(app);
const post = async (route, body) => {
  const out = { error: null };
  const r = { status() { return { send(x) { out.error = x.error; return x; } }; } };
  out.result = await handlers['POST ' + route]({ params: { id: CHAT }, body, query: {} }, r);
  return out;
};

beforeEach(() => {
  asked = 0;
  respond = null;
  embedDelay = 0;
  lastPrompt = null;
  delete process.env.MEMORY_MODULE_RECALL_SEARCH_MS;
  delete process.env.MEMORY_MODULE_RECALL_RETRY_MS;
  X.lastSearch.clear();
  X.saveSettings({ connection: 'c1', embedding: { model: 'Qwen/Qwen3-Embedding-8B' }, recall: 'model', recallAmount: 'more', recallPick: 'mix', chats: { [CHAT]: { enabled: true } } });
  const store = { ...S.emptyStore(), scenes: SCENES };
  X.saveScenes(CHAT, store);
  const index = V.emptyIndex('Qwen/Qwen3-Embedding-8B');
  for (const s of SCENES) { const n = Number(s.id.slice(1)); for (const d of V.sceneDocs(s)) index.items[d.key] = { h: V.hash(d.text), v: V.pack([score * (1 - n / 100), Math.sqrt(Math.max(0, 1 - (score * (1 - n / 100)) ** 2))]) }; }
  fs.writeFileSync(path.join(dir, 'memory-module/chats', `${CHAT}.vectors.json`), JSON.stringify(index));
});
const recall = () => post('/chats/:id/recall-test', { text: '열쇠는 어디 뒀어? 그 이야기를 좀 더 해 줘.' });

test('with both off, the model is asked and its picks stay', async () => {
  const { result, error } = await recall();
  assert.equal(error, null);
  assert.equal(asked, 1);
  assert.equal(result.used, 'model');
  assert.ok(result.picks.some((p) => p.id === 'S38'), 'nothing filters it');
});

test('agree: a likely pick past rank 25 is left out, a sure one and a near one stay', async () => {
  X.saveSettings({ ...X.settings(), recallAgree: true });
  const { result } = await recall();
  assert.deepEqual(result.picks.filter((p) => ['S1', 'S2', 'S38'].includes(p.id)).map((p) => p.id), ['S1', 'S2']);
  assert.equal(result.picks.find((p) => p.id === 'S1').sure, 'high');
});

test('skip: nothing close — the model is not asked; close enough — it is', async () => {
  X.saveSettings({ ...X.settings(), recallSkip: true });
  score = 0.4;
  const index = JSON.parse(fs.readFileSync(path.join(dir, 'memory-module/chats', `${CHAT}.vectors.json`), 'utf8'));
  for (const s of SCENES) { const n = Number(s.id.slice(1)); for (const d of V.sceneDocs(s)) index.items[d.key].v = V.pack([score * (1 - n / 100), Math.sqrt(1 - (score * (1 - n / 100)) ** 2)]); }
  fs.writeFileSync(path.join(dir, 'memory-module/chats', `${CHAT}.vectors.json`), JSON.stringify(index));
  X.clearRoomCaches?.(CHAT);
  const { result } = await recall();
  assert.equal(result.used, 'skip');
  assert.equal(asked, 0);
  assert.equal(result.picks.length, 0);
  score = 0.9;
});

test('an answer handed back only when the time ran out (cut off) is not used: the quick way stands in', async () => {
  // Like a provider that returns what had come so far when the request is stopped, instead of failing.
  respond = (options) => new Promise((resolve) => options.signal.addEventListener('abort', () => resolve({ content: '{"recall":[{"scene":"S1","sure":"high"},{"scene":"S', finishReason: 'stop', usage: {} }), { once: true }));
  const { result } = await recall();
  assert.equal(result.used, 'fast');
  assert.match(result.error, /초 안에 회상이 끝나지 않아/);
  assert.ok(result.steps.model >= 1000 && result.steps.search >= 0, JSON.stringify(result.steps));
});

test('an answer without its list of scenes (one scene\'s braces) is not read as the answer', async () => {
  respond = async () => ({ content: '{"scene":"S1","sure":"high"}', usage: {} });
  const { result } = await recall();
  assert.equal(result.used, 'fast');
  assert.match(result.error, /읽지 못했습니다/);
});

test('the time of the meaning search and of the memory model are kept apart', async () => {
  const { result } = await recall();
  assert.equal(result.used, 'model');
  assert.ok(Number.isFinite(result.steps.search) && Number.isFinite(result.steps.model), JSON.stringify(result.steps));
  assert.ok(result.steps.waited > 3000, 'the model was given what was left of the limit');
});

test('a late meaning search: the model is asked at once without it, and the search still finishes for the next turn', async () => {
  process.env.MEMORY_MODULE_RECALL_SEARCH_MS = '300';
  embedDelay = 900;
  const started = Date.now();
  const { result } = await recall();
  assert.equal(result.used, 'model');
  assert.equal(asked, 1);
  assert.ok(result.steps.search < 700, JSON.stringify(result.steps));
  assert.ok(Date.now() - started < 900, 'the model did not wait for the search');
  assert.equal(result.searchLate, true);
  assert.match(result.semanticError, /0\.3초 안에 끝나지 않았습니다/);
  assert.deepEqual(result.semantic, []);
  assert.doesNotMatch(lastPrompt[1].content, /뜻이 가까운 장면/);
  // It goes on in the background, and is kept for the room.
  await new Promise((r) => setTimeout(r, 900));
  assert.ok(X.lastSearch.get(CHAT)?.ranking.length > 10);
});

test('a late meaning search with a recent one before it: that one stands in, and the model gets its close scenes', async () => {
  await recall(); // in time: kept as the room's last search
  assert.ok(X.lastSearch.get(CHAT));
  process.env.MEMORY_MODULE_RECALL_SEARCH_MS = '300';
  // Long enough that this turn's own late search has not finished by the third ask below.
  embedDelay = 2000;
  asked = 0;
  const { result } = await recall();
  assert.equal(result.used, 'model');
  assert.equal(asked, 1);
  assert.ok(result.searchReused && result.searchReused.ageMs >= 0);
  assert.equal(result.semantic[0].id, 'S1');
  assert.ok(result.semantic.every((x) => !x.strong), 'a stand-in adds no clearly-closest scene');
  assert.match(lastPrompt[1].content, /## 뜻이 가까운 장면[^\n]*\n- S1 /);
  // Too old, or from another embedding model: not used.
  X.lastSearch.set(CHAT, { ...X.lastSearch.get(CHAT), at: Date.now() - 31 * 60_000 });
  const old = (await recall()).result;
  assert.equal(old.searchReused, undefined);
  assert.deepEqual(old.semantic, []);
  await new Promise((r) => setTimeout(r, 2000));
});

test('the time limits come from the settings (default 30 s and 5 s), and only the listed values are taken', async () => {
  const saved = process.env.MEMORY_MODULE_RECALL_TIMEOUT_MS;
  delete process.env.MEMORY_MODULE_RECALL_TIMEOUT_MS;
  try {
    assert.deepEqual((await recall()).result.limits, { total: 30000, search: 5000 });
    assert.equal((await post('/settings/recall-limit', { seconds: 40 })).error, null);
    assert.equal((await post('/settings/recall-search-limit', { seconds: 4 })).error, null);
    assert.deepEqual((await recall()).result.limits, { total: 40000, search: 4000 });
    assert.match((await post('/settings/recall-limit', { seconds: 33 })).error, /20, 25, 30, 40초 중 하나/);
    assert.match((await post('/settings/recall-search-limit', { seconds: 0 })).error, /3, 4, 5, 8초 중 하나/);
    assert.equal(X.settings().recallLimit, 40);
  } finally {
    process.env.MEMORY_MODULE_RECALL_TIMEOUT_MS = saved;
  }
});

test('the recall record counts the turns: a model pick over the old 20 seconds apart, a timeout, a late search', () => {
  const at = '2026-12-06T00:00:00.000Z';
  const runs = [
    { at, mode: 'model', used: 'model', ms: 9000, picks: [] },
    { at, mode: 'model', used: 'model', ms: 24000, picks: [], searchLate: true, searchReused: { ageMs: 1000 } },
    { at, mode: 'model', used: 'fast', ms: 30100, picks: [], error: '30초 안에 회상이 끝나지 않아 빠른 방식으로 골랐습니다', searchLate: true },
    { at, mode: 'model', used: 'fast', ms: 500, picks: [], error: '기억 모델의 답을 읽지 못했습니다' },
    { at, mode: 'model', used: 'skip', ms: 400, picks: [] },
  ];
  runs.forEach((r, i) => X.saveRecallLog(CHAT, { ...r, key: `k${i}` }));
  const { counts } = X.loadRecallLog(CHAT);
  assert.deepEqual({ ...counts, since: undefined, last: undefined }, { since: undefined, last: undefined, total: 5, model: 2, modelOverOld: 1, fastTimeout: 1, fastOther: 1, skip: 1, searchLate: 2, searchReused: 1, retried: 0, retryUsed: 0 });
  assert.equal(counts.since, at);
  assert.equal(X.loadRecallLog(CHAT).runs[3].overOldLimit, true);
  // The note written after the memory is made keeps the counts.
  X.recalls.set(CHAT, { key: 'k4' });
  X.noteRecallRender(CHAT, { at, room: 1, recalledChars: 0, shown: [], skipped: [] });
  assert.equal(X.loadRecallLog(CHAT).counts.total, 5);
  assert.ok(X.loadRecallLog(CHAT).runs[0].render);
});

// The memory model asked once more (askRecall): the fake model answers each call as given, by its turn.
const answerAfter = (ms, content = JSON.stringify(reply)) => (options) => new Promise((resolve) => {
  const t = setTimeout(() => resolve({ content, usage: { prompt_tokens: 100 } }), ms);
  options.signal.addEventListener('abort', () => { clearTimeout(t); resolve({ content: '', finishReason: 'abort', usage: {} }); }, { once: true });
});
const byTurn = (...answers) => { let n = 0; const models = []; respond = (options) => { models.push(options.model); return answers[n++](options); }; return models; };

test('no answer in time: asked once more, and the second answer, come first, is used', async () => {
  process.env.MEMORY_MODULE_RECALL_RETRY_MS = '300';
  const models = byTurn(answerAfter(10_000), answerAfter(100));
  const started = Date.now();
  const { result } = await recall();
  assert.equal(result.used, 'model');
  assert.equal(asked, 2);
  assert.ok(Date.now() - started < 2000, 'did not wait for the first');
  assert.equal(result.retry.why, 'slow');
  assert.ok(result.retry.afterMs >= 250 && result.retry.afterMs < 1000, JSON.stringify(result.retry));
  assert.equal(result.retry.used, 'retry');
  assert.equal(result.retry.connection, '기억', 'the memory connection itself by default');
  assert.deepEqual(models, ['deepseek/x', 'deepseek/x']);
  assert.ok(result.steps.model >= 250, JSON.stringify(result.steps));
  assert.ok(result.picks.some((p) => p.id === 'S1'));
});

test('asked once more, but the first answer comes first: that one is used', async () => {
  process.env.MEMORY_MODULE_RECALL_RETRY_MS = '200';
  byTurn(answerAfter(500), answerAfter(3000));
  const { result } = await recall();
  assert.equal(result.used, 'model');
  assert.equal(result.retry.used, 'first');
  assert.ok(result.steps.model < 1500, 'the other one was not waited for');
});

test('the first answer cannot be read: asked again at once, on the connection set for it', async () => {
  assert.equal((await post('/settings/recall-retry', { connection: 'c2' })).error, null);
  const models = byTurn(answerAfter(50, '{"scene":"S1"}'), answerAfter(50));
  const { result } = await recall();
  assert.equal(result.used, 'model');
  assert.equal(result.retry.why, 'failed');
  assert.equal(result.retry.connection, '예비');
  assert.match(result.retry.firstError, /읽지 못했습니다/);
  assert.deepEqual(models, ['deepseek/x', 'spare/y']);
  // The counts and the record keep it.
  X.saveRecallLog(CHAT, { ...result, key: 'retry1' });
  const { counts, runs } = X.loadRecallLog(CHAT);
  assert.equal(counts.retried, 1);
  assert.equal(counts.retryUsed, 1);
  assert.equal(runs[0].retry.used, 'retry');
});

test('neither answers: the quick way, with both tries kept', async () => {
  process.env.MEMORY_MODULE_RECALL_RETRY_MS = '200';
  byTurn(answerAfter(60_000), answerAfter(60_000));
  const { result } = await recall();
  assert.equal(result.used, 'fast');
  assert.equal(asked, 2);
  assert.match(result.error, /초 안에 회상이 끝나지 않아/);
  assert.equal(result.retry.used, null);
});

test('set to not send again: asked once only; an unknown connection is refused', async () => {
  process.env.MEMORY_MODULE_RECALL_RETRY_MS = '200';
  assert.equal((await post('/settings/recall-retry', { connection: 'off' })).error, null);
  byTurn(answerAfter(800), answerAfter(50));
  const { result } = await recall();
  assert.equal(result.used, 'model');
  assert.equal(asked, 1);
  assert.equal(result.retry, undefined);
  assert.match((await post('/settings/recall-retry', { connection: 'nope' })).error, /찾지 못했습니다/);
  assert.equal(X.settings().recallRetry, 'off');
  assert.equal((await post('/settings/recall-retry', { connection: '' })).error, null);
  assert.equal(X.settings().recallRetry, undefined);
});
