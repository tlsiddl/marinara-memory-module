// node --test tests/test-recall-pick.cjs
// 고르기: 확신 없는 장면을 빼는 방법들 (strict · sure · high · basis). (Invented names.)
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const R = require('../memory-module/lib/recall.cjs');

const list = ['S1', 'S2', 'S3', 'S4'].map((id) => ({ id }));
const reply = {
  recall: [
    { scene: 'S1', sure: 'high', words: '그 열쇠' },
    { scene: 'S2', sure: 'mid', words: '없는 말' },
    { scene: 'S3', sure: 'low', words: '' },
    { scene: 'S4' },
  ],
};
const ids = (pick) => R.applyRecall(reply, list, [], '', { pick, latest: '“그 열쇠, 어디 뒀어?”' }).map((p) => p.id);

test('default keeps every pick, as before', () => {
  assert.deepEqual(ids('default'), ['S1', 'S2', 'S3', 'S4']);
  assert.deepEqual(ids('strict'), ['S1', 'S2', 'S3', 'S4']);
});

test('sure drops the low ones; high keeps only the sure ones; no answer counts as mid', () => {
  assert.deepEqual(ids('sure'), ['S1', 'S2', 'S4']);
  assert.deepEqual(ids('high'), ['S1']);
});

test('mix keeps every sure pick and at most two likely ones', () => {
  const many = { recall: ['a', 'b', 'c', 'd'].map((_, i) => ({ scene: `S${i + 1}`, sure: i === 3 ? 'high' : 'mid' })) };
  assert.deepEqual(R.applyRecall(many, list, [], '', { pick: 'mix' }).map((p) => p.id), ['S1', 'S2', 'S4']);
  assert.deepEqual(ids('mix'), ['S1', 'S2', 'S4']);
});

test('basis keeps only picks whose quote is in the new message', () => {
  assert.deepEqual(ids('basis'), ['S1']);
  assert.equal(R.sureEnough({ words: '그열쇠' }, 'basis', '그 열쇠, 어디'), true, 'spaces and marks do not matter');
  assert.equal(R.sureEnough({ words: '!' }, 'basis', '!'), false);
});

test('the prompt: unchanged by default, with its note and format otherwise, and never without a format', () => {
  assert.equal(R.recallPrompt(), R.RECALL_PROMPT);
  assert.match(R.recallPrompt('strict'), /확신이 없으면 고르지 마[\s\S]*출력 형식: \{"recall":\[\{"scene":"S12","why"/);
  assert.match(R.recallPrompt('sure'), /"sure":"high"/);
  assert.equal(R.recallPrompt('high'), R.recallPrompt('sure'));
  assert.match(R.recallPrompt('basis'), /"words"/);
  for (const m of R.PICK_MODES) assert.equal((R.recallPrompt(m).match(/출력 형식:/g) || []).length, 1, m);
});
