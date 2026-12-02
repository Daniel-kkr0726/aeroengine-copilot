// 用本机 GPT 桥（OpenAI 兼容）跑一次「两工具链」，验证 llm.js 的同款协议能走通
import fs from 'node:fs';
import vm from 'node:vm';
import path from 'node:path';
import { createRequire } from 'node:module';

const ASSETS = path.resolve('demo/assets');
const sandbox = {};
sandbox.window = sandbox;
sandbox.globalThis = sandbox;
sandbox.console = console;
sandbox.Date = Date;
sandbox.Math = Math;
sandbox.JSON = JSON;
sandbox.Number = Number;
sandbox.Object = Object;
sandbox.Array = Array;
sandbox.isFinite = isFinite;

const require = createRequire(import.meta.url);
const SIM = require(path.join(ASSETS, 'sim.js'));
sandbox.AERO_SIM = SIM;

for (const f of ['surrogate.js', 'kb.js', 'teaching_script.js', 'tools.js', 'router.js']) {
  vm.runInNewContext(fs.readFileSync(path.join(ASSETS, f), 'utf8'), sandbox, { filename: f });
}

const state = { n1: 85, h: 0, ma: 0.25, t4: 1880, deltaISA: 0, bprScale: 1, etaFan: 1, etaComp: 1, etaTurb: 1, model: 'surrogate', fault: false, severity: 0 };
sandbox.AERO_TOOLS.register({
  highlight() {}, clearHighlight() {},
  setState(p) { Object.assign(state, p); },
  applyPreset(n) { if (n === 'reset') state.fault = false; },
  solve() { return SIM.runSimulation({ ...state, fault: state.fault ? 'bird_strike' : false, severity: state.fault ? state.severity : 0 }); },
  getState() { return { ...state }; },
  adjustEngine(d) { const r = SIM.adjustAndSimulate(state, d, { model: state.model }); if (r.ok) { const a = r.after.inputs; Object.assign(state, a); } return r; },
  analyzeSensitivity(p, s) { return SIM.analyzeSensitivity(state, p, s, { model: state.model }); }
});

const T = sandbox.AERO_TOOLS;
const tools = T.list().map((name) => {
  const spec = T.SPECS[name];
  const props = {}; const req = [];
  for (const [k, v] of Object.entries(spec.args || {})) {
    props[k] = { type: v.type === 'number' ? 'number' : v.type === 'boolean' ? 'boolean' : 'string' };
    if (v.values) props[k].enum = v.values;
    if (v.required) req.push(k);
  }
  return { type: 'function', function: { name, description: spec.description, parameters: { type: 'object', properties: props, required: req } } };
});

const messages = [
  { role: 'system', content: '你是航发智擎演示助手。需要改变发动机或查询安全余量时调用工具；不要自己编数值。' },
  { role: 'user', content: '把推力拉大一点，然后告诉我现在离超温还差多少。' }
];

async function post(body) {
  const res = await fetch((process.env.BRIDGE_URL || 'http://127.0.0.1:15721/v1') + '/chat/completions', {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body)
  });
  const text = await res.text();
  if (!res.ok) throw new Error('HTTP ' + res.status + ' ' + text.slice(0, 300));
  return JSON.parse(text);
}

const used = [];
for (let round = 1; round <= 4; round += 1) {
  const data = await post({ model: process.env.BRIDGE_MODEL || 'gpt-5.5', messages, tools, tool_choice: 'auto' });
  const msg = data.choices[0].message;
  messages.push(msg);
  const calls = msg.tool_calls || [];
  console.log(`round${round}: finish=${data.choices[0].finish_reason} calls=[${calls.map((c) => c.function.name).join(', ')}]`);
  if (!calls.length) {
    console.log('final answer:', (msg.content || '').replace(/\s+/g, ' ').slice(0, 300));
    break;
  }
  for (const call of calls) {
    const args = JSON.parse(call.function.arguments || '{}');
    const r = T.call(call.function.name, args);
    used.push(call.function.name);
    const brief = r.ok
      ? (r.result && r.result.diff ? JSON.stringify(r.result.diff) : (r.result && r.result.safetyMargins ? JSON.stringify(r.result.safetyMargins) : 'ok'))
      : ('FAIL ' + r.reason);
    console.log(`  -> ${call.function.name}(${JSON.stringify(args)}) = ${brief}`);
    messages.push({ role: 'tool', tool_call_id: call.id, content: JSON.stringify(r).slice(0, 1800) });
  }
}
console.log('tool chain:', used.join(' -> '));
