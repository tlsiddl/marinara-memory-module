// node --test tests/test-recall-detail.cjs
// 회상 자세함 (full · split · lean), 시간 초과 때 뜻이 가까운 장면, 목차 길이. (Invented names.)
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const S = require('../memory-module/lib/scenes.cjs');
const R = require('../memory-module/lib/recall.cjs');

const scene = (id, start, title) => ({
  id, start, end: start + 1, messages: [], time: null, place: null, title, summary: `${title} 요약 첫 문장. 둘째 문장.`, recollections: [], edited: false,
  events: [
    { text: `${title} 작은 일`, importance: 'minor', quotes: [] },
    { text: `${title} 중요한 일`, importance: 'major', quotes: [{ number: start, sentence: 1, text: '<speaker="하루">하루 | "긴 대사."</speaker>', to: '서아' }] },
    { text: `${title} 결정적인 일`, importance: 'critical', quotes: [] },
  ],
});
const store = { ...S.emptyStore(), scenes: Array.from({ length: 8 }, (_, i) => scene(`S${i + 1}`, i * 2 + 1, `제목${i + 1}`)) };

test('full: every recalled scene keeps its events and lines', () => {
  const text = R.renderRecalled(store, [{ id: 'S1' }, { id: 'S2' }, { id: 'S3' }]);
  assert.equal((text.match(/긴 대사/g) || []).length, 3);
});

test('split: the first two in full, the rest as a summary with the two main events and no lines', () => {
  const text = R.renderRecalled(store, [{ id: 'S1' }, { id: 'S2' }, { id: 'S3' }], { detailed: 2 });
  assert.equal((text.match(/긴 대사/g) || []).length, 2);
  const third = text.slice(text.indexOf('제목3:'));
  assert.match(third, /제목3: 제목3 요약 첫 문장\. 둘째 문장\./);
  assert.match(third, /- 제목3 결정적인 일\n- 제목3 중요한 일/);
  assert.doesNotMatch(third, /작은 일/);
});

test('a scene marked 중요 stays in full after the first two', () => {
  const text = R.renderRecalled(store, [{ id: 'S1' }, { id: 'S2' }, { id: 'S3', pinned: true }], { detailed: 2 });
  assert.equal((text.match(/긴 대사/g) || []).length, 3);
});

test('brief overview: only scenes before the newest five lose the rest of their summary', () => {
  const full = S.renderScenes(store, null, { expand: 0 });
  const brief = S.renderScenes(store, null, { expand: 0, brief: 5 });
  assert.equal((full.match(/둘째 문장/g) || []).length, 8);
  assert.equal((brief.match(/둘째 문장/g) || []).length, 5);
  assert.match(brief, /제목1 요약 첫 문장\./);
});

test('the model ran out of time: the three scenes closest in meaning stand in; none without an embedding', () => {
  const semantic = ['S4', 'S2', 'S7', 'S1'].map((id) => ({ id, score: 0.5 }));
  assert.deepEqual(R.fallbackPicks(semantic).map((p) => p.id), ['S4', 'S2', 'S7']);
  assert.match(R.fallbackPicks(semantic)[0].why, /^뜻이 가까움/);
  assert.deepEqual(R.fallbackPicks(undefined), []);
});

test('a shorter table of contents stays under its limit and still names every scene', () => {
  const long = { ...store, scenes: store.scenes.map((s) => ({ ...s, summary: '요약 '.repeat(200) })) };
  const toc = R.buildToc(long.scenes, [], 2500);
  assert.ok(toc.length < R.buildToc(long.scenes, []).length);
  assert.match(toc, /S1 \|/);
  assert.match(toc, /S8 \|/);
  // A scene pointed at this turn whose line was shortened gets it whole after the table.
  const prompt = R.buildRecallPrompt(long.scenes, null, [], '그 일', [], [{ id: 'S1', score: 0.8 }], { tocChars: 2500 })[1].content;
  assert.match(prompt, /## 뜻이 가까운 장면[^\n]*\n- S1 \|[^\n]*: 요약 요약/);
});
