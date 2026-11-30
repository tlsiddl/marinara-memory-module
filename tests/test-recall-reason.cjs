// node --test tests/test-recall-reason.cjs
// 고른 이유 받기(빼기) · 확신 표시 · 가까운 지난 일이 없을 때 건너뛰기 · 뜻 찾기와 함께 고르기. (Invented names.)
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const R = require('../memory-module/lib/recall.cjs');
const Rp = require('../memory-module/lib/reasons.cjs');

const list = ['S1', 'S2', 'S3'].map((id) => ({ id }));

test('without reasons: the format asks for none, and everything else is the same', () => {
  const on = R.recallPrompt('mix');
  const off = R.recallPrompt('mix', { why: false });
  assert.match(on, /"why":"짧은 이유"/);
  assert.doesNotMatch(off, /짧은 이유/);
  assert.equal(off.replace(/,"sure":"high"\}/, ''), on.replace(/,"why":"짧은 이유"/, '').replace(/,"sure":"high"\}/, ''));
  assert.equal(R.recallPrompt('default', { why: true }), R.RECALL_PROMPT);
  assert.match(R.recallPrompt('default', { why: false }), /\{"recall":\[\{"scene":"S12"\}\]\}/);
});

test('how sure the model was stays with the pick, and shows in its reason', () => {
  const picks = R.applyRecall({ recall: [{ scene: 'S1', sure: 'high' }, { scene: 'S2', sure: 'mid' }, { scene: 'S3' }] }, list, [], '', { pick: 'mix' });
  assert.deepEqual(picks.map((p) => p.sure || null), ['high', 'mid', null]);
  assert.equal(Rp.label({ kind: 'model', sure: 'high' }), '기억 모델이 고름 · 확신함');
  assert.equal(Rp.label({ kind: 'model', sure: 'mid' }), '기억 모델이 고름 · 그럴듯함');
  assert.equal(Rp.label({ kind: 'model' }), '기억 모델이 고름');
});

test('an unrelated turn: only for the model it was measured on, and only under the cut', () => {
  assert.equal(R.unrelatedTurn(0.44, 'Qwen/Qwen3-Embedding-8B'), true);
  assert.equal(R.unrelatedTurn(0.48, 'Qwen/Qwen3-Embedding-8B'), false);
  assert.equal(R.unrelatedTurn(0.44, 'text-embedding-3-small'), false);
  assert.equal(R.unrelatedTurn(undefined, 'Qwen/Qwen3-Embedding-8B'), false);
});

test('likely picks stay only when the meaning search agrees; sure ones always; nothing to go by changes nothing', () => {
  const picks = [{ id: 'S1', sure: 'high' }, { id: 'S2', sure: 'mid' }, { id: 'S3', sure: 'mid' }];
  const ranking = [{ id: 'S3' }, { id: 'S9' }];
  assert.deepEqual(R.agreeingPicks(picks, ranking, 2).map((p) => p.id), ['S1', 'S3']);
  assert.deepEqual(R.agreeingPicks(picks, null).map((p) => p.id), ['S1', 'S2', 'S3']);
  assert.deepEqual(R.agreeingPicks(picks, []).map((p) => p.id), ['S1', 'S2', 'S3']);
});
