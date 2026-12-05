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
let reply = { recall: [{ scene: 'S1', sure: 'high' }, { scene: 'S2', sure: 'mid' }, { scene: 'S38', sure: 'mid' }] };
const provider = {
  async chatComplete(messages, options) { asked++; if (respond) return respond(options); return { content: JSON.stringify(reply), usage: {} }; },
  // The question points along the first axis; scene n's vector leans to it less as n grows, so S1 is closest.
  async embed(texts) { return texts.map(() => [1, 0]); },
};
X.setEngine({
  chats: { async getById(id) { return { id, name: '방', metadata: '{}' }; }, async listMessages() { return ROWS; } },
  characters: { async getById() { return null; } },
  connections: { async list() { return [{ id: 'c1', name: '기억' }]; }, async getWithKey() { return { id: 'c1', name: '기억', model: 'deepseek/x', provider: 'nanogpt', apiKey: 'k' }; } },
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
