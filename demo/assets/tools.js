/* 航发智擎 · D 模块白名单工具层（tools.js）
 * 纯浏览器 IIFE：window.AERO_TOOLS。
 * 设计要点：
 *   1) 所有工具调用只走 call()，先过 validate()，非法参数 100% 拦截、绝不 throw；
 *   2) 工具不直接碰 DOM，动作由外部 register() 注入（B 的前端、D 的实验室页都能复用）；
 *   3) 每次调用落日志（最多 200 条），供评测与答辩时「指令可回放」。
 * 初稿由 Codex 生成，D 按集成需要做了修正（见文末 CHANGELOG 注释）。
 */
(function () {
  'use strict';

  // ---------- 参数规范（唯一事实来源）----------
  var SPECS = {
    highlight_part: {
      description: '高亮一个发动机部件',
      args: { part: { type: 'enum', required: true, values: ['fan', 'lpc', 'combustor', 'hpt', 'nozzle'] } }
    },
    set_cutaway: {
      description: '开关剖切视图',
      args: {
        enabled: { type: 'boolean', required: true },
        position: { type: 'number', required: false, min: 0, max: 1 }
      }
    },
    set_camera: {
      description: '切换相机机位',
      args: { preset: { type: 'enum', required: true, values: ['overview', 'fan', 'compressor', 'combustor', 'nozzle', 'cutaway'] } }
    },
    set_condition: {
      description: '设置工况（数值或预设），支持 10 维自由量',
      args: {
        n1: { type: 'number', required: false, min: 20, max: 100 },
        h: { type: 'number', required: false, min: 0, max: 11000 },
        ma: { type: 'number', required: false, min: 0, max: 0.85 },
        t4: { type: 'number', required: false, min: 1600, max: 1950 },
        deltaISA: { type: 'number', required: false, min: -20, max: 30 },
        bprScale: { type: 'number', required: false, min: 0.6, max: 1.5 },
        etaFan: { type: 'number', required: false, min: 0.75, max: 1.05 },
        etaComp: { type: 'number', required: false, min: 0.75, max: 1.05 },
        etaTurb: { type: 'number', required: false, min: 0.75, max: 1.05 },
        preset: { type: 'enum', required: false, values: ['idle', 'cruise', 'takeoff', 'reset'] }
      }
    },
    adjust_engine: {
      description: '相对增量调整（“马力大一点”“稍微热一点”），返回 before/after/diff',
      args: {
        deltaN1: { type: 'number', required: false, min: -80, max: 80 },
        deltaH: { type: 'number', required: false, min: -11000, max: 11000 },
        deltaMa: { type: 'number', required: false, min: -0.85, max: 0.85 },
        deltaT4: { type: 'number', required: false, min: -350, max: 350 },
        deltaISA_inc: { type: 'number', required: false, min: -50, max: 50 },
        deltaBprScale: { type: 'number', required: false, min: -0.9, max: 0.9 },
        deltaEtaFan: { type: 'number', required: false, min: -0.3, max: 0.3 },
        deltaEtaComp: { type: 'number', required: false, min: -0.3, max: 0.3 },
        deltaEtaTurb: { type: 'number', required: false, min: -0.3, max: 0.3 }
      }
    },
    adjust_engine_and_simulate: {
      description: 'adjust_engine 的别名（对齐 docs/sim_dof_skills_spec.md 里的 skill 名）',
      args: {
        deltaN1: { type: 'number', required: false, min: -80, max: 80 },
        deltaH: { type: 'number', required: false, min: -11000, max: 11000 },
        deltaMa: { type: 'number', required: false, min: -0.85, max: 0.85 },
        deltaT4: { type: 'number', required: false, min: -350, max: 350 },
        deltaISA_inc: { type: 'number', required: false, min: -50, max: 50 },
        deltaBprScale: { type: 'number', required: false, min: -0.9, max: 0.9 },
        deltaEtaFan: { type: 'number', required: false, min: -0.3, max: 0.3 },
        deltaEtaComp: { type: 'number', required: false, min: -0.3, max: 0.3 },
        deltaEtaTurb: { type: 'number', required: false, min: -0.3, max: 0.3 }
      }
    },
    analyze_sensitivity: {
      description: '灵敏度与安全余量（“还能再加吗”“离超温还差多少”）',
      args: {
        param: { type: 'enum', required: true, values: ['n1', 'h', 'ma', 't4', 'deltaISA', 'bprScale', 'etaFan', 'etaComp', 'etaTurb', 'severity'] },
        step: { type: 'number', required: false }
      }
    },
    run_simulation: { description: '按当前状态跑一次仿真', args: {} },
    inject_fault: {
      description: '注入故障',
      args: {
        fault: { type: 'enum', required: true, values: ['bird_strike', 'fan_damage'] },
        severity: { type: 'number', required: false, min: 0, max: 1 }
      }
    },
    explain: {
      description: '从知识库取一条解释',
      args: { topic: { type: 'enum', required: true, values: ['thrust', 'sfc', 'egt', 'surge', 'turbofan_cycle', 'bird_strike'] } }
    },
    start_step: {
      description: '跳到教学分镜第 N 步',
      args: { index: { type: 'number', required: true, min: 0, max: 4, integer: true } }
    },
    quiz: {
      description: '取一道小测验',
      args: { id: { type: 'string', required: false } }
    }
  };

  var PART_LABELS = { fan: '风扇', lpc: '低压压气机', combustor: '燃烧室', hpt: '高压涡轮', nozzle: '尾喷管' };
  var TOPIC_LABELS = { thrust: '推力', sfc: '耗油率', egt: '排气温度', surge: '喘振裕度', turbofan_cycle: '涡扇循环', bird_strike: '鸟击' };

  // 与 demo/assets/app.js 的预设保持一致（app.js 里 applyPreset）
  var PRESET_CONDITIONS = {
    idle: { n1: 27, h: 0, ma: 0, t4: 1880 },
    cruise: { n1: 82, h: 10668, ma: 0.78, t4: 1820 },
    takeoff: { n1: 100, h: 0, ma: 0.25, t4: 1920 },
    reset: { n1: 85, h: 0, ma: 0.25, t4: 1880 }
  };

  var actions = null;
  var log = [];
  var state = { n1: 85, h: 0, ma: 0.25, t4: 1880, model: 'surrogate', fault: false, severity: 1.0 };

  // ---------- 小工具 ----------
  function hasOwn(obj, key) { return Object.prototype.hasOwnProperty.call(obj, key); }
  function isPlainObject(v) {
    if (v === null || typeof v !== 'object' || Array.isArray(v)) return false;
    // 跨 realm 安全：vm/iframe 里的对象字面量原型与本 realm 不同，不能直接比 Object.prototype
    if (Object.prototype.toString.call(v) !== '[object Object]') return false;
    var proto = Object.getPrototypeOf(v);
    return proto === null || proto === Object.prototype || Object.getPrototypeOf(proto) === null;
  }
  var DANGEROUS = ['__proto__', 'constructor', 'prototype'];
  function clone(v) {
    try {
      if (v === null || typeof v !== 'object') return v;
      if (Array.isArray(v)) return v.map(clone);
      var out = {};
      Object.keys(v).forEach(function (k) {
        if (DANGEROUS.indexOf(k) !== -1) return; // 防原型污染：危险键一律丢弃
        out[k] = clone(v[k]);
      });
      return out;
    } catch (err) {
      return null;
    }
  }
  function fail(reason) { return { ok: false, reason: reason }; }

  // ---------- 校验 ----------
  function checkNumber(name, value, spec) {
    if (typeof value !== 'number' || !isFinite(value)) return name + ' 必须是 number 类型';
    if (spec.integer && Math.floor(value) !== value) return name + ' 必须是整数';
    if (typeof spec.min === 'number' && value < spec.min) return name + ' 小于下限 ' + spec.min;
    if (typeof spec.max === 'number' && value > spec.max) return name + ' 超过上限 ' + spec.max;
    return '';
  }

  function validate(name, args) {
    var spec = SPECS[name];
    if (!spec) return fail('未知工具名：' + name);

    if (args === undefined || args === null) args = {};
    if (!isPlainObject(args)) return fail('参数必须是对象');

    var argSpec = spec.args || {};
    var keys = Object.keys(args);
    var i, key, value, msg;

    // 1) 多余参数
    for (i = 0; i < keys.length; i += 1) {
      if (!hasOwn(argSpec, key = keys[i])) return fail('多余参数：' + key);
    }
    // 2) 必填参数
    var specKeys = Object.keys(argSpec);
    for (i = 0; i < specKeys.length; i += 1) {
      if (argSpec[specKeys[i]].required && !hasOwn(args, specKeys[i])) return fail('缺少必填参数：' + specKeys[i]);
    }
    // 3) 类型与范围
    for (i = 0; i < keys.length; i += 1) {
      key = keys[i];
      value = args[key];
      if (value === undefined) return fail(key + ' 不能为 undefined');
      var def = argSpec[key];
      if (def.type === 'number') {
        msg = checkNumber(key, value, def);
        if (msg) return fail(msg);
      } else if (def.type === 'boolean') {
        if (typeof value !== 'boolean') return fail(key + ' 必须是 boolean');
      } else if (def.type === 'string') {
        if (typeof value !== 'string') return fail(key + ' 必须是 string');
      } else if (def.type === 'enum') {
        if (def.values.indexOf(value) === -1) return fail(key + ' 取值非法：' + value);
      }
    }
    if ((name === 'set_condition' || name === 'adjust_engine' || name === 'adjust_engine_and_simulate') && keys.length === 0) {
      return fail(name + ' 至少要给一个参数');
    }

    var clean = {};
    for (i = 0; i < keys.length; i += 1) clean[keys[i]] = args[keys[i]];
    return { ok: true, args: clean };
  }

  // ---------- 动作层 ----------
  function requireActions() {
    return actions ? { ok: true } : fail('动作层未注册');
  }

  function safeCall(fn, ctx, argv) {
    try {
      if (typeof fn !== 'function') return { ok: true, value: undefined };
      return { ok: true, value: fn.apply(ctx, argv || []) };
    } catch (err) {
      return fail(err && err.message ? err.message : '动作执行失败');
    }
  }

  function updateState(patch) {
    Object.keys(patch).forEach(function (k) { state[k] = patch[k]; });
  }

  function callSetState(patch) {
    if (!actions || typeof actions.setState !== 'function') return { ok: true };
    return safeCall(actions.setState, actions, [clone(patch)]);
  }

  // ---------- 知识库 / 分镜 ----------
  function findKnowledge(topic) {
    var kb = window.AERO_KB;
    if (!kb) return null;
    if (typeof kb.forTopic === 'function') {
      var hit = kb.forTopic(topic);
      if (hit) return hit;
    }
    if (typeof kb.byId === 'function') {
      var byId = kb.byId(topic);
      if (byId) return byId;
    }
    var list = Array.isArray(kb.entries) ? kb.entries : null;
    if (!list) return null;
    for (var i = 0; i < list.length; i += 1) {
      var item = list[i];
      if (!item) continue;
      if (item.id === topic) return item;
      if (Array.isArray(item.tags) && item.tags.indexOf(topic) !== -1) return item;
    }
    return null;
  }

  function getQuiz(id) {
    var quiz = window.AERO_KB && window.AERO_KB.quiz;
    if (!Array.isArray(quiz) || !quiz.length) return null;
    if (!id) return quiz[Math.floor(Math.random() * quiz.length)];
    for (var i = 0; i < quiz.length; i += 1) if (quiz[i].id === id) return quiz[i];
    return null;
  }

  // ---------- 执行 ----------
  function runTool(name, args) {
    var ready, res, patch, i, simArgs;

    // 只读工具（不需要动作层）
    if (name === 'explain') {
      var entry = findKnowledge(args.topic);
      if (!entry) return fail('知识库未加载或没有这个主题');
      return { ok: true, result: { action: '解释·' + TOPIC_LABELS[args.topic], topic: args.topic, entry: clone(entry) } };
    }

    if (name === 'quiz') {
      var q = getQuiz(args.id);
      if (!q) return fail(args.id ? '题目不存在：' + args.id : '知识库未加载');
      return { ok: true, result: { action: '出题', quiz: clone(q) } };
    }

    if (name === 'start_step') {
      var script = window.AERO_SCRIPT;
      if (!script || !Array.isArray(script.steps)) return fail('教学分镜未加载');
      var step = script.steps[args.index];
      if (!step) return fail('分镜步骤不存在：' + args.index);
      if (actions && typeof actions.navigate === 'function') {
        res = safeCall(actions.navigate, actions, ['step', { index: args.index, step: clone(step) }]);
        if (!res.ok) return res;
      }
      return { ok: true, result: { action: '第 ' + (args.index + 1) + ' 步·' + step.title, index: args.index, step: clone(step) } };
    }

    // 以下都需要动作层
    ready = requireActions();
    if (!ready.ok) return ready;

    if (name === 'highlight_part') {
      res = safeCall(actions.highlight, actions, [args.part]);
      if (!res.ok) return res;
      return { ok: true, result: { action: '高亮' + PART_LABELS[args.part], part: args.part } };
    }

    if (name === 'set_cutaway') {
      patch = { cutaway: { enabled: args.enabled } };
      if (hasOwn(args, 'position')) patch.cutaway.position = args.position;
      res = callSetState(patch);
      if (!res.ok) return res;
      return { ok: true, result: { action: args.enabled ? '开启剖切' : '关闭剖切', enabled: args.enabled, position: hasOwn(args, 'position') ? args.position : null } };
    }

    if (name === 'set_camera') {
      if (typeof actions.setCamera === 'function') {
        res = safeCall(actions.setCamera, actions, [args.preset]);
      } else {
        res = callSetState({ camera: args.preset });
      }
      if (!res.ok) return res;
      return { ok: true, result: { action: '机位切到 ' + args.preset, preset: args.preset } };
    }

    if (name === 'set_condition') {
      // 先让动作层落地，成功后再改内部状态（避免界面与镜像状态不同步）
      var numeric = {};
      ['n1', 'h', 'ma', 't4', 'deltaISA', 'bprScale', 'etaFan', 'etaComp', 'etaTurb'].forEach(function (k) { if (hasOwn(args, k)) numeric[k] = args[k]; });
      if (args.preset) {
        if (typeof actions.applyPreset === 'function') {
          res = safeCall(actions.applyPreset, actions, [args.preset]);
        } else {
          res = callSetState(PRESET_CONDITIONS[args.preset]);
        }
        if (!res.ok) return res;
        updateState(PRESET_CONDITIONS[args.preset]);
      }
      if (Object.keys(numeric).length) {
        res = callSetState(numeric);
        if (!res.ok) return res;
        updateState(numeric);
      }
      return { ok: true, result: { action: '设置工况', condition: clone(state), preset: args.preset || '' } };
    }

    if (name === 'adjust_engine' || name === 'adjust_engine_and_simulate') {
      if (typeof actions.adjustEngine === 'function') {
        res = safeCall(actions.adjustEngine, actions, [clone(args)]);
        if (!res.ok) return res;
        return { ok: true, result: { action: '相对增量调整', before: res.value.before, after: res.value.after, diff: res.value.diff } };
      }
      if (!window.AERO_SIM || typeof window.AERO_SIM.adjustAndSimulate !== 'function') return fail('仿真器未加载');
      var base = { n1: state.n1, h: state.h, ma: state.ma, t4: state.t4, model: state.model, fault: state.fault, severity: state.severity };
      res = safeCall(window.AERO_SIM.adjustAndSimulate, window.AERO_SIM, [base, clone(args)]);
      if (!res.ok) return res;
      return { ok: true, result: { action: '相对增量调整', before: res.value.before, after: res.value.after, diff: res.value.diff } };
    }

    if (name === 'analyze_sensitivity') {
      if (typeof actions.analyzeSensitivity === 'function') {
        res = safeCall(actions.analyzeSensitivity, actions, [args.param, args.step]);
        if (!res.ok) return res;
        return { ok: true, result: Object.assign({ action: '灵敏度分析' }, res.value) };
      }
      if (!window.AERO_SIM || typeof window.AERO_SIM.analyzeSensitivity !== 'function') return fail('仿真器未加载');
      var base2 = { n1: state.n1, h: state.h, ma: state.ma, t4: state.t4, model: state.model, fault: state.fault, severity: state.severity };
      res = safeCall(window.AERO_SIM.analyzeSensitivity, window.AERO_SIM, [base2, args.param, args.step]);
      if (!res.ok) return res;
      return { ok: true, result: Object.assign({ action: '灵敏度分析' }, res.value) };
    }

    if (name === 'run_simulation') {
      if (typeof actions.solve === 'function') {
        res = safeCall(actions.solve, actions, [true]);
        if (!res.ok) return res;
        return { ok: true, result: { action: '运行仿真', simulation: clone(res.value) } };
      }
      if (!window.AERO_SIM || typeof window.AERO_SIM.runSimulation !== 'function') return fail('仿真器未加载');
      simArgs = { n1: state.n1, h: state.h, ma: state.ma, t4: state.t4, model: state.model, fault: state.fault, severity: state.severity };
      res = safeCall(window.AERO_SIM.runSimulation, window.AERO_SIM, [simArgs]);
      if (!res.ok) return res;
      return { ok: true, result: { action: '运行仿真', input: clone(simArgs), simulation: clone(res.value) } };
    }

    if (name === 'inject_fault') {
      // 仿真层只认 bird_strike；fan_damage 是给讲解用的「同源故障」
      var simFault = args.fault === 'fan_damage' ? 'bird_strike' : args.fault;
      var severity = hasOwn(args, 'severity') ? args.severity : 1.0;
      res = callSetState({ fault: true, faultId: args.fault, simulationFault: simFault, severity: severity });
      if (!res.ok) return res;
      updateState({ fault: true, faultId: args.fault, simulationFault: simFault, severity: severity });
      return { ok: true, result: { action: '注入' + (args.fault === 'bird_strike' ? '鸟击' : '风扇损伤'), fault: args.fault, severity: severity } };
    }

    return fail('未知工具名：' + name);
  }

  // ---------- 对外 ----------
  function call(name, args) {
    try {
      var checked = validate(name, args);
      if (!checked.ok) {
        pushLog(name, args, false, checked.reason);
        return { ok: false, name: name, args: clone(args || {}), reason: checked.reason };
      }
      var executed = runTool(name, checked.args);
      if (!executed.ok) {
        pushLog(name, checked.args, false, executed.reason);
        return { ok: false, name: name, args: clone(checked.args), reason: executed.reason };
      }
      pushLog(name, checked.args, true, '');
      return { ok: true, name: name, args: clone(checked.args), result: executed.result };
    } catch (err) {
      // 兜底：任何意外都不许把页面炸掉
      pushLog(name, args, false, '内部错误');
      return { ok: false, name: name, args: {}, reason: '内部错误：' + (err && err.message ? err.message : String(err)) };
    }
  }

  function register(next) {
    if (!isPlainObject(next)) return fail('动作层必须是对象');
    actions = next;
    return { ok: true };
  }

  function list() { return Object.keys(SPECS); }

  function pushLog(name, args, ok, reason) {
    log.push({ t: new Date().toISOString(), name: name, args: clone(args || {}), ok: !!ok, reason: reason || '' });
    if (log.length > 200) log.splice(0, log.length - 200);
  }

  function reset() { state = { n1: 85, h: 0, ma: 0.25, t4: 1880, model: 'surrogate', fault: false, severity: 1.0 }; }

  // 冻结 SPECS 与日志条目：防止外部脚本改白名单（校验绕过）
  function deepFreeze(o) {
    if (o && typeof o === 'object') {
      Object.keys(o).forEach(function (k) { deepFreeze(o[k]); });
      Object.freeze(o);
    }
    return o;
  }
  deepFreeze(SPECS);

  window.AERO_TOOLS = {
    SPECS: SPECS,
    call: call,
    validate: validate,
    register: register,
    list: list,
    log: log,
    getLog: function () { return clone(log) || []; },
    state: function () {
      // 优先读前端真实状态（避免镜像状态与界面不同步）
      if (actions && typeof actions.getState === 'function') {
        var live = safeCall(actions.getState, actions, []);
        if (live.ok && live.value) return clone(live.value) || {};
      }
      return clone(state) || {};
    },
    reset: reset
  };

  /* CHANGELOG（D 对 Codex 初稿的修改）
   * 1. explain/quiz 优先走 kb.forTopic / kb.byId（kb.js 提供），避免 turbofan_cycle 查不到；
   * 2. set_condition 有 preset 时不再「applyPreset + setState」双写；
   * 3. 预设数值对齐 app.js 的 applyPreset（27/82/100/85 那组）；
   * 4. inject_fault 通过 setState({fault:true, faultId}) 传，不再把字符串塞进布尔字段；
   * 5. 增加 state()/reset() 便于评测脚本复用；run_simulation 优先 actions.solve(true)。
   */
})();
