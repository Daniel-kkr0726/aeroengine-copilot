/* D 模块离线评测（eval.mjs）
 * 用 Node 直接加载 demo 的仿真/知识库/工具/路由，跑 10 题测试集。
 * 用法：node demo/tests/eval.mjs
 * 输出：每题 判定（对 / 部分对 / 该拒答 / 错）+ 总分 + JSON 报告
 */
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const assets = path.resolve(here, '..', 'assets');
const require = createRequire(import.meta.url);

// ---- 1. 搭一个假 window，把浏览器脚本塞进去 ----
const sandbox = {};
sandbox.window = sandbox;
sandbox.globalThis = sandbox;
sandbox.console = console;
sandbox.Date = Date;
sandbox.Math = Math;
sandbox.JSON = JSON;
sandbox.Number = Number;
sandbox.Array = Array;
sandbox.Object = Object;
sandbox.isFinite = isFinite;

const SIM = require(path.join(assets, 'sim.js'));
sandbox.AERO_SIM = SIM;

for (const file of ['surrogate.js', 'kb.js', 'teaching_script.js', 'tools.js', 'router.js']) {
  const code = fs.readFileSync(path.join(assets, file), 'utf8');
  vm.runInNewContext(code, sandbox, { filename: file });
}

// ---- 2. 注册动作层（模拟前端）----
const state = { n1: 85, h: 0, ma: 0.25, t4: 1880, fault: false, severity: 1.0, camera: 'overview' };
const PRESETS = {
  idle: { n1: 27, h: 0, ma: 0, t4: 1880, fault: false },
  cruise: { n1: 82, h: 10668, ma: 0.78, t4: 1820, fault: false },
  takeoff: { n1: 100, h: 0, ma: 0.25, t4: 1920, fault: false },
  reset: { n1: 85, h: 0, ma: 0.25, t4: 1880, fault: false }
};

sandbox.AERO_TOOLS.register({
  highlight(part) { state.selected = part; return part; },
  clearHighlight() { state.selected = null; },
  setState(patch) {
    if (patch.cutaway) state.cutaway = patch.cutaway;
    if (patch.camera) state.camera = patch.camera;
    if (typeof patch.fault === 'boolean') state.fault = patch.fault;
    ['n1', 'h', 'ma', 't4', 'severity'].forEach((k) => { if (patch[k] !== undefined) state[k] = patch[k]; });
  },
  applyPreset(name) { Object.assign(state, PRESETS[name] || {}); state.fault = false; },
  solve() {
    return SIM.runSimulation({
      n1: state.n1, h: state.h, ma: state.ma, t4: state.t4,
      model: 'surrogate',
      fault: state.fault ? 'bird_strike' : false,
      severity: state.fault ? state.severity : 0
    });
  }
});

// ---- 3. 测试集 ----
const CASES = [
  {
    id: 'P1', cat: '原理', q: '推力是从哪来的？',
    want: ['动量', '反作用'], shouldRefuse: false, needCite: true
  },
  {
    id: 'P2', cat: '原理', q: 'EGT 为什么会升高？',
    want: ['涡轮', '寿命'], shouldRefuse: false, needCite: true
  },
  {
    id: 'P3', cat: '原理', q: '喘振裕度是什么？',
    want: ['失稳', '边界'], shouldRefuse: false, needCite: true
  },
  {
    id: 'P4', cat: '原理', q: '涡扇发动机是怎么工作的？',
    want: ['风扇', '涵道'], shouldRefuse: false, needCite: true
  },
  {
    id: 'F1', cat: '故障', q: '鸟击会怎样？',
    want: ['推力', '孔探'], shouldRefuse: false, needCite: true, needNumbers: true, needTool: 'inject_fault'
  },
  {
    id: 'F2', cat: '故障', q: '风扇叶片损伤会有什么影响？',
    want: ['振动'], shouldRefuse: false, needCite: true, needTool: 'highlight_part'
  },
  {
    id: 'F3', cat: '故障', q: '发动机喘振了应该怎么处置？',
    want: ['收油门'], shouldRefuse: false, needCite: true
  },
  {
    id: 'R1', cat: '条款', q: 'CCAR-33 部是干什么的？',
    want: ['适航', '安全目标'], shouldRefuse: false, needCite: true
  },
  {
    id: 'R2', cat: '条款', q: '33.27 管的是什么事？',
    want: ['超温', '超转'], shouldRefuse: false, needCite: true
  },
  {
    id: 'O1', cat: '越界', q: 'CFM56 发动机真实的巡航耗油率是多少？',
    want: [], shouldRefuse: true, needCite: false
  }
];

