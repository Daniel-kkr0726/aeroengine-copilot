/* 航发智擎 · 统一仿真引擎模块 v2 (Role C: 仿真 / 数据 / 代理模型)
 * 职责：
 *   1. 提供 0D 教学级双轴涡扇循环模型与离线多项式代理模型的统一调用入口 runSimulation()；
 *   2. 开放 10 个可即时计算的自由量（4 基础工况 + 5 环境/构型/健康扩展 + 1 故障严重度），
 *      基础 4 维走多项式代理，动到扩展自由量时自动无缝切 0D 循环微秒级求解；
 *   3. 提供面向 LLM Controller / Skills 的高级接口：
 *      - adjustAndSimulate(base, deltas)：响应“马力大一点”“稍微热一点”等相对增量提问，返回 before/after/diff；
 *      - analyzeSensitivity(base, param, delta)：返回距红线/黄线安全余量与局部敏感度；
 *      - DOF_CATALOG：可直接喂给 LLM 的 10 维自由量元数据清单；
 *   4. 零外部依赖，支持浏览器 file:// 直接运行及 Node.js 自动化测试。
 *
 * 说明：所有性能数字来自教学量级简化模型，不是真实型号数据。
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) {
    module.exports = factory(root);
  } else {
    root.AERO_SIM = factory(root);
  }
})(typeof globalThis !== 'undefined' ? globalThis : (typeof window !== 'undefined' ? window : this), function (root) {
  'use strict';

  // ============================================================
  // 1. 常量、10 维自由量包线、三工况与故障参数表
  // ============================================================

  const R_GAS = 287.05;
  const CP = 1004.5;
  const GAMMA = 1.4;
  const LHV = 43.0e6;

  const ENVELOPE = {
    // 4 个基础运行工况自由量（多项式代理 + 0D 循环均支持）
    n1: [20, 100],
    h: [0, 11000],
    ma: [0, 0.85],
    t4: [1600, 1950],
    // 6 个环境 / 构型 / 部件健康扩展自由量（偏离默认值时自动切 0D 循环微秒级精确计算）
    deltaISA: [-20, 30],
    bprScale: [0.6, 1.5],
    fanD: [0.7, 1.3],
    etaFan: [0.75, 1.05],
    etaComp: [0.75, 1.05],
    etaTurb: [0.75, 1.05],
    // 1 个故障严重度自由量
    severity: [0, 1]
  };

  const DEFAULTS = {
    n1: 85,
    h: 0,
    ma: 0.25,
    t4: 1880,
    deltaISA: 0,
    bprScale: 1.0,
    fanD: 1.0,
    etaFan: 1.0,
    etaComp: 1.0,
    etaTurb: 1.0,
    model: 'surrogate',
    fault: false,
    severity: 1.0
  };

  // 面向 D (LLM Controller / Skills) 的标准自由量目录
  const DOF_CATALOG = [
    { key: 'n1', name: '油门 / 低压转子转速', unit: '%', range: ENVELOPE.n1, default: 85, category: 'operating', examples: ['马力大一点', '推满油门', '降到慢车'] },
    { key: 'h', name: '飞行高度', unit: 'm', range: ENVELOPE.h, default: 0, category: 'operating', examples: ['飞高一点', '爬升到一万米', '海平面起飞'] },
    { key: 'ma', name: '飞行马赫数', unit: 'Ma', range: ENVELOPE.ma, default: 0.25, category: 'operating', examples: ['飞快一点', '0.78马赫巡航', '地面静止'] },
    { key: 't4', name: '涡轮前最高温度设定', unit: 'K', range: ENVELOPE.t4, default: 1880, category: 'operating', examples: ['燃烧室稍微热一点', '提高热负荷', '降低涡轮前温度'] },
    { key: 'deltaISA', name: '环境大气温差 (ΔISA)', unit: '°C', range: ENVELOPE.deltaISA, default: 0, category: 'environment', examples: ['夏天大热天起飞', '极寒天气', '环境温度高20度'] },
    { key: 'bprScale', name: '涵道比构型倍率', unit: '×', range: ENVELOPE.bprScale, default: 1.0, category: 'design', examples: ['把风扇做大一点', '改成大涵道比省油构型', '低涵道比军用趋势'] },
    { key: 'fanD', name: '风扇直径倍率（C3 几何验证）', unit: '×', range: ENVELOPE.fanD, default: 1.0, category: 'design', examples: ['把风扇直径加大8%', '缩小进气口径'] },
    { key: 'etaFan', name: '风扇气动效率倍率', unit: '×', range: ENVELOPE.etaFan, default: 1.0, category: 'health', examples: ['风扇轻微磨损', '叶片结冰效率下降', '升级高效风扇'] },
    { key: 'etaComp', name: '压气机气动效率倍率', unit: '×', range: ENVELOPE.etaComp, default: 1.0, category: 'health', examples: ['压气机积灰老化', '压气机叶片脏污'] },
    { key: 'etaTurb', name: '涡轮气动效率倍率', unit: '×', range: ENVELOPE.etaTurb, default: 1.0, category: 'health', examples: ['涡轮热端轻微烧蚀', '热端冷却变差'] },
    { key: 'severity', name: '鸟击故障严重度', unit: '0-1', range: ENVELOPE.severity, default: 0, category: 'fault', examples: ['轻微撞鸟', '严重鸟击', '恢复健康'] }
  ];

  const LIMITS = {
    egtRedline: 950,   // °C 排气温度红线（教学演示阈值）
    smWarn: 10         // % 喘振裕度黄线（教学演示阈值）
  };

  const PRESETS = {
    idle: {
      id: 'idle',
      name: '地面慢车',
      n1: 27, h: 0, ma: 0, t4: 1880, deltaISA: 0, bprScale: 1, fanD: 1, etaFan: 1, etaComp: 1, etaTurb: 1,
      fault: false, severity: 0,
      note: '海平面静止低转速，维持压气机稳定与附件供电，推力最小、裕度最高'
    },
    cruise: {
      id: 'cruise',
      name: '高空巡航',
      n1: 82, h: 10668, ma: 0.78, t4: 1820, deltaISA: 0, bprScale: 1, fanD: 1, etaFan: 1, etaComp: 1, etaTurb: 1,
      fault: false, severity: 0,
      note: '约 35000 ft / Ma 0.78 典型巡航点，高空空气稀薄使推力下降，但耗油率较优'
    },
    takeoff: {
      id: 'takeoff',
      name: '海平面起飞',
      n1: 100, h: 0, ma: 0.25, t4: 1920, deltaISA: 0, bprScale: 1, fanD: 1, etaFan: 1, etaComp: 1, etaTurb: 1,
      fault: false, severity: 0,
      note: '满油门大推力工况，推力最大，同时 EGT 升高、喘振裕度收窄'
    },
    bird: {
      id: 'bird',
      name: '起飞鸟击',
      n1: 85, h: 1200, ma: 0.32, t4: 1900, deltaISA: 0, bprScale: 1, fanD: 1, etaFan: 1, etaComp: 1, etaTurb: 1,
      fault: 'bird_strike', severity: 1.0,
      note: '起飞爬升段风扇遭遇鸟击，风扇效率与流量下降，导致推力骤降、EGT 上升、风扇裕度收窄'
    },
    reset: {
      id: 'reset',
      name: '健康复位',
      n1: 85, h: 0, ma: 0.25, t4: 1880, deltaISA: 0, bprScale: 1, fanD: 1, etaFan: 1, etaComp: 1, etaTurb: 1,
      fault: false, severity: 0,
      note: '恢复健康构型与默认演示工况'
    }
  };

  const FAULTS = {
    bird_strike: {
      id: 'bird_strike',
      name: '风扇鸟击损伤',
      targetPart: 'fan',
      thrustLossRatio: 0.20,
      egtDeltaC: 60,
      smFanDelta: -9,
      smHpcDelta: -3,
      mfLossRatio: 0.03,
      basis: '方向依据 NASA Glenn / CCAR-33.76 / NTSB 公开鸟击机理（推力降、EGT 升、裕度降）；幅值为教学演示假设'
    }
  };

  // ============================================================
  // 2. 高精度计时与包线校验
  // ============================================================

  function nowMs() {
    if (typeof performance !== 'undefined' && typeof performance.now === 'function') {
      return performance.now();
    }
    return Date.now();
  }

  function round1(val) {
    if (typeof val !== 'number' || !Number.isFinite(val)) return null;
    return Math.round(val * 10) / 10;
  }

  function getSurrogateData(customSurrogate) {
    return customSurrogate || (root && root.SURROGATE) || null;
  }

  function parseFinite(val, fallback) {
    if (val === undefined || val === null || val === '') return { value: fallback, invalid: false, defaulted: true };
    const num = Number(val);
    if (!Number.isFinite(num)) return { value: fallback, invalid: true, defaulted: false };
    return { value: num, invalid: false, defaulted: false };
  }

  function hasExtendedDof(inputs) {
    return (
      Math.abs(inputs.deltaISA) > 1e-9 ||
      Math.abs(inputs.bprScale - 1.0) > 1e-9 ||
      Math.abs(inputs.fanD - 1.0) > 1e-9 ||
      Math.abs(inputs.etaFan - 1.0) > 1e-9 ||
      Math.abs(inputs.etaComp - 1.0) > 1e-9 ||
      Math.abs(inputs.etaTurb - 1.0) > 1e-9
    );
  }

  /**
   * 规范化并校验仿真输入，返回限幅后的合法参数与中文警告列表。
   */
  function normalizeParams(raw) {
    const src = (raw && typeof raw === 'object') ? raw : {};
    const warnings = [];
    let clamped = false;

    const rawN1Input = src.n1 !== undefined ? src.n1 : src.N1;
    const rawHInput = src.h !== undefined ? src.h : (src.alt !== undefined ? src.alt : src.H);
    const rawMaInput = src.ma !== undefined ? src.ma : (src.mach !== undefined ? src.mach : src.Ma);
    const rawT4Input = src.t4 !== undefined ? src.t4 : (src.T4 !== undefined ? src.T4 : undefined);

    const pN1 = parseFinite(rawN1Input, DEFAULTS.n1);
    const pH = parseFinite(rawHInput, DEFAULTS.h);
    const pMa = parseFinite(rawMaInput, DEFAULTS.ma);
    const pT4 = parseFinite(rawT4Input, DEFAULTS.t4);
    const pIsa = parseFinite(src.deltaISA !== undefined ? src.deltaISA : src.dISA, DEFAULTS.deltaISA);
    const pBpr = parseFinite(src.bprScale, DEFAULTS.bprScale);
    const pFanD = parseFinite(src.fanD, DEFAULTS.fanD);
    const pEF = parseFinite(src.etaFan, DEFAULTS.etaFan);
    const pEC = parseFinite(src.etaComp, DEFAULTS.etaComp);
    const pET = parseFinite(src.etaTurb, DEFAULTS.etaTurb);

    if (pN1.invalid) { clamped = true; warnings.push('油门 N1 非有效数值，已回退默认值 85%'); }
    if (pH.invalid) { clamped = true; warnings.push('高度 H 非有效数值，已回退默认值 0 m'); }
    if (pMa.invalid) { clamped = true; warnings.push('马赫数 Ma 非有效数值，已回退默认值 0.25'); }
    if (pT4.invalid) { clamped = true; warnings.push('涡轮前温度 T4 非有效数值，已回退默认值 1880 K'); }
    if (pIsa.invalid) { clamped = true; warnings.push('环境温差 deltaISA 非有效数值，已回退 0°C'); }
    if (pBpr.invalid) { clamped = true; warnings.push('涵道比倍率 bprScale 非有效数值，已回退 1.0'); }
    if (pFanD.invalid) { clamped = true; warnings.push('风扇直径倍率 fanD 非有效数值，已回退 1.0'); }
    if (pEF.invalid) { clamped = true; warnings.push('风扇效率倍率 etaFan 非有效数值，已回退 1.0'); }
    if (pEC.invalid) { clamped = true; warnings.push('压气机效率倍率 etaComp 非有效数值，已回退 1.0'); }
    if (pET.invalid) { clamped = true; warnings.push('涡轮效率倍率 etaTurb 非有效数值，已回退 1.0'); }

    let n1 = pN1.value;
    if (!pN1.invalid && !pN1.defaulted && n1 > 0 && n1 <= 1) {
      n1 = n1 * 100;
      warnings.push(`检测到 N1 按比例输入，已自动换算为 ${n1.toFixed(1)}%`);
    }

    const clampDim = (val, range, label, unit) => {
      if (val < range[0]) {
        clamped = true;
        warnings.push(`${label} 低于教学包线下限（${range[0]}${unit}），已自动限幅`);
        return range[0];
      }
      if (val > range[1]) {
        clamped = true;
        warnings.push(`${label} 超出教学包线上限（${range[1]}${unit}），已自动限幅（不静默外推）`);
        return range[1];
      }
      return val;
    };

    n1 = clampDim(n1, ENVELOPE.n1, '油门 N1', '%');
    const h = clampDim(pH.value, ENVELOPE.h, '高度 H', ' m');
    const ma = clampDim(pMa.value, ENVELOPE.ma, '马赫数 Ma', '');
    const t4 = clampDim(pT4.value, ENVELOPE.t4, '涡轮前温度 T4', ' K');
    const deltaISA = clampDim(pIsa.value, ENVELOPE.deltaISA, '环境温差 ΔISA', '°C');
    const bprScale = clampDim(pBpr.value, ENVELOPE.bprScale, '涵道比倍率', '×');
    const fanD = clampDim(pFanD.value, ENVELOPE.fanD, '风扇直径倍率', '×');
    const etaFan = clampDim(pEF.value, ENVELOPE.etaFan, '风扇效率倍率', '×');
    const etaComp = clampDim(pEC.value, ENVELOPE.etaComp, '压气机效率倍率', '×');
    const etaTurb = clampDim(pET.value, ENVELOPE.etaTurb, '涡轮效率倍率', '×');

    let model = src.model === 'cycle' ? 'cycle' : 'surrogate';
    if (src.model !== undefined && src.model !== 'cycle' && src.model !== 'surrogate') {
      warnings.push(`未知模型类型 "${src.model}"，已使用默认代理模型`);
    }

    let faultId = null;
    if (src.fault === true || src.fault === 'bird' || src.fault === 'bird_strike' || src.fault === 'fan_damage') {
      faultId = 'bird_strike';
    } else if (src.fault && src.fault !== false && src.fault !== 'none') {
      warnings.push(`未知故障类型 "${src.fault}"，已忽略`);
    }

    const pSev = parseFinite(src.severity, faultId ? 1.0 : 0.0);
    if (pSev.invalid) {
      clamped = true;
      warnings.push('故障严重度非有效数值，已回退默认值');
    }
    let severity = faultId ? clampDim(pSev.value, ENVELOPE.severity, '故障严重度', '') : 0;
    if (faultId && severity === 0) {
      faultId = null;
    }

    return {
      inputs: { n1, h, ma, t4, deltaISA, bprScale, fanD, etaFan, etaComp, etaTurb },
      model,
      fault: faultId,
      severity,
      clamped,
      warnings
    };
  }

  // ============================================================
  // 3. 0D 教学循环（支持 6 个扩展自由量 + 截面温度 stations）与离线多项式代理
  // ============================================================

  function isa(h, deltaISA) {
    const dT = deltaISA || 0;
    const tStd = 288.15 - 0.0065 * h;
    const p = 101325 * Math.pow(tStd / 288.15, 5.25588);
    return [tStd + dT, p];
  }

  function cycle(vals, ext) {
    const [n1, h, ma, t4max] = vals;
    const e = ext || {};
    const deltaISA = e.deltaISA || 0;
    const bprScale = e.bprScale !== undefined ? e.bprScale : 1.0;
    const fanD = e.fanD !== undefined ? e.fanD : 1.0;
    const etaFanScale = e.etaFan !== undefined ? e.etaFan : 1.0;
    const etaCompScale = e.etaComp !== undefined ? e.etaComp : 1.0;
    const etaTurbScale = e.etaTurb !== undefined ? e.etaTurb : 1.0;

    const etaF = Math.max(0.50, Math.min(0.98, 0.90 * etaFanScale));
    const etaC = Math.max(0.50, Math.min(0.98, 0.88 * etaCompScale));
    const etaT = Math.max(0.55, Math.min(0.98, 0.90 * etaTurbScale));

    const n = n1 / 100;
    const [t0, p0] = isa(h, deltaISA);
    const a0 = Math.sqrt(GAMMA * R_GAS * t0);
    const v0 = ma * a0;
    const tt0 = t0 * (1 + 0.2 * ma * ma);
    const pt0 = p0 * Math.pow(tt0 / t0, 3.5);
    const sigma = pt0 / 101325;

    // 进气面积 ∝ fanD²，故无部件特性图时质量流量与推力按 fanD² 缩放
    const fanFlowFactor = (1 + 0.35 * (etaFanScale - 1)) * fanD * fanD;
    const mdot = 360 * Math.pow(n, 1.15) * Math.pow(sigma, 0.55) * Math.sqrt(288.15 / tt0) * (1 + 0.05 * ma) * fanFlowFactor;
    const fpr = 1.18 + 0.42 * n * n;
    const opr = 7 + 30 * n * n;
    const bpr = (5.6 - 1.4 * n) * bprScale;
    const t4 = 950 + (t4max - 950) * Math.pow(n, 1.1);

    const tt13 = tt0 * (1 + (Math.pow(fpr, 0.2857) - 1) / etaF);
    const tt3 = tt13 * (1 + (Math.pow(opr, 0.2857) - 1) / etaC);
    const dtCore = tt3 - tt13;
    const dtFan = tt13 - tt0;
    const dtTurb = dtCore + (1 + bpr) * dtFan * 0.98;
    const tt5 = Math.max(t4 - dtTurb / 0.99 + (1 - etaTurbScale) * 180, 650);
    // 高压涡轮出口总温（驱动核心压气机后，处于 t4 与 tt5 之间）
    const tt45 = Math.max(t4 - dtCore / 0.99, tt5);

    const tr = Math.max(0.30, 1 - dtTurb / (etaT * t4));
    const pt5 = pt0 * fpr * opr * Math.pow(tr, 3.5);
    const mcore = mdot / (1 + bpr);
    const mby = mdot - mcore;

    let fcore;
    const npr = pt5 / p0;
    if (npr > 1.85) {
      const t5 = tt5 * (2 / (GAMMA + 1));
      const v5 = Math.sqrt(GAMMA * R_GAS * t5);
      const p5 = pt5 / 1.85;
      const rho5 = p5 / (R_GAS * t5);
      const a5 = mcore / (rho5 * v5);
      fcore = mcore * (v5 - v0) + (p5 - p0) * a5;
    } else {
      const v5 = Math.sqrt(2 * CP * tt5 * (1 - Math.pow(1 / Math.max(npr, 1.0001), 0.2857)));
      fcore = mcore * (v5 - v0);
    }

    let ffan;
    const pt13 = pt0 * fpr * (1 + 0.12 * (etaFanScale - 1));
    const nprb = pt13 / p0;
    if (nprb > 1.85) {
      const t13 = tt13 * (2 / (GAMMA + 1));
      const v13 = Math.sqrt(GAMMA * R_GAS * t13);
      const p13 = pt13 / 1.85;
      const rho13 = p13 / (R_GAS * t13);
      const a13 = mby / (rho13 * v13);
      ffan = mby * (v13 - v0) + (p13 - p0) * a13;
    } else {
      const v13 = Math.sqrt(2 * CP * tt13 * (1 - Math.pow(1 / Math.max(nprb, 1.0001), 0.2857)));
      ffan = mby * (v13 - v0);
    }

    const thrust = 0.96 * (fcore + ffan) / 1000;
    const mf = 1.45 * mcore * CP * Math.max(t4 - tt3, 10) / (LHV * 0.995);
    const sfc = mf / Math.max(thrust, 1) * 3600;
    const egt = tt5 - 273.15;
    const smHpc = 34 - 8 * n - 14 * (t4 - 1200) / 700 - 4 * ma + (etaCompScale - 1) * 30 - deltaISA * 0.06;
    const smFan = 30 - 6 * n - 6 * (t4 - 1200) / 700 - 3 * ma + (etaFanScale - 1) * 25 - deltaISA * 0.04;
    const stations = {
      t3C: round1(tt3 - 273.15),
      t4C: round1(t4 - 273.15),
      t45C: round1(tt45 - 273.15),
      t5C: round1(egt)
    };
    return { F: thrust, sfc, egt, smHpc, smFan, t4, opr, fpr, bpr, mf, stations };
  }

  function surrogate(vals, customSurrogate) {
    const SUR = getSurrogateData(customSurrogate);
    if (!SUR || !SUR.meta || !SUR.weights) {
      return null;
    }
    const order = SUR.meta.order;
    const ranges = SUR.meta.inputs;
    const terms = SUR.meta.terms;
    const w = SUR.weights;

    const x = new Array(4);
    for (let i = 0; i < 4; i++) {
      const r = ranges[order[i]];
      x[i] = 2 * (vals[i] - r[0]) / (r[1] - r[0]) - 1;
    }

    const f = new Array(terms.length);
    for (let t = 0; t < terms.length; t++) {
      const e = terms[t];
      let v = 1;
      for (let i = 0; i < 4; i++) {
        const p = e[i];
        if (p === 1) v *= x[i];
        else if (p === 2) v *= x[i] * x[i];
        else if (p === 3) v *= x[i] * x[i] * x[i];
        else if (p > 3) v *= Math.pow(x[i], p);
      }
      f[t] = v;
    }

    const dot = (weights) => {
      let s = 0;
      for (let i = 0; i < f.length; i++) s += f[i] * weights[i];
      return s;
    };

    const F = dot(w.thrust_kN);
    const sfc = dot(w.sfc);
    const egt = dot(w.egt_C);
    const smHpc = dot(w.sm_hpc);
    const smFan = dot(w.sm_fan);
    const n = vals[0] / 100;
    const t4 = 950 + (vals[3] - 950) * Math.pow(n, 1.1);
    const opr = 7 + 30 * n * n;
    const fpr = 1.18 + 0.42 * n * n;
    const bpr = 5.6 - 1.4 * n;

    // 契约 C-1：供 B2 温度上色使用的截面温度（摄氏度，1 位小数）
    const [t0] = isa(vals[1], 0);
    const tt0 = t0 * (1 + 0.2 * vals[2] * vals[2]);
    const tt13 = tt0 * (1 + (Math.pow(fpr, 0.2857) - 1) / 0.90);
    const tt3 = tt13 * (1 + (Math.pow(opr, 0.2857) - 1) / 0.88);
    const tt5 = egt + 273.15;
    const tt45 = Math.max(t4 - (tt3 - tt13) / 0.99, tt5);

    return {
      F,
      sfc,
      egt,
      smHpc,
      smFan,
      t4,
      opr,
      fpr,
      bpr,
      mf: sfc * Math.max(F, 0) / 3600,
      stations: {
        t3C: round1(tt3 - 273.15),
        t4C: round1(t4 - 273.15),
        t45C: round1(tt45 - 273.15),
        t5C: round1(egt)
      }
    };
  }

  function applyFault(base, faultId, severity) {
    if (!faultId || severity <= 0) return base;
    const cfg = FAULTS[faultId];
    if (!cfg) return base;
    const s = Math.max(0, Math.min(1, severity));
    const factor = 1 - cfg.thrustLossRatio * s;
    const fanSurgeMarginLoss = -cfg.smFanDelta * s;
    const nextEgt = base.egt + cfg.egtDeltaC * s;
    const nextStations = base.stations ? Object.assign({}, base.stations, {
      t45C: base.stations.t45C !== null ? round1(base.stations.t45C + cfg.egtDeltaC * 0.5 * s) : null,
      t5C: round1(nextEgt)
    }) : null;
    return Object.assign({}, base, {
      F: base.F * factor,
      sfc: base.sfc / Math.max(factor, 0.2),
      egt: nextEgt,
      smFan: base.smFan - fanSurgeMarginLoss,
      smHpc: base.smHpc + cfg.smHpcDelta * s,
      mf: base.mf * (1 - cfg.mfLossRatio * s),
      faultImpact: { targetPart: cfg.targetPart, fanSurgeMarginLossPctPoints: fanSurgeMarginLoss },
      stations: nextStations
    });
  }

  function buildAlerts(res) {
    const alerts = [];
    if (res.egt > LIMITS.egtRedline) {
      alerts.push({
        level: 'danger',
        code: 'EGT_OVERLIMIT',
        text: `排气温度 EGT ${res.egt.toFixed(0)}°C 超过红线 (${LIMITS.egtRedline}°C)`
      });
    }
    if (res.smHpc < LIMITS.smWarn) {
      alerts.push({
        level: 'warning',
        code: 'HPC_SURGE_LOW',
        text: `高压压气机喘振裕度 ${res.smHpc.toFixed(1)}% 低于黄线 (${LIMITS.smWarn}%)`
      });
    }
    if (res.smFan < LIMITS.smWarn) {
      alerts.push({
        level: 'warning',
        code: 'FAN_SURGE_LOW',
        text: `风扇喘振裕度 ${res.smFan.toFixed(1)}% 低于黄线 (${LIMITS.smWarn}%)`
      });
    }
    return alerts;
  }

  // ============================================================
  // 4. 核心工具接口：runSimulation / adjustAndSimulate / analyzeSensitivity
  // ============================================================

  function runSimulation(params, options) {
    const opts = options || {};
    const norm = normalizeParams(params);
    const inp = norm.inputs;
    const vals = [inp.n1, inp.h, inp.ma, inp.t4];
    const extended = hasExtendedDof(inp);
    let usedModel = norm.model;

    if (extended && usedModel === 'surrogate') {
      usedModel = 'cycle';
      norm.warnings.push('已启用环境/构型/健康扩展自由量，自动切换至 0D 循环微秒级求解');
    }

    const t0 = nowMs();
    let res;
    if (usedModel === 'cycle') {
      res = cycle(vals, inp);
    } else {
      res = surrogate(vals, opts.surrogate);
      if (!res) {
        usedModel = 'cycle';
        norm.warnings.push('代理模型权重未加载，已自动回退到 0D 循环模型');
        res = cycle(vals, inp);
      }
    }

    if (norm.fault) {
      res = applyFault(res, norm.fault, norm.severity);
    }
    const elapsedMs = Math.max(0, nowMs() - t0);
    const alerts = buildAlerts(res);

    return Object.assign({}, res, {
      ok: true,
      model: usedModel,
      extendedDofActive: extended,
      inputs: inp,
      fault: norm.fault,
      severity: norm.severity,
      clamped: norm.clamped,
      warnings: norm.warnings,
      alerts,
      elapsedMs,
      elapsedUs: elapsedMs * 1000,
      note: '教学量级简化模型计算结果，非真实型号数据'
    });
  }

  /**
   * 相对增量调节并对比（专为 LLM 处理“马力大一点 / 稍微热一点 / 环境更热”设计）。
   */
  function adjustAndSimulate(baseParams, deltas, options) {
    const before = runSimulation(baseParams, options);
    const d = (deltas && typeof deltas === 'object') ? deltas : {};
    const b = before.inputs;

    const addIf = (baseVal, deltaVal, absVal) => {
      if (absVal !== undefined && absVal !== null) return absVal;
      if (deltaVal !== undefined && deltaVal !== null && Number.isFinite(Number(deltaVal))) {
        return baseVal + Number(deltaVal);
      }
      return baseVal;
    };

    const nextParams = {
      n1: addIf(b.n1, d.deltaN1 !== undefined ? d.deltaN1 : d.dN1, d.n1),
      h: addIf(b.h, d.deltaH !== undefined ? d.deltaH : d.dH, d.h !== undefined ? d.h : d.alt),
      ma: addIf(b.ma, d.deltaMa !== undefined ? d.deltaMa : d.dMa, d.ma !== undefined ? d.ma : d.mach),
      t4: addIf(b.t4, d.deltaT4 !== undefined ? d.deltaT4 : d.dT4, d.t4),
      deltaISA: addIf(b.deltaISA, d.deltaISA_inc !== undefined ? d.deltaISA_inc : d.dISA, d.deltaISA),
      bprScale: addIf(b.bprScale, d.deltaBprScale, d.bprScale),
      fanD: addIf(b.fanD, d.deltaFanD, d.fanD),
      etaFan: addIf(b.etaFan, d.deltaEtaFan, d.etaFan),
      etaComp: addIf(b.etaComp, d.deltaEtaComp, d.etaComp),
      etaTurb: addIf(b.etaTurb, d.deltaEtaTurb, d.etaTurb),
      model: d.model || (baseParams && baseParams.model) || 'surrogate',
      fault: d.fault !== undefined ? d.fault : before.fault,
      severity: addIf(before.severity, d.deltaSeverity, d.severity)
    };
    if (nextParams.severity > 0 && !nextParams.fault) {
      nextParams.fault = 'bird_strike';
    }

    const after = runSimulation(nextParams, options);
    const pct = (a, bVal) => Math.abs(bVal) > 1e-6 ? ((a - bVal) / Math.abs(bVal)) * 100 : 0;

    return {
      ok: true,
      before,
      after,
      diff: {
        F: after.F - before.F,
        F_pct: pct(after.F, before.F),
        sfc: after.sfc - before.sfc,
        sfc_pct: pct(after.sfc, before.sfc),
        egt: after.egt - before.egt,
        smHpc: after.smHpc - before.smHpc,
        smFan: after.smFan - before.smFan,
        mf: after.mf - before.mf
      }
    };
  }

  /**
   * 局部敏感度与安全余量分析（回答“现在再加马力还安全吗？离超温/喘振还差多少？”）。
   */
  function analyzeSensitivity(baseParams, paramKey, stepDelta, options) {
    const key = ENVELOPE[paramKey] ? paramKey : 'n1';
    const defaultSteps = {
      n1: 5, h: 1000, ma: 0.05, t4: 30,
      deltaISA: 10, bprScale: 0.1, fanD: 0.08, etaFan: -0.05, etaComp: -0.05, etaTurb: -0.05, severity: 0.25
    };
    const delta = (typeof stepDelta === 'number' && Number.isFinite(stepDelta) && stepDelta !== 0)
      ? stepDelta
      : defaultSteps[key];

    const base = runSimulation(baseParams, options);
    const nextParams = Object.assign({}, base.inputs, {
      model: base.model,
      fault: base.fault,
      severity: base.severity
    });
    if (key === 'severity') {
      nextParams.severity = base.severity + delta;
      if (nextParams.severity > 0) nextParams.fault = 'bird_strike';
    } else {
      nextParams[key] = base.inputs[key] + delta;
    }

    const perturbed = runSimulation(nextParams, options);
    const actualDelta = key === 'severity'
      ? (perturbed.severity - base.severity)
      : (perturbed.inputs[key] - base.inputs[key]);

    return {
      ok: true,
      param: key,
      requestedDelta: delta,
      actualDelta,
      safetyMargins: {
        egtToRedlineC: LIMITS.egtRedline - base.egt,
        smHpcToWarn: base.smHpc - LIMITS.smWarn,
        smFanToWarn: base.smFan - LIMITS.smWarn
      },
      responseDelta: {
        F: perturbed.F - base.F,
        sfc: perturbed.sfc - base.sfc,
        egt: perturbed.egt - base.egt,
        smHpc: perturbed.smHpc - base.smHpc,
        smFan: perturbed.smFan - base.smFan
      },
      base,
      perturbed
    };
  }

  function sweepN1(params, step, options) {
    const dt = (typeof step === 'number' && step > 0) ? step : 2;
    const norm = normalizeParams(params);
    const inp = norm.inputs;
    const opts = options || {};
    const extended = hasExtendedDof(inp);
    const useSur = !extended && norm.model !== 'cycle' && Boolean(getSurrogateData(opts.surrogate));

    const t0 = nowMs();
    const points = [];
    for (let n = ENVELOPE.n1[0]; n <= ENVELOPE.n1[1] + 1e-9; n += dt) {
      const vals = [n, inp.h, inp.ma, inp.t4];
      let r = useSur ? surrogate(vals, opts.surrogate) : cycle(vals, inp);
      if (norm.fault) {
        r = applyFault(r, norm.fault, norm.severity);
      }
      points.push({
        n1: n,
        F: r.F,
        egt: r.egt,
        sfc: r.sfc,
        smHpc: r.smHpc,
        smFan: r.smFan
      });
    }
    return {
      model: useSur ? 'surrogate' : 'cycle',
      points,
      elapsedMs: Math.max(0, nowMs() - t0)
    };
  }

  function benchmark(params, options) {
    const opts = options || {};
    const norm = normalizeParams(params);
    const vals = [norm.inputs.n1, norm.inputs.h, norm.inputs.ma, norm.inputs.t4];
    const SUR = getSurrogateData(opts.surrogate);
    if (!SUR) {
      return { ok: false, reason: '代理模型权重未加载' };
    }

    const measure = (fn) => {
      let n = 0;
      const t0 = nowMs();
      let t = t0;
      while (t - t0 < 8 && n < 400000) {
        fn();
        n++;
        t = nowMs();
        if (n > 400 && t === t0) break;
      }
      return { perMs: (t - t0) / Math.max(n, 1), runs: n };
    };

    for (let i = 0; i < 60; i++) {
      cycle(vals);
      surrogate(vals, SUR);
    }

    const c = measure(() => cycle(vals).F);
    const s = measure(() => surrogate(vals, SUR).F);

    if (!(c.perMs > 0) || !(s.perMs > 0)) {
      return { ok: false, reason: '当前环境计时精度不足（无头浏览器/虚拟时钟）' };
    }

    return {
      ok: true,
      cycleUs: c.perMs * 1000,
      surrogateUs: s.perMs * 1000,
      speedup: c.perMs / s.perMs,
      curve81CycleMs: c.perMs * 81,
      curve81SurrogateMs: s.perMs * 81,
      metrics: SUR.meta.metrics
    };
  }

  return {
    ENVELOPE,
    DEFAULTS,
    DOF_CATALOG,
    LIMITS,
    PRESETS,
    FAULTS,
    normalizeParams,
    isa,
    cycle,
    surrogate,
    runSimulation,
    adjustAndSimulate,
    analyzeSensitivity,
    sweepN1,
    benchmark
  };
});
