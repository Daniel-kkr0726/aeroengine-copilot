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
  var TIMEOUT_MS = 12000;      // 单次请求上限
  var HEALTH_MS = 4000;        // 设置窗里「测试连接」的上限
  var MAX_TOOL_ROUNDS = 8;     // 每轮对话最多执行几批工具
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
  var PART_NARRATION_FOCUS = {
    fan: '说明当前风扇直径倍率与进气作用。按 fanSurgeWarning 如实说明风扇喘振告警状态。该告警在裕度低于下限时触发。',
    lpc: '关注压缩作用和当前压比。总压比与高压压气机裕度不可当作低压压气机的局部测量。',
    combustor: '关注燃油流量、T4 与燃烧室热负荷。排气温度 EGT 是不同测站的读数。',
    hpt: '关注涡轮前后温度与热负荷。不能从截面气温推断叶片实际温度或损伤。',
    nozzle: '关注排气和整机推力。整机推力不能归因于喷管单独贡献，EGT 也不是喷口温度。'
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
      var geometry = UI.getGeometryState?.();
      if (geometry?.nozzle.locked) {
        return {
          ok: true, model: 'pycycle_reference', condition: geometry.nozzle.condition,
          performance: geometry.nozzle.performance, geometry: geometry,
          teachingFault: r.fault || null
        };
      }
      return {
        ok: true,
        condition: { n1: n1(st.n1), h: n1(st.h), ma: n1(st.ma), t4: n1(st.t4), fanD: st.fanD },
        fault: r.fault || null,
        severity: r.severity,
        faultImpact: r.faultImpact || null,
        alerts: r.alerts || [],
        model: r.model,
        geometry: geometry,
        performance: { F_kN: n1(r.F), egt_C: n1(r.egt), sfc: n1(r.sfc), smHpc_pct: n1(r.smHpc), smFan_pct: n1(r.smFan) },
        limits: { egt_redline_C: 950, sm_warn_pct: 10 },
        envelope: { n1: [20, 100], h: [0, 11000], ma: [0, 0.85], t4: [1600, 1950] }
      };
    },

    set_fan_diameter: function (a) {
      var UI = window.ENGINE_UI;
      if (!UI) return { ok: false, error: 'ENGINE_UI 未加载' };
      var hasRatio = a?.diameterRatio !== undefined;
      var hasChange = a?.changePercent !== undefined;
      if (hasRatio === hasChange || !Number.isFinite(hasRatio ? a.diameterRatio : a?.changePercent)) {
        return { ok: false, error: '只能提供一个数值参数：diameterRatio 或 changePercent。' };
      }
      var diameterBefore = UI.getState().fanD;
      var ratio = hasRatio ? a.diameterRatio : diameterBefore * (1 + a.changePercent / 100);
      // 去掉相对百分比运算的二进制浮点尾差，再由工况台校验边界。
      var result = SKILLS.set_condition({ fanD: Number(ratio.toPrecision(14)) });
      if (!result.ok) return result;
      return Object.assign(result, { diameterBefore: diameterBefore, diameterAfter: result.applied.fanD });
    },

    set_duct_length: function (a) {
      return window.ENGINE_UI?.setDuctLength?.(a?.lengthMeters) ?? { ok: false, error: '流道实验未加载' };
    },

    set_nozzle_reference: function (a) {
      return window.ENGINE_UI?.setNozzleReference?.(a?.locked) ?? { ok: false, error: '喷口实验未加载' };
    },

    set_nozzle_area: function (a) {
      return window.ENGINE_UI?.setNozzleArea?.(a?.areaPercent) ?? { ok: false, error: '喷口实验未加载' };
    },

    clear_bird_strike: function () {
      return window.ENGINE_UI?.clearBirdStrike?.() ?? { ok: false, error: '故障控制未加载' };
    },

    set_condition: function (a) {
      var UI = window.ENGINE_UI;
      if (!UI) return { ok: false, error: 'ENGINE_UI 未加载' };
      var args = {};
      if (a.n1 !== undefined) args.n1 = a.n1;
      if (a.h !== undefined || a.alt !== undefined) args.h = (a.h !== undefined ? a.h : a.alt);
      if (a.ma !== undefined || a.mach !== undefined) args.ma = (a.ma !== undefined ? a.ma : a.mach);
      if (a.t4 !== undefined) args.t4 = a.t4;
      if (a.fanD !== undefined) args.fanD = a.fanD;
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
      var UI = window.ENGINE_UI;
      if (!UI) return { ok: false, error: '界面模块未加载' };
      var deltas = {};
      if (a.deltaN1 !== undefined) deltas.deltaN1 = a.deltaN1;
      if (a.deltaH !== undefined) deltas.deltaH = a.deltaH;
      if (a.deltaMa !== undefined) deltas.deltaMa = a.deltaMa;
      if (a.deltaT4 !== undefined) deltas.deltaT4 = a.deltaT4;
      if (!Object.keys(deltas).length) return { ok: false, error: '没有给出任何增量' };

      var sim = UI.adjustEngine(deltas);
      if (!sim || sim.ok === false) return { ok: false, error: (sim && sim.error) || '仿真失败' };
      var actual = UI.getResult();

      return {
        ok: true,
        before: { condition: pickCond(sim.before.inputs), F_kN: n1(sim.before.F), egt_C: n1(sim.before.egt) },
        after: { condition: pickCond(actual.inputs), F_kN: n1(actual.F), egt_C: n1(actual.egt), sfc: n1(actual.sfc) },
        diff: {
          F_kN: n1(sim.diff.F), F_pct: n1(sim.diff.F_pct),
          egt_C: n1(sim.diff.egt), sfc: n1(sim.diff.sfc),
          smHpc_pct: n1(sim.diff.smHpc), smFan_pct: n1(sim.diff.smFan)
        },
        clamped: sim.clamped,
        alerts: (actual.alerts || []).map(function (x) { return x.text; })
      };
    },

    // 「还能再加吗」「离超温差多少」
    analyze_safety: function (a) {
      var UI = window.ENGINE_UI, SIM = window.AERO_SIM;
      if (!UI || !SIM) return { ok: false, error: '仿真或界面模块未加载' };
      var st = UI.getState();
      var param = a.param || 'n1';
      var step = (typeof a.step === 'number') ? a.step : undefined;
      var sens = SIM.analyzeSensitivity(st, param, step);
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
      if (a && a.fanD !== undefined &&
          (!Number.isFinite(a.fanD) || a.fanD < 0.90 || a.fanD > 1.10)) {
        return { ok: false, error: '风扇直径须为基准的 0.90—1.10 倍' };
      }
      var preview = !!(a && Object.keys(a).length);
      if (!preview && currentNozzleReference()) return SKILLS.get_engine_state();
      var r = UI.runSimulation(preview ? Object.assign({}, UI.getState(), a) : null);
      if (!r || r.ok === false) return { ok: false, error: (r && r.error) || '求解失败' };
      return {
        ok: true,
        preview: preview,
        condition: pickCond(r.inputs),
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
        ok: true, fault: cur.fault, severity: cur.severity, faultImpact: cur.faultImpact || null,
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
      if (currentNozzleReference()) return SKILLS.get_engine_state();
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
        bird: '教学模型用推力下降、EGT 升高和风扇喘振裕度收窄来示意鸟击的影响。调整仿真工况后，可以在工况台观察这些指标的变化。',
        cycle: '涡扇工作过程：吸气 → 风扇/压气机压缩 → 燃烧室加热 → 涡轮膨胀做功 → 喷管加速排气。外涵冷气流不经过核心机，靠风扇直接加速产生大部分推力。',
        limits: '教学包线：N1 20—100%，高度 0—11000 m，马赫 0—0.85，T4 1600—1950 K。超出范围仿真会自动限幅并给出提示。'
      };
      var key = Object.keys(bank).find(function (k) { return topic.indexOf(k) >= 0; });
      if (!key) return { ok: false, error: '没有这个主题', topics: Object.keys(bank) };
      return { ok: true, topic: key, text: bank[key] };
    }
  };

  function pickCond(i) {
    return { n1: i.n1, h: i.h, ma: i.ma, t4: i.t4, fanD: i.fanD };
  }

  // OpenAI 兼容的 tools schema
  var TOOL_SCHEMA = [
    fn('get_engine_state', '读取当前工况台和几何参数。喷口标准巡航锁定时返回 pyCycle 参考净推力和入口流量。', {}),
    fn('narrate_state', '读取当前发动机结构化状态事实（风险等级、距红线/黄线余量、变化项与提示），用于基于真实状态讲解。', {}),
    fn('set_condition', '把工况设成指定绝对值。观众说"飞到一万米""油门给到 100%"时用。', {
      n1: num('油门/低压转速 N1，百分比，20—100'),
      h: num('高度，米，0—11000'),
      ma: num('马赫数，0—0.85'),
      t4: num('涡轮前温度设定，K，1600—1950'),
      fanD: num('几何实验的风扇直径相对基准的绝对倍率，0.90—1.10')
    }),
    fn('set_fan_diameter', '修改风扇直径并高亮风扇。只提供一个参数。目标为基准的 1.08 倍时用 diameterRatio，较当前增大 8% 时用 changePercent。', {
      diameterRatio: num('相对基准的直径倍率，0.90–1.10', 0.90, 1.10),
      changePercent: num('相对当前直径的带符号百分数，例如 8 或 -5。结果仍须在基准的 0.90–1.10 倍内。')
    }),
    fn('set_duct_length', '调整连接流道长度并高亮流道。返回调整前后的局部压降。', {
      lengthMeters: num('目标长度，单位 m', 0.50, 2.00)
    }, ['lengthMeters']),
    fn('set_nozzle_reference', '锁定或退出喷口标准巡航。切换到锁定态后才能调喉道面积；重复锁定保持已设面积。', {
      locked: { type: 'boolean', description: 'true 锁定 pyCycle 标准巡航，false 回到教学工况' }
    }, ['locked']),
    fn('set_nozzle_area', '设置外涵喷口喉道面积，返回前后参考净推力和入口流量。必须先调用 set_nozzle_reference(locked=true) 或确认已锁定。', {
      areaPercent: num('目标面积占基准面积的百分数。102 表示基准的 102%，不是增量。', 98, 102)
    }, ['areaPercent']),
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
      n1: num('转速 %'), h: num('高度 m'), ma: num('马赫数'), t4: num('T4 K'),
      fanD: num('试算风扇直径相对基准的倍率，0.90—1.10')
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
    fn('clear_bird_strike', '撤销当前模拟鸟击，保留工况和几何参数。用于“取消鸟击”“解除鸟击故障”。', {}),
    fn('start_tour', '开始分步讲解（5 站：风扇/压气机/燃烧室/涡轮/喷管）。', {
      index: num('从第几站开始，0 起')
    }),
    fn('next_step', '进入分步讲解的下一站。', {}),
    fn('explain', '取一段可引用的原理说明（推力/EGT/喘振/鸟击/循环/包线）。', {
      topic: str('主题', ['thrust', 'egt', 'surge', 'bird', 'cycle', 'limits'])
    })
  ];

  function fn(name, desc, props, required) {
    var parameters = { type: 'object', properties: props || {} };
    if (required) parameters.required = required;
    return { type: 'function', function: { name: name, description: desc, parameters: parameters } };
  }
  function num(d, minimum, maximum) {
    return minimum === undefined ? { type: 'number', description: d } : { type: 'number', description: d, minimum: minimum, maximum: maximum };
  }
  function str(d, en) { return { type: 'string', description: d, enum: en }; }

  // ============================ 系统提示词 ============================
  var HIGHLIGHT_GUIDANCE = '主动用 Markdown **加粗**各段最值得读者先看到的短语，如核心结论、关键变化、告警或风险。每段选一到两个重点，保留其余文字为常规样式。';
  var SYSTEM_PROMPT = [
    '你是"航发智擎"的演示助手，身份是一台涡扇发动机教学演示的**操作员**（controller）。',
    '',
    '【铁律】',
    '1. 你只能通过提供的工具去改变发动机和画面，不允许假装已经操作。',
    '2. 你不许自己计算或编造任何数字。推力、EGT、SFC、喘振裕度必须来自工具返回。',
    '3. 用户明确要求改变仿真工况时，调用 set_condition 或 adjust_condition。run_simulation 只试算，不改变工况台。仅提问或假设时不要改工况。',
    '4. 观众用模糊说法（"马力大一点""有点热"）时，用 adjust_condition 给一个合理增量（N1 ±5~8%、T4 ±30~50 K），再用返回的 diff 讲结果。',
    '5. 观众要求越界（N1>100%、高度>11000 m、马赫>0.85）时，不要执行，说明教学包线并给一个包线内的替代方案。',
    '6. 回答用中文，3—5 句，先结论后原因；不要罗列你没做的事。',
    '7. 涉及超温或喘振时，必须报出当前裕度数值。',
    '8. 区分模拟故障与阈值告警。在教学模型里，喘振裕度低于下限才触发对应告警，已注入故障可以和未触发某项告警同时成立。',
    '9. 只处理教学仿真。用户问原理时调用 explain，问当前工况时调用 get_engine_state。不要冒充真机操作或提供真实执行指令。',
    '10. fanD 是几何设定。当前故障只按仿真返回的 fault 字段报告，不能从直径、流量或推力变化推断鸟击。查询状态不调用 inject_fault。',
    '11. 改风扇直径用 set_fan_diameter，改连接流道长度用 set_duct_length。改喷口面积前先确认参考巡航已锁定；未锁定时先调用 set_nozzle_reference(locked=true)，再调用 set_nozzle_area。标准巡航读数使用 pyCycle 参考结果。',
    '12. 用户要求停止、解除或撤销模拟鸟击时调用 clear_bird_strike。保留当前工况和几何，不能用全局复位代替。',
    HIGHLIGHT_GUIDANCE,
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
  var narratorOnlineState = null;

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
    var geometry = window.ENGINE_UI?.getGeometryState?.();
    if (geometry?.nozzle.locked) {
      return '【当前工况台】喷口标准巡航已锁定。' + formatNozzleCondition(geometry.nozzle) +
        '。' + formatNozzleReadouts(geometry.nozzle) + '。';
    }
    var snap = readLiveSnapshot(snapInput);
    if (!snap || !snap.state || !snap.result) return '';
    var st = snap.state, r = snap.result;
    var faultActive = r.fault === 'bird_strike';
    var faultStr = faultActive ? ('模拟鸟击（设定强度 ' + r.severity + ' / 1）') : '未注入故障';
    var lines = [
      '【当前硬件状态（唯一数字来源，严禁编造或估算未出现的数字）】',
      '工况：N1=' + n1(st.n1) + '%，高度=' + n1(st.h) + ' m，马赫=' + n1(st.ma) + '，T4设定=' + n1(st.t4) + ' K，状态=' + faultStr + '，内核=' + (r.model || st.model || 'surrogate'),
      '性能：推力=' + n1(r.F) + ' kN，EGT=' + n1(r.egt) + ' °C（红线 950 °C），SFC=' + n1(r.sfc) + ' kg/(kN·h)，HPC喘振裕度=' + n1(r.smHpc) + '%，风扇裕度=' + n1(r.smFan) + '%（黄线 10%）'
    ];
    if (r.stations && (r.stations.t3C != null || r.stations.t4C != null)) {
      lines.push('截面温度：T3=' + r.stations.t3C + ' °C，T4=' + r.stations.t4C + ' °C，T45=' + r.stations.t45C + ' °C，T5=' + r.stations.t5C + ' °C');
    }
    lines.push('几何设定：风扇直径倍率=' + (st.fanD ?? 1));
    if (geometry) {
      lines.push('流道长度=' + geometry.duct.lengthMeters + ' m；喷口标准巡航未锁定。');
    }
    if (faultActive && r.faultImpact && r.faultImpact.targetPart === 'fan') {
      lines.push('模拟鸟击的局部影响：风扇喘振裕度下降 ' + n1(r.faultImpact.fanSurgeMarginLossPctPoints) + ' 个百分点。');
    }
    if (Array.isArray(snap.alerts)) {
      lines.push('已触发的仿真阈值告警：' + (snap.alerts.length ? snap.alerts.join('；') : '无'));
    }
    lines.push('硬约束：回复中出现的每个数字必须能在以上状态或工具返回中找到；找不到就先调工具。');
    return lines.join('\n');
  }

  function buildNarrationFact(snapInput) {
    var snap = readLiveSnapshot(snapInput);
    if (!snap || !snap.state || !snap.result) return { ok: false, error: '当前无可用仿真状态' };
    var st = snap.state, r = snap.result;
    var faultActive = r.fault === 'bird_strike';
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
      if ((st.fanD ?? 1) !== (ps.fanD ?? 1)) changed.push('风扇直径 ' + (ps.fanD ?? 1) + '×→' + (st.fanD ?? 1) + '×');
      if (faultActive !== (pr.fault === 'bird_strike')) changed.push(faultActive ? '注入鸟击故障' : '故障已清除');
      if (Math.abs((r.F || 0) - (pr.F || 0)) >= 0.5) changed.push('推力 ' + (r.F > pr.F ? '+' : '') + n1(r.F - pr.F) + ' kN');
    }

    var hints = [];
    var risk = 'ok';
    if (faultActive) {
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
      condition: { n1: n1(st.n1), h: n1(st.h), ma: n1(st.ma), t4: n1(st.t4), fanD: st.fanD ?? 1, fault: r.fault || null, model: r.model || st.model || 'surrogate' },
      severity: r.severity ?? 0,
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
    if (c.fanD !== 1) {
      head += '风扇直径为基准的 ' + c.fanD + ' 倍。' + (c.fault ? '' : '当前未注入模拟故障。');
    }
    var body = 'N1 ' + c.n1 + '%、高度 ' + c.h + ' m、Ma ' + c.ma + '，推力 <span class="num">' + p.F_kN + ' kN</span>，EGT <span class="num">' + p.egt_C + ' °C</span>（距红线 ' + h.egt + ' °C），喘振裕度 HPC <span class="num">' + p.smHpc_pct + '%</span> / 风扇 <span class="num">' + p.smFan_pct + '%</span>。';
    var tail = fact.hints && fact.hints.length ? ' ' + esc(fact.hints[0]) + '。' : '';
    return '<p>' + head + body + tail + '</p>';
  }

  function narrationStateKey(fact) {
    return JSON.stringify([fact.condition, fact.severity, fact.performance, fact.stations]);
  }

  // 无故障时只丢弃"断言存在损伤/鸟击"的整句；带否定的句子要保留，
  // 否则模型写一句"不能据此判断叶片损伤"就会被整段丢掉，部件卡显示"在线讲解暂不可用"。
  var NARRATION_DAMAGE = /(?:风扇|叶片|压气机|涡轮|发动机|核心机)[^。；;\n]{0,10}(?:受损|损伤|断裂|故障)/;
  var NARRATION_BIRD = /鸟击|撞鸟|吸鸟|鸟撞|鸟类撞击|bird\s*strike|异物(?:撞击|吸入)/i;
  var NARRATION_NEGATION = /不|未|无|非|没有|并非|避免|防止|切勿|不要/;

  function narrationSentenceAssertsDamage(sentence) {
    var hit = sentence.match(NARRATION_DAMAGE) || sentence.match(NARRATION_BIRD);
    if (!hit) return false;
    return !NARRATION_NEGATION.test(sentence.slice(0, hit.index));
  }

  function readNarrationText(data, fault) {
    var content = data?.choices?.[0]?.message?.content;
    var text = typeof content === 'string' ? content.trim() : '';
    if (!text || fault === 'bird_strike') return text;
    return text.split(/(?<=[。；;!?！？\n])/).filter(function (sentence) {
      return !narrationSentenceAssertsDamage(sentence);
    }).join('').trim();
  }

  function refreshNarratorOffline(snap) {
    var nar = window.AERO_NARRATOR;
    if (narratorBusy || !nar || typeof nar.render !== 'function') return;
    if (typeof nar.isOpen === 'function' && !nar.isOpen()) return;
    var nozzle = currentNozzleReference();
    if (nozzle) {
      nar.render(renderRich(formatNozzleCondition(nozzle) + '。' + formatNozzleReadouts(nozzle) + '。'),
        { src: 'offline', calls: ['get_engine_state'] });
      return;
    }
    var fact = buildNarrationFact(snap);
    if (narratorOnlineState === narrationStateKey(fact)) return;
    narratorOnlineState = null;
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

  // 只有用户点击会调用在线 API，后台状态同步继续使用本地播报。
  async function onNarrateRequest() {
    var nar = window.AERO_NARRATOR;
    if (!nar || typeof nar.render !== 'function' || narratorBusy) return;
    var nozzle = currentNozzleReference();
    if (nozzle) {
      if (typeof nar.open === 'function') nar.open();
      refreshNarratorOffline();
      return;
    }
    var fact = buildNarrationFact();
    if (typeof nar.open === 'function') nar.open();
    narratorOnlineState = null;
    if (!isOnline() || !fact.ok) {
      nar.render(formatOfflineNarration(fact), { src: 'offline', calls: ['narrate_state'] });
      return;
    }
    narratorBusy = true;
    if (typeof nar.busy === 'function') nar.busy(true);

    var requestedState = narrationStateKey(fact);
    var stateBlock = buildStateBlock();
    var msgs = [
      { role: 'system', content: SYSTEM_PROMPT },
      { role: 'system', content: stateBlock },
      { role: 'user', content: '请根据以下结构化事实，用 2—3 句中文播报工况、几何设定和安全余量。fault 为 null 时省略模拟故障描述。不要调用工具：' + JSON.stringify(fact) }
    ];

    try {
      var data = await chat(msgs, TIMEOUT_MS, true);
      var current = buildNarrationFact();
      var text = readNarrationText(data, fact.condition.fault);
      if (text && current.ok && narrationStateKey(current) === requestedState) {
        nar.render(renderRich(text), { src: 'llm', model: CFG.model, calls: ['narrate_state'] });
        narratorOnlineState = requestedState;
        return;
      }
      nar.render(formatOfflineNarration(current), { src: 'offline', calls: ['narrate_state'] });
    } catch (error) {
      nar.render(formatOfflineNarration(buildNarrationFact()) +
        '<p class="muted">在线讲解暂不可用（' + esc(describeError(error)) + '）。</p>',
        { src: 'offline', calls: ['narrate_state'] });
    } finally {
      narratorBusy = false;
      if (typeof nar.busy === 'function') nar.busy(false);
    }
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
    }).finally(function () {
      clearTimeout(timer);
    });
  }

  async function requestPartNarration(part, result) {
    if (!isOnline() || PART_LIST.indexOf(part) < 0 || !result || !result.ok) {
      throw new Error('部件讲解需要在线模型和有效仿真状态');
    }

    var alerts = result.alerts || [];
    var facts = {
      inputs: result.inputs,
      model: result.model,
      fault: result.fault,
      severity: result.severity,
      faultImpact: result.faultImpact || null,
      stationsC: result.stations,
      thrustKN: result.F,
      egtC: result.egt,
      fuelFlowKgPerSec: result.mf,
      bypassRatio: result.bpr,
      fanPressureRatio: result.fpr,
      overallPressureRatio: result.opr,
      fanSurgeMarginPct: result.smFan,
      fanSurgeWarning: alerts.some(function (alert) { return alert.code === 'FAN_SURGE_LOW'; }),
      hpcSurgeMarginPct: result.smHpc,
      teachingLimits: window.AERO_SIM.LIMITS,
      alerts: alerts
    };
    var data = await chat([
      {
        role: 'system',
        content: '你是涡扇发动机教学演示的讲解员。只依据给出的教学仿真状态，用两句简短中文讲解当前部件及其告警。fanD 是风扇直径倍率。故障以 fault 字段为准，fault 为空时只讲当前工况和几何设定。' +
          (result.fault === 'bird_strike' ? '模拟鸟击强度是仿真设定，裕度下降是模型计算的影响。' : '') +
          '读数由卡片单独展示，无需复述具体数值。不要推断实际叶片损伤，也不要提供真机操作处置建议。' + HIGHLIGHT_GUIDANCE
      },
      {
        role: 'user',
        content: '当前部件：' + PART_ALIAS[part] + '。' + PART_NARRATION_FOCUS[part] + '\n当前教学仿真：' + JSON.stringify(facts)
      }
    ], TIMEOUT_MS, true);
    var text = readNarrationText(data, result.fault);
    if (!text) throw new Error('模型未返回可用的部件讲解');
    return text;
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

  var CONDITION_FIELDS = [
    ['n1', 'N1', 0, '%'], ['h', '高度', 0, ' m'], ['ma', '马赫数', 2, ''], ['t4', 'T4', 0, ' K'],
    ['fanD', '风扇直径', 2, '×']
  ];
  var MUTATION_TOOLS = {
    set_condition: true, adjust_condition: true, inject_fault: true, clear_bird_strike: true,
    set_fan_diameter: true, set_duct_length: true, set_nozzle_reference: true, set_nozzle_area: true
  };
  var TOOL_LABELS = {
    set_condition: '设置工况', adjust_condition: '调整工况', inject_fault: '模拟鸟击',
    set_fan_diameter: '调整风扇直径', set_duct_length: '调整流道长度',
    set_nozzle_reference: '喷口标准巡航', set_nozzle_area: '调整喷口面积', clear_bird_strike: '撤销鸟击',
    set_camera: '切换机位', set_cutaway: '切换剖面', highlight_part: '高亮部件',
    start_tour: '开始分步讲解', next_step: '切换讲解步骤', get_engine_state: '读取工况',
    narrate_state: '读取状态', explain: '查询原理', run_simulation: '仿真求解', analyze_safety: '计算余量'
  };

  function readPanelResult() {
    var UI = window.ENGINE_UI;
    return UI ? UI.getResult() : null;
  }

  function currentNozzleReference() {
    var nozzle = window.ENGINE_UI?.getGeometryState?.()?.nozzle;
    return nozzle?.locked ? nozzle : null;
  }

  function formatNozzleCondition(nozzle) {
    var c = nozzle.condition;
    return 'pyCycle 参考涡扇，' + c.altitudeFt + ' ft，Ma ' + c.mach.toFixed(2) + '，T4 ' + c.t4K + ' K';
  }

  function formatNozzleReadouts(nozzle) {
    return '喉道面积 ' + nozzle.areaPercent.toFixed(1) + '%，参考净推力 ' +
      nozzle.performance.netThrustKN.toFixed(2) + ' kN，整机入口流量 ' +
      nozzle.performance.inletFlowKgPerSec.toFixed(2) + ' kg/s';
  }

  function mentionsBirdStrikeClear(text) {
    return /(?:撤销|取消|清除|解除|关闭|关掉|停止|移除|退出).{0,15}(?:鸟击|撞鸟|吸鸟|故障)|(?:鸟击|撞鸟|吸鸟|故障).{0,15}(?:撤销|取消|清除|解除|关闭|关掉|停止|移除|退出)|恢复(?:正常|健康)|(?:undo|clear|cancel|remove|stop).{0,24}bird[ -]?strike/i.test(text);
  }

  function isBirdStrikeClearRequest(text) {
    return mentionsBirdStrikeClear(text) &&
      !/(如何|怎么|怎样|是否已|有没有|是否支持|how (?:to|do)).{0,12}(撤销|取消|清除|解除|关闭|关掉|停止|移除|退出|undo|clear|cancel|remove)|(?:撤销|清除|取消|解除).{0,10}(?:了吗|了么)/i.test(text);
  }

  function formatCondition(inputs) {
    return CONDITION_FIELDS.filter(function (field) {
      return Number.isFinite(inputs[field[0]]);
    }).map(function (field) {
      return field[1] + ' ' + inputs[field[0]].toFixed(field[2]) + field[3];
    }).join('，');
  }

  function formatChange(entry) {
    var before = entry.before, after = entry.after;
    var changes = CONDITION_FIELDS.filter(function (field) {
      return before.inputs[field[0]] !== after.inputs[field[0]];
    }).map(function (field) {
      return field[1] + ' ' + before.inputs[field[0]] + ' → ' + after.inputs[field[0]] + field[3];
    });
    if (before.fault !== after.fault || before.severity !== after.severity) {
      changes.push(after.fault ? '模拟鸟击强度 ' + after.severity + ' / 1' : '已清除模拟鸟击');
    }
    var change = changes.length ? '已同步工况台：' + changes.join('，') : '目标值与当前工况相同，工况台数值没有变化';
    if (entry.out.clamped && entry.out.clamped.length) change += '。' + entry.out.clamped.join('；');
    return change + '。';
  }

  function groundedReply(trace, notice) {
    var lines = notice ? [notice] : [];
    if (trace.length && !trace.some(function (entry) { return entry.before && entry.after; })) {
      lines.push('**本轮没有已确认的工况调整**。');
    }
    trace.forEach(function (entry) {
      var label = TOOL_LABELS[entry.name] || '未知工具';
      var out = entry.out;
      if (!out || !out.ok) {
        lines.push('**' + label + '未完成**。' + (out?.error || '详情见决策轨迹。'));
      } else if (entry.name === 'set_duct_length') {
        lines.push('**' + label + '** · 长度 ' + out.before.lengthMeters.toFixed(2) + ' → ' +
          out.after.lengthMeters.toFixed(2) + ' m，局部压降 ' + out.before.pressureLossPa.toFixed(1) +
          ' → ' + out.after.pressureLossPa.toFixed(1) + ' Pa。');
      } else if (entry.name === 'set_nozzle_reference') {
        lines.push(out.after.locked ? '**喷口标准巡航已锁定** · ' + formatNozzleCondition(out.after) + '。' : '**已回到教学工况** · 喷口面积已锁定。');
      } else if (entry.name === 'set_nozzle_area') {
        lines.push('**' + label + '** · 喉道面积 ' + out.before.areaPercent.toFixed(1) + ' → ' +
          out.after.areaPercent.toFixed(1) + '%，参考净推力 ' + out.before.performance.netThrustKN.toFixed(2) +
          ' → ' + out.after.performance.netThrustKN.toFixed(2) + ' kN，整机入口流量 ' +
          out.before.performance.inletFlowKgPerSec.toFixed(2) + ' → ' +
          out.after.performance.inletFlowKgPerSec.toFixed(2) + ' kg/s。');
      } else if (entry.name === 'clear_bird_strike') {
        lines.push(out.changed ? '**已撤销模拟鸟击** · 保留原工况与几何。' : '**当前未注入模拟鸟击**。');
      } else if (entry.before && entry.after) {
        lines.push('**' + label + '** · ' + formatChange(entry));
      } else if (entry.name === 'run_simulation' && out.preview) {
        lines.push('**假设工况试算（未应用到工况台）** · ' + formatCondition(out.condition) +
          '；推力 ' + out.F_kN.toFixed(1) + ' kN，EGT ' + out.egt_C.toFixed(1) + ' °C，SFC ' + out.sfc.toFixed(1) + ' kg/(kN·h)。');
      } else if (entry.name === 'analyze_safety') {
        var margins = out.safetyMargins;
        lines.push('**试算时的阈值余量（负值表示越线）** · EGT ' + margins.egtToRedlineC.toFixed(1) +
          ' °C，HPC 喘振裕度 ' + margins.smHpcToWarn.toFixed(1) + ' 个百分点，风扇 ' + margins.smFanToWarn.toFixed(1) + ' 个百分点。');
        lines.push('**试算变化（未应用）** · 推力变化 ' + out.responseDelta.F.toFixed(1) +
          ' kN，EGT 变化 ' + out.responseDelta.egt.toFixed(1) + ' °C。');
      } else if (entry.name === 'explain') {
        lines.push('**原理说明** · ' + out.text);
      } else if (!['get_engine_state', 'narrate_state', 'run_simulation'].includes(entry.name)) {
        lines.push('**' + label + '已完成**。');
      }
    });

    var nozzle = currentNozzleReference();
    if (nozzle) {
      lines.push('**当前工况台 · 标准巡航** · ' + formatNozzleCondition(nozzle) + '。');
      lines.push('**当前参考读数** · ' + formatNozzleReadouts(nozzle) + '。');
      return lines.join('\n');
    }
    var r = readPanelResult();
    if (r && r.ok) {
      lines.push('**当前工况台** · ' + formatCondition(r.inputs) + '。');
      lines.push('**当前仿真读数** · 推力 ' + r.F.toFixed(1) + ' kN，EGT ' + r.egt.toFixed(0) +
        ' °C，SFC ' + r.sfc.toFixed(1) + ' kg/(kN·h)，HPC 喘振裕度 ' + r.smHpc.toFixed(1) +
        '%，风扇喘振裕度 ' + r.smFan.toFixed(1) + '%。');
      if (r.fault === 'bird_strike') lines.push('**模拟鸟击仍生效** · 设定强度 ' + r.severity + ' / 1。');
      if (r.alerts.length) lines.push('**当前阈值告警** · ' + r.alerts.map(function (alert) { return alert.text; }).join('；') + '。');
    }
    return lines.join('\n');
  }

  function run(text) {
    busy = true;
    setBusy(true);
    pushUser(text);
    var bubble = typingBubble();
    var trace = [];
    var retriedWithoutTools = false;
    var t0 = performance.now();

    // C1：在每轮 messages 的 system 之后动态注入实时硬件状态块（不改动 SYSTEM_PROMPT 常量）
    var messages = [{ role: 'system', content: SYSTEM_PROMPT }];
    var stateBlock = buildStateBlock();
    if (stateBlock) messages.push({ role: 'system', content: stateBlock });
    messages = messages
      .concat(history.slice(-HISTORY_TURNS * 2))
      .concat([{ role: 'user', content: text }]);

    (function round(toolRounds) {
      if (toolRounds >= MAX_TOOL_ROUNDS) {
        finish(groundedReply(trace, '**已达到工具调用上限**。以下是本轮已核实的结果。'));
        return;
      }
      chat(messages).then(function (data) {
        var choice = data && data.choices && data.choices[0];
        var msg = choice && choice.message;
        if (msg && msg.tool_calls && msg.tool_calls.length) {
          messages.push(Object.assign({}, msg, { content: null }));
          msg.tool_calls.forEach(function (call) {
            var name = call.function && call.function.name;
            var args = safeParse(call.function && call.function.arguments);
            var impl = Object.hasOwn(SKILLS, name) ? SKILLS[name] : null;
            var before = Object.hasOwn(MUTATION_TOOLS, name) ? readPanelResult() : null;
            var started = performance.now();
            var out;
            if (!impl) {
              out = { ok: false, error: '未授权的技能：' + name };
            } else if (name === 'inject_fault' && (!/鸟击|撞鸟|吸鸟|鸟撞|bird[ -]?strike/i.test(text) || mentionsBirdStrikeClear(text))) {
              out = { ok: false, error: '需要用户明确提出鸟击演示' };
            } else if (name === 'clear_bird_strike' && !isBirdStrikeClearRequest(text)) {
              out = { ok: false, error: '请明确要求撤销模拟鸟击。' };
            } else {
              try { out = impl(args); }
              catch (e) { out = { ok: false, error: '技能执行异常：' + (e && e.message) }; }
            }
            var ms = performance.now() - started;
            trace.push({ name: name, args: args, out: out, ms: ms,
              before: before, after: before && out && out.ok ? readPanelResult() : null });
            stats.calls++;

            messages.push({
              role: 'tool',
              tool_call_id: call.id,
              content: JSON.stringify(out).slice(0, 4000)
            });
          });
          round(toolRounds + 1);
          return;
        }

        if (!trace.length && !retriedWithoutTools) {
          retriedWithoutTools = true;
          messages.push({ role: 'user', content: '上一轮没有工具调用。请根据我最初的请求选择对应工具。修改几何用对应的几何工具，喷口先锁定标准巡航，撤销鸟击用 clear_bird_strike。读取工况用 get_engine_state。' });
          round(toolRounds);
          return;
        }
        finish(groundedReply(trace, trace.length ? '' : '**本轮没有执行工具**，AI 未修改工况台。若需调整，请明确要改的参数或目标。'));
      }).catch(function (e) {
        var why = describeError(e);
        lastError = why;
        var notice = trace.length
          ? '**在线模型中途断开**。以下是已执行的工具结果。'
          : '**在线模型不可用**，本轮未执行工具。';
        finish(groundedReply(trace, notice));
      });
    })(0);

    function finish(content) {
      if (bubble) bubble.remove();
      var calls = trace.map(function (t) { return t.name + '()'; });
      pushBot(renderRich(content), { calls: calls, trace: trace.length ? trace : null });
      history.push({ role: 'user', content: text });
      history.push({ role: 'assistant', content: content });
      stats.turns++;
      var dt = performance.now() - t0;
      stats.avgMs = stats.turns === 1 ? dt : (stats.avgMs * (stats.turns - 1) + dt) / stats.turns;
      busy = false;
      setBusy(false);
      updatePill();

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
    mentionsBirdStrikeClear: mentionsBirdStrikeClear,
    isBirdStrikeClearRequest: isBirdStrikeClearRequest,
    send: send,
    open: openModal,
    close: closeModal,
    isOnline: isOnline,
    requestPartNarration: requestPartNarration,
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
