/* 航发智擎 · 交互演示
 * 纯前端、零外部依赖：three.js（本地）+ 离线拟合的代理模型。
 * 说明：所有性能数字来自教学量级简化模型，不是真实型号数据。
 */
(function () {
  'use strict';

  // ============================================================
  // 1. 代理模型（离线拟合的多项式响应面）
  // ============================================================

  const SUR = window.SURROGATE;
  const ORDER = SUR.meta.order;               // ['n1','h','ma','t4']
  const RANGES = SUR.meta.inputs;
  const TERMS = SUR.meta.terms;
  const OUTS = SUR.meta.outputs;              // [thrust_kN, sfc, egt_C, sm_hpc, sm_fan]
  const W = SUR.weights;

  function normalize(vals) {
    const x = new Array(4);
    for (let i = 0; i < 4; i++) {
      const r = RANGES[ORDER[i]];
      x[i] = 2 * (vals[i] - r[0]) / (r[1] - r[0]) - 1;
    }
    return x;
  }

  function features(x) {
    const out = new Array(TERMS.length);
    for (let t = 0; t < TERMS.length; t++) {
      const e = TERMS[t];
      let v = 1;
      for (let i = 0; i < 4; i++) {
        const p = e[i];
        if (p === 1) v *= x[i];
        else if (p === 2) v *= x[i] * x[i];
        else if (p === 3) v *= x[i] * x[i] * x[i];
        else if (p > 3) v *= Math.pow(x[i], p);
      }
      out[t] = v;
    }
    return out;
  }

  function surrogate(vals) {
    const f = features(normalize(vals));
    const dot = (weights) => {
      let s = 0;
      for (let i = 0; i < f.length; i++) s += f[i] * weights[i];
      return s;
    };
    return {
      F: dot(W.thrust_kN),
      sfc: dot(W.sfc),
      egt: dot(W.egt_C),
      smHpc: dot(W.sm_hpc),
      smFan: dot(W.sm_fan)
    };
  }

  // ============================================================
  // 2. 0D 循环（用于“循环 vs 代理”的现场对比）
  // ============================================================

  const R_GAS = 287.05, CP = 1004.5, GAMMA = 1.4, LHV = 43.0e6;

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

  // ============================================================
  // 3. 状态与求解
  // ============================================================

  const state = {
    n1: 85, h: 0, ma: 0.25, t4: 1880,
    model: 'surrogate',       // 'surrogate' | 'cycle'
    fault: false,
    selected: null,
    cut: 0.34
  };

  const PART_KEYS = ['fan', 'lpc', 'combustor', 'hpt', 'nozzle'];

  function vals() { return [state.n1, state.h, state.ma, state.t4]; }

  function solve(withFault = true) {
    const v = vals();
    let r;
    if (state.model === 'cycle') {
      r = cycle(v);
    } else {
      const s = surrogate(v);
      // 供故障与卡片使用的派生量
      const n = state.n1 / 100;
      r = Object.assign({}, s, {
        t4: 950 + (state.t4 - 950) * Math.pow(n, 1.1),
        opr: 7 + 30 * n * n,
        fpr: 1.18 + 0.42 * n * n,
        bpr: 5.6 - 1.4 * n,
        mf: s.sfc * s.F / 3600
      });
    }
    if (!withFault) return r;
    if (state.fault) {
      r = Object.assign({}, r, {
        F: r.F * 0.80,
        sfc: r.sfc / 0.80,
        egt: r.egt + 60,
        smFan: r.smFan - 9,
        smHpc: r.smHpc - 3,
        mf: r.mf * 0.97
      });
    }
    return r;
  }

  const $ = (id) => document.getElementById(id);
  const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
  const fmt = (v, d = 1) => Number(v).toFixed(d);

  // ============================================================
  // 4. 图表
  // ============================================================

  const CHART_DEFS = {
    thrust: { key: 'F', color: '#46c8ff', fill: 'rgba(70,200,255,0.16)', unit: 'kN', digits: 0 },
    egt: { key: 'egt', color: '#ff9a5c', fill: 'rgba(255,154,92,0.14)', unit: '°C', digits: 0, limit: 950 },
    sfc: { key: 'sfc', color: '#a78bfa', fill: 'rgba(167,139,250,0.14)', unit: 'kg/(kN·h)', digits: 0 },
    sm: { key: 'smHpc', color: '#4ade9b', fill: 'rgba(74,222,155,0.14)', unit: '%', digits: 1, limit: 10 }
  };

  const chartCanvases = {};
  const chartSeries = {};

  function sweep(key, withFault = true) {
    const out = [];
    for (let n = 20; n <= 100; n += 2) {
      const v = [n, state.h, state.ma, state.t4];
      let r;
      if (state.model === 'cycle') r = cycle(v);
      else {
        const s = surrogate(v);
        r = { F: s.F, egt: s.egt, sfc: s.sfc, smHpc: s.smHpc, smFan: s.smFan };
      }
      if (withFault && state.fault) {
        r = Object.assign({}, r, {
          F: r.F * 0.80, sfc: r.sfc / 0.80, egt: r.egt + 60,
          smHpc: r.smHpc - 3, smFan: r.smFan - 9
        });
      }
      out.push({ x: n, y: r[key] });
    }
    return out;
  }

  function drawChart(name) {
    const canvas = chartCanvases[name];
    if (!canvas) return;
    const def = CHART_DEFS[name];
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const w = canvas.clientWidth, h = canvas.clientHeight;
    if (!w || !h) return;
    if (canvas.width !== Math.round(w * dpr) || canvas.height !== Math.round(h * dpr)) {
      canvas.width = Math.round(w * dpr);
      canvas.height = Math.round(h * dpr);
    }
    const ctx = canvas.getContext('2d');
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, w, h);

    const data = chartSeries[name] || sweep(def.key);
    const padL = 34, padR = 10, padT = 12, padB = 18;
    const iw = w - padL - padR, ih = h - padT - padB;

    let vals = data.map(d => d.y);
    let yMin = Math.min(...vals), yMax = Math.max(...vals);
    if (def.limit !== undefined) {
      yMin = Math.min(yMin, def.limit);
      yMax = Math.max(yMax, def.limit);
    }
    const span = Math.max(yMax - yMin, 1e-6);
    yMin -= span * 0.12;
    yMax += span * 0.12;

    const X = (n) => padL + (n - 20) / 80 * iw;
    const Y = (v) => padT + ih - (v - yMin) / (yMax - yMin) * ih;

    // grid
    ctx.strokeStyle = 'rgba(120,155,210,0.12)';
    ctx.lineWidth = 1;
    ctx.font = '9px "Segoe UI", sans-serif';
    ctx.fillStyle = 'rgba(141,157,187,0.72)';
    for (let g = 0; g <= 3; g++) {
      const yy = padT + ih * g / 3;
      ctx.beginPath(); ctx.moveTo(padL, yy); ctx.lineTo(w - padR, yy); ctx.stroke();
      const val = yMax - (yMax - yMin) * g / 3;
      ctx.fillText(Math.abs(val) >= 100 ? val.toFixed(0) : val.toFixed(1), 4, yy + 3);
    }
    ctx.fillText('20', padL - 5, h - 5);
    ctx.fillText('60', padL + iw * 0.5 - 6, h - 5);
    ctx.fillText('100', w - padR - 12, h - 5);

    // limit line
    if (def.limit !== undefined) {
      ctx.save();
      ctx.setLineDash([4, 4]);
      ctx.strokeStyle = 'rgba(255,95,109,0.55)';
      ctx.beginPath(); ctx.moveTo(padL, Y(def.limit)); ctx.lineTo(w - padR, Y(def.limit)); ctx.stroke();
      ctx.restore();
    }

    // area
    ctx.beginPath();
    data.forEach((d, i) => {
      const x = X(d.x), y = Y(d.y);
      if (i === 0) ctx.moveTo(x, y); else ctx.lineTo(x, y);
    });
    const last = data[data.length - 1], first = data[0];
    ctx.lineTo(X(last.x), padT + ih);
    ctx.lineTo(X(first.x), padT + ih);
    ctx.closePath();
    const grad = ctx.createLinearGradient(0, padT, 0, padT + ih);
    grad.addColorStop(0, def.fill);
    grad.addColorStop(1, 'rgba(0,0,0,0)');
    ctx.fillStyle = grad;
    ctx.fill();

    // line
    ctx.beginPath();
    data.forEach((d, i) => {
      const x = X(d.x), y = Y(d.y);
      if (i === 0) ctx.moveTo(x, y); else ctx.lineTo(x, y);
    });
    ctx.strokeStyle = def.color;
    ctx.lineWidth = 1.8;
    ctx.shadowColor = def.color;
    ctx.shadowBlur = 8;
    ctx.stroke();
    ctx.shadowBlur = 0;

    // current point
    const cur = solve(true)[def.key];
    const cx = X(clamp(state.n1, 20, 100)), cy = Y(cur);
    ctx.beginPath(); ctx.arc(cx, cy, 4.2, 0, Math.PI * 2);
    ctx.fillStyle = def.color; ctx.fill();
    ctx.beginPath(); ctx.arc(cx, cy, 8, 0, Math.PI * 2);
    ctx.strokeStyle = def.color; ctx.globalAlpha = 0.35; ctx.stroke(); ctx.globalAlpha = 1;
  }

  function redrawCharts() {
    for (const name of Object.keys(CHART_DEFS)) {
      chartSeries[name] = sweep(CHART_DEFS[name].key);
      drawChart(name);
    }
  }

  // ============================================================
  // 5. 3D 场景
  // ============================================================

  let scene, camera, renderer, engineRoot, clipPlane;
  let parts = {};
  let partMeshes = [];
  let labels = {};
  let jet;
  let faultT = 0;
  let dragging = false, dragMoved = 0, lastX = 0, lastY = 0;
  let orbit = { theta: 0.95, phi: 1.24, r: 9.6, target: { x: 0.1, y: 0.05, z: 0 } };
  let autoSpin = 0;
  const partAnchors = {};

  const PART_META = {
    fan: { name: '风扇', color: 0xbcd2ee, desc: '吸入并压缩空气，把大部分气流送进外涵道。鸟击/外物打伤是它的头号威胁。' },
    lpc: { name: '低压压气机', color: 0x9db3d3, desc: '与风扇同轴，继续给核心气流增压；转速与风扇联动（N1）。' },
    combustor: { name: '燃烧室', color: 0x8f6a54, desc: '喷油燃烧，把化学能变成高温高压燃气；出口温度就是 T4。' },
    hpt: { name: '高压涡轮', color: 0x9b7a68, desc: '从燃气里提取功，经高压轴带动高压压气机；叶片是温度最敏感的地方。' },
    nozzle: { name: '尾喷管', color: 0x7b8ba4, desc: '把剩余压力能转成高速射流；喷口压比决定推力与噪声。' }
  };

  function init3D() {
    const host = $('viewport');
    scene = new THREE.Scene();
    camera = new THREE.PerspectiveCamera(42, 1, 0.1, 200);

    renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true, powerPreference: 'high-performance' });
    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    renderer.outputColorSpace = THREE.SRGBColorSpace;
    renderer.toneMapping = THREE.ACESFilmicToneMapping;
    renderer.toneMappingExposure = 1.12;
    renderer.localClippingEnabled = true;
    host.appendChild(renderer.domElement);

    scene.add(new THREE.HemisphereLight(0xa8c8ff, 0x0a1120, 1.05));

    const key = new THREE.DirectionalLight(0xffffff, 2.1);
    key.position.set(7, 9, 8);
    scene.add(key);

    const rim = new THREE.PointLight(0x46c8ff, 38, 26, 2);
    rim.position.set(-7, 3, -7);
    scene.add(rim);

    const warm = new THREE.PointLight(0xff8a4c, 22, 20, 2);
    warm.position.set(5, -2, 5);
    scene.add(warm);

    const fill = new THREE.DirectionalLight(0x9fd8ff, 0.85);
    fill.position.set(-6, 4, 9);
    scene.add(fill);

    // 地面圆台与光环
    const disc = new THREE.Mesh(
      new THREE.CircleGeometry(7.4, 64),
      new THREE.MeshBasicMaterial({ color: 0x081426, transparent: true, opacity: 0.85 })
    );
    disc.rotation.x = -Math.PI / 2;
    disc.position.y = -1.55;
    scene.add(disc);

    const ring = new THREE.Mesh(
      new THREE.RingGeometry(4.1, 4.16, 96),
      new THREE.MeshBasicMaterial({ color: 0x2a6f9e, transparent: true, opacity: 0.5, side: THREE.DoubleSide })
    );
    ring.rotation.x = -Math.PI / 2;
    ring.position.y = -1.54;
    scene.add(ring);

    clipPlane = new THREE.Plane(new THREE.Vector3(0, 0, -1), 1.3 - 1.55 * state.cut);

    engineRoot = new THREE.Group();
    scene.add(engineRoot);
    buildEngine();

    // 标签层
    const layer = document.createElement('div');
    layer.className = 'label-layer';
    $('stage').appendChild(layer);
    PART_KEYS.forEach((k) => {
      const el = document.createElement('div');
      el.className = 'engine-label';
      el.textContent = PART_META[k].name;
      layer.appendChild(el);
      labels[k] = el;
    });

    bindOrbit(renderer.domElement);
    bindPick(renderer.domElement);

    const ro = new ResizeObserver(() => resize3D());
    ro.observe(host);
    resize3D();

    const loading = $('stageLoading');
    loading.classList.add('gone');
    setTimeout(() => loading.remove(), 700);
    requestAnimationFrame(animate);
  }

  function resize3D() {
    const host = $('viewport');
    const w = host.clientWidth, h = host.clientHeight;
    if (!w || !h) return;
    camera.aspect = w / h;
    camera.updateProjectionMatrix();
    renderer.setSize(w, h, false);
  }

  function makeMat(color, opts = {}) {
    const m = new THREE.MeshStandardMaterial(Object.assign({
      color,
      metalness: 0.82,
      roughness: 0.34,
      side: THREE.DoubleSide,
      clippingPlanes: [clipPlane]
    }, opts));
    m.userData.baseEmissive = m.emissive ? m.emissive.getHex() : 0;
    m.userData.baseIntensity = m.emissiveIntensity || 0;
    return m;
  }

  function lathe(points, mat, seg = 72) {
    const geo = new THREE.LatheGeometry(points.map(p => new THREE.Vector2(p[0], p[1])), seg);
    const mesh = new THREE.Mesh(geo, mat);
    mesh.rotation.z = -Math.PI / 2;
    return mesh;
  }

  function cylinder(r1, r2, len, mat, seg = 40) {
    const g = new THREE.CylinderGeometry(r1, r2, len, seg, 1, false);
    const m = new THREE.Mesh(g, mat);
    m.rotation.z = Math.PI / 2;
    return m;
  }

  function groupFor(key) {
    const g = new THREE.Group();
    g.userData.part = key;
    parts[key] = g;
    engineRoot.add(g);
    return g;
  }

  function register(mesh) {
    partMeshes.push(mesh);
    return mesh;
  }

  function buildEngine() {
    // 短舱
    const nacelleMat = new THREE.MeshStandardMaterial({
      color: 0x9db8d8, metalness: 0.95, roughness: 0.22,
      transparent: true, opacity: 0.28, depthWrite: false,
      side: THREE.DoubleSide, clippingPlanes: []
    });
    const nacelle = lathe([
      [0.96, -3.05], [1.13, -2.75], [1.22, -2.1], [1.21, -1.1],
      [1.13, 0.1], [1.02, 1.1], [0.9, 1.95], [0.78, 2.6], [0.72, 3.05]
    ], nacelleMat, 80);
    engineRoot.add(nacelle);

    const nacelleEdges = new THREE.LineSegments(
      new THREE.EdgesGeometry(nacelle.geometry, 24),
      new THREE.LineBasicMaterial({ color: 0x6fc8ff, transparent: true, opacity: 0.2 })
    );
    nacelleEdges.rotation.copy(nacelle.rotation);
    engineRoot.add(nacelleEdges);

    // 进气道唇口
    const lip = new THREE.Mesh(
      new THREE.TorusGeometry(0.95, 0.055, 12, 64),
      new THREE.MeshStandardMaterial({
        color: 0xcfe2f7, metalness: 0.95, roughness: 0.2,
        transparent: true, opacity: 0.55, depthWrite: false, clippingPlanes: []
      })
    );
    lip.rotation.y = Math.PI / 2;
    lip.position.x = -3.06;
    engineRoot.add(lip);

    // 短舱框线
    [[-2.5, 1.16], [0, 1.13], [2.0, 0.9]].forEach(([x, r]) => {
      const ring = new THREE.Mesh(
        new THREE.TorusGeometry(r, 0.012, 8, 72),
        new THREE.MeshBasicMaterial({ color: 0x6fc8ff, transparent: true, opacity: 0.28, depthWrite: false })
      );
      ring.rotation.y = Math.PI / 2;
      ring.position.x = x;
      engineRoot.add(ring);
    });

    // 主轴
    const shaft = cylinder(0.075, 0.075, 5.2, makeMat(0x5d6b82, { metalness: 0.95, roughness: 0.3 }), 24);
    shaft.position.x = -0.15;
    engineRoot.add(shaft);

    // ---- 风扇 ----
    const fan = groupFor('fan');
    partAnchors.fan = new THREE.Vector3(-2.45, 0.95, 0);
    const fanMat = makeMat(0xbcd2ee, { metalness: 0.78, roughness: 0.28 });
    const hub = cylinder(0.31, 0.31, 0.55, fanMat, 32);
    hub.position.x = -2.45;
    fan.add(register(hub));

    const spinner = new THREE.Mesh(new THREE.ConeGeometry(0.31, 0.55, 32), makeMat(0xdde9f8, { metalness: 0.7, roughness: 0.24 }));
    spinner.rotation.z = Math.PI / 2;
    spinner.position.x = -2.86;
    fan.add(register(spinner));

    const bladeGeo = new THREE.BoxGeometry(0.035, 0.42, 0.2);
    bladeGeo.translate(0, 0.51, 0);
    const blades = new THREE.InstancedMesh(bladeGeo, fanMat, 18);
    const dummy = new THREE.Object3D();
    const qx = new THREE.Quaternion(), qy = new THREE.Quaternion();
    for (let i = 0; i < 18; i++) {
      const a = (i / 18) * Math.PI * 2;
      qx.setFromAxisAngle(new THREE.Vector3(1, 0, 0), a);
      qy.setFromAxisAngle(new THREE.Vector3(0, 1, 0), 0.62);
      dummy.quaternion.copy(qx).multiply(qy);
      dummy.position.set(-2.45, 0, 0);
      dummy.updateMatrix();
      blades.setMatrixAt(i, dummy.matrix);
    }
    blades.instanceMatrix.needsUpdate = true;
    fan.add(register(blades));

    // 机匣法兰（分段感）
    [[-1.95, 0.58], [-0.55, 0.57], [0.66, 0.62], [1.7, 0.6]].forEach(([x, r]) => {
      const flange = new THREE.Mesh(
        new THREE.TorusGeometry(r, 0.022, 10, 64),
        makeMat(0x9fb4d2, { metalness: 0.92, roughness: 0.3 })
      );
      flange.rotation.y = Math.PI / 2;
      flange.position.x = x;
      engineRoot.add(flange);
    });

    // 风扇机匣
    const fanCase = new THREE.Mesh(
      new THREE.CylinderGeometry(0.92, 0.92, 0.9, 48, 1, true),
      new THREE.MeshStandardMaterial({
        color: 0x8fa9c9, metalness: 0.9, roughness: 0.28,
        transparent: true, opacity: 0.28, depthWrite: false,
        side: THREE.DoubleSide, clippingPlanes: []
      })
    );
    fanCase.rotation.z = Math.PI / 2;
    fanCase.position.x = -2.45;
    engineRoot.add(fanCase);

    // 外涵气流
    const bypass = new THREE.Mesh(
      new THREE.CylinderGeometry(0.88, 0.78, 5.5, 48, 1, true),
      new THREE.MeshBasicMaterial({
        color: 0x2f9fe0, transparent: true, opacity: 0.05,
        side: THREE.DoubleSide, depthWrite: false, blending: THREE.AdditiveBlending
      })
    );
    bypass.rotation.z = Math.PI / 2;
    bypass.position.x = -0.1;
    engineRoot.add(bypass);

    // 出口导流叶片（外涵）
    const ogvMat = makeMat(0x8ea6c4, { metalness: 0.85, roughness: 0.35 });
    for (let s = 0; s < 2; s++) {
      const x = 1.75 + s * 0.22;
      const ogv = new THREE.BoxGeometry(0.05, 0.26, 0.035);
      ogv.translate(0, 0.78, 0);
      const inst = new THREE.InstancedMesh(ogv, ogvMat, 18);
      for (let i = 0; i < 18; i++) {
        const a = (i / 18) * Math.PI * 2;
        qx.setFromAxisAngle(new THREE.Vector3(1, 0, 0), a);
        dummy.quaternion.copy(qx);
        dummy.position.set(x, 0, 0);
        dummy.updateMatrix();
        inst.setMatrixAt(i, dummy.matrix);
      }
      inst.instanceMatrix.needsUpdate = true;
      engineRoot.add(inst);
    }

    // ---- 低压压气机 ----
    const lpc = groupFor('lpc');
    partAnchors.lpc = new THREE.Vector3(-1.15, 0.78, 0);
    const lpcMat = makeMat(0x9db3d3, { metalness: 0.86, roughness: 0.32 });
    const lpcCase = cylinder(0.56, 0.5, 1.5, makeMat(0x6b7f9e, { metalness: 0.9, roughness: 0.4 }), 48);
    lpcCase.position.x = -1.25;
    lpcCase.geometry = new THREE.CylinderGeometry(0.56, 0.5, 1.5, 48, 1, true);
    engineRoot.add(lpcCase);
    for (let s = 0; s < 4; s++) {
      const x = -1.85 + s * 0.34;
      const disk = cylinder(0.19 + 0.02 * s, 0.19 + 0.02 * s, 0.13, lpcMat, 28);
      disk.position.x = x;
      lpc.add(register(disk));
      const bg = new THREE.BoxGeometry(0.028, 0.26 + s * 0.02, 0.09);
      bg.translate(0, 0.35 + s * 0.01, 0);
      const inst = new THREE.InstancedMesh(bg, lpcMat, 24);
      for (let i = 0; i < 24; i++) {
        const a = (i / 24) * Math.PI * 2;
        qx.setFromAxisAngle(new THREE.Vector3(1, 0, 0), a);
        qy.setFromAxisAngle(new THREE.Vector3(0, 1, 0), 0.45);
        dummy.quaternion.copy(qx).multiply(qy);
        dummy.position.set(x, 0, 0);
        dummy.updateMatrix();
        inst.setMatrixAt(i, dummy.matrix);
      }
      inst.instanceMatrix.needsUpdate = true;
      lpc.add(register(inst));
    }

    // ---- 燃烧室 ----
    const comb = groupFor('combustor');
    partAnchors.combustor = new THREE.Vector3(0.2, 0.62, 0);
    const combMat = makeMat(0xbb7a48, { metalness: 0.62, roughness: 0.5, emissive: 0xff5a1f, emissiveIntensity: 0.35 });
    const combCase = cylinder(0.6, 0.6, 0.8, makeMat(0x6b7f9e, { metalness: 0.9, roughness: 0.4 }), 48);
    combCase.position.x = 0.22;
    combCase.geometry = new THREE.CylinderGeometry(0.6, 0.6, 0.8, 48, 1, true);
    engineRoot.add(combCase);
    const torus = new THREE.Mesh(new THREE.TorusGeometry(0.4, 0.135, 18, 48), combMat);
    torus.rotation.y = Math.PI / 2;
    torus.position.x = 0.2;
    comb.add(register(torus));

    const glowMat = new THREE.MeshBasicMaterial({ color: 0xff7a2e, transparent: true, opacity: 0.35, blending: THREE.AdditiveBlending, depthWrite: false });
    const glow = new THREE.Mesh(new THREE.TorusGeometry(0.34, 0.07, 12, 40), glowMat);
    glow.rotation.y = Math.PI / 2;
    glow.position.x = 0.2;
    comb.add(glow);
    comb.userData.glow = glowMat;

    for (let i = 0; i < 10; i++) {
      const a = (i / 10) * Math.PI * 2;
      const nz = cylinder(0.028, 0.028, 0.16, makeMat(0x6a7488, { metalness: 0.9, roughness: 0.3 }), 12);
      nz.position.set(-0.08, Math.cos(a) * 0.47, Math.sin(a) * 0.47);
      comb.add(register(nz));
    }

    // ---- 高压涡轮 ----
    const hpt = groupFor('hpt');
    partAnchors.hpt = new THREE.Vector3(1.15, 0.72, 0);
    const hptMat = makeMat(0xb0835f, { metalness: 0.7, roughness: 0.44, emissive: 0xff3d12, emissiveIntensity: 0.4 });
    const hptCase = cylinder(0.58, 0.56, 0.95, makeMat(0x6b7f9e, { metalness: 0.9, roughness: 0.4 }), 48);
    hptCase.position.x = 1.2;
    hptCase.geometry = new THREE.CylinderGeometry(0.58, 0.56, 0.95, 48, 1, true);
    engineRoot.add(hptCase);
    for (let s = 0; s < 3; s++) {
      const x = 0.95 + s * 0.26;
      const disk = cylinder(0.28, 0.28, 0.12, hptMat, 28);
      disk.position.x = x;
      hpt.add(register(disk));
      const bg = new THREE.BoxGeometry(0.03, 0.3, 0.1);
      bg.translate(0, 0.4, 0);
      const inst = new THREE.InstancedMesh(bg, hptMat, 20);
      for (let i = 0; i < 20; i++) {
        const a = (i / 20) * Math.PI * 2;
        qx.setFromAxisAngle(new THREE.Vector3(1, 0, 0), a);
        qy.setFromAxisAngle(new THREE.Vector3(0, 1, 0), 0.38);
        dummy.quaternion.copy(qx).multiply(qy);
        dummy.position.set(x, 0, 0);
        dummy.updateMatrix();
        inst.setMatrixAt(i, dummy.matrix);
      }
      inst.instanceMatrix.needsUpdate = true;
      hpt.add(register(inst));
    }

    // ---- 尾喷管 ----
    const noz = groupFor('nozzle');
    partAnchors.nozzle = new THREE.Vector3(2.55, 0.6, 0);
    const nozMat = makeMat(0x7b8ba4, { metalness: 0.9, roughness: 0.3 });
    const cone = new THREE.Mesh(new THREE.CylinderGeometry(0.46, 0.3, 0.85, 36, 1, true), nozMat);
    cone.rotation.z = Math.PI / 2;
    cone.position.x = 2.55;
    noz.add(register(cone));

    const ring2 = new THREE.Mesh(new THREE.TorusGeometry(0.31, 0.035, 10, 40), nozMat);
    ring2.rotation.y = Math.PI / 2;
    ring2.position.x = 2.98;
    noz.add(register(ring2));

    // 尾焰
    jet = new THREE.Mesh(
      new THREE.ConeGeometry(0.22, 1.1, 24, 1, true),
      new THREE.MeshBasicMaterial({
        color: 0x5fc8ff, transparent: true, opacity: 0.16,
        blending: THREE.AdditiveBlending, depthWrite: false, side: THREE.DoubleSide
      })
    );
    jet.rotation.z = -Math.PI / 2;
    jet.position.x = 3.45;
    engineRoot.add(jet);
    jet.userData.baseScale = 1;

    engineRoot.position.y = 0.1;
  }

  function highlight(key) {
    state.selected = key;
    Object.keys(parts).forEach((k) => {
      parts[k].traverse((o) => {
        if (!o.isMesh || !o.material || !o.material.emissive) return;
        const mat = o.material;
        if (k === key) {
          mat.emissive.setHex(0x46c8ff);
          mat.emissiveIntensity = 0.55;
        } else {
          mat.emissive.setHex(mat.userData.baseEmissive || 0);
          mat.emissiveIntensity = mat.userData.baseIntensity || 0;
        }
      });
    });
    renderPartCard(key);
    document.querySelectorAll('.chip').forEach((el) => el.classList.toggle('on', el.dataset.part === key));
  }

  function clearHighlight() {
    state.selected = null;
    Object.keys(parts).forEach((k) => {
      parts[k].traverse((o) => {
        if (!o.isMesh || !o.material || !o.material.emissive) return;
        const mat = o.material;
        mat.emissive.setHex(mat.userData.baseEmissive || 0);
        mat.emissiveIntensity = mat.userData.baseIntensity || 0;
      });
    });
    $('partCard').hidden = true;
    document.querySelectorAll('.chip').forEach((el) => el.classList.remove('on'));
  }

  function renderPartCard(key) {
    const meta = PART_META[key];
    const r = solve(true);
    const n = state.n1 / 100;
    const card = $('partCard');
    $('pcName').textContent = meta.name;
    $('pcDesc').textContent = meta.desc;
    const rows = {
      fan: [['N1', fmt(state.n1, 0) + ' %'], ['涵道比', fmt(r.bpr, 2)], ['推力', fmt(r.F, 1) + ' kN']],
      lpc: [['总压比', fmt(r.opr, 1)], ['风扇压比', fmt(r.fpr, 2)], ['进口流量', fmt(360 * Math.pow(n, 1.15), 0) + ' kg/s']],
      combustor: [['T4', fmt(r.t4, 0) + ' K'], ['燃油流量', fmt(r.mf, 2) + ' kg/s'], ['EGT', fmt(r.egt, 0) + ' °C']],
      hpt: [['EGT', fmt(r.egt, 0) + ' °C'], ['T4', fmt(r.t4, 0) + ' K'], ['HPC 裕度', fmt(r.smHpc, 1) + ' %']],
      nozzle: [['推力', fmt(r.F, 1) + ' kN'], ['EGT', fmt(r.egt, 0) + ' °C'], ['SFC', fmt(r.sfc, 1)]]
    }[key];
    $('pcMetrics').innerHTML = rows.map(([k, v]) => `<div><dt>${k}</dt><dd>${v}</dd></div>`).join('');
    card.hidden = false;
  }

  function bindPick(dom) {
    const ray = new THREE.Raycaster();
    const ndc = new THREE.Vector2();
    dom.addEventListener('pointerup', (e) => {
      if (dragMoved > 6) return;
      const rect = dom.getBoundingClientRect();
      ndc.x = ((e.clientX - rect.left) / rect.width) * 2 - 1;
      ndc.y = -((e.clientY - rect.top) / rect.height) * 2 + 1;
      ray.setFromCamera(ndc, camera);
      const hits = ray.intersectObjects(partMeshes, false);
      if (!hits.length) { clearHighlight(); return; }
      let o = hits[0].object;
      while (o && !o.userData.part) o = o.parent;
      if (o && o.userData.part) highlight(o.userData.part);
    });
  }

  function bindOrbit(dom) {
    dom.addEventListener('pointerdown', (e) => {
      dragging = true; dragMoved = 0;
      lastX = e.clientX; lastY = e.clientY;
      dom.setPointerCapture(e.pointerId);
    });
    dom.addEventListener('pointermove', (e) => {
      if (!dragging) return;
      const dx = e.clientX - lastX, dy = e.clientY - lastY;
      lastX = e.clientX; lastY = e.clientY;
      dragMoved += Math.abs(dx) + Math.abs(dy);
      orbit.theta -= dx * 0.006;
      orbit.phi = clamp(orbit.phi - dy * 0.005, 0.35, 2.3);
      autoSpin = 0;
    });
    dom.addEventListener('pointerup', () => { dragging = false; });
    dom.addEventListener('pointercancel', () => { dragging = false; });
    dom.addEventListener('wheel', (e) => {
      e.preventDefault();
      orbit.r = clamp(orbit.r + e.deltaY * 0.006, 6.2, 18);
    }, { passive: false });
  }

  function updateLabels() {
    const host = $('viewport');
    const w = host.clientWidth, h = host.clientHeight;
    const v = new THREE.Vector3();
    PART_KEYS.forEach((k) => {
      const el = labels[k];
      const anchor = partAnchors[k].clone();
      anchor.y += 0.55;
      v.copy(anchor).project(camera);
      const visible = v.z < 1 && Math.abs(v.x) < 1.15 && Math.abs(v.y) < 1.15;
      el.classList.toggle('show', visible);
      el.style.left = ((v.x * 0.5 + 0.5) * w).toFixed(1) + 'px';
      el.style.top = ((-v.y * 0.5 + 0.5) * h).toFixed(1) + 'px';
    });
  }

  function update3D(dt) {
    if (!renderer) return;

    // 风扇/压气机转动
    const spin = (state.n1 / 100) * 2.2;
    if (parts.fan) parts.fan.rotation.x += spin * dt;
    if (parts.lpc) parts.lpc.rotation.x += spin * 1.6 * dt;
    if (parts.hpt) parts.hpt.rotation.x += spin * 1.25 * dt;

    // 燃烧室/涡轮发光
    const r = solve(true);
    if (parts.combustor && parts.combustor.userData.glow) {
      parts.combustor.userData.glow.opacity = 0.18 + 0.5 * (r.t4 - 900) / 1050;
    }
    parts.combustor && parts.combustor.traverse((o) => {
      if (o.isMesh && o.material && o.material.emissive && o.material.userData.baseEmissive === 0xff5a1f) {
        if (state.selected !== 'combustor') o.material.emissiveIntensity = 0.2 + 0.6 * (r.t4 - 900) / 1050;
      }
    });
    parts.hpt && parts.hpt.traverse((o) => {
      if (o.isMesh && o.material && o.material.emissive && o.material.userData.baseEmissive === 0xff3d12) {
        if (state.selected !== 'hpt') o.material.emissiveIntensity = 0.18 + 0.7 * (r.egt - 400) / 600;
      }
    });

    // 尾焰
    if (jet) {
      const s = clamp(r.F / 130, 0.25, 1.25);
      jet.scale.set(1, s, 1);
      jet.material.opacity = 0.08 + 0.22 * clamp(r.F / 130, 0, 1.2);
      jet.material.color.setHex(r.egt > 780 ? 0xff9550 : 0x5fc8ff);
    }

    // 鸟击抖动 + 风扇泛红
    faultT += dt;
    if (state.fault) {
      engineRoot.position.x = Math.sin(faultT * 46) * 0.012;
      engineRoot.position.y = 0.1 + Math.cos(faultT * 37) * 0.008;
      parts.fan && parts.fan.traverse((o) => {
        if (o.isMesh && o.material && o.material.emissive) {
          if (state.selected !== 'fan') {
            o.material.emissive.setHex(0xff3b2f);
            o.material.emissiveIntensity = 0.25 + 0.35 * Math.abs(Math.sin(faultT * 5));
          }
        }
      });
    } else {
      engineRoot.position.x = 0;
      engineRoot.position.y = 0.1;
      parts.fan && parts.fan.traverse((o) => {
        if (o.isMesh && o.material && o.material.emissive && state.selected !== 'fan') {
          o.material.emissive.setHex(o.material.userData.baseEmissive || 0);
          o.material.emissiveIntensity = o.material.userData.baseIntensity || 1;
        }
      });
    }

    updateLabels();
  }

  function animate(t) {
    requestAnimationFrame(animate);
    const now = t * 0.001;
    const dt = Math.min(0.05, now - animate.last || 0.016);
    animate.last = now;

    update3D(dt);

    if (!dragging) {
      autoSpin += dt;
      if (autoSpin > 3) orbit.theta += dt * 0.05;
    }

    const cp = Math.cos(orbit.phi), sp = Math.sin(orbit.phi);
    camera.position.set(
      orbit.target.x + orbit.r * sp * Math.cos(orbit.theta),
      orbit.target.y + orbit.r * cp,
      orbit.target.z + orbit.r * sp * Math.sin(orbit.theta)
    );
    camera.lookAt(orbit.target.x, orbit.target.y, orbit.target.z);
    renderer.render(scene, camera);
  }

  // ============================================================
  // 6. 读数、滑杆、预设
  // ============================================================

  function updateUI() {
    const r = solve(true);
    $('vN1').textContent = fmt(state.n1, 0) + '%';
    $('vH').textContent = fmt(state.h, 0) + ' m';
    $('vMa').textContent = fmt(state.ma, 2);
    $('vT4').textContent = fmt(state.t4, 0) + ' K';

    $('oF').textContent = fmt(r.F, 1);
    $('oEgt').textContent = fmt(r.egt, 0);
    $('oSfc').textContent = fmt(r.sfc, 1);
    $('oSm').textContent = fmt(r.smHpc, 1);

    const egtBox = $('oEgt').parentElement;
    egtBox.classList.toggle('alarm', r.egt > 900);
    egtBox.classList.toggle('warn', r.egt > 850 && r.egt <= 900);
    const smBox = $('oSm').parentElement;
    smBox.classList.toggle('alarm', r.smHpc < 10);
    smBox.classList.toggle('warn', r.smHpc < 15 && r.smHpc >= 10);

    document.querySelectorAll('.presets button[data-preset]').forEach((b) => {
      b.classList.toggle('on', b.dataset.preset === 'bird' && state.fault);
    });

    redrawCharts();
    if (state.selected) renderPartCard(state.selected);
  }

  function setState(patch, opts = {}) {
    Object.assign(state, patch);
    $('n1').value = state.n1;
    $('h').value = state.h;
    $('ma').value = state.ma;
    $('t4').value = state.t4;
    updateUI();
    if (!opts.silent) {
      // 3D 选择的部件卡片同步
    }
  }

  function applyPreset(name) {
    const presets = {
      idle: { n1: 27, h: 0, ma: 0, t4: 1880, fault: false },
      cruise: { n1: 82, h: 10668, ma: 0.78, t4: 1820, fault: false },
      takeoff: { n1: 100, h: 0, ma: 0.25, t4: 1920, fault: false },
      reset: { n1: 85, h: 0, ma: 0.25, t4: 1880, fault: false }
    };
    if (name === 'bird') {
      setState({ n1: 85, h: 1200, ma: 0.32, t4: 1900, fault: true });
      highlight('fan');
      return 'bird';
    }
    setState(presets[name]);
    return name;
  }

  // ============================================================
  // 7. 对话
  // ============================================================

  const messages = $('messages');

  function addMsg(role, html, opts = {}) {
    const div = document.createElement('div');
    div.className = 'msg ' + role;
    div.innerHTML = html;
    if (opts.calls && opts.calls.length) {
      const calls = document.createElement('div');
      calls.className = 'calls';
      calls.innerHTML = opts.calls.map(c => `<span class="call">${c}</span>`).join('');
      div.appendChild(calls);
    }
    if (opts.cite) {
      const cite = document.createElement('span');
      cite.className = 'cite';
      cite.textContent = '依据：' + opts.cite;
      div.appendChild(cite);
    }
    messages.appendChild(div);
    messages.scrollTop = messages.scrollHeight;
    return div;
  }

  function typing() {
    const div = document.createElement('div');
    div.className = 'msg bot';
    div.innerHTML = '<span class="typing"><i></i><i></i><i></i></span>';
    messages.appendChild(div);
    messages.scrollTop = messages.scrollHeight;
    return div;
  }

  const KB = {
    nasa: 'NASA Glenn《Beginner\'s Guide to Aeronautics》（美国政府作品，公开可引用）',
    ccar: 'CCAR-33 部《航空发动机适航规定》（民航局公开规章）',
    ntsb: 'NTSB 航空事故调查报告（美国政府作品，公有领域）'
  };

  function pct(cur, base) {
    if (!base) return '0';
    return ((cur - base) / base * 100).toFixed(1);
  }

  function answerFor(q) {
    const text = q.trim();
    const r = solve(true);
    const clean = solve(false);
    const n = state.n1 / 100;

    if (/鸟击|撞鸟|吸鸟|鸟撞/.test(text)) {
      if (!state.fault) setState({ fault: true });
      highlight('fan');
      return {
        html: `鸟击后风扇叶片会卷边或断裂，<b>流量与效率同时下降</b>（演示按 6% 流量、4% 压比损失折算）。` +
          `结果是：推力从 <span class="num">${fmt(clean.F, 1)}</span> 掉到 <span class="num">${fmt(r.F, 1)} kN</span>（${pct(r.F, clean.F)}%），` +
          `EGT 从 <span class="num">${fmt(clean.egt, 0)}</span> 升到 <span class="num">${fmt(r.egt, 0)} °C</span>，` +
          `风扇喘振裕度掉到 <span class="num">${fmt(r.smFan, 1)}%</span>。<br>` +
          `处置顺序：<b>收油门降 N1</b> → 监控 EGT 与振动 → 落地孔探（borescope）检查叶片。`,
        calls: ['set_condition({fault:"bird_strike"})', 'inject_fault("fan_damage")', 'highlight_part("fan")', 'run_simulation()'],
        cite: KB.ntsb + '；' + KB.nasa
      };
    }

    if (/复位|恢复|清除|修好/.test(text)) {
      if (state.fault) setState({ fault: false });
      return {
        html: `已复位到健康构型：推力 <span class="num">${fmt(r.F, 1)} kN</span>、EGT <span class="num">${fmt(r.egt, 0)} °C</span>、裕度 <span class="num">${fmt(r.smHpc, 1)}%</span>。`,
        calls: ['clear_fault()', 'run_simulation()']
      };
    }

    if (/慢车|巡航|起飞|爬升/.test(text)) {
      if (/慢车/.test(text)) { applyPreset('idle'); }
      else if (/巡航/.test(text)) { applyPreset('cruise'); }
      else { applyPreset('takeoff'); }
      const rr = solve(true);
      return {
        html: `已切到对应工况：N1 <span class="num">${fmt(state.n1, 0)}%</span>、H <span class="num">${fmt(state.h, 0)} m</span>、Ma <span class="num">${fmt(state.ma, 2)}</span> → 推力 <span class="num">${fmt(rr.F, 1)} kN</span>、EGT <span class="num">${fmt(rr.egt, 0)} °C</span>。`,
        calls: ['set_condition({preset})', 'run_simulation()']
      };
    }

    const partHit = PART_KEYS.find(k => text.includes(PART_META[k].name));
    if (partHit && /坏|损|故障|失效|摔|断|烧/.test(text)) {
      highlight(partHit);
      const effect = {
        fan: '风扇流量和压比下降，直接掉推力；EGT 会被动升高，畸变还会吃掉喘振裕度。',
        lpc: '低压压气机压比下降，核心机进气不足，推力下降、EGT 升高；严重时与风扇共同喘振。',
        combustor: '出口温度场不均，局部超温，EGT 升高、冒烟；极端情况烧穿火焰筒。',
        hpt: '涡轮做功能力下降，为保持推力只能多供油，EGT 显著升高；叶片蠕变/涂层剥落是主要失效模式。',
        nozzle: '排气速度下降、推力损失；不对称时还会带来偏航力矩。'
      }[partHit];
      return {
        html: `${PART_META[partHit].name}故障的影响链：${effect}<br>当前工况下：推力 <span class="num">${fmt(r.F, 1)} kN</span>、EGT <span class="num">${fmt(r.egt, 0)} °C</span>、HPC 裕度 <span class="num">${fmt(r.smHpc, 1)}%</span>。`,
        calls: [`highlight_part("${partHit}")`, 'explain_fault_chain()'],
        cite: KB.ccar
      };
    }

    if (/推力|推重|多大劲|几吨/.test(text)) {
      const bpr = 5.6 - 1.4 * n;
      return {
        html: `推力 = 核心机动量增量 + 涵道动量增量（含喷口压力项）。当前 N1 <span class="num">${fmt(state.n1, 0)}%</span>、H <span class="num">${fmt(state.h, 0)} m</span>、Ma <span class="num">${fmt(state.ma, 2)}</span>、T4 <span class="num">${fmt(state.t4, 0)} K</span>，` +
          `总推力 <span class="num">${fmt(r.F, 1)} kN</span>，涵道比约 <span class="num">${fmt(bpr, 2)}</span>，外涵贡献了大头。<br>` +
          `把 N1 从当前拉到 100%，看左下曲线：推力近似按 1.1–1.2 次方增长；高度升高、空气密度下降，推力会明显变小。`,
        calls: ['run_simulation()', 'explain("thrust_budget")'],
        cite: KB.nasa
      };
    }

    if (/耗油|SFC|油量|省油/.test(text)) {
      return {
        html: `当前耗油率 <span class="num">${fmt(r.sfc, 1)} kg/(kN·h)</span>，燃油流量约 <span class="num">${fmt(r.mf, 2)} kg/s</span>。` +
          `涡扇靠大涵道比把“推力”更多分配给低速外涵气流，所以比涡喷省油；但低转速时 SFC 会变差（曲线左端翘起），高马赫数也会变差。`,
        calls: ['run_simulation()'],
        cite: KB.nasa
      };
    }

    if (/EGT|排气温度|超温|温度/.test(text)) {
      return {
        html: `EGT 是<b>涡轮出口总温</b>，不是燃烧室温度。当前 <span class="num">${fmt(r.egt, 0)} °C</span>，红线 950 °C（图上虚线）。` +
          `它随 T4 升高、随 N1 降低而升高；高空密度低，同样推力需要更高 N1/EGT。` +
          `超温会加速涡轮叶片蠕变和涂层剥落——这是发动机寿命的头号杀手。`,
        calls: ['run_simulation()', 'check_limit("EGT", 950)'],
        cite: KB.ccar
      };
    }

    if (/喘振|裕度|失速|稳定/.test(text)) {
      return {
        html: `喘振裕度 = 压气机工作点离喘振边界的相对余量。当前高压压气机 <span class="num">${fmt(r.smHpc, 1)}%</span>，风扇 <span class="num">${fmt(r.smFan, 1)}%</span>；` +
          `低于 10% 就进入告警区。高 T4、低转速、进气畸变（鸟击、侧风）都会吃掉裕度。`,
        calls: ['run_simulation()', 'check_limit("SM_HPC", 10)'],
        cite: KB.nasa
      };
    }

    if (/原理|怎么工作|工作过程|涵道比|涡扇|发动机怎么/.test(text)) {
      return {
        html: `涡扇的工作过程：<b>吸气 → 风扇/压气机压缩 → 燃烧室加热 → 涡轮膨胀做功 → 喷管加速排气</b>。` +
          `外涵冷气流不经过核心机，靠风扇直接加速产生大部分推力；涵道比越大，通常越省油、噪音越低。` +
          `当前涵道比约 <span class="num">${fmt(5.6 - 1.4 * n, 2)}</span>，总压比约 <span class="num">${fmt(7 + 30 * n * n, 1)}</span>。`,
        calls: ['explain("turbofan_cycle")'],
        cite: KB.nasa
      };
    }

    if (/数据|来源|真实|精度|准不准|型号/.test(text)) {
      return {
        html: `这套演示只用公开资料：NASA Glenn 的科普条目、CCAR-33 部规章、NTSB 公开事故报告；3D 是自建参数化几何。` +
          `性能模型是<b>教学量级简化循环</b>，不是真实型号数据，误差边界在说明文档里写明；代理模型离线拟合，留出集误差已标注。`,
        calls: ['describe_sources()'],
        cite: KB.nasa + '；' + KB.ccar
      };
    }

    if (/你是谁|能做什么|会什么|介绍/.test(text)) {
      return {
        html: `我是航发智擎的演示助手：能改工况（N1/高度/Ma/T4）、点部件看说明、注入鸟击看故障链，也能回答推力、EGT、喘振裕度、部件故障这些问题。` +
          `所有数字都从仿真/代理模型取，不靠大模型编。`,
        calls: ['describe_capabilities()']
      };
    }

    return {
      html: `这个问题超出我的知识库了。你可以问我：<b>推力怎么来、EGT 为什么升高、喘振裕度是什么、鸟击会怎样、风扇坏了会怎样</b>；` +
        `也可以直接拖滑杆或点左边部件。`,
      calls: ['retrieve(top_k=3)', 'no_answer()']
    };
  }

  function ask(text) {
    if (!text) return;
    addMsg('user', text.replace(/[<>&]/g, s => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;' }[s])));
    const t = typing();
    const delay = 260 + Math.random() * 240;
    setTimeout(() => {
      const res = answerFor(text);
      t.remove();
      addMsg('bot', res.html, { calls: res.calls, cite: res.cite });
    }, delay);
  }

  // ============================================================
  // 8. 基准测试
  // ============================================================

  function bench() {
    const v = vals();
    const out = $('benchOut');

    const measure = (fn) => {
      let n = 0;
      const t0 = performance.now();
      let t = t0;
      while (t - t0 < 6 && n < 400000) {
        fn();
        n++;
        t = performance.now();
        if (n > 400 && t === t0) break;
      }
      return { per: (t - t0) / Math.max(n, 1), n };
    };

    // 预热
    for (let i = 0; i < 50; i++) { cycle(v); surrogate(v); }

    const c = measure(() => cycle(v).F);
    const s = measure(() => surrogate(v).F);

    if (!(c.per > 0) || !(s.per > 0)) {
      out.innerHTML = '当前环境计时精度不足（无头浏览器/虚拟时钟）。在本地浏览器中打开再点一次即可。';
      return;
    }

    const speed = c.per / s.per;
    out.innerHTML =
      `0D 循环 <b>${(c.per * 1000).toFixed(0)} µs</b>/点 · 代理 <b>${(s.per * 1000).toFixed(2)} µs</b>/点<br>` +
      `加速 <b>${speed.toFixed(0)}×</b> · 整条 81 点曲线：<b>${(c.per * 81).toFixed(1)} ms</b> → <b>${(s.per * 81).toFixed(2)} ms</b>` +
      `<br><span style="color:#6f809f">代理模型留出集误差：推力 ${SUR.meta.metrics.thrust_kN.rmse_pct.toFixed(1)}% · EGT ${SUR.meta.metrics.egt_C.rmse_pct.toFixed(2)}%</span>`;
  }

  // ============================================================
  // 9. 绑定与启动
  // ============================================================

  function bindUI() {
    // 图表画布注册
    document.querySelectorAll('canvas[data-chart]').forEach((c) => {
      chartCanvases[c.dataset.chart] = c;
    });
    if (window.ResizeObserver) {
      const chartWrap = document.querySelector('.charts');
      if (chartWrap) {
        new ResizeObserver(() => redrawCharts()).observe(chartWrap);
      }
    }

    // 部件 chips
    const chips = $('partChips');
    PART_KEYS.forEach((k) => {
      const b = document.createElement('button');
      b.className = 'chip';
      b.dataset.part = k;
      b.textContent = PART_META[k].name;
      b.addEventListener('click', () => highlight(k));
      chips.appendChild(b);
    });

    $('partClose').addEventListener('click', clearHighlight);

    // 滑杆
    const sliders = [
      ['n1', 'n1', v => Number(v)],
      ['h', 'h', v => Number(v)],
      ['ma', 'ma', v => Number(v)],
      ['t4', 't4', v => Number(v)]
    ];
    sliders.forEach(([id, key, conv]) => {
      $(id).addEventListener('input', (e) => {
        state[key] = conv(e.target.value);
        updateUI();
      });
    });

    $('cutaway').addEventListener('input', (e) => {
      state.cut = Number(e.target.value);
      clipPlane.constant = 1.3 - 1.55 * state.cut;
    });

    // 预设
    document.querySelectorAll('.presets button').forEach((b) => {
      b.addEventListener('click', () => {
        const name = b.dataset.preset;
        if (name === 'bird') {
          applyPreset('bird');
          addMsg('bot', '已注入鸟击：风扇受损、流量与效率下降。看曲线和 3D 高亮，再问我“为什么推力下降”。',
            { calls: ['inject_fault("fan_damage")', 'highlight_part("fan")'] });
        } else if (name === 'reset') {
          applyPreset('reset');
          addMsg('bot', '已复位到健康构型。', { calls: ['clear_fault()'] });
        } else {
          applyPreset(name);
        }
      });
    });

    // 模型切换
    document.querySelectorAll('#modelSeg button').forEach((b) => {
      b.addEventListener('click', () => {
        state.model = b.dataset.model;
        document.querySelectorAll('#modelSeg button').forEach(x => x.classList.toggle('on', x === b));
        const t0 = performance.now();
        solve(true);
        const dt = performance.now() - t0;
        updateUI();
        addMsg('bot', `已切到 <b>${b.dataset.model === 'cycle' ? '0D 循环' : '代理模型'}</b>，单次求解 ${(dt * 1000).toFixed(0)} µs（含界面开销）。`, {});
      });
    });

    // 聊天
    $('composer').addEventListener('submit', (e) => {
      e.preventDefault();
      const input = $('ask');
      const text = input.value.trim();
      if (!text) return;
      input.value = '';
      ask(text);
    });

    document.querySelectorAll('#quick button').forEach((b) => {
      b.addEventListener('click', () => ask(b.textContent));
    });

    $('benchBtn').addEventListener('click', bench);

    window.addEventListener('resize', () => {
      redrawCharts();
    });
  }

  function start() {
    if (new URLSearchParams(location.search).has('static')) {
      document.body.classList.add('static');
    }
    bindUI();
    init3D();          // 需要先有 surrogate/cycle，再建场景
    updateUI();

    addMsg('bot',
      '你好，我是<b>航发智擎</b>的演示助手。左边是自建涡扇剖视，右边可以改工况，下方是随 N1 变化的性能曲线。' +
      '所有数字都从仿真/代理模型取，不靠大模型编。<br>试试：<b>鸟击会怎样？</b> 或者拖一下油门。',
      { calls: ['load_surrogate()', 'load_knowledge_base()'] });

    // 初始状态：巡航
    setState({ n1: 82, h: 10668, ma: 0.78, t4: 1820 });

    // 深链接：演示时可直接打开某个状态
    if (location.hash === '#bird') {
      setTimeout(() => { applyPreset('bird'); ask('鸟击会怎样？'); }, 500);
    } else if (location.hash === '#bench') {
      setTimeout(bench, 800);
    } else if (location.hash === '#takeoff') {
      setTimeout(() => applyPreset('takeoff'), 400);
    }
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', start);
  } else {
    start();
  }
})();
