/* 航发智擎 · D 模块离线意图路由（router.js）
 * 断网保底：没有大模型也能把 10 类高频问题答出来，且数字只从仿真取。
 * 对外：window.AERO_ROUTER.ask(text) -> {intent, text, calls:[{name,args}], cite:{name,url}|null, refused:bool}
 * 说明：这里返回纯文本，渲染（HTML 转义、气泡样式）交给页面；方便 Node 下直接跑评测。
 */
(function () {
  'use strict';

  var RULES = [
    {
      intent: 'bird_strike',
      // 命中优先级最高：故障演示
      re: /鸟击|撞鸟|吸鸟|鸟撞|飞鸟/,
      handle: function () {
        var before = simulate(false);
        var inj = call('inject_fault', { fault: 'bird_strike' });
        var after = simulate(true);
        var dF = pct(after.F, before.F);
        var dEgt = after.egt - before.egt;
        return {
          text: '鸟击后风扇叶片卷边、断裂，流量和压比同时下降（演示按 6% 流量、4% 压比损失折算）。' +
            '当前工况：推力 ' + fmt(before.F, 1) + ' → ' + fmt(after.F, 1) + ' kN（' + dF + '%），' +
            'EGT ' + fmt(before.egt, 0) + ' → ' + fmt(after.egt, 0) + ' °C（' + (dEgt >= 0 ? '+' : '') + fmt(dEgt, 0) + ' °C），' +
            '风扇喘振裕度 ' + fmt(after.smFan, 1) + '%。处置顺序：收油门降 N1 → 监控 EGT 与振动 → 落地孔探检查叶片。',
          calls: inj.ok ? [{ name: 'inject_fault', args: { fault: 'bird_strike' } }] : [],
          cite: sourceOf('bird_strike')
        };
      }
    },
    {
      intent: 'reset',
      re: /复位|恢复|清除故障|修好/,
      handle: function () {
        call('inject_fault', { fault: 'bird_strike', severity: 0 });
        // 复位：把故障关掉
        var t = window.AERO_TOOLS;
        t.call('set_condition', { preset: 'reset' });
        var r = simulate(true);
        return {
          text: '已复位到健康构型：推力 ' + fmt(r.F, 1) + ' kN、EGT ' + fmt(r.egt, 0) + ' °C、HPC 喘振裕度 ' + fmt(r.smHpc, 1) + '%。',
          calls: [{ name: 'set_condition', args: { preset: 'reset' } }],
          cite: null
        };
      }
    },
    {
      intent: 'preset',
      re: /慢车|巡航|起飞|爬升/,
      handle: function () {
        var name = /慢车/.test(LAST_Q) ? 'idle' : (/巡航/.test(LAST_Q) ? 'cruise' : 'takeoff');
        var label = { idle: '慢车', cruise: '巡航', takeoff: '起飞' }[name];
        call('set_condition', { preset: name });
        var r = simulate(true);
        return {
          text: '已切到' + label + '工况：N1 ' + fmt(presetN1(name), 0) + '%，推力 ' + fmt(r.F, 1) + ' kN、EGT ' +
            fmt(r.egt, 0) + ' °C、SFC ' + fmt(r.sfc, 1) + ' kg/(kN·h)。滑杆和曲线都是同一套模型算出来的。',
          calls: [{ name: 'set_condition', args: { preset: name } }],
          cite: null
        };
      }
    }
  ];

  var PART_HINTS = [
    { k: 'fan', re: /风扇/ },
    { k: 'lpc', re: /低压压气机/ },
    { k: 'combustor', re: /燃烧室/ },
    { k: 'hpt', re: /高压涡轮|涡轮/ },
    { k: 'nozzle', re: /尾喷管|喷管/ }
  ];

  var PART_EFFECT = {
    fan: '风扇流量和压比下降，直接掉推力；EGT 会被动升高，进气畸变还会吃掉喘振裕度。',
    lpc: '低压压气机压比下降，核心机进气不足，推力下降、EGT 升高；严重时与风扇共同喘振。',
    combustor: '出口温度场不均，局部超温，EGT 升高、冒烟；极端情况烧穿火焰筒。',
    hpt: '涡轮做功能力下降，为保持推力只能多供油，EGT 显著升高；叶片蠕变和涂层剥落是主要失效模式。',
    nozzle: '排气速度下降、推力损失；不对称时还会带来偏航力矩。'
  };

  var LAST_Q = '';

  // ---------- 基础设施 ----------
  function hasKB() { return !!(window.AERO_KB && window.AERO_KB.entries); }

  function sourceOf(id) {
    if (!hasKB()) return null;
    var e = window.AERO_KB.byId ? window.AERO_KB.byId(id) : null;
    if (!e) {
      for (var i = 0; i < window.AERO_KB.entries.length; i += 1) {
        if (window.AERO_KB.entries[i].id === id) { e = window.AERO_KB.entries[i]; break; }
      }
    }
    return e && e.source ? e.source : null;
  }

  function fmt(v, d) {
    if (typeof v !== 'number' || !isFinite(v)) return '—';
    return v.toFixed(d);
  }

  function pct(cur, base) {
    if (!base) return '0';
    var p = (cur - base) / base * 100;
    return (p >= 0 ? '+' : '') + p.toFixed(1);
  }

  function presetN1(name) {
    return { idle: 27, cruise: 82, takeoff: 100, reset: 85 }[name] || 85;
  }

  function currentState() {
    if (window.AERO_TOOLS && typeof window.AERO_TOOLS.state === 'function') return window.AERO_TOOLS.state();
    return { n1: 85, h: 0, ma: 0.25, t4: 1880 };
  }

  function call(name, args) {
    if (!window.AERO_TOOLS || typeof window.AERO_TOOLS.call !== 'function') return { ok: false, reason: '工具层未加载' };
    return window.AERO_TOOLS.call(name, args);
  }

  // 仿真：优先直接打 SIM（能精确控制「有故障/无故障」），再退回工具层
  function simulate(withFault) {
    var s = currentState();
    if (window.AERO_SIM && typeof window.AERO_SIM.runSimulation === 'function') {
      var faultId = withFault && s.fault ? (s.faultId || 'bird_strike') : false;
      return window.AERO_SIM.runSimulation({
        n1: s.n1, h: s.h, ma: s.ma, t4: s.t4,
        model: s.model || 'surrogate',
        fault: faultId,
        severity: withFault && s.fault ? (s.severity || 1.0) : 0
      });
    }
    var res = call('run_simulation', {});
    if (res && res.ok && res.result && res.result.simulation) return res.result.simulation;
    return { F: NaN, sfc: NaN, egt: NaN, smHpc: NaN, smFan: NaN };
  }

  function entryAnswer(id, prefix) {
    var kb = window.AERO_KB;
    var e = kb && (kb.byId ? kb.byId(id) : null);
    if (!e) return null;
    // explain 的 topic 是固定枚举，只有白名单内的 id 才能生成工具调用
    var EXPLAIN_TOPICS = ['thrust', 'sfc', 'egt', 'surge', 'turbofan_cycle', 'bird_strike'];
    var calls = EXPLAIN_TOPICS.indexOf(id) !== -1 ? [{ name: 'explain', args: { topic: id } }] : [];
    return {
      text: (prefix || '') + e.body,
      calls: calls,
      cite: e.source
    };
  }

  // ---------- 规则 ----------
  function ask(text) {
    var q = String(text || '').trim();
    LAST_Q = q;
    if (!q) return refused('想请教点什么？可以问推力、EGT、喘振裕度、鸟击，或者直接拖滑杆。');

    // 0) 具体型号 / 真实数据：教学包线外，一律不编数字
    if (/(CFM56|LEAP|PW\d{4}|GEnx|Trent|真实型号|真机|真发动机|实际油耗|实际推力)/i.test(q)) {
      return refused('这是具体型号的真机数据，超出教学知识库的范围，我不能凭印象给数字。可以问我教学模型里的推力/EGT/SFC 是怎么随工况变化的。');
    }

    // 0.5) 10 维自由量相关问题优先（避免被“起飞/省油”等宽词吃掉）
    var special = [
      [/高温|炎热|热天|ΔISA|温差/, 'hot_day_isa'],
      [/涵道比|大涵道/, 'bpr_tradeoff'],
      [/积灰|磨损|结冰|老化|污垢|效率.*(降|掉|下降)/, 'efficiency_loss']
    ];
    for (var si = 0; si < special.length; si += 1) {
      if (special[si][0].test(q)) {
        var sa = entryAnswer(special[si][1]);
        if (sa) return { intent: 'kb:' + special[si][1], text: sa.text, calls: sa.calls, cite: sa.cite, refused: false };
      }
    }

    // 1) 鸟击 / 复位 / 工况
    for (var i = 0; i < 3; i += 1) {
      if (RULES[i].re.test(q)) {
        var r = RULES[i].handle();
        return { intent: RULES[i].intent, text: r.text, calls: r.calls || [], cite: r.cite || null, refused: false };
      }
    }

    // 2) 部件故障：部件名 + 坏/损/故障/失效
    var part = null;
    for (var j = 0; j < PART_HINTS.length; j += 1) if (PART_HINTS[j].re.test(q)) { part = PART_HINTS[j].k; break; }
    if (part && /坏|损|故障|失效|烧|断|打伤/.test(q)) {
      call('highlight_part', { part: part });
      var s = simulate(true);
      var kbEntry = window.AERO_KB && window.AERO_KB.byId ? window.AERO_KB.byId(part === 'fan' ? 'fan_blade_damage' : part) : null;
      return {
        intent: 'part_fault',
        text: (kbEntry ? kbEntry.body + ' ' : '') + PART_EFFECT[part] +
          ' 当前工况：推力 ' + fmt(s.F, 1) + ' kN、EGT ' + fmt(s.egt, 0) + ' °C、HPC 裕度 ' + fmt(s.smHpc, 1) + '%。',
        calls: [{ name: 'highlight_part', args: { part: part } }, { name: 'run_simulation', args: {} }],
        cite: sourceOf('fod') || sourceOf('bird_strike'),
        refused: false
      };
    }

    // 3) 原理 / 故障 / 规章（关键词 → kb id）
    var map = [
      { re: /推力|推重|几吨|多大劲/, id: 'thrust' },
      { re: /耗油|SFC|省油|油量/, id: 'sfc' },
      { re: /喘振.*(处置|怎么办|怎么处理|怎么应对)|(处置|怎么办|怎么处理).*喘振/, id: 'compressor_surge_fault' },
      { re: /EGT|排气温度|超温|温度/, id: 'egt' },
      { re: /喘振|裕度|失速|稳定性/, id: 'surge' },
      { re: /原理|怎么工作|工作过程|涵道比|涡扇/, id: 'fan' },
      { re: /鸟击/, id: 'bird_strike' },
      { re: /FOD|外物/, id: 'fod' },
      { re: /叶片损伤|叶片坏/, id: 'fan_blade_damage' },
      { re: /蠕变/, id: 'creep' },
      { re: /高温|炎热|热天|ΔISA|deltaISA|温差/, id: 'hot_day_isa' },
      { re: /涵道比|大涵道|bpr/i, id: 'bpr_tradeoff' },
      { re: /效率|积灰|磨损|结冰|老化|污垢/, id: 'efficiency_loss' },
      { re: /33\.27/, id: 'ccar33_27' },
      { re: /CCAR|适航|规章|条款/, id: 'ccar33' },
      { re: /数据|来源|真实|精度|准不准|型号/, id: 'teaching_scale' }
    ];
    for (var k = 0; k < map.length; k += 1) {
      if (map[k].re.test(q)) {
        var a = entryAnswer(map[k].id);
        if (a) return { intent: 'kb:' + map[k].id, text: a.text, calls: a.calls, cite: a.cite, refused: false };
      }
    }

    // 4) 能力介绍
    if (/你是谁|能做什么|会什么|介绍/.test(q)) {
      return {
        intent: 'capability',
        text: '我是航发智擎的演示助手：能改工况（N1/高度/Ma/T4）、点部件看说明、注入鸟击看故障链，也能回答推力、EGT、喘振裕度、部件故障这些问题。所有数字都从仿真取，不靠大模型编。',
        calls: [],
        cite: null,
        refused: false
      };
    }

    // 5) 越界：拒答
    return refused('这个问题超出我的教学知识库了，我不能凭印象给数字。可以问我：推力怎么来、EGT 为什么升高、喘振裕度是什么、鸟击会怎样、CCAR-33 是干什么的。');
  }

  function refused(msg) {
    return { intent: 'refuse', text: msg, calls: [], cite: null, refused: true };
  }

  window.AERO_ROUTER = {
    ask: ask,
    rules: RULES.length,
    intents: ['bird_strike', 'reset', 'preset', 'part_fault', 'kb:*', 'capability', 'refuse']
  };
})();
