/* Automated verification for Role C1 (real hardware state block + narrate_state)
 * and Role C2 (aero:state sync with 0 API spam + aero:narrate:request fallback).
 *
 * Run:
 *   node demo/tests/test_c1_c2.mjs
 */
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');

// 1. Load surrogate + sim
const simSandbox = { window: {}, globalThis: {} };
simSandbox.globalThis = simSandbox;
vm.runInNewContext(fs.readFileSync(path.join(ROOT, 'assets', 'surrogate.js'), 'utf8'), simSandbox);
const SIM = require(path.join(ROOT, 'assets', 'sim.js'));
const SURROGATE = simSandbox.window.SURROGATE;

// 2. Mock minimal browser DOM + event bus + fetch counter + AERO_NARRATOR
const listeners = {};
let fetchCount = 0;
let lastFetchBody = null;
const narratorLog = [];
let narratorOpen = true;
let currentState = { n1: 85, h: 0, ma: 0.25, t4: 1880, model: 'surrogate', fault: false, severity: 0 };

function liveResult() {
  return SIM.runSimulation(currentState, { surrogate: SURROGATE });
}

const mockWin = {
  SURROGATE,
  AERO_SIM: SIM,
  ENGINE_UI: {
    getState: () => Object.assign({}, currentState),
    getResult: () => liveResult(),
  },
  AERO_NARRATOR: {
    open() { narratorOpen = true; },
    close() { narratorOpen = false; },
    isOpen() { return narratorOpen; },
    busy() {},
    render(html, meta) { narratorLog.push({ html, meta }); },
  },
  addEventListener(type, fn) {
    listeners[type] = listeners[type] || [];
    listeners[type].push(fn);
  },
  dispatchEvent(ev) {
    (listeners[ev.type] || []).forEach((fn) => fn(ev));
  },
};

const sandbox = {
  window: mockWin,
  globalThis: mockWin,
  document: {
    readyState: 'complete',
    getElementById: () => null,
    querySelector: () => null,
    addEventListener: () => {},
  },
  localStorage: {
    getItem: () => null,
    setItem: () => {},
  },
  performance: { now: () => Date.now() },
  AbortController,
  setTimeout,
  clearTimeout,
  fetch: async (_url, opts) => {
    fetchCount += 1;
    lastFetchBody = JSON.parse(opts.body);
    return {
      ok: true,
      text: async () => JSON.stringify({ choices: [{ message: { content: '在线测试播报完成。' } }] }),
    };
  },
  console,
};
mockWin.window = mockWin;

vm.runInNewContext(fs.readFileSync(path.join(ROOT, 'assets', 'llm.js'), 'utf8'), sandbox);
const LLM = mockWin.AERO_LLM;

// --- Test 1: C1 STATE_BLOCK contains exact panel numbers ---
const r85 = liveResult();
const block85 = LLM.buildStateBlock();
assert.ok(block85.includes('N1=85%'), 'STATE_BLOCK missing N1=85%');
assert.ok(block85.includes('推力=' + (Math.round(r85.F * 10) / 10) + ' kN'), 'STATE_BLOCK thrust mismatch');
assert.ok(block85.includes('EGT=' + (Math.round(r85.egt * 10) / 10) + ' °C'), 'STATE_BLOCK EGT mismatch');
assert.ok(block85.includes('截面温度：T3='), 'STATE_BLOCK missing stations');
console.log('[PASS] 1. C1 buildStateBlock() matches live panel numbers & stations');

// --- Test 2: C1 narrate_state tool registered & reflects state change + bird strike ---
assert.ok(LLM.tools().includes('narrate_state'), 'narrate_state not registered in TOOL_SCHEMA');
currentState = { n1: 95, h: 0, ma: 0.25, t4: 1920, model: 'surrogate', fault: false, severity: 0 };
const fact95 = LLM.narrateState();
assert.equal(fact95.ok, true);
assert.equal(fact95.condition.n1, 95);
assert.equal(fact95.performance.F_kN, Math.round(liveResult().F * 10) / 10);

currentState = { n1: 85, h: 1200, ma: 0.32, t4: 1900, model: 'surrogate', fault: 'bird_strike', severity: 1.0 };
const factBird = LLM.narrateState();
assert.equal(factBird.risk, 'danger');
assert.ok(factBird.hints.some((h) => h.includes('鸟击')));
console.log('[PASS] 2. C1 narrate_state returns structured risk/headroom/hints across state changes');

// --- Test 3: C2 200 slider drags -> 0 LLM API calls + narrator updates offline ---
fetchCount = 0;
narratorLog.length = 0;
for (let i = 0; i < 200; i++) {
  currentState = { n1: 20 + (i % 81), h: 0, ma: 0.25, t4: 1880, model: 'surrogate', fault: false, severity: 0 };
  mockWin.dispatchEvent({
    type: 'aero:state',
    detail: { at: i, state: Object.assign({}, currentState), result: liveResult(), alerts: [] },
  });
}

await new Promise((r) => setTimeout(r, 120));
assert.equal(fetchCount, 0, 'Dragging 200 times must make 0 LLM API requests');
assert.ok(narratorLog.length >= 1 && narratorLog.length <= 3, `Expected debounced narrator refresh, got ${narratorLog.length}`);
assert.equal(narratorLog[narratorLog.length - 1].meta.src, 'offline');
console.log(`[PASS] 3. C2 200 aero:state events -> fetchCount=0, debounced offline narrator updates=${narratorLog.length}`);

// --- Test 4: C2 aero:narrate:request in offline mode renders immediately without API ---
const beforeLen = narratorLog.length;
mockWin.dispatchEvent({ type: 'aero:narrate:request' });
assert.equal(fetchCount, 0, 'Offline narrate request must not call fetch');
assert.equal(narratorLog.length, beforeLen + 1);
assert.ok(narratorLog[narratorLog.length - 1].html.includes('kN'));
console.log('[PASS] 4. C2 aero:narrate:request offline path renders immediately with real sim numbers');

console.log('\nALL 4 ROLE-C1/C2 LLM STATE & SYNC CHECKS PASSED.');
