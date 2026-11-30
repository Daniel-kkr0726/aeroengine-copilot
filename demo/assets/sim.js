/* 航发智擎 · 统一仿真引擎模块 (Role C: 仿真 / 数据 / 代理模型)
 * 职责：
 *   1. 提供 0D 教学级双轴涡扇循环模型与离线多项式代理模型的统一调用入口 runSimulation()；
 *   2. 负责输入包线校验、NaN 防护、越界自动限幅与告警判定，绝不静默外推；
 *   3. 统一管理慢车/巡航/起飞三工况与鸟击故障参数表，供前端 (B) 与工具调用 (D) 共用；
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
  // 1. 常量、教学包线、三工况与故障参数表
  // ============================================================

  const R_GAS = 287.05;
  const CP = 1004.5;
  const GAMMA = 1.4;
  const LHV = 43.0e6;

  const ENVELOPE = {
    n1: [20, 100],
    h: [0, 11000],
    ma: [0, 0.85],
    t4: [1600, 1950],
    severity: [0, 1]
  };

  const DEFAULTS = {
    n1: 85,
    h: 0,
    ma: 0.25,
    t4: 1880,
    model: 'surrogate',
    fault: false,
    severity: 1.0
  };

  const LIMITS = {
    egtRedline: 950,   // °C 排气温度红线（教学演示阈值）
    smWarn: 10         // % 喘振裕度黄线（教学演示阈值）
  };

  const PRESETS = {
    idle: {
      id: 'idle',
      name: '地面慢车',
      n1: 27, h: 0, ma: 0, t4: 1880, fault: false, severity: 0,
      note: '海平面静止低转速，维持压气机稳定与附件供电，推力最小、裕度最高'
    },
    cruise: {
      id: 'cruise',
      name: '高空巡航',
      n1: 82, h: 10668, ma: 0.78, t4: 1820, fault: false, severity: 0,
      note: '约 35000 ft / Ma 0.78 典型巡航点，高空空气稀薄使推力下降，但耗油率较优'
    },
    takeoff: {
      id: 'takeoff',
      name: '海平面起飞',
      n1: 100, h: 0, ma: 0.25, t4: 1920, fault: false, severity: 0,
      note: '满油门大推力工况，推力最大，同时 EGT 升高、喘振裕度收窄'
    },
    bird: {
      id: 'bird',
      name: '起飞鸟击',
      n1: 85, h: 1200, ma: 0.32, t4: 1900, fault: 'bird_strike', severity: 1.0,
      note: '起飞爬升段风扇遭遇鸟击，风扇效率与流量下降，导致推力骤降、EGT 上升、风扇裕度收窄'
    },
    reset: {
      id: 'reset',
      name: '健康复位',
      n1: 85, h: 0, ma: 0.25, t4: 1880, fault: false, severity: 0,
      note: '恢复健康构型与默认演示工况'
    }
  };

  const FAULTS = {
    bird_strike: {
      id: 'bird_strike',
      name: '风扇鸟击损伤',
      targetPart: 'fan',
      // 满严重度 (severity = 1.0) 下的教学参数化折算系数
      thrustLossRatio: 0.20,  // 推力下降 20%
      egtDeltaC: 60,          // EGT 上升 60 °C
      smFanDelta: -9,         // 风扇喘振裕度下降 9 个百分点
      smHpcDelta: -3,         // 高压压气机裕度下降 3 个百分点
      mfLossRatio: 0.03,      // 燃油流量折算 -3%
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

  function getSurrogateData(customSurrogate) {
    return customSurrogate || (root && root.SURROGATE) || null;
  }

  function parseFinite(val, fallback) {
    if (val === undefined || val === null || val === '') return { value: fallback, invalid: false, defaulted: true };
    const num = Number(val);
    if (!Number.isFinite(num)) return { value: fallback, invalid: true, defaulted: false };
    return { value: num, invalid: false, defaulted: false };
  }

  /**
   * 规范化并校验仿真输入，返回限幅后的合法参数与中文警告列表。
   * 兼容 alt（高度别名）与 N1 小数比例写法（如 0.85 自动换算为 85%）。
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

    if (pN1.invalid) { clamped = true; warnings.push('油门 N1 非有效数值，已回退默认值 85%'); }
    if (pH.invalid) { clamped = true; warnings.push('高度 H 非有效数值，已回退默认值 0 m'); }
    if (pMa.invalid) { clamped = true; warnings.push('马赫数 Ma 非有效数值，已回退默认值 0.25'); }
    if (pT4.invalid) { clamped = true; warnings.push('涡轮前温度 T4 非有效数值，已回退默认值 1880 K'); }

    let n1 = pN1.value;
    // 兼容协议里以 0~1 小数形式传入 N1（如 0.85 -> 85%）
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

    // 模型选择
    let model = src.model === 'cycle' ? 'cycle' : 'surrogate';
    if (src.model !== undefined && src.model !== 'cycle' && src.model !== 'surrogate') {
      warnings.push(`未知模型类型 "${src.model}"，已使用默认代理模型`);
    }

    // 故障与严重度校验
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
      inputs: { n1, h, ma, t4 },
      model,
      fault: faultId,
      severity,
      clamped,
      warnings
    };
  }

  // ============================================================
  // 3. 0D 教学循环与离线多项式代理模型
  // ============================================================

  function isa(h) {
    const t = 288.15 - 0.0065 * h;
    const p = 101325 * Math.pow(t / 288.15, 5.25588);
    return [t, p];
  }

  function cycle(vals) {
    const [n1, h, ma, t4max] = vals;
    const n = n1 / 100;
    const [t0, p0] = isa(h);
    const a0 = Math.sqrt(GAMMA * R_GAS * t0);
    const v0 = ma * a0;
    const tt0 = t0 * (1 + 0.2 * ma * ma);
    const pt0 = p0 * Math.pow(tt0 / t0, 3.5);
    const sigma = pt0 / 101325;

    const mdot = 360 * Math.pow(n, 1.15) * Math.pow(sigma, 0.55) * Math.sqrt(288.15 / tt0) * (1 + 0.05 * ma);
    const fpr = 1.18 + 0.42 * n * n;
    const opr = 7 + 30 * n * n;
    const bpr = 5.6 - 1.4 * n;
    const t4 = 950 + (t4max - 950) * Math.pow(n, 1.1);

    const tt13 = tt0 * (1 + (Math.pow(fpr, 0.2857) - 1) / 0.90);
    const tt3 = tt13 * (1 + (Math.pow(opr, 0.2857) - 1) / 0.88);
    const dtCore = tt3 - tt13;
    const dtFan = tt13 - tt0;
    const dtTurb = dtCore + (1 + bpr) * dtFan * 0.98;
    const tt5 = Math.max(t4 - dtTurb / 0.99, 650);

    const tr = Math.max(0.30, 1 - dtTurb / (0.90 * t4));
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
      const v5 = Math.sqrt(2 * CP * tt5 * (1 - Math.pow(1 / npr, 0.2857)));
      fcore = mcore * (v5 - v0);
    }

    let ffan;
    const pt13 = pt0 * fpr;
    const nprb = pt13 / p0;
    if (nprb > 1.85) {
      const t13 = tt13 * (2 / (GAMMA + 1));
      const v13 = Math.sqrt(GAMMA * R_GAS * t13);
      const p13 = pt13 / 1.85;
      const rho13 = p13 / (R_GAS * t13);
      const a13 = mby / (rho13 * v13);
      ffan = mby * (v13 - v0) + (p13 - p0) * a13;
    } else {
      const v13 = Math.sqrt(2 * CP * tt13 * (1 - Math.pow(1 / nprb, 0.2857)));
      ffan = mby * (v13 - v0);
    }

    const thrust = 0.96 * (fcore + ffan) / 1000;
    const mf = 1.45 * mcore * CP * (t4 - tt3) / (LHV * 0.995);
    const sfc = mf / Math.max(thrust, 1) * 3600;
    const egt = tt5 - 273.15;
    const smHpc = 34 - 8 * n - 14 * (t4 - 1200) / 700 - 4 * ma;
    const smFan = 30 - 6 * n - 6 * (t4 - 1200) / 700 - 3 * ma;
    return { F: thrust, sfc, egt, smHpc, smFan, t4, opr, fpr, bpr, mf };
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

    return {
      F,
      sfc,
      egt,
      smHpc,
      smFan,
      t4: 950 + (vals[3] - 950) * Math.pow(n, 1.1),
      opr: 7 + 30 * n * n,
      fpr: 1.18 + 0.42 * n * n,
      bpr: 5.6 - 1.4 * n,
      mf: sfc * Math.max(F, 0) / 3600
    };
  }

  function applyFault(base, faultId, severity) {
    if (!faultId || severity <= 0) return base;
    const cfg = FAULTS[faultId];
    if (!cfg) return base;
    const s = Math.max(0, Math.min(1, severity));
    const factor = 1 - cfg.thrustLossRatio * s;
    return Object.assign({}, base, {
      F: base.F * factor,
      sfc: base.sfc / Math.max(factor, 0.2),
      egt: base.egt + cfg.egtDeltaC * s,
      smFan: base.smFan + cfg.smFanDelta * s,
      smHpc: base.smHpc + cfg.smHpcDelta * s,
      mf: base.mf * (1 - cfg.mfLossRatio * s)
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
  // 4. 统一对外工具接口：runSimulation / sweepN1 / benchmark
  // ============================================================

  /**
   * 唯一仿真求解入口，供前端 UI、曲线绘制与 tools.js 工具调用共用。
   */
  function runSimulation(params, options) {
    const opts = options || {};
    const norm = normalizeParams(params);
    const { n1, h, ma, t4 } = norm.inputs;
    const vals = [n1, h, ma, t4];
    let usedModel = norm.model;

    const t0 = nowMs();
    let res;
    if (usedModel === 'cycle') {
      res = cycle(vals);
    } else {
      res = surrogate(vals, opts.surrogate);
      if (!res) {
        usedModel = 'cycle';
        norm.warnings.push('代理模型权重未加载，已自动回退到 0D 循环模型');
        res = cycle(vals);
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
      inputs: norm.inputs,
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
   * 沿油门 N1 (20% -> 100%) 扫描性能曲线，供图表直接绘制。
   */
  function sweepN1(params, step, options) {
    const dt = (typeof step === 'number' && step > 0) ? step : 2;
    const norm = normalizeParams(params);
    const { h, ma, t4 } = norm.inputs;
    const opts = options || {};
    const useSur = norm.model !== 'cycle' && Boolean(getSurrogateData(opts.surrogate));

    const t0 = nowMs();
    const points = [];
    for (let n = ENVELOPE.n1[0]; n <= ENVELOPE.n1[1] + 1e-9; n += dt) {
      const vals = [n, h, ma, t4];
      let r = useSur ? surrogate(vals, opts.surrogate) : cycle(vals);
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

  /**
   * 现场基准测试：对比同一工况下 0D 循环与多项式代理模型的单点及 81 点曲线耗时。
   */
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

    // 预热 JIT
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
    LIMITS,
    PRESETS,
    FAULTS,
    normalizeParams,
    isa,
    cycle,
    surrogate,
    runSimulation,
    sweepN1,
    benchmark
  };
});
