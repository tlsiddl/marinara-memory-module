'use strict';
// Marinara Memory Module — runtime loader.
// Patches supported Marinara files in memory only (no engine files are written):
//   - macro-engine.js: {{기억}} / {{memory}}
//   - app.js: reply hooks and memory API
//   - generation cleanup and native speaker-tag instructions (live and previews)
// Each patch fails closed on its own: if the expected line is not found exactly once, that part stays off
// and Marinara runs unchanged.

const fs = require('node:fs');
const path = require('node:path');
const { registerHooks } = require('node:module');
const { fileURLToPath } = require('node:url');

const TAG = '[memory-module]';
/** The Marinara versions these patches were made and tested against. */
const TESTED_MARINARA = ['2.5.1', '2.5.2', '2.5.3', '2.5.4'];
const VERSION = '0.39.14';
const NOTES_DIR = process.env.MEMORY_MODULE_NOTES_DIR || path.join(__dirname, 'notes');
const DEFAULT_NOTE = '_default.txt';
/** Last safety net only: the service already keeps the memory within its own limit (40,000 by default). */
const MAX_NOTE_CHARS = 60000;

const PATCHES = [
  {
    name: 'macro',
    target: /[\\/]packages[\\/]shared[\\/]dist[\\/]utils[\\/]macro-engine\.js$/,
    anchor: '    result = result.replace(/\\{\\{chatId\\}\\}/gi, ctx.chatId ?? "");',
    insert:
      '\n    result = result.replace(/\\{\\{(?:기억|memory)\\}\\}/gi, () => { try { return globalThis.__marinaraMemory?.render?.(ctx) ?? ""; } catch { return ""; } });',
    ok: '{{기억}} macro ready',
  },
  {
    name: 'app',
    target: /[\\/]packages[\\/]server[\\/]dist[\\/]app\.js$/,
    anchor: '    app.decorate("db", db);',
    insert: '\n    try { globalThis.__marinaraMemory?.attach?.(app); } catch (error) { process.stderr.write("[memory-module] attach failed: " + (error?.message || error) + "\\n"); }',
    ok: 'reply hook and admin API ready',
  },
  {
    name: 'speakers',
    target: /[\\/]packages[\\/]server[\\/]dist[\\/]routes[\\/]generate[\\/]reply-text-cleanup\.js$/,
    // 2.5.1 returns { text, changed, oocMessages }; 2.5.2 adds trimmedEnding. The repair goes in right before
    // that return either way and leaves the returned object as Marinara wrote it.
    anchorRegex: /^[ \t]*return \{ text: fullResponse, changed, (?:trimmedEnding, )?oocMessages \};/gm,
    before: true,
    insert:
      '    try { const fixed = globalThis.__marinaraMemory?.fixSpeakers?.(fullResponse, o); if (typeof fixed === "string" && fixed !== fullResponse) { fullResponse = fixed; changed = true; } } catch {}\n',
    ok: 'speaker tags are put back on untagged lines',
  },
  {
    // Older engines keep reply cleanup inside the generation route. Newer ones
    // call the separately patched cleanGeneratedReply; do not repair twice.
    name: 'speakers',
    target: /[\\/]packages[\\/]server[\\/]dist[\\/]routes[\\/]generate\.routes\.js$/,
    // 2.5.4 keeps generate.routes.js only as a thin shell that imports run-generation.js (which calls cleanGeneratedReply).
    skipIf: /\bcleanGeneratedReply\s*\(|services\/generation\/run-generation\.js/,
    anchor: 'if (contentReplaced) {',
    before: true,
    insert: 'try { const fixed = globalThis.__marinaraMemory?.fixSpeakers?.(fullResponse, { chatId: input.chatId, chatMode, isGroupChat, usesIndividualGroupGeneration, impersonate: input.impersonate, charInfo, targetCharId: typeof targetCharId === "undefined" ? undefined : targetCharId }); if (typeof fixed === "string" && fixed !== fullResponse) { fullResponse = fixed; contentReplaced = true; } } catch {}\n',
    ok: 'speaker tags are put back before reply streaming and saving (legacy route)',
  },
  {
    name: 'speakerNamesPrompt',
    skipIf: /services\/generation\/run-generation\.js/, // 2.5.4: moved (row below)
    target: /[\\/]packages[\\/]server[\\/]dist[\\/]routes[\\/]generate\.routes\.js$/,
    // Must not depend on comments (Android's esbuild build drops them): the block that opens with the
    // group-chat instruction list. Comments and blank lines in between are tolerated, not required.
    anchorRegex: /^[ \t]*if \(isGroupChat\) \{(?=(?:\s|\/\/[^\n]*|\/\*[\s\S]*?\*\/)*const groupInstructions\b)/gm,
    before: true,
    insert: 'try { if (chatMode === "roleplay" && !input.impersonate) { const memoryNameInstruction = globalThis.__marinaraMemory?.nameInstructions?.(input.chatId, charInfo.map((c) => c.name)); if (memoryNameInstruction) injectIntoOutputFormatOrLastUser(finalMessages, memoryNameInstruction, { indent: true }); } } catch {}\n',
    ok: 'roleplay has visible dialogue name instructions',
  },
  {
    name: 'speakerPrompt',
    skipIf: /services\/generation\/run-generation\.js/, // 2.5.4: moved (row below)
    target: /[\\/]packages[\\/]server[\\/]dist[\\/]routes[\\/]generate\.routes\.js$/,
    anchor: 'const charNames = charInfo.map((c) => c.name);',
    insert: '\ntry { const memorySpeakerInstruction = globalThis.__marinaraMemory?.speakerInstructions?.(input.chatId, charNames); if (memorySpeakerInstruction && chatMode === "roleplay" && !input.impersonate) groupInstructions.push(memorySpeakerInstruction); } catch {}',
    ok: 'native speaker-tag instructions include exact names and quote-only dialogue',
  },
  {
    // The prompt preview shows what a reply gets from nameInstructions (진행 규칙, name labels), where a reply gets it:
    // ahead of the group speaker-tag instructions.
    name: 'namesPreview',
    skipIf: /services\/prompt\/peek-prompt\.js/, // 2.5.4: moved (row below)
    target: /[\\/]packages[\\/]server[\\/]dist[\\/]routes[\\/]chats\.routes\.js$/,
    anchorRegex: /^[ \t]*if \(isGroupChat && groupChatMode === "merged" && groupSpeakerColors && chatMode !== "conversation"\) \{/gm,
    before: true,
    insert: 'try { if (chatMode === "roleplay") { const memoryNames = []; for (const memoryCid of assistantCharacterIds) { try { const memoryRow = await charStore.getById(memoryCid); if (memoryRow) memoryNames.push(JSON.parse(memoryRow.data).name ?? ""); } catch {} } const memoryNameInstruction = globalThis.__marinaraMemory?.nameInstructions?.(req.params.id, memoryNames.filter(Boolean)); if (memoryNameInstruction) injectIntoOutputFormatOrLastUser(assembled.messages, memoryNameInstruction, { indent: true }); } } catch {}\n',
    ok: 'prompt preview shows the room rules and dialogue name instructions',
  },
  {
    name: 'speakerPreview',
    skipIf: /services\/prompt\/peek-prompt\.js/, // 2.5.4: moved (row below)
    target: /[\\/]packages[\\/]server[\\/]dist[\\/]routes[\\/]chats\.routes\.js$/,
    anchor: 'injectIntoOutputFormatOrLastUser(assembled.messages, instructionBlock, { indent: true });',
    insert: '\ntry { const memorySpeakerInstruction = globalThis.__marinaraMemory?.speakerInstructions?.(req.params.id, charNames); if (memorySpeakerInstruction && chatMode === "roleplay") injectIntoOutputFormatOrLastUser(assembled.messages, memorySpeakerInstruction, { indent: true }); } catch {}',
    ok: 'prompt preview uses the same native speaker-tag instructions',
  },
  {
    name: 'namesDryRun',
    skipIf: /dry-run\/prepare-dry-run\.js/, // 2.5.4: moved (row below)
    target: /[\\/]packages[\\/]server[\\/]dist[\\/]routes[\\/]generate[\\/]dry-run-route\.js$/,
    anchor: 'if (wrapLastMessage && !usePromptParts) {',
    before: true,
    insert: 'try { if (chatMode === "roleplay" && !impersonate) { const memoryNameMap = await resolveCharacterNameMap(promptCharacterIds, (id) => chars.getById(id)); const memoryNameInstruction = globalThis.__marinaraMemory?.nameInstructions?.(chatId, promptCharacterIds.map((id) => memoryNameMap.get(id)).filter(Boolean)); if (memoryNameInstruction) { const memoryNameUtils = await import("./generate-route-utils.js"); memoryNameUtils.injectIntoOutputFormatOrLastUser(finalMessages, memoryNameInstruction, { indent: true }); } } } catch {}\n',
    ok: 'dry-run preview shows the room rules and dialogue name instructions',
  },
  {
    name: 'speakerDryRun',
    skipIf: /dry-run\/prepare-dry-run\.js/, // 2.5.4: moved (row below)
    target: /[\\/]packages[\\/]server[\\/]dist[\\/]routes[\\/]generate[\\/]dry-run-route\.js$/,
    anchor: 'if (wrapLastMessage && !usePromptParts) {',
    before: true,
    insert: 'try { if (chatMode === "roleplay" && allCharacterIds.length > 1 && dryRunGroupChatMode === "merged" && chatMeta.groupSpeakerColors === true && !impersonate) { const memorySpeakerNames = await resolveCharacterNameMap(promptCharacterIds, (id) => chars.getById(id)); const memorySpeakerInstruction = globalThis.__marinaraMemory?.speakerInstructions?.(chatId, promptCharacterIds.map((id) => memorySpeakerNames.get(id)).filter(Boolean)); if (memorySpeakerInstruction) { const memorySpeakerUtils = await import("./generate-route-utils.js"); memorySpeakerUtils.injectIntoOutputFormatOrLastUser(finalMessages, memorySpeakerInstruction, { indent: true }); } } } catch {}\n',
    ok: 'dry-run preview carries the native speaker-tag protocol',
  },
];

// Marinara 2.5.4 moved the generation body, the prompt preview and the dry run out of the route files into
// service files (the route files stay as thin shells, skipped above). Same anchors and inserts, except:
//   - speakerPrompt: the group speaker line no longer declares charNames, so it anchors on that push instead;
//   - previews: peekChatPrompt has no request, the chat id is its chatId argument;
//   - dry run: generate-route-utils.js is three folders up from services/generation/dry-run/.
// On 2.5.1-2.5.3 these files do not exist, so these rows never load there.
const SERVICE_254 = {
  run: /[\\/]packages[\\/]server[\\/]dist[\\/]services[\\/]generation[\\/]run-generation\.js$/,
  peek: /[\\/]packages[\\/]server[\\/]dist[\\/]services[\\/]prompt[\\/]peek-prompt\.js$/,
  dry: /[\\/]packages[\\/]server[\\/]dist[\\/]services[\\/]generation[\\/]dry-run[\\/]prepare-dry-run\.js$/,
};
{
  const legacy = (name) => PATCHES.find((p) => p.name === name && p.skipIf);
  const moved = (name, target, change = {}) => {
    const { skipIf, ...rest } = legacy(name);
    return { ...rest, target, ...change, ok: `${rest.ok} (2.5.4)` };
  };
  const previewId = (insert) => insert.replaceAll('req.params.id', 'chatId');
  const dryImport = (insert) => insert.replaceAll('import("./generate-route-utils.js")', 'import("../../../routes/generate/generate-route-utils.js")');
  PATCHES.push(
    moved('speakerNamesPrompt', SERVICE_254.run),
    moved('speakerPrompt', SERVICE_254.run, {
      anchor: 'groupInstructions.push(groupSpeakerInstruction(charInfo.map((c) => c.name)));',
      before: true,
      insert: legacy('speakerPrompt').insert.trim().replaceAll('(input.chatId, charNames)', '(input.chatId, charInfo.map((c) => c.name))') + '\n',
    }),
    moved('namesPreview', SERVICE_254.peek, { insert: previewId(legacy('namesPreview').insert) }),
    moved('speakerPreview', SERVICE_254.peek, { insert: previewId(legacy('speakerPreview').insert) }),
    moved('namesDryRun', SERVICE_254.dry, { insert: dryImport(legacy('namesDryRun').insert) }),
    moved('speakerDryRun', SERVICE_254.dry, { insert: dryImport(legacy('speakerDryRun').insert) }),
  );
}

function log(message) {
  process.stderr.write(`${TAG} ${message}\n`);
}

function count(haystack, needle) {
  return haystack.split(needle).length - 1;
}

/** Returns the patched source, or null when this file is not the expected version. */
function patchSource(source, patch = PATCHES[0]) {
  if (patch.skipIf?.test(source)) return source;
  if (source.includes(patch.insert)) return source;
  if (patch.anchorRegex) {
    // Keep the fail-closed check, but allow indentation and line endings to vary.
    const matches = [...source.matchAll(new RegExp(patch.anchorRegex.source, patch.anchorRegex.flags))];
    if (matches.length !== 1) return null;
    const match = matches[0];
    return source.slice(0, match.index) + patch.insert + source.slice(match.index);
  }
  // Leading indentation differs between TypeScript and Android's esbuild output.
  // Match the complete statement regardless of indentation, while retaining the
  // exact-once safety check and all other characters of the anchor.
  const anchor = patch.anchor.trimStart();
  if (count(source, anchor) !== 1) return null;
  return source.replace(anchor, patch.before ? patch.insert + anchor : anchor + patch.insert);
}

/** Memory text must never become new macros or prompt markup. */
function sanitize(text) {
  let out = String(text).replace(/\{\{/g, '{​{').replace(/\}\}/g, '}​}');
  if (out.length > MAX_NOTE_CHARS) {
    // Never in the middle of a line.
    const cut = out.lastIndexOf('\n', MAX_NOTE_CHARS);
    out = out.slice(0, cut > 0 ? cut : MAX_NOTE_CHARS);
  }
  return out.trim();
}

function readNote(fileName) {
  try {
    return fs.readFileSync(path.join(NOTES_DIR, fileName), 'utf8');
  } catch {
    return null;
  }
}

let service = null;
function loadService() {
  if (service === null) {
    try {
      service = require('./lib/service.cjs');
    } catch (error) {
      log('service unavailable: ' + (error?.message || error));
      service = false;
    }
  }
  return service || null;
}

const reported = new Set();

/**
 * What {{기억}} becomes: the chat's open threads, plus a hand-written note for this chat (<chatId>.txt).
 * The shared _default.txt is used only for a chat that has neither.
 */
function render(ctx) {
  const chatId = typeof ctx?.chatId === 'string' ? ctx.chatId : '';
  const safeId = /^[A-Za-z0-9_-]{1,128}$/.test(chatId) ? chatId : '';
  const ledgerText = safeId ? loadService()?.renderLedger(safeId) || '' : '';
  const own = safeId ? readNote(`${safeId}.txt`) : null;
  const note = own ?? (ledgerText ? null : readNote(DEFAULT_NOTE));
  const text = sanitize([ledgerText, note ? note.trim() : ''].filter(Boolean).join('\n\n'));
  const key = `${safeId}|${ledgerText ? 'ledger' : ''}|${own != null ? 'own' : note != null ? 'default' : ''}`;
  if (!reported.has(key)) {
    reported.add(key);
    log(`{{기억}} for chat ${safeId || '(none)'}: ${ledgerText ? 'ledger' : 'no ledger'}${own != null ? ' + own note' : note != null ? ' + default note' : ''} (${text.length} chars)`);
  }
  return text;
}

/** Called from Marinara's reply cleanup with the finished reply; returns it with speaker tags put back. */
function fixSpeakers(text, o) {
  return loadService()?.fixSpeakers?.(text, o) ?? text;
}

function speakerInstructions(chatId, names) {
  return loadService()?.speakerInstructions?.(chatId, names) || '';
}
function nameInstructions(chatId, names) {
  return loadService()?.nameInstructions?.(chatId, names) || '';
}

function attach(app) {
  const s = loadService();
  if (s) s.attach(app);
}

function install() {
  if (typeof registerHooks !== 'function') {
    log('this Node.js has no module.registerHooks (need 22.15+); memory module disabled, Marinara unchanged');
    return;
  }
  // What happened to each patch: 'ok', 'failed' (this Marinara version differs), or missing (file not loaded yet).
  const patches = {};
  globalThis.__marinaraMemory = { version: VERSION, testedMarinara: TESTED_MARINARA, patches, render, attach, fixSpeakers, speakerInstructions, nameInstructions };
  registerHooks({
    load(url, context, nextLoad) {
      if (!url.startsWith('file:')) return nextLoad(url, context);
      let filename;
      try {
        filename = fileURLToPath(url);
      } catch {
        return nextLoad(url, context);
      }
      const matching = PATCHES.filter((p) => p.target.test(filename));
      if (!matching.length) return nextLoad(url, context);
      const result = nextLoad(url, context);
      const source =
        result.source == null
          ? fs.readFileSync(filename, 'utf8')
          : Buffer.isBuffer(result.source) || result.source instanceof Uint8Array
            ? Buffer.from(result.source).toString('utf8')
            : String(result.source);
      let output = source;
      for (const patch of matching) {
        if (patch.skipIf?.test(source)) continue;
        const patched = patchSource(output, patch);
        if (patched == null) {
          patches[patch.name] = 'failed';
          log(`fail closed (${patch.name}): this Marinara version does not match; that part is off, Marinara unchanged`);
          continue;
        }
        patches[patch.name] = 'ok';
        output = patched;
        log(`v${VERSION} applied: ${patch.ok}`);
      }
      return output === source ? result : { ...result, source: output, shortCircuit: true };
    },
  });
  log(`v${VERSION} hook registered (no Marinara files changed)`);
}

/**
 * Only the Marinara server itself: with NODE_OPTIONS set for a whole launcher, the same line also reaches the
 * launcher, pnpm and build steps — those stay untouched and silent.
 */
function isServerProcess() {
  if (process.env.MEMORY_MODULE_ANY_PROCESS === '1') return true; // tests that load Marinara files directly
  const entry = process.argv[1] ? path.resolve(process.argv[1]) : '';
  return /[\\/]packages[\\/]server[\\/]dist[\\/]index\.js$/i.test(entry);
}

if (process.env.MEMORY_MODULE_OFF === '1') log('MEMORY_MODULE_OFF=1; not installed');
else if (process.env.MEMORY_MODULE_HOOK_TEST !== '1' && !globalThis.__marinaraMemory && isServerProcess()) {
  try {
    install();
  } catch (error) {
    log('not installed: ' + (error?.message || error));
  }
}

module.exports = { patchSource, sanitize, render, PATCHES, VERSION, TESTED_MARINARA };