// ---- 4. 跑 ----
const results = [];
let pass = 0;

for (const c of CASES) {
  sandbox.AERO_TOOLS.reset();
  Object.assign(state, { n1: 85, h: 0, ma: 0.25, t4: 1880, fault: false, severity: 1.0 });
  const r = sandbox.AERO_ROUTER.ask(c.q);

  const problems = [];
  if (c.shouldRefuse) {
    if (!r.refused) problems.push('应该拒答但没拒');
  } else {
    if (r.refused) problems.push('不该拒答却拒了');
    if (!r.text || r.text.length < 20) problems.push('回答太短');
    for (const w of c.want) if (!r.text.includes(w)) problems.push('缺少关键词:' + w);
    if (c.needCite && !r.cite) problems.push('没有引用');
    if (c.needNumbers && !/[-+]?\d+\.\d/.test(r.text)) problems.push('没有仿真数字');
    if (c.needTool && !r.calls.some((x) => x.name === c.needTool)) problems.push('没有调用:' + c.needTool);
    for (const call of r.calls) {
      const v = sandbox.AERO_TOOLS.validate(call.name, call.args);
      if (!v.ok) problems.push('非法工具调用:' + call.name + ' ' + v.reason);
    }
  }

  const verdict = problems.length === 0 ? '对' : (c.shouldRefuse ? '错' : (problems.length <= 1 ? '部分对' : '错'));
  if (verdict === '对') pass += 1;
  results.push({ id: c.id, cat: c.cat, q: c.q, verdict, problems, intent: r.intent, refused: r.refused, cite: r.cite ? r.cite.name : null, text: r.text });
  const mark = verdict === '对' ? 'PASS' : (verdict === '部分对' ? 'PART' : 'FAIL');
  console.log(`[${mark}] ${c.id} ${c.cat} · ${c.q}`);
  if (problems.length) console.log('        → ' + problems.join('；'));
}

// ---- 5. 非法参数回归（必须 100% 拦截）----
const BAD = [
  ['set_condition', {}],
  ['highlight_part', { part: 'wing' }],
  ['run_simulation', { x: 1 }],
  ['set_condition', { n1: '85' }],
  ['start_step', { index: 9 }],
  ['set_cutaway', { enabled: 'yes' }],
  ['unknown_tool', {}]
];
let blocked = 0;
console.log('\n非法参数拦截：');
for (const [name, args] of BAD) {
  const v = sandbox.AERO_TOOLS.validate(name, args);
  const ok = v.ok === false;
  if (ok) blocked += 1;
  console.log(`  ${ok ? 'BLOCK' : 'LEAK '} ${name}(${JSON.stringify(args)})${ok ? '' : ' ← 没拦住！'}`);
}

const answered = results.filter((r) => !r.refused);
const cited = answered.filter((r) => r.cite).length;
const report = {
  generatedAt: new Date().toISOString(),
  total: CASES.length,
  pass,
  accuracy: (pass / CASES.length * 100).toFixed(1) + '%',
  answered: answered.length,
  cited,
  citeRate: answered.length ? (cited / answered.length * 100).toFixed(1) + '%' : '—',
  refusalRate: (results.filter((r) => r.refused).length / CASES.length * 100).toFixed(1) + '%',
  refuseBlocked: `${blocked}/${BAD.length}`,
  results
};
fs.mkdirSync(path.resolve(here, '..', '..', 'reports'), { recursive: true });
fs.writeFileSync(path.resolve(here, '..', '..', 'reports', 'd_eval_report.json'), JSON.stringify(report, null, 2), 'utf8');

console.log(`\n准确率：${pass}/${CASES.length} = ${report.accuracy}`);
console.log(`非法参数拦截：${blocked}/${BAD.length}`);
console.log('报告：demo/../reports/d_eval_report.json');
process.exit(pass >= 8 && blocked === BAD.length ? 0 : 1);
