/* 航发智擎 · 在线大模型接入（LLM as Controller）
 * ---------------------------------------------------------------
 * 设计要点（与 10_方向调整_教学演示版.md §4 对齐）：
 *   1. 大模型只做两件事：决定「调哪个技能」+ 把工具返回的数值讲成人话。
 *      它不许自己算数字、不许编数字——所有数字来自 AERO_SIM / ENGINE_UI。
 *   2. 默认离线。浏览器填了 Key 才启用在线；任何异常 3 秒内回落本地规则引擎。
 *   3. 调用链完全可回放：每条回复下面挂「决策轨迹」，摊开就能看到原始 tool_calls。
 *   4. Key 只放 localStorage，不上传、不写进仓库、不在日志里打印。
 *
 * 对外接口：
 *   window.AERO_LLM.handle(text)  -> true 表示已接管本次提问
 *   window.AERO_LLM.open()        -> 打开设置窗
 *   window.AERO_LLM.isOnline()
 *   window.AERO_LLM.tools()       -> 工具清单（调试/答辩演示用）
 * ---------------------------------------------------------------
 * 依赖：window.ENGINE_UI（app.js 暴露）、window.AERO_SIM（sim.js 暴露）
 */
(function () {
  'use strict';

  var CFG_KEY = 'aero.llm.cfg.v1';
  var TIMEOUT_MS = 12000;      // 单次请求上限（讲解生成比探活慢，不能用 3 s）
  var HEALTH_MS = 4000;        // 设置窗里「测试连接」的上限
  var MAX_ROUNDS = 3;          // 工具循环轮数上限，防止死循环
  var HISTORY_TURNS = 6;       // 保留最近 6 轮对话

  var DEFAULT_CFG = {
    enabled: false,
    base: 'https://api.deepseek.com',
    model: 'deepseek-chat',
    key: '',
    temp: 0.2
  };

  var PROVIDERS = [
    { id: 'deepseek', name: 'DeepSeek', base: 'https://api.deepseek.com', model: 'deepseek-chat' },
    { id: 'qwen', name: '通义千问（兼容模式）', base: 'https://dashscope.aliyuncs.com/compatible-mode/v1', model: 'qwen-plus' },
    { id: 'openai', name: 'OpenAI', base: 'https://api.openai.com/v1', model: 'gpt-4o-mini' },
    { id: 'custom', name: '自定义（OpenAI 兼容）', base: '', model: '' }
  ];

  var PART_LIST = ['fan', 'lpc', 'combustor', 'hpt', 'nozzle'];
  var PART_ALIAS = {
    fan: '风扇', lpc: '低压压气机', combustor: '燃烧室', hpt: '高压涡轮', nozzle: '喷管'
  };
  // 机位白名单：以 app.js 的 CAM_PRESETS 为准，不在这里另写一份（见 11 §8 已知问题 1）
  var CAMERA_LIST = ['overview', 'fan', 'lpc', 'combustor', 'hpt', 'nozzle'];
  function cameraList() {
    var ui = window.ENGINE_UI;
    if (ui && Array.isArray(ui.CAMERAS) && ui.CAMERAS.length) {
      CAMERA_LIST = ui.CAMERAS.slice();
    }
    return CAMERA_LIST;
  }

  // ============================ 工具函数 ============================
  function $(id) { return document.getElementById(id); }
  function qs(sel) { return document.querySelector(sel); }

  function clamp(v, lo, hi) { return Math.min(hi, Math.max(lo, v)); }

  function safeParse(s) {
    if (!s) return {};
    if (typeof s === 'object') return s;
    try { return JSON.parse(s); } catch (e) { return { _raw: String(s).slice(0, 200) }; }
  }

  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"]/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c];
    });
  }

  // 只保留 1 位小数，避免 12.300000000000001 这种数字出现在讲解里
  function n1(x) {
    if (typeof x !== 'number' || !isFinite(x)) return x;
    return Math.round(x * 10) / 10;
  }

  function maskKey(k) {
    if (!k) return '（未填写）';
    if (k.length <= 10) return '••••';
    return k.slice(0, 4) + '••••••' + k.slice(-4);
  }

  function nowStamp() {
    var d = new Date();
    function p(x) { return x < 10 ? '0' + x : '' + x; }
    return p(d.getHours()) + ':' + p(d.getMinutes()) + ':' + p(d.getSeconds());
  }

  // ============================ 配置 ============================
  var CFG = loadCfg();

  function loadCfg() {
    var base = JSON.parse(JSON.stringify(DEFAULT_CFG));
    try {
      var raw = localStorage.getItem(CFG_KEY);
      if (raw) {
        var o = JSON.parse(raw);
        for (var k in base) if (o[k] !== undefined) base[k] = o[k];
      }
    } catch (e) { /* 隐私模式/损坏都不影响离线演示 */ }
    base.key = cleanKey(base.key);
    return base;
  }

  // 粘贴进来的 Key 常带零宽字符、全角空格、换行——先洗一遍
  function cleanKey(k) {
    return String(k || '')
      .replace(/[\u200B-\u200D\uFEFF\u00A0]/g, '')
      .replace(/\s+/g, '')
      .trim();
  }

  function isValidKey(k) {
    return !!k && /^[\x21-\x7E]+$/.test(k) && k.length >= 8;
  }

  function saveCfg() {
    try { localStorage.setItem(CFG_KEY, JSON.stringify(CFG)); } catch (e) { /* ignore */ }
  }

  // ============================ 技能（白名单工具） ============================
  // 铁律：任何技能都不许抛异常，一律返回 { ok:true/false, ... }
  var SKILLS = {
    get_engine_state: function () {
      var UI = window.ENGINE_UI;
      if (!UI) return { ok: false, error: 'ENGINE_UI 未加载' };
      var st = UI.getState();
      var r = UI.getResult();
      return {
        ok: true,
        condition: { n1: n1(st.n1), h: n1(st.h), ma: n1(st.ma), t4: n1(st.t4) },
        fault: st.fault || null,
        model: st.model,
        performance: { F_kN: n1(r.F), egt_C: n1(r.egt), sfc: n1(r.sfc), smHpc_pct: n1(r.smHpc), smFan_pct: n1(r.smFan) },
        limits: { egt_redline_C: 950, sm_warn_pct: 10 },
        envelope: { n1: [20, 100], h: [0, 11000], ma: [0, 0.85], t4: [1600, 1950] }
      };
    },

    set_condition: function (a) {
      var UI = window.ENGINE_UI;
      if (!UI) return { ok: false, error: 'ENGINE_UI 未加载' };
      var args = {};
      if (a.n1 !== undefined) args.n1 = a.n1;
      if (a.h !== undefined || a.alt !== undefined) args.h = (a.h !== undefined ? a.h : a.alt);
      if (a.ma !== undefined || a.mach !== undefined) args.ma = (a.ma !== undefined ? a.ma : a.mach);
      if (a.t4 !== undefined) args.t4 = a.t4;
      if (!Object.keys(args).length) return { ok: false, error: '没有给出任何工况参数' };
      var res = UI.setCondition(args);
      if (!res.ok) return res;
      var r = UI.getResult();
      return {
        ok: true, applied: res.state, clamped: res.clamped,
        performance: { F_kN: n1(r.F), egt_C: n1(r.egt), sfc: n1(r.sfc), smHpc_pct: n1(r.smHpc), smFan_pct: n1(r.smFan) },
        alerts: (r.alerts || []).map(function (x) { return x.text; })
      };
    },

    // 「马力大一点」「稍微热一点」——相对量一次算完 before/after/diff
    adjust_condition: function (a) {
      var UI = window.ENGINE_UI, SIM = window.AERO_SIM;
      if (!UI || !SIM) return { ok: false, error: '仿真或界面模块未加载' };
      var deltas = {};
      if (a.deltaN1 !== undefined) deltas.deltaN1 = a.deltaN1;
      if (a.deltaH !== undefined) deltas.deltaH = a.deltaH;
      if (a.deltaMa !== undefined) deltas.deltaMa = a.deltaMa;
      if (a.deltaT4 !== undefined) deltas.deltaT4 = a.deltaT4;
      if (!Object.keys(deltas).length) return { ok: false, error: '没有给出任何增量' };

      var st = UI.getState();
      var sim = SIM.adjustAndSimulate(
        { n1: st.n1, h: st.h, ma: st.ma, t4: st.t4, model: st.model, fault: st.fault, severity: st.severity },
        deltas
      );
      if (!sim || sim.ok === false) return { ok: false, error: (sim && sim.error) || '仿真失败' };

      // 把变化同步到界面（只用 4 个基础量，画面才会动）
      var after = sim.after.inputs;
      var applied = UI.setCondition({ n1: after.n1, h: after.h, ma: after.ma, t4: after.t4 });

      return {
        ok: true,
        before: { condition: pickCond(sim.before.inputs), F_kN: n1(sim.before.F), egt_C: n1(sim.before.egt) },
        after: { condition: pickCond(after), F_kN: n1(sim.after.F), egt_C: n1(sim.after.egt), sfc: n1(sim.after.sfc) },
        diff: {
          F_kN: n1(sim.diff.F), F_pct: n1(sim.diff.F_pct),
          egt_C: n1(sim.diff.egt), sfc: n1(sim.diff.sfc),
          smHpc_pct: n1(sim.diff.smHpc), smFan_pct: n1(sim.diff.smFan)
        },
        clamped: applied && applied.clamped,
        alerts: (sim.after.alerts || []).map(function (x) { return x.text; })
      };
    },

    // 「还能再加吗」「离超温差多少」
    analyze_safety: function (a) {
      var UI = window.ENGINE_UI, SIM = window.AERO_SIM;
      if (!UI || !SIM) return { ok: false, error: '仿真或界面模块未加载' };
      var st = UI.getState();
      var param = a.param || 'n1';
      var step = (typeof a.step === 'number') ? a.step : undefined;
      var sens = SIM.analyzeSensitivity(
        { n1: st.n1, h: st.h, ma: st.ma, t4: st.t4, model: st.model, fault: st.fault, severity: st.severity },
        param, step
      );
      if (!sens || sens.ok === false) return { ok: false, error: (sens && sens.error) || '敏感性分析失败' };
      return {
        ok: true, param: param,
        safetyMargins: sens.safetyMargins,
        responseDelta: sens.responseDelta,
        note: '裕度为正表示还有余量；为负表示已越线'
      };
    },

    run_simulation: function (a) {
      var UI = window.ENGINE_UI;
      if (!UI) return { ok: false, error: 'ENGINE_UI 未加载' };
      var r = UI.runSimulation(a && Object.keys(a).length ? a : null);
      if (!r || r.ok === false) return { ok: false, error: (r && r.error) || '求解失败' };
      return {
        ok: true,
        model: r.model,
        F_kN: n1(r.F), egt_C: n1(r.egt), sfc: n1(r.sfc),
        smHpc_pct: n1(r.smHpc), smFan_pct: n1(r.smFan), mf_kg_s: n1(r.mf),
        warnings: r.warnings || [],
        alerts: (r.alerts || []).map(function (x) { return x.text; })
      };
    },

    highlight_part: function (a) {
      var UI = window.ENGINE_UI;
      if (!UI) return { ok: false, error: 'ENGINE_UI 未加载' };
      var p = String(a.part || '').toLowerCase();
      if (PART_LIST.indexOf(p) < 0) return { ok: false, error: '未知部件', allowed: PART_LIST };
      var r = UI.highlightPart(p, a.ms || 0);
      return { ok: r.ok, part: p, name: PART_ALIAS[p] };
    },

    set_cutaway: function (a) {
      var UI = window.ENGINE_UI;
      if (!UI) return { ok: false, error: 'ENGINE_UI 未加载' };
      var on = a.on !== false;
      return UI.setCutaway(on, a.plane);
    },

    set_camera: function (a) {
      var UI = window.ENGINE_UI;
      if (!UI) return { ok: false, error: 'ENGINE_UI 未加载' };
      var p = String(a.preset || 'overview');
      if (cameraList().indexOf(p) < 0) return { ok: false, error: '未知机位', allowed: cameraList() };
      return UI.setCamera(p, 900);
    },

    inject_fault: function (a) {
      var UI = window.ENGINE_UI;
      if (!UI) return { ok: false, error: 'ENGINE_UI 未加载' };
      var sev = (typeof a.severity === 'number') ? clamp(a.severity, 0, 1) : 1;
      var r = UI.injectFault('bird_strike', sev);
      if (!r.ok) return r;
      var cur = UI.getResult();
      return {
        ok: true, fault: 'bird_strike', severity: sev,
        performance: { F_kN: n1(cur.F), egt_C: n1(cur.egt), smFan_pct: n1(cur.smFan), smHpc_pct: n1(cur.smHpc) },
        alerts: (cur.alerts || []).map(function (x) { return x.text; })
      };
    },

    start_tour: function (a) {
      var UI = window.ENGINE_UI;
      if (!UI) return { ok: false, error: 'ENGINE_UI 未加载' };
      var i = (typeof a.index === 'number') ? a.index : 0;
      return UI.startStep(i);
    },

    next_step: function () {
      var UI = window.ENGINE_UI;
      if (!UI) return { ok: false, error: 'ENGINE_UI 未加载' };
      return UI.nextStep();
    },

    // C1：返回结构化状态事实（在线 LLM 与离线播报模板共用同一份数据源）
    narrate_state: function () {
      var fact = buildNarrationFact();
      if (!fact.ok) return fact;
      return fact;
    },

    // 给模型「可引用的常识」，避免它自己去编原理
    explain: function (a) {
      var topic = String(a.topic || '').toLowerCase();
      var bank = {
        thrust: '推力 = 核心机动量增量 + 涵道动量增量（含喷口压力项）。涡扇靠大涵道比把大量空气低速加速，所以比涡喷省油；推力随 N1 近似 1.1—1.2 次方增长，随高度升高而下降。',
        egt: 'EGT 是涡轮出口总温，不是燃烧室温度。红线 950 °C。它随 T4 升高、随 N1 降低而升高；超温会加速涡轮叶片蠕变与涂层剥落，是寿命头号杀手。',
        surge: '喘振裕度 = 压气机工作点离喘振边界的相对余量，低于 10% 进入告警区。高 T4、低转速、进气畸变（鸟击、侧风）都会吃掉裕度。',
        bird: '鸟击后风扇叶片卷边或断裂，流量与效率同时下降，导致推力骤降、EGT 升高、风扇裕度收窄。处置顺序：收油门降 N1 → 监控 EGT 与振动 → 落地孔探检查叶片。',
        cycle: '涡扇工作过程：吸气 → 风扇/压气机压缩 → 燃烧室加热 → 涡轮膨胀做功 → 喷管加速排气。外涵冷气流不经过核心机，靠风扇直接加速产生大部分推力。',
        limits: '教学包线：N1 20—100%，高度 0—11000 m，马赫 0—0.85，T4 1600—1950 K。超出范围仿真会自动限幅并给出提示。'
      };
      var key = Object.keys(bank).find(function (k) { return topic.indexOf(k) >= 0; });
      if (!key) return { ok: false, error: '没有这个主题', topics: Object.keys(bank) };
      return { ok: true, topic: key, text: bank[key] };
    }
  };

  function pickCond(i) {
    return { n1: n1(i.n1), h: n1(i.h), ma: n1(i.ma), t4: n1(i.t4) };
  }

  // OpenAI 兼容的 tools schema
  var TOOL_SCHEMA = [
    fn('get_engine_state', '读取当前发动机工况与性能（推力/EGT/SFC/喘振裕度）。讲解前建议先调一次。', {}),
    fn('narrate_state', '读取当前发动机结构化状态事实（风险等级、距红线/黄线余量、变化项与提示），用于基于真实状态讲解。', {}),
    fn('set_condition', '把工况设成指定绝对值。观众说"飞到一万米""油门给到 100%"时用。', {
      n1: num('油门/低压转速 N1，百分比，20—100'),
      h: num('高度，米，0—11000'),
      ma: num('马赫数，0—0.85'),
      t4: num('涡轮前温度设定，K，1600—1950')
    }),
    fn('adjust_condition', '在当前工况上做相对调整，返回调整前后的性能差（diff）。观众说"马力大一点""再热一点""稍微收油门"时用这个，不要自己算。', {
      deltaN1: num('转速增量(%)，如 +5'),
      deltaH: num('高度增量(m)，如 +2000'),
      deltaMa: num('马赫数增量，如 +0.1'),
      deltaT4: num('T4 增量(K)，如 +30')
    }),
    fn('analyze_safety', '分析某个参数继续变化时的安全余量（离 EGT 红线、喘振黄线还差多少）。观众问"还能再加吗""安全吗"时用。', {
      param: str('参数名', ['n1', 't4', 'h', 'ma']),
      step: num('试探步长，可不填')
    }),
    fn('run_simulation', '按给定工况精确求解一次，返回全部性能数值。不给参数就按当前工况算。', {
      n1: num('转速 %'), h: num('高度 m'), ma: num('马赫数'), t4: num('T4 K')
    }),
    fn('highlight_part', '在 3D 模型上高亮某个部件。', {
      part: str('部件', PART_LIST)
    }),
    fn('set_cutaway', '开关剖切面（看内部结构）。', {
      on: { type: 'boolean', description: 'true 剖开，false 合上' },
      plane: num('剖切深度 0—1，默认 0.34')
    }),
    fn('set_camera', '切换观察机位。', {
      preset: str('机位', cameraList())
    }),
    fn('inject_fault', '注入鸟击故障，演示故障链与性能衰退。', {
      severity: num('严重度 0—1，1 为严重')
    }),
    fn('start_tour', '开始分步讲解（5 站：风扇/压气机/燃烧室/涡轮/喷管）。', {
      index: num('从第几站开始，0 起')
    }),
    fn('next_step', '进入分步讲解的下一站。', {}),
    fn('explain', '取一段可引用的原理说明（推力/EGT/喘振/鸟击/循环/包线）。', {
      topic: str('主题', ['thrust', 'egt', 'surge', 'bird', 'cycle', 'limits'])
    })
  ];

  function fn(name, desc, props) {
    var parameters = { type: 'object', properties: props || {} };
    return { type: 'function', function: { name: name, description: desc, parameters: parameters } };
  }
  function num(d) { return { type: 'number', description: d }; }
  function str(d, en) { return { type: 'string', description: d, enum: en }; }

  // ============================ 系统提示词 ============================
  var SYSTEM_PROMPT = [
    '你是"航发智擎"的演示助手，身份是一台涡扇发动机教学演示的**操作员**（controller）。',
    '',
    '【铁律】',
    '1. 你只能通过提供的工具去改变发动机和画面，不允许假装已经操作。',
    '2. 你不许自己计算或编造任何数字。推力、EGT、SFC、喘振裕度必须来自工具返回。',
    '3. 先调用工具，再解释。解释里引用的数字必须与工具返回完全一致（可保留 1 位小数）。',
    '4. 观众用模糊说法（"马力大一点""有点热"）时，用 adjust_condition 给一个合理增量（N1 ±5~8%、T4 ±30~50 K），再用返回的 diff 讲结果。',
    '5. 观众要求越界（N1>100%、高度>11000 m、马赫>0.85）时，不要执行，说明教学包线并给一个包线内的替代方案。',
    '6. 回答用中文，3—5 句，先结论后原因；不要罗列你没做的事。',
    '7. 涉及超温或喘振时，必须报出当前裕度数值。',
    '',
    '【风格】像一个热练的试车台工程师：短、准、有数。'
  ].join('\n');

  // ============================ 状态 ============================
  var history = [];      // [{role:'user'|'assistant', content}]
  var busy = false;
  var lastError = '';
  var stats = { calls: 0, turns: 0, avgMs: 0 };

  // ============================ C1 / C2：真实硬件状态块与实时同步 ============================
  var lastSnapshot = null;
  var prevSnapshot = null;
  var narratorTimer = null;
  var narratorBusy = false;
  var NARRATE_TIMEOUT_MS = 3000; // 播报窗口 3 秒快速超时回落离线

  function readLiveSnapshot(explicit) {
    if (explicit && explicit.state && explicit.result) return explicit;
    var UI = window.ENGINE_UI;
    if (UI && typeof UI.getState === 'function' && typeof UI.getResult === 'function') {
      var st = UI.getState();
      var res = UI.getResult();
      if (st && res) {
        return {
          at: typeof performance !== 'undefined' ? performance.now() : Date.now(),
          state: st,
          result: res,
          alerts: (res.alerts || []).map(function (a) { return typeof a === 'string' ? a : a.text; })
        };
      }
    }
    return lastSnapshot;
  }

  function buildStateBlock(snapInput) {
    var snap = readLiveSnapshot(snapInput);
    if (!snap || !snap.state || !snap.result) return '';
    var st = snap.state, r = snap.result;
    var faultStr = st.fault ? ('鸟击故障（严重度 ' + n1(st.severity != null ? st.severity : 1) + '）') : '健康正常';
    var lines = [
      '【当前硬件状态（唯一数字来源，严禁编造或估算未出现的数字）】',
      '工况：N1=' + n1(st.n1) + '%，高度=' + n1(st.h) + ' m，马赫=' + n1(st.ma) + '，T4设定=' + n1(st.t4) + ' K，状态=' + faultStr + '，内核=' + (r.model || st.model || 'surrogate'),
      '性能：推力=' + n1(r.F) + ' kN，EGT=' + n1(r.egt) + ' °C（红线 950 °C），SFC=' + n1(r.sfc) + ' kg/(kN·h)，HPC喘振裕度=' + n1(r.smHpc) + '%，风扇裕度=' + n1(r.smFan) + '%（黄线 10%）'
    ];
    if (r.stations && (r.stations.t3C != null || r.stations.t4C != null)) {
      lines.push('截面温度：T3=' + r.stations.t3C + ' °C，T4=' + r.stations.t4C + ' °C，T45=' + r.stations.t45C + ' °C，T5=' + r.stations.t5C + ' °C');
    }
    lines.push('硬约束：回复中出现的每个数字必须能在以上状态或工具返回中找到；找不到就先调工具。');
    return lines.join('\n');
  }

  function buildNarrationFact(snapInput) {
    var snap = readLiveSnapshot(snapInput);
    if (!snap || !snap.state || !snap.result) return { ok: false, error: '当前无可用仿真状态' };
    var st = snap.state, r = snap.result;
    var egtHead = n1(950 - r.egt);
    var smFanHead = n1(r.smFan - 10);
    var smHpcHead = n1(r.smHpc - 10);

    var changed = [];
    if (prevSnapshot && prevSnapshot.state && prevSnapshot.result) {
      var ps = prevSnapshot.state, pr = prevSnapshot.result;
      if (Math.abs((st.n1 || 0) - (ps.n1 || 0)) >= 0.5) changed.push('N1 ' + n1(ps.n1) + '%→' + n1(st.n1) + '%');
      if (Math.abs((st.h || 0) - (ps.h || 0)) >= 50) changed.push('高度 ' + n1(ps.h) + '→' + n1(st.h) + ' m');
      if (Math.abs((st.ma || 0) - (ps.ma || 0)) >= 0.01) changed.push('马赫 ' + n1(ps.ma) + '→' + n1(st.ma));
      if (Math.abs((st.t4 || 0) - (ps.t4 || 0)) >= 5) changed.push('T4 ' + n1(ps.t4) + '→' + n1(st.t4) + ' K');
      if (Boolean(st.fault) !== Boolean(ps.fault)) changed.push(st.fault ? '注入鸟击故障' : '故障已清除');
      if (Math.abs((r.F || 0) - (pr.F || 0)) >= 0.5) changed.push('推力 ' + (r.F > pr.F ? '+' : '') + n1(r.F - pr.F) + ' kN');
    }

    var hints = [];
    var risk = 'ok';
    if (st.fault) {
      risk = 'danger';
      hints.push('风扇鸟击故障激活，推力衰减且热负荷升高');
    }
    if (egtHead < 0) {
      risk = 'danger';
      hints.push('EGT 已超过 950 °C 红线 ' + Math.abs(egtHead) + ' °C');
    } else if (egtHead < 80) {
      if (risk === 'ok') risk = 'warn';
      hints.push('EGT 接近红线（仅余 ' + egtHead + ' °C）');
    }
    if (smHpcHead < 0 || smFanHead < 0) {
      risk = 'danger';
      hints.push('喘振裕度低于 10% 告警线');
    } else if (smHpcHead < 4 || smFanHead < 4) {
      if (risk === 'ok') risk = 'warn';
      hints.push('喘振裕度偏紧，注意避免继续拉高 T4');
    }
    if (!hints.length) hints.push('各参数处于安全教学包线内');

    return {
      ok: true,
      condition: { n1: n1(st.n1), h: n1(st.h), ma: n1(st.ma), t4: n1(st.t4), fault: st.fault || null, model: r.model || st.model || 'surrogate' },
      performance: { F_kN: n1(r.F), egt_C: n1(r.egt), sfc: n1(r.sfc), smHpc_pct: n1(r.smHpc), smFan_pct: n1(r.smFan) },
      stations: r.stations || null,
      changed: changed,
      risk: risk,
      headroom: { egt: egtHead, smFan: smFanHead, smHpc: smHpcHead },
      hints: hints
    };
  }

  // 离线状态播报模板（若 D 挂了 window.AERO_OFFLINE_NARRATOR 则优先调用 D 的 4 口吻模板）
  function formatOfflineNarration(fact) {
    if (!fact || !fact.ok) return '<span class="muted">（等待仿真状态…）</span>';
    if (typeof window.AERO_OFFLINE_NARRATOR === 'function') {
      try {
        var custom = window.AERO_OFFLINE_NARRATOR(fact);
        if (custom) return custom;
      } catch (e) { /* 回落内置模板 */ }
    }
    var c = fact.condition, p = fact.performance, h = fact.headroom;
    var head = '';
    if (c.fault) {
      head = '当前处于<b>鸟击故障</b>状态：';
    } else if (fact.risk === 'danger') {
      head = '<b>告警</b>：当前已触发安全限值——';
    } else if (fact.risk === 'warn') {
      head = '<b>提示</b>：当前逼近安全边界——';
    } else {
      head = '当前工况平稳：';
    }
    var body = 'N1 ' + c.n1 + '%、高度 ' + c.h + ' m、Ma ' + c.ma + '，推力 <span class="num">' + p.F_kN + ' kN</span>，EGT <span class="num">' + p.egt_C + ' °C</span>（距红线 ' + h.egt + ' °C），喘振裕度 HPC <span class="num">' + p.smHpc_pct + '%</span> / 风扇 <span class="num">' + p.smFan_pct + '%</span>。';
    var tail = fact.hints && fact.hints.length ? ' ' + esc(fact.hints[0]) + '。' : '';
    return '<p>' + head + body + tail + '</p>';
  }

  function refreshNarratorOffline(snap) {
    var nar = window.AERO_NARRATOR;
    if (!nar || typeof nar.render !== 'function') return;
    if (typeof nar.isOpen === 'function' && !nar.isOpen()) return;
    var fact = buildNarrationFact(snap);
    nar.render(formatOfflineNarration(fact), { src: 'offline', calls: ['narrate_state'] });
  }

  // C2：监听 B 派发的 aero:state 事件（只同步本地状态与离线播报，严禁调在线 API）
  function onStateEvent(ev) {
    var detail = ev && ev.detail;
    if (!detail || !detail.state || !detail.result) return;
    prevSnapshot = lastSnapshot;
    lastSnapshot = detail;
    if (narratorTimer) clearTimeout(narratorTimer);
    narratorTimer = setTimeout(function () {
      narratorTimer = null;
      refreshNarratorOffline(lastSnapshot);
    }, 60);
  }

  // C2：监听 B5 播报窗口「让 AI 讲一下」按钮事件（用户显式点击才调 1 次在线 API，3 秒回落离线）
  function onNarrateRequest() {
    var nar = window.AERO_NARRATOR;
    var fact = buildNarrationFact();
    if (nar && typeof nar.open === 'function') nar.open();
    if (!isOnline()) {
      if (nar && typeof nar.render === 'function') {
        nar.render(formatOfflineNarration(fact), { src: 'offline', calls: ['narrate_state'] });
      }
      return;
    }
    if (narratorBusy) return;
    narratorBusy = true;
    if (nar && typeof nar.busy === 'function') nar.busy(true);

    var stateBlock = buildStateBlock();
    var msgs = [
      { role: 'system', content: SYSTEM_PROMPT },
      { role: 'system', content: stateBlock },
      { role: 'user', content: '请只根据当前硬件状态和以下结构化事实，用 2—3 句中文向观众播报此刻发动机状态与安全余量，不要调用工具：' + JSON.stringify(fact) }
    ];

    chat(msgs, NARRATE_TIMEOUT_MS, true).then(function (data) {
      var msg = data && data.choices && data.choices[0] && data.choices[0].message;
      var txt = msg && (msg.content || '').trim();
      narratorBusy = false;
      if (nar && typeof nar.busy === 'function') nar.busy(false);
      if (nar && typeof nar.render === 'function') {
        if (txt) nar.render(renderRich(txt), { src: 'llm', model: CFG.model, calls: ['narrate_state'] });
        else nar.render(formatOfflineNarration(fact), { src: 'offline', calls: ['narrate_state'] });
      }
    }).catch(function () {
      narratorBusy = false;
      if (nar && typeof nar.busy === 'function') nar.busy(false);
      if (nar && typeof nar.render === 'function') {
        nar.render(formatOfflineNarration(fact), { src: 'offline', calls: ['narrate_state'] });
      }
    });
  }

  // ============================ 会话渲染 ============================
  function msgBox() { return $('messages'); }

  function pushUser(text) {
    var box = msgBox();
    if (!box) return null;
    var div = document.createElement('div');
    div.className = 'msg user';
    div.textContent = text;
    box.appendChild(div);
    box.scrollTop = box.scrollHeight;
    return div;
  }

  function pushBot(html, opts) {
    var box = msgBox();
    if (!box) return null;
    var div = document.createElement('div');
    div.className = 'msg bot';
    div.innerHTML = html;
    if (opts && opts.calls && opts.calls.length) {
      var c = document.createElement('div');
      c.className = 'calls';
      c.innerHTML = opts.calls.map(function (x) { return '<span class="call">' + esc(x) + '</span>'; }).join('');
      div.appendChild(c);
    }
    if (opts && opts.trace) div.appendChild(renderTrace(opts.trace));
    if (opts && opts.cite) {
      var cite = document.createElement('span');
      cite.className = 'cite';
      cite.textContent = '依据：' + opts.cite;
      div.appendChild(cite);
    }
    box.appendChild(div);
    box.scrollTop = box.scrollHeight;
    return div;
  }

  function typingBubble() {
    var box = msgBox();
    if (!box) return null;
    var div = document.createElement('div');
    div.className = 'msg bot';
    div.innerHTML = '<span class="typing"><i></i><i></i><i></i></span>';
    box.appendChild(div);
    box.scrollTop = box.scrollHeight;
    return div;
  }

  // 决策轨迹：反「套壳」的物证——原始 tool_calls 全部摊开
  function renderTrace(trace) {
    var details = document.createElement('details');
    details.className = 'trace';
    var total = trace.reduce(function (s, t) { return s + (t.ms || 0); }, 0);
    var summary = document.createElement('summary');
    summary.textContent = '决策轨迹 · ' + trace.length + ' 次技能调用 · 工具耗时 ' + total.toFixed(1) + ' ms';
    details.appendChild(summary);

    var ol = document.createElement('ol');
    trace.forEach(function (t) {
      var li = document.createElement('li');
      li.innerHTML =
        '<code>' + esc(t.name) + '</code> ' +
        '<span class="trace-args">' + esc(JSON.stringify(t.args)) + '</span>' +
        '<span class="trace-ms">' + t.ms.toFixed(1) + ' ms</span>' +
        '<pre class="trace-out">' + esc(JSON.stringify(t.out, null, 1).slice(0, 900)) + '</pre>';
      ol.appendChild(li);
    });
    details.appendChild(ol);

    var meta = document.createElement('p');
    meta.className = 'trace-meta';
    meta.textContent = '模型：' + (CFG.model || '-') + ' · 生成于 ' + nowStamp() +
      ' · 数字全部来自本地仿真 AERO_SIM';
    details.appendChild(meta);
    return details;
  }

  // ============================ 模型调用 ============================
  function endpoint() {
    var b = String(CFG.base || '').replace(/\/+$/, '');
    return b + '/chat/completions';
  }

  function chat(messages, timeoutMs, noTools) {
    var ctrl = new AbortController();
    var timer = setTimeout(function () { ctrl.abort(); }, timeoutMs || TIMEOUT_MS);
    var payload = {
      model: CFG.model,
      messages: messages,
      temperature: typeof CFG.temp === 'number' ? CFG.temp : 0.2,
      max_tokens: 800
    };
    if (!noTools) {
      payload.tools = TOOL_SCHEMA;
      payload.tool_choice = 'auto';
    }

    return fetch(endpoint(), {
      method: 'POST',
      signal: ctrl.signal,
      headers: {
        'Content-Type': 'application/json',
        'Authorization': 'Bearer ' + CFG.key
      },
      body: JSON.stringify(payload)
    }).then(function (r) {
      clearTimeout(timer);
      return r.text().then(function (txt) {
        if (!r.ok) {
          var err = new Error('HTTP ' + r.status);
          err.status = r.status;
          err.body = txt;
          throw err;
        }
        try { return JSON.parse(txt); }
        catch (e) { throw new Error('返回不是合法 JSON：' + txt.slice(0, 120)); }
      });
    }).catch(function (e) {
      clearTimeout(timer);
      throw e;
    });
  }

  // 错误 → 人话
  function describeError(e) {
    if (!e) return '未知错误';
    if (e.name === 'AbortError') return '请求超时（' + Math.round(TIMEOUT_MS / 1000) + ' 秒无响应）';
    if (e.status === 401) return 'Key 无效或已过期（401）';
    if (e.status === 402) return '账户余额不足（402）';
    if (e.status === 403) return '没有权限（403）';
    if (e.status === 429) return '请求过于频繁，已被限流（429）';
    if (e.status >= 500) return '模型服务端异常（' + e.status + '）';
    if (e.message && /Failed to fetch|NetworkError/i.test(e.message)) return '网络或跨域不可用';
    return e.message || String(e);
  }

  // ============================ 主循环 ============================
  function handle(text) {
    if (!CFG.enabled || !isValidKey(CFG.key)) return false;   // 没开在线 → 交回离线引擎
    if (busy) return true;                                     // 上一轮还没完，吞掉
    run(text);
    return true;
  }

  function run(text) {
    busy = true;
    setBusy(true);
    pushUser(text);
    var bubble = typingBubble();
    var trace = [];
    var t0 = performance.now();

    // C1：在每轮 messages 的 system 之后动态注入实时硬件状态块（不改动 SYSTEM_PROMPT 常量）
    var messages = [{ role: 'system', content: SYSTEM_PROMPT }];
    var stateBlock = buildStateBlock();
    if (stateBlock) messages.push({ role: 'system', content: stateBlock });
    messages = messages
      .concat(history.slice(-HISTORY_TURNS * 2))
      .concat([{ role: 'user', content: text }]);

    (function round(i) {
      if (i >= MAX_ROUNDS) {
        finish('工具调用轮数达到上限（' + MAX_ROUNDS + ' 轮），本轮先停在这里。', true);
        return;
      }
      chat(messages).then(function (data) {
        var choice = data && data.choices && data.choices[0];
        var msg = choice && choice.message;
        if (!msg) return finish('模型没有返回内容。', true);

        messages.push(msg);

        if (msg.tool_calls && msg.tool_calls.length) {
          var pending = msg.tool_calls.length;
          var done = 0;
          msg.tool_calls.forEach(function (call) {
            var name = call.function && call.function.name;
            var args = safeParse(call.function && call.function.arguments);
            var impl = SKILLS[name];
            var started = performance.now();
            var out;
            if (!impl) {
              out = { ok: false, error: '未授权的技能：' + name };
            } else {
              try { out = impl(args); }
              catch (e) { out = { ok: false, error: '技能执行异常：' + (e && e.message) }; }
            }
            var ms = performance.now() - started;
            trace.push({ name: name, args: args, out: out, ms: ms });
            stats.calls++;

            messages.push({
              role: 'tool',
              tool_call_id: call.id,
              content: JSON.stringify(out).slice(0, 4000)
            });

            if (--pending === 0) { round(i + 1); }
          });
          return;
        }

        var content = (msg.content || '').trim();
        finish(content || '（模型没有给出文字说明）', false);
      }).catch(function (e) {
        var why = describeError(e);
        lastError = why;
        // 401/402 这类硬错误不必再重试：直接提示 + 交回离线
        finish('在线模型不可用：' + why + '。已切回离线讲解。', true, true);
      });
    })(0);

    function finish(content, isError, fallback) {
      if (bubble) bubble.remove();
      var calls = trace.map(function (t) { return t.name + '()'; });
      var div = pushBot(
        isError ? '<span class="llm-warn">' + esc(content) + '</span>' : renderRich(content),
        { calls: calls, trace: trace.length ? trace : null }
      );
      if (!isError) {
        history.push({ role: 'user', content: text });
        history.push({ role: 'assistant', content: content });
        stats.turns++;
        var dt = performance.now() - t0;
        stats.avgMs = stats.turns === 1 ? dt : (stats.avgMs * (stats.turns - 1) + dt) / stats.turns;
      }
      busy = false;
      setBusy(false);
      updatePill();

      // 在线失败时，把这个问题交给离线规则引擎兜底，保证演示不冷场
      if (fallback && typeof window.AERO_LOCAL_ASK === 'function') {
        window.AERO_LOCAL_ASK(text);
      }
    }
  }

  // 把模型输出里的数字做轻量美化（{F} 这类占位符不处理，纯样式）
  function renderRich(text) {
    // B3：交给手写的 md.js 处理（粗体/列表/代码/落单星号），再顺带做数字美化
    if (window.AERO_MD && typeof window.AERO_MD.toHtml === 'function') {
      return window.AERO_MD.toHtml(text, { numbers: true });
    }
    return esc(text)
      .replace(/\n/g, '<br>')
      .replace(/(\d+(?:\.\d+)?)\s*(kN|°C|%|kg\/\(kN·h\))/g, '<span class="num">$1 $2</span>');
  }

  function setBusy(on) {
    var form = $('composer');
    if (!form) return;
    var btn = form.querySelector('button');
    if (btn) { btn.disabled = on; btn.textContent = on ? '思考中…' : '发送'; }
    form.classList.toggle('llm-busy', !!on);
  }

  // ============================ 状态药丸 ============================
  function updatePill() {
    var pill = qs('.pill-live');
    var mine = $('llmPill');
    var online = isOnline();
    if (mine) {
      mine.textContent = online ? ('在线 · ' + (CFG.model || 'LLM')) : '离线';
      mine.className = 'pill ' + (online ? 'pill-llm-on' : 'pill-llm-off');
      mine.title = online ? ('当前使用 ' + CFG.base) : '未启用在线模型，全部本地计算';
    }
    if (pill && online) {
      pill.innerHTML = '<i></i>本地仿真 + 在线大模型';
    } else if (pill) {
      pill.innerHTML = '<i></i>本地运行 · 无外部 API';
    }
  }

  function isOnline() { return !!(CFG.enabled && isValidKey(CFG.key)); }

  // ============================ 设置窗 ============================
  var modal = null;

  function buildModal() {
    if (modal) return modal;
    modal = document.createElement('div');
    modal.className = 'llm-modal';
    modal.hidden = true;
    modal.innerHTML = '' +
      '<div class="llm-dialog" role="dialog" aria-modal="true">' +
      '  <header>' +
      '    <h3>接入在线大模型</h3>' +
      '    <button class="llm-x" type="button" aria-label="关闭">×</button>' +
      '  </header>' +
      '  <p class="llm-note">大模型在这里只做一件事：<b>看懂你说的话 → 决定调用哪个技能 → 把仿真算出的数字讲成人话</b>。所有数值仍由本地模型计算。</p>' +
      '  <label class="llm-row"><span>服务商</span><select id="llmProvider"></select></label>' +
      '  <label class="llm-row"><span>接口地址</span><input id="llmBase" type="text" spellcheck="false" placeholder="https://api.deepseek.com"></label>' +
      '  <label class="llm-row"><span>模型名</span><input id="llmModel" type="text" spellcheck="false" placeholder="deepseek-chat"></label>' +
      '  <label class="llm-row"><span>API Key</span><input id="llmKey" type="password" spellcheck="false" autocomplete="off" placeholder="sk-..."></label>' +
      '  <p class="llm-keyline" id="llmKeyLine"></p>' +
      '  <p class="llm-warnline" id="llmWarn"></p>' +
      '  <div class="llm-actions">' +
      '    <button id="llmTest" type="button">测试连接</button>' +
      '    <button id="llmClear" type="button" class="ghost">清除 Key</button>' +
      '    <button id="llmSave" type="button" class="primary">保存并启用</button>' +
      '  </div>' +
      '  <p class="llm-foot">Key 只保存在本机浏览器（localStorage），不上传、不写进页面；截图或录屏前请先"清除 Key"。</p>' +
      '</div>';
    document.body.appendChild(modal);

    PROVIDERS.forEach(function (p) {
      var o = document.createElement('option');
      o.value = p.id;
      o.textContent = p.name;
      modal.querySelector('#llmProvider').appendChild(o);
    });

    modal.addEventListener('click', function (e) {
      if (e.target === modal || e.target.classList.contains('llm-x')) closeModal();
    });
    modal.querySelector('#llmProvider').addEventListener('change', function (e) {
      var p = PROVIDERS.find(function (x) { return x.id === e.target.value; });
      if (p && p.base) {
        modal.querySelector('#llmBase').value = p.base;
        modal.querySelector('#llmModel').value = p.model;
      }
    });
    modal.querySelector('#llmKey').addEventListener('input', refreshKeyLine);
    modal.querySelector('#llmTest').addEventListener('click', testConnection);
    modal.querySelector('#llmClear').addEventListener('click', function () {
      modal.querySelector('#llmKey').value = '';
      CFG.key = ''; CFG.enabled = false; saveCfg();
      refreshKeyLine(); updatePill(); setWarn('已清除 Key，当前为离线模式。', 'ok');
    });
    modal.querySelector('#llmSave').addEventListener('click', applyModal);
    return modal;
  }

  function openModal() {
    buildModal();
    modal.hidden = false;
    var p = PROVIDERS.find(function (x) { return x.base && CFG.base && CFG.base.indexOf(x.base.replace(/\/+$/, '')) === 0; });
    modal.querySelector('#llmProvider').value = p ? p.id : 'custom';
    modal.querySelector('#llmBase').value = CFG.base || '';
    modal.querySelector('#llmModel').value = CFG.model || '';
    modal.querySelector('#llmKey').value = CFG.key || '';
    refreshKeyLine();
    setWarn('', '');
    modal.querySelector('#llmKey').focus();
  }

  function closeModal() { if (modal) modal.hidden = true; }

  function refreshKeyLine() {
    var el = modal && modal.querySelector('#llmKeyLine');
    if (!el) return;
    var raw = modal.querySelector('#llmKey').value;
    var k = cleanKey(raw);
    if (!k) { el.textContent = '未填写 Key —— 保持离线模式。'; el.className = 'llm-keyline'; return; }
    if (!isValidKey(k)) {
      el.textContent = '⚠ Key 含中文、全角符号或空白（' + k.length + ' 字符），请重新粘贴。';
      el.className = 'llm-keyline bad';
      return;
    }
    el.textContent = '✓ 格式正常 · ' + k.length + ' 字符 · ' + maskKey(k);
    el.className = 'llm-keyline ok';
  }

  function setWarn(text, kind) {
    var el = modal && modal.querySelector('#llmWarn');
    if (!el) return;
    el.textContent = text || '';
    el.className = 'llm-warnline' + (kind ? ' ' + kind : '');
  }

  function applyModal() {
    var key = cleanKey(modal.querySelector('#llmKey').value);
    var base = String(modal.querySelector('#llmBase').value || '').trim().replace(/\/+$/, '');
    var model = String(modal.querySelector('#llmModel').value || '').trim();

    if (!base) return setWarn('接口地址不能为空。', 'bad');
    if (!model) return setWarn('模型名不能为空。', 'bad');
    if (!key) {
      CFG.enabled = false; CFG.key = ''; CFG.base = base; CFG.model = model;
      saveCfg(); updatePill(); closeModal();
      popBot('已切到<b>离线模式</b>：所有讲解与计算都在本机完成，断网也能演示。');
      return;
    }
    if (!isValidKey(key)) return setWarn('Key 含非法字符，请重新粘贴（不要带中文或全角空格）。', 'bad');

    CFG.key = key; CFG.base = base; CFG.model = model; CFG.enabled = true;
    saveCfg(); updatePill(); closeModal();
    popBot('已启用<b>在线大模型</b>：' + esc(model) + '。现在你说一句人话，它会自己决定调哪几个技能。<br>' +
      '<span class="llm-dim">不确定网络通不通？先问一句"现在什么工况"。失败会自动切回离线。</span>');
  }

  function testConnection() {
    var key = cleanKey(modal.querySelector('#llmKey').value);
    var base = String(modal.querySelector('#llmBase').value || '').trim().replace(/\/+$/, '');
    var model = String(modal.querySelector('#llmModel').value || '').trim();
    if (!isValidKey(key)) return setWarn('请先填写合法的 Key。', 'bad');
    if (!base || !model) return setWarn('接口地址和模型名都要填。', 'bad');

    setWarn('正在连接…', '');
    var ctrl = new AbortController();
    var timer = setTimeout(function () { ctrl.abort(); }, HEALTH_MS);
    var t0 = performance.now();

    fetch(base + '/chat/completions', {
      method: 'POST',
      signal: ctrl.signal,
      headers: { 'Content-Type': 'application/json', 'Authorization': 'Bearer ' + key },
      body: JSON.stringify({
        model: model,
        messages: [{ role: 'user', content: '只回复两个字：可用' }],
        max_tokens: 8
      })
    }).then(function (r) {
      clearTimeout(timer);
      return r.text().then(function (txt) {
        var ms = (performance.now() - t0).toFixed(0);
        if (r.ok) return setWarn('✓ 连接成功 · ' + ms + ' ms · 模型 ' + model, 'ok');
        if (r.status === 401) return setWarn('✗ Key 无效（401）', 'bad');
        if (r.status === 402) return setWarn('✗ 余额不足（402）', 'bad');
        if (r.status === 429) return setWarn('✗ 被限流（429），稍后再试', 'bad');
        setWarn('✗ HTTP ' + r.status + '：' + txt.slice(0, 120), 'bad');
      });
    }).catch(function (e) {
      clearTimeout(timer);
      if (e.name === 'AbortError') return setWarn('✗ 超时（' + HEALTH_MS / 1000 + ' 秒）', 'bad');
      setWarn('✗ 连不上：' + describeError(e) + '（检查网络或跨域策略）', 'bad');
    });
  }

  function popBot(html) {
    pushBot(html);
  }

  // ============================ 注入 UI ============================
  function inject() {
    var bar = qs('.topbar-right');
    if (bar && !$('llmPill')) {
      var pill = document.createElement('span');
      pill.id = 'llmPill';
      pill.className = 'pill pill-llm-off';
      pill.textContent = '离线';
      pill.title = '点击配置在线大模型';
      pill.style.cursor = 'pointer';
      pill.addEventListener('click', openModal);
      bar.appendChild(pill);
    }

    var head = qs('.chat .panel-head');
    if (head && !$('llmGear')) {
      var gear = document.createElement('button');
      gear.id = 'llmGear';
      gear.type = 'button';
      gear.className = 'llm-gear';
      gear.title = '接入在线大模型';
      gear.setAttribute('aria-label', '接入在线大模型');
      gear.innerHTML = '⚙';
      gear.addEventListener('click', openModal);
      var dot = head.querySelector('.dot');
      if (dot && dot.parentNode === head) head.insertBefore(gear, dot);
      else head.appendChild(gear);
    }

    // 追加一排「controller 示范」快捷问句（不动原有 4 个）
    var quick = $('quick');
    if (quick && quick.parentNode && !$('quickLLM')) {
      var box = document.createElement('div');
      box.id = 'quickLLM';
      box.className = 'quick quick-llm';
      ['把推力拉大一点', '夏天高温起飞会怎样', '现在还能再加吗', '把风扇拆开看看'].forEach(function (t) {
        var b = document.createElement('button');
        b.type = 'button';
        b.textContent = t;
        b.addEventListener('click', function () { demoAsk(t); });
        box.appendChild(b);
      });
      quick.parentNode.insertBefore(box, quick.nextSibling);
    }

    updatePill();
  }

  // 统一出口：在线就交给模型，否则交回 app.js 的离线引擎
  function send(text) {
    if (window.AERO_LLM.handle(text)) return;
    if (typeof window.AERO_LOCAL_ASK === 'function') window.AERO_LOCAL_ASK(text);
  }

  // 「一句话指挥发动机」示范按钮：没配 Key 时不要掉进离线兜底的那句"超出知识库"，
  // 而是直接把设置窗打开，让观众知道这个能力需要什么。
  function demoAsk(text) {
    if (isOnline()) { send(text); return; }
    openModal();
    popBot('这句话要交给<b>在线大模型</b>来理解——它会自己拆成"调 N1 → 重算推力/EGT → 检查裕度 → 讲结果"几步。' +
      '<br><span class="llm-dim">在弹窗里填一个 Key（或用本地代理）就能试；不填也不影响离线演示。</span>');
  }

  // ============================ 导出 ============================
  window.AERO_LLM = {
    handle: handle,
    send: send,
    open: openModal,
    close: closeModal,
    isOnline: isOnline,
    config: function () { return { enabled: CFG.enabled, base: CFG.base, model: CFG.model, hasKey: isValidKey(CFG.key) }; },
    tools: function () { return TOOL_SCHEMA.map(function (t) { return t.function.name; }); },
    stats: function () { return JSON.parse(JSON.stringify(stats)); },
    lastError: function () { return lastError; },
    // C1 / C2 接口：供测试、B5 播报窗口与 D 模板复用
    buildStateBlock: buildStateBlock,
    narrateState: buildNarrationFact,
    formatOfflineNarration: formatOfflineNarration,
    lastSnapshot: function () { return lastSnapshot; }
  };

  if (typeof window.addEventListener === 'function') {
    window.addEventListener('aero:state', onStateEvent);
    window.addEventListener('aero:narrate:request', onNarrateRequest);
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', inject);
  } else {
    inject();
  }
})();
