'use strict';
// chatWindow asks an optional host hook first (globalThis.__memoryChatWindow), so a host that trims what is sent in steps
// can tell memory where the cut is. No hook, or no answer, keeps the chat limit exactly as before. Invented chat only.
const { test, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mm-host-window-'));
process.env.DATA_DIR = dir;
const service = require('../memory-module/lib/service.cjs');
const X = service._test;
after(() => { delete globalThis.__memoryChatWindow; fs.rmSync(dir, { recursive: true, force: true }); });
X.setEngine({ chats: { async getById(id) { return { id, name: '시험 방', metadata: JSON.stringify(id === 'limited' ? { contextMessageLimit: 12 } : {}) }; } } });

test('without a host hook the chat limit (or the default) is used, as before', async () => {
  delete globalThis.__memoryChatWindow;
  assert.equal(await X.chatWindow('limited'), 12);
  assert.equal(await X.chatWindow('limited', 'boundary', { userMessage: 'hi' }), 12);
  assert.equal(await X.chatWindow('open'), 30);
});

test('the host answers per purpose; fold is the default purpose', async () => {
  const asked = [];
  globalThis.__memoryChatWindow = (chatId, { purpose, body }) => { asked.push([chatId, purpose, !!body]); return chatId === 'limited' ? (purpose === 'fold' ? 20 : 26) : null; };
  assert.equal(await X.chatWindow('limited'), 20, 'fold: fewest that may stay in view');
  assert.equal(await X.chatWindow('limited', 'boundary', { userMessage: 'hi' }), 26, 'boundary: what this reply sends');
  assert.equal(await X.chatWindow('open', 'boundary', {}), 30, 'no answer for this chat keeps the default');
  assert.deepEqual(asked, [['limited', 'fold', false], ['limited', 'boundary', true], ['open', 'boundary', true]]);
});

test('a bad or failing host answer falls back to the chat limit', async () => {
  for (const answer of [0, -3, 2.5, '20', NaN]) {
    globalThis.__memoryChatWindow = () => answer;
    assert.equal(await X.chatWindow('limited'), 12, String(answer));
  }
  globalThis.__memoryChatWindow = () => { throw new Error('host broke'); };
  assert.equal(await X.chatWindow('limited'), 12);
});

test('the module tells a host it asks the hook', () => {
  assert.equal(globalThis.__memoryModuleWindowHook, true);
});
