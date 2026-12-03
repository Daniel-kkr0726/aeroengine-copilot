/* 航发智擎 · 交互演示
 * 纯前端、零外部依赖：three.js（本地）+ 离线拟合的代理模型。
 * 说明：所有性能数字来自教学量级简化模型，不是真实型号数据。
 */
(function () {
  'use strict';

  // ============================================================
  // 1–3. 仿真引擎委托（由 assets/sim.js 提供 window.AERO_SIM）
  // ============================================================

  const SIM = window.AERO_SIM;
  const SUR = window.SURROGATE;

  const state = {
    n1: 85, h: 0, ma: 0.25, t4: 1880,
    deltaISA: 0, bprScale: 1.0, fanD: 1.0, etaFan: 1.0, etaComp: 1.0, etaTurb: 1.0,
    model: 'surrogate',       // 'surrogate' | 'cycle'
    fault: false,
    severity: 1.0,
    selected: null,
    cut: 0.34,
    explode: 0                // 爆炸视图 0—1（0 = 五个部件收拢在一起）
  };

  const PART_KEYS = ['fan', 'lpc', 'combustor', 'hpt', 'nozzle'];

  function vals() { return [state.n1, state.h, state.ma, state.t4]; }

  function solve(withFault = true, fanD = state.fanD, model = state.model) {
    return SIM.runSimulation({
      n1: state.n1,
      h: state.h,
      ma: state.ma,
      t4: state.t4,
      deltaISA: state.deltaISA,
      bprScale: state.bprScale,
      fanD,
      etaFan: state.etaFan,
      etaComp: state.etaComp,
      etaTurb: state.etaTurb,
      model,
      fault: withFault && state.fault ? 'bird_strike' : false,
      severity: withFault && state.fault ? state.severity : 0
    });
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
    const res = SIM.sweepN1({
      n1: state.n1,
      h: state.h,
      ma: state.ma,
      t4: state.t4,
      deltaISA: state.deltaISA,
      bprScale: state.bprScale,
      fanD: state.fanD,
      etaFan: state.etaFan,
      etaComp: state.etaComp,
      etaTurb: state.etaTurb,
      model: state.model,
      fault: withFault && state.fault ? 'bird_strike' : false,
      severity: withFault && state.fault ? state.severity : 0
    }, 2);
    return res.points.map(pt => ({ x: pt.n1, y: pt[key] }));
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

  let scene, camera, renderer, engineRoot, clipPlane, fanReference;
  let ductExperiment;
  let ductSelected = false;
  let nozzleRings;
  // null 表示教学模型；数值表示已进入 pyCycle 标准巡航。
  let nozzleAreaPercent = null;
  const NOZZLE_REFERENCE = window.AERO_NOZZLE_REFERENCE;
  const NOZZLE_BASELINE = NOZZLE_REFERENCE.evaluate(100);
  const NOZZLE_INNER_RADIUS = 0.31;
  const NOZZLE_OUTER_RADIUS = 0.69;
  let parts = {};
  let partMeshes = [];
  const caseMeshes = {};      // 机匣/外壳：跟着部件走、能接住点击，但不参与转子自转
  let labels = {};
  let jet;
  let nacelleMesh = null;     // 短舱：不在 5 个部件组里，爆炸/剖切时要单独处理
  let faultT = 0;
  let dragging = false, dragMoved = 0, lastX = 0, lastY = 0;
  let orbit = { theta: 0.95, phi: 1.24, r: 9.6, target: { x: 0.1, y: 0.05, z: 0 } };
  let autoSpin = 0;

  // ============================================================
  // 2.5 相机预设、爆炸视图、相机补间（B：分步讲解用）
  // ============================================================

  // 相机预设：theta/phi 是球坐标角度，r 是距离，target 是看向的点。
  // 各部件是沿 X 轴躺着的，x 值取自 buildEngine 里的 partAnchors。
  const CAM_PRESETS = {
    overview:  { theta: 0.95, phi: 1.24, r: 9.6, target: { x: 0.10, y: 0.05, z: 0 } },
    fan:       { theta: 1.30, phi: 1.34, r: 4.2, target: { x: -2.45, y: 0.50, z: 0 } },
    lpc:       { theta: 1.20, phi: 1.30, r: 4.0, target: { x: -1.15, y: 0.45, z: 0 } },
    combustor: { theta: 1.05, phi: 1.28, r: 3.6, target: { x: 0.20, y: 0.35, z: 0 } },
    hpt:       { theta: 0.90, phi: 1.30, r: 3.8, target: { x: 1.15, y: 0.40, z: 0 } },
    nozzle:    { theta: 0.75, phi: 1.34, r: 4.4, target: { x: 2.55, y: 0.40, z: 0 } }
  };

  // 爆炸视图：各部件沿 X 轴推开的比例（中心件不动，越靠外推得越远）
  const EXPLODE_OFFSET = { fan: -0.95, lpc: -0.45, combustor: 0, hpt: 0.45, nozzle: 0.95 };

  // 相机补间状态：只改 orbit 的四个参数，animate() 每帧照常算相机位置
  const camTween = { active: false, t: 0, dur: 0.9, from: null, to: null };

  const lerp = (a, b, k) => a + (b - a) * k;
  const easeInOut = (k) => (k < 0.5 ? 2 * k * k : 1 - Math.pow(-2 * k + 2, 2) / 2);

  // 角度工具：把任意角度折回 (-π, π]，并求出两角之间的最短转向。
  // 没有这个，拖几圈之后 theta 会累加到几十弧度，归位时会反着多转好几圈。
  const TWO_PI = Math.PI * 2;
  function wrapPi(a) {
    let x = a % TWO_PI;
    if (x > Math.PI) x -= TWO_PI;
    if (x < -Math.PI) x += TWO_PI;
    return x;
  }
  function shortestDelta(from, to) { return wrapPi(to - from); }

  function flyTo(preset, ms = 900) {
    if (!preset) return;
    camTween.from = {
      theta: orbit.theta, phi: orbit.phi, r: orbit.r,
      target: { x: orbit.target.x, y: orbit.target.y, z: orbit.target.z }
    };
    camTween.to = {
      theta: preset.theta, phi: preset.phi, r: preset.r,
      target: { x: preset.target.x, y: preset.target.y, z: preset.target.z }
    };
    // 关键：转角和目标角之间只走最短的那一边
    camTween.to.theta = camTween.from.theta + shortestDelta(camTween.from.theta, preset.theta);
    camTween.t = 0;
    camTween.dur = Math.max(0.15, ms / 1000);
    camTween.active = true;
    autoSpin = 0;
  }

  // 每帧调用一次：把 orbit 从起点插值到终点
  function applyCamTween(dt) {
    if (!camTween.active) return;
    camTween.t = Math.min(1, camTween.t + dt / camTween.dur);
    const k = easeInOut(camTween.t);
    orbit.theta = lerp(camTween.from.theta, camTween.to.theta, k);
    orbit.phi = lerp(camTween.from.phi, camTween.to.phi, k);
    orbit.r = lerp(camTween.from.r, camTween.to.r, k);
    orbit.target.x = lerp(camTween.from.target.x, camTween.to.target.x, k);
    orbit.target.y = lerp(camTween.from.target.y, camTween.to.target.y, k);
    orbit.target.z = lerp(camTween.from.target.z, camTween.to.target.z, k);
    if (camTween.t >= 1) {
      camTween.active = false;
      orbit.theta = wrapPi(orbit.theta);   // 补间结束顺手归一，保持数值在 ±π
    }
  }

  // 每帧调用一次：把 5 个部件沿 X 轴推开 / 收拢
  function applyExplode() {
    const k = state.explode || 0;
    Object.keys(EXPLODE_OFFSET).forEach((key) => {
      const dx = EXPLODE_OFFSET[key] * k * 1.6;
      if (parts[key]) parts[key].position.x = dx;
      // 机匣跟着自己的部件走，不然炸开后叶片飞了、壳子还钉在原地
      (caseMeshes[key] || []).forEach((m) => { m.position.x = m.userData.baseX + dx; });
    });
    // 短舱是半透明的外壳，炸开时要淡下去，否则看着像没动
    if (nacelleMesh && nacelleMesh.material) {
      nacelleMesh.material.opacity = 0.28 * (1 - 0.7 * k);
    }
  }

  // ============================================================
  // 2.6 B2：温度 → 颜色（示意色阶，不是真实温度场）
  // ============================================================

  const TEMP_STOPS = [
    { t: 300,  c: new THREE.Color(0x3f7bd9) },   // 冷蓝
    { t: 650,  c: new THREE.Color(0xe8c85a) },   // 黄
    { t: 1000, c: new THREE.Color(0xe4552e) },   // 橙红
    { t: 1300, c: new THREE.Color(0xa81f14) }    // 暗红
  ];

  function tempColor(tC, out) {
    const c = out || new THREE.Color();
    if (!(typeof tC === 'number') || !isFinite(tC)) return c.set(0x8a98ad);
    if (tC <= TEMP_STOPS[0].t) return c.copy(TEMP_STOPS[0].c);
    for (let i = 1; i < TEMP_STOPS.length; i += 1) {
      const a = TEMP_STOPS[i - 1], b = TEMP_STOPS[i];
      if (tC <= b.t) {
        const k = (tC - a.t) / (b.t - a.t);
        return c.copy(a.c).lerp(b.c, k);
      }
    }
    return c.copy(TEMP_STOPS[TEMP_STOPS.length - 1].c);
  }

  const _tempOut = new THREE.Color();

  // 温度取哪来：优先 C 的 stations（契约 C-1），没有就退回 t4/egt 近似
  function applyTempColors(r) {
    const st = (r && r.stations) || null;
    const t4C = (st && typeof st.t4C === 'number') ? st.t4C : (r.t4 - 273.15);
    const t45C = (st && typeof st.t45C === 'number') ? st.t45C : r.egt;
    const t5C = (st && typeof st.t5C === 'number') ? st.t5C : r.egt;
    const map = { combustor: t4C, hpt: t45C, nozzle: t5C };

    Object.keys(map).forEach((key) => {
      const g = parts[key];
      if (!g || state.selected === key) return;      // 高亮优先，选中件不被温度色覆盖
      tempColor(map[key], _tempOut);
      g.traverse((o) => {
        if (o.isMesh && o.material && o.material.color && !o.userData.fixedColor) {
          o.material.color.lerp(_tempOut, 0.15);      // 平滑过渡，拖滑杆时不闪
        }
      });
    });
  }

  // ============================================================
  // 2.7 B4：镜头归位（主动 + 8 秒被动）
  // ============================================================

  let idleTimer = null;
  const IDLE_MS = 8000;          // 松手后多久自动回全景

  // 三条例外：讲解中 / 部件卡打开 / 补间进行中 都不许自动归位
  function canAutoHome() {
    if (dragging || camTween.active) return false;
    if (window.TEACH_UI && typeof window.TEACH_UI.current === 'function' && window.TEACH_UI.current()) return false;
    const card = $('partCard');
    if (card && !card.hidden) return false;
    return true;
  }

  function resetView(ms = 700) {
    clearHighlight();
    state.selected = null;
    flyTo(CAM_PRESETS.overview, ms);
    return { ok: true };
  }

  // 每次交互后重新计时
  function pokeIdle() {
    if (idleTimer) clearTimeout(idleTimer);
    idleTimer = setTimeout(() => {
      idleTimer = null;
      if (canAutoHome()) resetView(900);
    }, IDLE_MS);
  }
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
    buildDuctExperiment();
    updateDuctExperiment();

    // B1：气流粒子。剖切要兼容，把 clipPlane 传进去（不给 C/D，只在内部用）
    if (window.AERO_FLOW) window.AERO_FLOW.init(scene, host, { clipPlane });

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

  function buildDuctExperiment() {
    const group = new THREE.Group();
    group.name = 'duct-experiment';
    group.position.set(-1, -0.95, 1.2);
    const radius = 0.13;
    const tube = new THREE.Mesh(
      new THREE.CylinderGeometry(radius, radius, 1, 32, 1, true),
      new THREE.MeshBasicMaterial({
        color: 0x42c8ff, transparent: true, opacity: 0.26,
        side: THREE.DoubleSide, depthWrite: false
      })
    );
    tube.name = 'duct-tube';
    tube.rotation.z = Math.PI / 2;
    group.add(tube);
    const ringEl = (color, thickness) => {
      const ring = new THREE.Mesh(
        new THREE.TorusGeometry(radius, thickness, 8, 40),
        new THREE.MeshBasicMaterial({ color })
      );
      ring.rotation.y = Math.PI / 2;
      group.add(ring);
      return ring;
    };
    ringEl(0x42c8ff, 0.014);
    const reference = ringEl(0xecc575, 0.009);
    reference.name = 'duct-baseline';
    const outlet = ringEl(0x42c8ff, 0.018);
    outlet.name = 'duct-outlet';
    engineRoot.add(group);
    ductExperiment = { group, tube, reference, outlet };
  }

  function readDuctResult(length = Number($('ductLength').value)) {
    // Darcy–Weisbach：固定密度、平均流速、水力直径和 Darcy 摩擦因子。
    const lossPerMeter = (0.02 / 0.20) * (1.2 * 30 ** 2 / 2);
    return { lengthMeters: length, pressureLossPa: length * lossPerMeter };
  }

  function updateDuctExperiment() {
    const slider = $('ductLength');
    const length = Number(slider.value);
    const baseline = Number(slider.defaultValue);
    $('ductLengthValue').textContent = fmt(length, 2) + ' m';
    $('ductSpan').style.width = (length / Number(slider.max) * 100) + '%';
    $('ductLoss').textContent = '流道长度 ' + fmt(baseline, 2) + ' → ' + fmt(length, 2) + ' m\n' +
      '基准压降 ' + fmt(readDuctResult(baseline).pressureLossPa, 1) + ' Pa → 当前 ' +
        fmt(readDuctResult(length).pressureLossPa, 1) + ' Pa\n教学设定：ρ 1.2 kg/m³，流速 30 m/s，水力直径 0.20 m，摩擦因子 0.02。';
    if (!ductExperiment) return;
    const { group, tube, reference, outlet } = ductExperiment;
    group.visible = $('geometryLab').open && nozzleAreaPercent === null;
    tube.scale.y = length;
    tube.position.x = length / 2;
    tube.material.opacity = ductSelected ? 0.56 : 0.26;
    reference.position.x = baseline;
    reference.visible = length !== baseline;
    outlet.position.x = length;
  }

  function setDuctLength(lengthMeters) {
    const slider = $('ductLength');
    if (!Number.isFinite(lengthMeters) || lengthMeters < Number(slider.min) || lengthMeters > Number(slider.max)) {
      return { ok: false, error: '流道长度须在 0.50–2.00 m 内。' };
    }
    const before = readDuctResult();
    const leftReference = leaveNozzleReference();
    slider.value = fmt(lengthMeters, 2);
    $('geometryLab').open = true;
    if (state.selected) clearHighlight();
    if (!ductSelected) flyTo(CAM_PRESETS.overview, 650);
    ductSelected = true;
    updateDuctExperiment();
    if (leftReference) updateUI();
    return { ok: true, before, after: readDuctResult() };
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

  // 机匣不是转子：不能塞进 parts[key]（会跟着自转），但必须能点中、也要跟着爆炸位移
  function attachCase(mesh, key) {
    mesh.userData.part = key;
    mesh.userData.baseX = mesh.position.x;
    if (!caseMeshes[key]) caseMeshes[key] = [];
    caseMeshes[key].push(mesh);
    return register(mesh);
  }

  function forEachPartMesh(key, fn) {
    if (parts[key]) parts[key].traverse(fn);
    (caseMeshes[key] || []).forEach(fn);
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
    nacelleMesh = nacelle;      // 存到模块级变量，爆炸视图要调它的透明度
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
    fanReference = new THREE.Mesh(
      new THREE.TorusGeometry(0.72, 0.009, 8, 64),
      new THREE.MeshBasicMaterial({ color: 0xecc575, transparent: true, opacity: 0.78 })
    );
    fanReference.rotation.y = Math.PI / 2;
    fanReference.position.x = -2.45;
    fanReference.visible = false;
    fan.add(fanReference);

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
    attachCase(fanCase, 'fan');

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
    // 机匣沿 X 从 r0 收到 r1（进气侧粗、排气侧细）。
    // 叶片叶尖必须按同一条线往里收，否则越靠后的级越容易戳穿机匣。
    // 旧的写死尺寸：末级叶尖 0.54，而该处机匣只有 0.513 —— 穿模 0.027。
    const LPC_CASE = { x0: -2.0, x1: -0.5, r0: 0.56, r1: 0.50 };
    const LPC_CLEARANCE = 0.012;   // 叶尖到机匣内壁的最小间隙
    function lpcCaseRadiusAt(x) {
      const t = Math.min(1, Math.max(0, (x - LPC_CASE.x0) / (LPC_CASE.x1 - LPC_CASE.x0)));
      return LPC_CASE.r0 + (LPC_CASE.r1 - LPC_CASE.r0) * t;
    }
    const lpcCase = new THREE.Mesh(
      new THREE.CylinderGeometry(LPC_CASE.r0, LPC_CASE.r1, LPC_CASE.x1 - LPC_CASE.x0, 48, 1, true),
      makeMat(0x6b7f9e, { metalness: 0.9, roughness: 0.4 })
    );
    lpcCase.rotation.z = Math.PI / 2;          // +Y → −X，所以 r0 落在进气侧
    lpcCase.position.x = (LPC_CASE.x0 + LPC_CASE.x1) / 2;
    engineRoot.add(lpcCase);
    attachCase(lpcCase, 'lpc');
    for (let s = 0; s < 4; s++) {
      const x = -1.85 + s * 0.34;
      const rHub = 0.19 + 0.02 * s;              // 与轮盘半径一致，叶根不悬空
      const rTip = lpcCaseRadiusAt(x) - LPC_CLEARANCE;
      const bladeLen = rTip - rHub;
      const disk = cylinder(rHub, rHub, 0.13, lpcMat, 28);
      disk.position.x = x;
      lpc.add(register(disk));
      const bg = new THREE.BoxGeometry(0.028, bladeLen, 0.09);
      bg.translate(0, rHub + bladeLen / 2, 0);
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
    attachCase(combCase, 'combustor');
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
    attachCase(hptCase, 'hpt');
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

    // 外涵喉道的参考截面。保持内半径，外半径按环形面积变化。
    nozzleRings = new THREE.Group();
    nozzleRings.name = 'nozzle-reference-rings';
    nozzleRings.visible = false;
    const throatOutline = (name, radius, color, offset) => {
      const ring = new THREE.Mesh(
        new THREE.TorusGeometry(radius, 0.009, 8, 72),
        new THREE.MeshBasicMaterial({ color, depthTest: false, depthWrite: false, transparent: true, toneMapped: false })
      );
      ring.name = name;
      ring.userData.fixedColor = true;
      ring.rotation.y = Math.PI / 2;
      ring.position.x = 3.05 + offset;
      ring.renderOrder = name === 'nozzle-current' ? 11 : 10;
      nozzleRings.add(ring);
    };
    throatOutline('nozzle-inner', NOZZLE_INNER_RADIUS, 0x42c8ff, 0);
    throatOutline('nozzle-base', NOZZLE_OUTER_RADIUS, 0xecc575, -0.035);
    throatOutline('nozzle-current', NOZZLE_OUTER_RADIUS, 0x42c8ff, 0);
    noz.add(nozzleRings);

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

  const PART_NARRATION_STORAGE_KEY = 'aero.part-narration.v3';
  const PART_NARRATION_CACHE_SIZE = 60;
  const partNarrationCache = loadPartNarrationCache();
  const partNarrationRequests = new Set();
  let visiblePartNarrationKey = null;

  function loadPartNarrationCache() {
    try {
      const saved = JSON.parse(localStorage.getItem(PART_NARRATION_STORAGE_KEY));
      if (Array.isArray(saved)) {
        return new Map(saved.slice(-PART_NARRATION_CACHE_SIZE).filter(
          item => Array.isArray(item) && typeof item[0] === 'string' && typeof item[1] === 'string'
        ));
      }
    } catch (e) { /* 浏览器禁用存储时继续使用内存缓存 */ }
    return new Map();
  }

  function rememberPartNarration(key, text) {
    partNarrationCache.set(key, text);
    if (partNarrationCache.size > PART_NARRATION_CACHE_SIZE) {
      partNarrationCache.delete(partNarrationCache.keys().next().value);
    }
    try {
      localStorage.setItem(PART_NARRATION_STORAGE_KEY, JSON.stringify([...partNarrationCache]));
    } catch (e) { /* 存储失败不影响当前页面 */ }
  }

  function highlight(key, requestNarration = false) {
    if (key !== 'nozzle' && leaveNozzleReference()) updateUI();
    if (ductSelected) {
      ductSelected = false;
      updateDuctExperiment();
    }
    state.selected = key;
    Object.keys(parts).forEach((k) => {
      forEachPartMesh(k, (o) => {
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
    renderPartCard(key, solve(true), requestNarration);
    document.querySelectorAll('.chip').forEach((el) => el.classList.toggle('on', el.dataset.part === key));
  }

  function clearHighlight() {
    state.selected = null;
    visiblePartNarrationKey = null;
    Object.keys(parts).forEach((k) => {
      forEachPartMesh(k, (o) => {
        if (!o.isMesh || !o.material || !o.material.emissive) return;
        const mat = o.material;
        mat.emissive.setHex(mat.userData.baseEmissive || 0);
        mat.emissiveIntensity = mat.userData.baseIntensity || 0;
      });
    });
    $('partCard').hidden = true;
    document.querySelectorAll('.chip').forEach((el) => el.classList.remove('on'));
  }

  function showPartNarration(text, status, generated = false) {
    const desc = $('pcDesc');
    const note = $('pcNarrationStatus');
    if (generated && window.AERO_MD) {
      const html = window.AERO_MD.toHtml(text, { numbers: true });
      if (desc.innerHTML !== html) desc.innerHTML = html;
    } else if (desc.textContent !== text || desc.firstElementChild) {
      desc.textContent = text;
    }
    if (note.textContent !== status) note.textContent = status;
  }

  function renderPartNarration(part, result, shouldRequest) {
    // 忽略相机、选中状态和计算耗时。保留有效工况、内核及故障信息。
    // 去掉预设动画最终一帧带来的浮点尾差。
    const inputs = Object.values(result.inputs).map(value => Number(value.toPrecision(14)));
    const key = JSON.stringify([part, inputs, result.model, result.fault, result.severity]);
    visiblePartNarrationKey = key;
    const cached = partNarrationCache.get(key);
    if (cached) {
      showPartNarration(cached, 'AI 工况讲解 · 已缓存', true);
      return;
    }

    const intro = part === 'fan' && result.inputs.fanD !== 1 && !result.fault
      ? '风扇直径已调整为基准的 ' + fmt(result.inputs.fanD, 2) +
        ' 倍。当前教学模型按进气面积缩放流量，模拟故障状态为未注入。'
      : PART_META[part].desc;
    if (partNarrationRequests.has(key)) {
      showPartNarration(intro, '正在生成当前工况讲解…');
      return;
    }

    const llm = window.AERO_LLM;
    const online = llm && llm.isOnline();
    if (!online || !shouldRequest) {
      showPartNarration(intro, online ? '点击部件生成当前工况讲解' : '本地部件说明');
      return;
    }

    partNarrationRequests.add(key);
    showPartNarration(intro, '正在生成当前工况讲解…');
    llm.requestPartNarration(part, result).then(text => {
      rememberPartNarration(key, text);
      if (visiblePartNarrationKey === key) showPartNarration(text, 'AI 工况讲解 · 已缓存', true);
    }).catch(err => {
      const reason = err && err.message ? String(err.message).slice(0, 28) : '请求失败';
      if (visiblePartNarrationKey === key) {
        showPartNarration(intro, '本地讲解 · 在线讲解暂不可用（' + reason + '），点一次部件可重试');
      }
    }).finally(() => partNarrationRequests.delete(key));
  }

  function renderPartCard(key, r, requestNarration = false) {
    if (key === 'nozzle' && nozzleAreaPercent !== null) {
      const result = NOZZLE_REFERENCE.evaluate(nozzleAreaPercent);
      visiblePartNarrationKey = null;
      $('pcName').textContent = '外涵喷口';
      $('pcFanCondition').hidden = true;
      showPartNarration('金色是基准喉道，青色是当前喉道。3D 轮廓按环形面积变化。', '标准巡航 · pyCycle 参考涡扇');
      $('pcMetrics').innerHTML =
        '<div><dt>喉道面积</dt><dd>100.0% → ' + fmt(nozzleAreaPercent, 1) + '%</dd></div>' +
        '<div><dt>净推力</dt><dd>' + fmt(NOZZLE_BASELINE.netThrustKN, 2) + ' → ' + fmt(result.netThrustKN, 2) + ' kN</dd></div>' +
        '<div><dt>整机入口流量</dt><dd>' + fmt(NOZZLE_BASELINE.inletFlowKgPerSec, 2) + ' → ' + fmt(result.inletFlowKgPerSec, 2) + ' kg/s</dd></div>';
      $('partCard').hidden = false;
      return;
    }
    const meta = PART_META[key];
    const n = state.n1 / 100;
    const card = $('partCard');
    $('pcName').textContent = meta.name;
    renderPartNarration(key, r, requestNarration);
    const rows = {
      fan: [['N1', fmt(state.n1, 0) + ' %'], ['涵道比', fmt(r.bpr, 2)], ['推力', fmt(r.F, 1) + ' kN'], ['风扇喘振裕度', fmt(r.smFan, 1) + ' %']],
      lpc: [['总压比', fmt(r.opr, 1)], ['风扇压比', fmt(r.fpr, 2)], ['进口流量', fmt(360 * Math.pow(n, 1.15), 0) + ' kg/s']],
      combustor: [['T4', fmt(r.t4, 0) + ' K'], ['燃油流量', fmt(r.mf, 2) + ' kg/s'], ['EGT', fmt(r.egt, 0) + ' °C']],
      hpt: [['EGT', fmt(r.egt, 0) + ' °C'], ['T4', fmt(r.t4, 0) + ' K'], ['HPC 裕度', fmt(r.smHpc, 1) + ' %']],
      nozzle: [['推力', fmt(r.F, 1) + ' kN'], ['EGT', fmt(r.egt, 0) + ' °C'], ['SFC', fmt(r.sfc, 1)]]
    }[key];
    const fanCondition = $('pcFanCondition');
    fanCondition.hidden = key !== 'fan';
    if (key === 'fan') {
      const fanWarning = r.alerts.some(alert => alert.code === 'FAN_SURGE_LOW');
      const birdStrike = r.faultImpact?.targetPart === 'fan';
      const faultText = birdStrike ? '已注入模拟鸟击。' : '';
      const alarmText = fanWarning ? '风扇喘振告警已触发' : '风扇喘振告警未触发';
      fanCondition.textContent = `${faultText}${alarmText}（裕度低于 ${SIM.LIMITS.smWarn}% 时触发）。`;
      fanCondition.classList.toggle('warn', fanWarning);
      if (birdStrike) {
        rows.push(['模拟鸟击强度（设定值）', `${fmt(r.severity, 2)} / 1`]);
        rows.push(['风扇裕度下降（模型值）', `${fmt(r.faultImpact.fanSurgeMarginLossPctPoints, 1)} 个百分点`]);
      }
    }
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
      if (o && o.userData.part) highlight(o.userData.part, true);
    });
  }

  function bindOrbit(dom) {
    dom.addEventListener('pointerdown', (e) => {
      dragging = true; dragMoved = 0;
      lastX = e.clientX; lastY = e.clientY;
      camTween.active = false;          // B4：手一碰就让位，补间不跟人抢方向
      dom.setPointerCapture(e.pointerId);
    });
    dom.addEventListener('pointermove', (e) => {
      if (!dragging) return;
      const dx = e.clientX - lastX, dy = e.clientY - lastY;
      lastX = e.clientX; lastY = e.clientY;
      dragMoved += Math.abs(dx) + Math.abs(dy);
      orbit.theta = wrapPi(orbit.theta - dx * 0.006);   // 折回 ±π，避免转多圈后角度无限累加
      orbit.phi = clamp(orbit.phi - dy * 0.005, 0.35, 2.3);
      autoSpin = 0;
    });
    dom.addEventListener('pointerup', () => { dragging = false; pokeIdle(); });
    dom.addEventListener('pointercancel', () => { dragging = false; pokeIdle(); });
    dom.addEventListener('wheel', (e) => {
      e.preventDefault();
      orbit.r = clamp(orbit.r + e.deltaY * 0.006, 6.2, 18);
      pokeIdle();
    }, { passive: false });
  }

  function updateLabels() {
    const host = $('viewport');
    const w = host.clientWidth, h = host.clientHeight;
    const v = new THREE.Vector3();
    PART_KEYS.forEach((k) => {
      const el = labels[k];
      const anchor = partAnchors[k].clone();
      anchor.x += (EXPLODE_OFFSET[k] || 0) * (state.explode || 0) * 1.6;  // 标签跟着部件一起炸开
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
      jet.visible = nozzleAreaPercent === null;
      const s = clamp(r.F / 130, 0.25, 1.25);
      jet.scale.set(1, s, 1);
      jet.material.opacity = 0.08 + 0.22 * clamp(r.F / 130, 0, 1.2);
      jet.material.color.setHex(r.egt > 780 ? 0xff9550 : 0x5fc8ff);
    }

    // 鸟击抖动 + 风扇泛红
    faultT += dt;
    if (state.fault && nozzleAreaPercent === null) {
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

    applyTempColors(r);
    if (window.AERO_FLOW) window.AERO_FLOW.update(dt, state, r);
    // 声音（内部 90 ms 节流，跟着工况与相机距离实时变）
    if (window.AERO_SOUND) window.AERO_SOUND.update(state, r, { dist: orbit.r });

    applyExplode();
    updateLabels();
  }

  function animate(t) {
    requestAnimationFrame(animate);
    const now = t * 0.001;
    const dt = Math.min(0.05, now - animate.last || 0.016);
    animate.last = now;

    update3D(dt);

    if (!dragging && !camTween.active) {
      autoSpin += dt;
      if (autoSpin > 3) orbit.theta = wrapPi(orbit.theta + dt * 0.05);
    }

    applyCamTween(dt);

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

  function updateFanExperiment() {
    const diameter = state.fanD;
    $('fanDiameter').value = diameter;
    $('fanDiameterValue').textContent = fmt(diameter, 2) + '×';
    if (parts.fan) {
      parts.fan.scale.set(1, diameter, diameter);
      fanReference.scale.set(1 / diameter, 1 / diameter, 1);
      fanReference.visible = diameter !== 1;
    }
    if (!$('geometryLab').open) return;
    const before = solve(true, 1, 'cycle');
    const after = solve(true, diameter, 'cycle');
    $('fanComparison').textContent = [
      '基准直径 → 当前直径',
      '风扇直径 1.00× → ' + fmt(diameter, 2) + '×',
      '推力 ' + fmt(before.F, 2) + ' → ' + fmt(after.F, 2) + ' kN',
      '燃油流量 ' + fmt(before.mf, 3) + ' → ' + fmt(after.mf, 3) + ' kg/s',
      '单位推力耗油率 ' + fmt(before.sfc, 2) + ' → ' + fmt(after.sfc, 2) + ' kg/(kN·h)',
      '排气温度 ' + fmt(before.egt, 2) + ' → ' + fmt(after.egt, 2) + ' °C'
    ].join('\n');
  }

  function updateNozzleReferenceView(enabled) {
    $('operatingControls').classList.toggle('reference-active', enabled);
    $('referenceCondition').hidden = !enabled;
    $('referenceFlowReadout').hidden = !enabled;
    $('teachingSliders').hidden = enabled;
    $('teachingCharts').hidden = enabled;
    $('modelSeg').hidden = enabled;
    $('tempLegend').hidden = enabled;
    $('flowOn').disabled = enabled;
    window.AERO_FLOW?.setEnabled(!enabled && $('flowOn').checked);
    document.querySelectorAll('[data-teaching-readout]').forEach(card => { card.hidden = enabled; });
    $('thrustLabel').textContent = enabled ? '参考净推力' : '推力';
    $('nozzleStandard').disabled = enabled;
    $('nozzleArea').disabled = !enabled;
    $('nozzleRestore').disabled = !enabled;
    $('nozzleSection').hidden = !enabled;
    $('nozzleConditionStatus').textContent = enabled
      ? '已进入标准巡航。调节面积会同步更新上方工况台。'
      : '此实验需先进入标准巡航工况。';
    nozzleRings.visible = enabled;
    updateDuctExperiment();
  }

  function leaveNozzleReference() {
    if (nozzleAreaPercent === null) return false;
    nozzleAreaPercent = null;
    $('nozzleArea').value = '100';
    $('nozzleAreaValue').textContent = '100.0%';
    $('nozzleComparison').textContent = '';
    updateNozzleReferenceView(false);
    return true;
  }

  function enterNozzleReference() {
    nozzleAreaPercent = 100;
    $('geometryLab').open = true;
    window.AERO_NARRATOR?.close();
    updateNozzleReferenceView(true);
    flyTo(CAM_PRESETS.nozzle, 650);
    return setNozzleArea(100);
  }

  function readNozzleSetting() {
    return {
      locked: nozzleAreaPercent !== null,
      condition: NOZZLE_REFERENCE.condition,
      areaPercent: nozzleAreaPercent,
      performance: nozzleAreaPercent === null ? null : NOZZLE_REFERENCE.evaluate(nozzleAreaPercent)
    };
  }

  function setNozzleArea(area) {
    if (nozzleAreaPercent === null) {
      return {
        ok: false, code: 'NOZZLE_REFERENCE_REQUIRED',
        error: '请先锁定喷口标准巡航。', requiredTool: 'set_nozzle_reference', requiredArgs: { locked: true }
      };
    }
    if (!NOZZLE_REFERENCE.evaluate(area)) return { ok: false, error: '喷口面积须在基准的 98%–102% 内。' };
    const before = readNozzleSetting();
    area = Number(fmt(area, 1));
    const result = NOZZLE_REFERENCE.evaluate(area);
    nozzleAreaPercent = area;
    $('nozzleArea').value = area;
    $('nozzleAreaValue').textContent = fmt(area, 1) + '%';
    $('oF').textContent = fmt(result.netThrustKN, 2);
    $('oInletFlow').textContent = fmt(result.inletFlowKgPerSec, 2);
    $('nozzleComparison').textContent = [
      '基准 → 当前',
      '喉道面积 100.0% → ' + fmt(area, 1) + '%',
      '净推力 ' + fmt(NOZZLE_BASELINE.netThrustKN, 2) + ' → ' + fmt(result.netThrustKN, 2) + ' kN',
      '整机入口流量 ' + fmt(NOZZLE_BASELINE.inletFlowKgPerSec, 2) + ' → ' + fmt(result.inletFlowKgPerSec, 2) + ' kg/s'
    ].join('\n');

    const innerSquared = NOZZLE_INNER_RADIUS ** 2;
    const annularArea = NOZZLE_OUTER_RADIUS ** 2 - innerSquared;
    const scale = Math.sqrt(innerSquared + area / 100 * annularArea) / NOZZLE_OUTER_RADIUS;
    nozzleRings.getObjectByName('nozzle-current').scale.setScalar(scale);
    $('nozzleOutline').style.transform = 'scale(' + (1 + (scale - 1) * 12) + ')';
    if (state.selected !== 'nozzle') highlight('nozzle');
    else renderPartCard('nozzle');
    return { ok: true, before, after: readNozzleSetting() };
  }

  function updateUI() {
    if (nozzleAreaPercent !== null) return;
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
    updateFanExperiment();
    if (state.selected) renderPartCard(state.selected, r);
  }

  // ============================================================
  // 5.5 状态广播（契约 C-2）：B 发，C / D 听
  //     频道名 aero:state；只在状态变化后发，120ms 防抖。
  //     事件里不做任何 DOM 操作，只把当前状态与仿真结果递出去。
  // ============================================================
  let stateEventTimer = null;
  const STATE_EVENT_MS = 120;

  function emitState() {
    if (stateEventTimer) clearTimeout(stateEventTimer);
    stateEventTimer = setTimeout(() => {
      stateEventTimer = null;
      try {
        const r = solve(true);
        const detail = {
          at: performance.now(),
          state: {
            n1: state.n1, h: state.h, ma: state.ma, t4: state.t4,
            fanD: state.fanD, model: r.model, fault: state.fault,
            severity: state.severity, selected: state.selected
          },
          result: {
            F: r.F, egt: r.egt, sfc: r.sfc, fault: r.fault, severity: r.severity,
            faultImpact: r.faultImpact || null,
            smHpc: r.smHpc, smFan: r.smFan, mf: r.mf,
            stations: r.stations || null
          },
          alerts: (r.alerts || []).map((a) => (typeof a === 'string' ? a : a.text))
        };
        window.dispatchEvent(new CustomEvent('aero:state', { detail: detail }));
      } catch (e) {
        // 没有监听者、或浏览器不支持 CustomEvent 时静默跳过，绝不影响主流程
      }
    }, STATE_EVENT_MS);
  }

  function setState(patch, opts = {}) {
    if (!opts.keepNozzleReference) leaveNozzleReference();
    Object.assign(state, patch);
    $('n1').value = state.n1;
    $('h').value = state.h;
    $('ma').value = state.ma;
    $('t4').value = state.t4;
    updateUI();
    if (!opts.silent) {
      // 3D 选择的部件卡片同步
    }
    emitState();          // 状态变了就广播（120ms 内多次变化只发一次）
  }

  const EXTRA_DEFAULTS = { deltaISA: 0, bprScale: 1, etaFan: 1, etaComp: 1, etaTurb: 1 };

  function applyPreset(name, severity = 1) {
    const presets = {
      idle: { n1: 27, h: 0, ma: 0, t4: 1880, fault: false },
      cruise: { n1: 82, h: 10668, ma: 0.78, t4: 1820, fault: false },
      takeoff: { n1: 100, h: 0, ma: 0.25, t4: 1920, fault: false },
      reset: { n1: 85, h: 0, ma: 0.25, t4: 1880, fault: false }
    };
    if (name === 'bird') {
      setState(Object.assign({}, EXTRA_DEFAULTS, {
        n1: 85, h: 1200, ma: 0.32, t4: 1900, fault: true, faultId: 'bird_strike', severity
      }));
      highlight('fan');
      return 'bird';
    }
    setState(Object.assign({}, EXTRA_DEFAULTS, name === 'reset' ? { fanD: 1 } : {}, presets[name]));
    return name;
  }

  // 工况平滑过渡：滑杆、曲线、3D 一起"动过去"，而不是"啪"一下跳。
  // 每帧只调 updateUI()，solve() 是微秒级，60fps 完全扛得住。
  function animateTo(target, ms = 1000) {
    leaveNozzleReference();
    const from = { n1: state.n1, h: state.h, ma: state.ma, t4: state.t4 };
    const t0 = performance.now();
    (function step() {
      const k = Math.min(1, (performance.now() - t0) / ms);
      const e = easeInOut(k);
      state.n1 = lerp(from.n1, target.n1, e);
      state.h = lerp(from.h, target.h, e);
      state.ma = lerp(from.ma, target.ma, e);
      state.t4 = lerp(from.t4, target.t4, e);
      if (typeof target.fault === 'boolean') state.fault = target.fault;
      $('n1').value = state.n1;
      $('h').value = state.h;
      $('ma').value = state.ma;
      $('t4').value = state.t4;
      updateUI();
      if (k < 1) requestAnimationFrame(step);
      else emitState();          // 过渡结束再广播一次，别让监听者收到一堆中间值
    })();
  }

  // 平滑版的 applyPreset：只用于 UI 上的一键切换，tools.js 仍可用瞬时的 applyPreset
  function smoothPreset(name, ms = 1100) {
    const presets = {
      idle: { n1: 27, h: 0, ma: 0, t4: 1880, fault: false },
      cruise: { n1: 82, h: 10668, ma: 0.78, t4: 1820, fault: false },
      takeoff: { n1: 100, h: 0, ma: 0.25, t4: 1920, fault: false },
      reset: { n1: 85, h: 0, ma: 0.25, t4: 1880, fault: false }
    };
    if (!presets[name]) return name;
    animateTo(presets[name], ms);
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
    const L = window.AERO_LLM;
    if (L?.mentionsBirdStrikeClear(text)) {
      const shouldClear = L.isBirdStrikeClearRequest(text);
      if (shouldClear && L.handle(text)) return;
      const faultActive = solve().fault === 'bird_strike';
      addMsg('user', text.replace(/[<>&]/g, s => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;' }[s])));
      if (shouldClear) {
        const cleared = ENGINE_UI.clearBirdStrike();
        addMsg('bot', cleared.changed ? '已撤销模拟鸟击，保留原工况与几何。' : '当前未注入模拟鸟击。', {
          calls: ['clear_bird_strike()']
        });
      } else {
        const status = faultActive ? '当前模拟鸟击仍生效。' : '当前未注入模拟鸟击。';
        addMsg('bot', status + '如需清除，请说「撤销鸟击」。', { calls: ['get_engine_state()'] });
      }
      return;
    }
    const asksFaultStatus = /(?:是否|是不是|有没有|有无|正在|已经|当前|现在|刚才).*(?:鸟击|撞鸟)|(?:鸟击|撞鸟).*(?:了吗|了么|发生了没)/.test(text);
    const asksGeometryAndFault = /风扇.*(?:直径|大小|尺寸)/.test(text) && /鸟击|撞鸟/.test(text);
    const requestsFaultDemo = /(?:^|[，,。；;])\s*(?:请|帮我|给我|现在|再)*(?:模拟|注入|演示|复现|触发).*(?:鸟击|撞鸟)/.test(text);
    if ((asksFaultStatus || asksGeometryAndFault) && !requestsFaultDemo) {
      const fault = solve().fault;
      addMsg('user', text.replace(/[<>&]/g, s => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;' }[s])));
      addMsg('bot', fault === 'bird_strike' ? '当前已注入模拟鸟击。' : '当前仿真未注入鸟击。', {
        calls: ['get_engine_state()']
      });
      return;
    }
    // 支持一条可离线演示的明确指令。其他请求仍走通用助手。
    const resize = text.trim().match(/^(?:把|将)?风扇直径\s*(加大|增大|缩小|减小)\s*(\d+(?:\.\d+)?)\s*[%％][。！!]?$/);
    if (resize && !L?.isOnline()) {
      const sign = /加大|增大/.test(resize[1]) ? 1 : -1;
      addMsg('user', text.replace(/[<>&]/g, s => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;' }[s])));
      const diameter = state.fanD * (1 + sign * Number(resize[2]) / 100);
      const result = ENGINE_UI.setCondition({ fanD: Math.round(diameter * 100) / 100 });
      const reply = result.ok
        ? '风扇直径已设为基准的 ' + fmt(state.fanD, 2) + ' 倍。当前推力 ' + fmt(solve().F, 2) + ' kN。'
        : '请输入 0.90—1.10 倍范围内的风扇直径。';
      addMsg('bot', reply, { calls: result.ok ? ['set_condition(fanD)'] : [] });
      return;
    }
    // 统一入口：启用在线大模型时由 llm.js 接管，否则走本地规则引擎
    if (L && L.handle(text)) return;
    askLocal(text);
  }

  function askLocal(text) {
    if (!text) return;
    addMsg('user', text.replace(/[<>&]/g, s => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;' }[s])));
    const t = typing();
    const delay = 260 + Math.random() * 240;
    setTimeout(() => {
      t.remove();
      if (window.AERO_ROUTER && window.AERO_TOOLS) {
        const r = window.AERO_ROUTER.ask(text);
        addMsg('bot', String(r.text).replace(/[<>&]/g, (c) => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;' }[c])), {
          calls: (r.calls || []).map((c) => c.name + '(' + JSON.stringify(c.args) + ')'),
          cite: r.cite ? r.cite.name : ''
        });
        return;
      }
      const res = answerFor(text);
      addMsg('bot', res.html, { calls: res.calls, cite: res.cite });
    }, delay);
  }

  // 给 llm.js 兜底用：在线失败后把同一个问题交回本地规则引擎
  window.AERO_LOCAL_ASK = askLocal;

  // ============================================================
  // 8. 基准测试
  // ============================================================

  function bench() {
    const out = $('benchOut');
    const b = SIM.benchmark({ n1: state.n1, h: state.h, ma: state.ma, t4: state.t4 });

    if (!b.ok) {
      out.innerHTML = `${b.reason}。在本地浏览器中打开再点一次即可。`;
      return;
    }

    out.innerHTML =
      `0D 循环 <b>${b.cycleUs.toFixed(0)} µs</b>/点 · 代理 <b>${b.surrogateUs.toFixed(2)} µs</b>/点<br>` +
      `加速 <b>${b.speedup.toFixed(0)}×</b> · 整条 81 点曲线：<b>${b.curve81CycleMs.toFixed(1)} ms</b> → <b>${b.curve81SurrogateMs.toFixed(2)} ms</b>` +
      `<br><span style="color:#6f809f">代理模型留出集误差：推力 ${b.metrics.thrust_kN.rmse_pct.toFixed(2)}% · EGT ${b.metrics.egt_C.rmse_pct.toFixed(2)}%</span>`;
  }

  // ============================================================
  // 9. 绑定与启动
  // ============================================================

  function bindUI() {
    $('geometryLab').addEventListener('toggle', updateFanExperiment);
    $('geometryLab').addEventListener('toggle', updateDuctExperiment);
    $('fanDiameter').addEventListener('input', e => ENGINE_UI.setCondition({ fanD: Number(e.target.value) }));
    $('fanExample').addEventListener('click', () => ENGINE_UI.setCondition({ fanD: 1.08 }));
    $('fanRestore').addEventListener('click', () => ENGINE_UI.setCondition({ fanD: 1 }));
    const ductLength = $('ductLength');
    ductLength.addEventListener('input', () => setDuctLength(Number(ductLength.value)));
    const restoreDuct = () => {
      ductLength.value = ductLength.defaultValue;
      ductSelected = false;
      updateDuctExperiment();
    };
    $('ductRestore').addEventListener('click', restoreDuct);
    document.querySelector('[data-preset="reset"]').addEventListener('click', restoreDuct);
    updateDuctExperiment();
    $('nozzleStandard').addEventListener('click', () => ENGINE_UI.setNozzleReference(true));
    $('exitNozzleReference').addEventListener('click', () => ENGINE_UI.setNozzleReference(false));
    $('nozzleArea').addEventListener('input', e => setNozzleArea(Number(e.target.value)));
    $('nozzleRestore').addEventListener('click', () => setNozzleArea(100));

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
      b.addEventListener('click', () => highlight(k, true));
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
        // 走 setState 而不是直接改 state：这样拖滑杆也会广播 aero:state
        setState({ [key]: conv(e.target.value) });
      });
    });

    $('cutaway').addEventListener('input', (e) => {
      state.cut = Number(e.target.value);
      clipPlane.constant = 1.3 - 1.55 * state.cut;
    });

    // B1：气流开关
    if ($('flowOn')) {
      $('flowOn').addEventListener('change', (e) => {
        if (window.AERO_FLOW && typeof window.AERO_FLOW.setEnabled === 'function') {
          window.AERO_FLOW.setEnabled(e.target.checked);
        }
      });
    }

    // 发动机声音开关（默认关；必须由这次点击触发 AudioContext.resume）
    if ($('soundOn') && window.AERO_SOUND) {
      $('soundOn').checked = window.AERO_SOUND.isEnabled();
      $('soundOn').addEventListener('change', (e) => {
        window.AERO_SOUND.setEnabled(e.target.checked);
      });
    }

    // 爆炸视图滑杆
    if ($('explode')) {
      $('explode').addEventListener('input', (e) => {
        state.explode = Number(e.target.value);
      });
    }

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
          smoothPreset(name, 1100);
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

  // B4：主动归位的三个入口（按钮 / 双击 / 键盘 R），都走同一个 resetView
  function bindHome() {
    const btn = $('camHome');
    if (btn) btn.addEventListener('click', () => resetView(700));

    const vp = $('viewport');
    if (vp) vp.addEventListener('dblclick', () => resetView(700));

    document.addEventListener('keydown', (e) => {
      if (e.key !== 'r' && e.key !== 'R') return;
      const tag = ((e.target && e.target.tagName) || '').toLowerCase();
      if (tag === 'input' || tag === 'textarea') return;    // 别抢输入框里的 r
      resetView(700);
    });
  }

  function start() {
    if (new URLSearchParams(location.search).has('static')) {
      document.body.classList.add('static');
    }
    bindUI();
    bindHome();
    registerTools();
    buildScriptShim();
    init3D();          // 需要先有 surrogate/cycle，再建场景
    updateUI();

    addMsg('bot',
      '你好，我是<b>航发智擎</b>的演示助手。左边是自建涡扇剖视，右边可以改工况，下方是随 N1 变化的性能曲线。' +
      '所有数字都从仿真/代理模型取，不靠大模型编。<br>试试：<b>鸟击会怎样？</b> 或者拖一下油门。',
      { calls: ['load_surrogate()', 'load_knowledge_base()'] });

    // 初始状态：巡航
    setState({ n1: 82, h: 10668, ma: 0.78, t4: 1820 });

    if (new URLSearchParams(location.search).has('apitest')) {
      setTimeout(runApiSelfTest, 1600);
    }

    // 深链接：演示时可直接打开某个状态
    if (location.hash === '#bird') {
      setTimeout(() => { applyPreset('bird'); ask('鸟击会怎样？'); }, 500);
    } else if (location.hash === '#bench') {
      setTimeout(bench, 800);
    } else if (location.hash === '#takeoff') {
      setTimeout(() => applyPreset('takeoff'), 400);
    } else if (location.hash === '#teach') {
      // 演示用：打开即从第一步开始讲
      setTimeout(() => { if (window.TEACH_UI) window.TEACH_UI.start(0); }, 600);
    }
  }

  // ============================================================
  // 9. 对外接口：给 tools.js（D 的白名单工具）调用
  //    铁律：任何函数都不许抛异常，一律返回 { ok: true / false, ... }
  // ============================================================
  window.ENGINE_UI = {
    getGeometryState() {
      return { fanDiameterRatio: state.fanD, duct: readDuctResult(), nozzle: readNozzleSetting() };
    },
    setDuctLength,
    setNozzleArea,
    setNozzleReference(locked) {
      if (typeof locked !== 'boolean') return { ok: false, error: 'locked 必须为布尔值。' };
      const before = readNozzleSetting();
      if (locked && !before.locked) enterNozzleReference();
      if (!locked && leaveNozzleReference()) {
        clearHighlight();
        updateUI();
      }
      return { ok: true, before, after: readNozzleSetting() };
    },
    // 1) 高亮部件；传 null 表示取消高亮；ms > 0 表示过一会儿自动取消
    highlightPart(part, ms = 0) {
      if (part === null || part === undefined) { clearHighlight(); return { ok: true }; }
      if (PART_KEYS.indexOf(part) < 0) {
        return { ok: false, error: 'unknown part: ' + part, allowed: PART_KEYS.slice() };
      }
      highlight(part);
      if (ms > 0) {
        setTimeout(() => { if (state.selected === part) clearHighlight(); }, ms);
      }
      return { ok: true, part };
    },

    // 2) 剖切开关 / 设置剖切位置（0 = 不剖，1 = 剖到最深）
    setCutaway(on, plane) {
      const value = on ? (typeof plane === 'number' ? clamp(plane, 0, 1) : 0.34) : 0;
      state.cut = value;
      if ($('cutaway')) $('cutaway').value = value;
      if (clipPlane) clipPlane.constant = 1.3 - 1.55 * value;
      return { ok: true, cut: value };
    },

    // 3) 相机预设
    setCamera(preset, ms = 900) {
      const ALIAS = { core: 'combustor', bottom: 'overview', compressor: 'lpc', cutaway: 'overview' };
      const key = ALIAS[preset] || preset;
      const p = CAM_PRESETS[key];
      if (!p) {
        return { ok: false, error: 'unknown preset: ' + preset, allowed: Object.keys(CAM_PRESETS).concat(Object.keys(ALIAS)) };
      }
      flyTo(p, ms);
      if (preset === 'cutaway') this.setCutaway(true, 0.55);
      return { ok: true, preset: key, requested: preset };
    },

    // 4) 改工况：非法值不清空、不崩，一律限幅并如实告知
    setCondition(args) {
      const a = args || {};
      const patch = {};
      const clamped = [];
      if (a.fanD !== undefined) {
        if (!Number.isFinite(a.fanD) || a.fanD < 0.90 || a.fanD > 1.10) {
          return { ok: false, error: '风扇直径须为基准的 0.90—1.10 倍' };
        }
        patch.fanD = Math.round(a.fanD * 100) / 100;
      }
      const EXTRA = {
        deltaISA: [-20, 30, 'ΔISA', ' °C'], bprScale: [0.6, 1.5, '涵道比倍率', '×'],
        etaFan: [0.75, 1.05, '风扇效率', '×'], etaComp: [0.75, 1.05, '压气机效率', '×'],
        etaTurb: [0.75, 1.05, '涡轮效率', '×']
      };
      Object.keys(EXTRA).forEach((k) => {
        if (typeof a[k] !== 'number') return;
        const lim = EXTRA[k];
        patch[k] = clamp(a[k], lim[0], lim[1]);
        if (patch[k] !== a[k]) clamped.push(lim[2] + '超出教学包线，已限幅到 ' + patch[k].toFixed(2) + lim[3]);
      });
      if (typeof a.n1 === 'number') {
        patch.n1 = clamp(a.n1, 20, 100);
        if (patch.n1 !== a.n1) clamped.push('N1 超出教学包线，已限幅到 ' + patch.n1.toFixed(1) + '%');
      }
      const alt = (typeof a.alt === 'number') ? a.alt : a.h;
      if (typeof alt === 'number') {
        patch.h = clamp(alt, 0, 11000);
        if (patch.h !== alt) clamped.push('高度超出教学包线，已限幅到 ' + patch.h.toFixed(0) + ' m');
      }
      const mach = (typeof a.mach === 'number') ? a.mach : a.ma;
      if (typeof mach === 'number') {
        patch.ma = clamp(mach, 0, 0.85);
        if (patch.ma !== mach) clamped.push('马赫数超出教学包线，已限幅到 ' + patch.ma.toFixed(2));
      }
      if (typeof a.t4 === 'number') {
        patch.t4 = clamp(a.t4, 1600, 1950);
        if (patch.t4 !== a.t4) clamped.push('T4 超出教学包线，已限幅到 ' + patch.t4.toFixed(0) + ' K');
      }
      if (!Object.keys(patch).length) return { ok: false, error: 'no valid parameter' };
      const fanResized = patch.fanD !== undefined && patch.fanD !== state.fanD;
      setState(patch);
      if (patch.fanD !== undefined) {
        $('geometryLab').open = true;
        updateFanExperiment();
        if (fanResized && state.selected !== 'fan') {
          highlight('fan');
          flyTo(CAM_PRESETS.fan, 650);
        }
      }
      return {
        ok: true,
        state: { n1: state.n1, h: state.h, ma: state.ma, t4: state.t4, fanD: state.fanD },
        clamped
      };
    },

    // 4.5) 相对增量（“马力大一点”“稍微热一点”）
    adjustEngine(deltas) {
      const base = this.getState();
      const sim = SIM.adjustAndSimulate(base, deltas || {}, { model: state.model });
      if (!sim || sim.ok === false) return { ok: false, error: (sim && sim.error) || 'adjust failed' };
      const after = sim.after.inputs;
      const applied = this.setCondition({
        n1: after.n1, h: after.h, ma: after.ma, t4: after.t4,
        deltaISA: after.deltaISA, bprScale: after.bprScale,
        etaFan: after.etaFan, etaComp: after.etaComp, etaTurb: after.etaTurb
      });
      if (!applied.ok) return applied;
      return { ok: true, before: sim.before, after: sim.after, diff: sim.diff, clamped: applied.clamped };
    },

    // 4.6) 灵敏度与安全余量
    analyzeSensitivity(param, step) {
      const sim = SIM.analyzeSensitivity(this.getState(), param, step, { model: state.model });
      if (!sim || sim.ok === false) return { ok: false, error: (sim && sim.error) || 'sensitivity failed' };
      return Object.assign({ ok: true }, sim);
    },

    // 5) 取仿真结果（数字的唯一来源）
    runSimulation(params) {
      return params ? SIM.runSimulation(params) : solve(true);
    },

    clearBirdStrike() {
      const wasActive = solve(true).fault === 'bird_strike';
      setState({ fault: false, faultId: null, simulationFault: null, severity: 0 }, { keepNozzleReference: true });
      return { ok: true, changed: wasActive, fault: null, severity: 0 };
    },

    // 6) 故障注入
    injectFault(id, severity) {
      if (id !== 'bird_strike' && id !== 'fan_damage') {
        return { ok: false, error: 'unknown fault: ' + id, allowed: ['bird_strike', 'fan_damage'] };
      }
      const strength = Number.isFinite(severity) ? clamp(severity, 0, 1) : 1;
      if (strength === 0) return this.clearBirdStrike();
      applyPreset('bird', strength);
      return { ok: true, fault: 'bird_strike', severity: state.severity };
    },

    // 7) 分步讲解 / 8) 小测验：转交给 teaching_ui.js
    startStep(i) {
      const t = window.TEACH_UI;
      return t ? t.start(i) : { ok: false, error: 'teaching_ui not loaded' };
    },
    nextStep() {
      const t = window.TEACH_UI;
      return t ? t.next() : { ok: false, error: 'teaching_ui not loaded' };
    },
    quiz(action, id) {
      const t = window.TEACH_UI;
      return t ? t.quiz(action, id) : { ok: false, error: 'teaching_ui not loaded' };
    },

    // 调试用：讲解脚本 / 联调时读当前状态
    getState() { return Object.assign({}, state); },
    getResult() { return solve(true); },
    // B4：供 LLM / C 调用，回到整机全景
    resetView(ms) { return resetView(typeof ms === 'number' ? ms : 700); },
    // B1：气流模块初始化时要用，别给 C/D 直接用
    getClipPlane() { return clipPlane; },
    PARTS: PART_KEYS.slice(),
    CAMERAS: Object.keys(CAM_PRESETS)
  };

  // ============================================================
  // 9.5 D 模块接线：白名单工具 + 分镜兼容层 + ?apitest 自检
  // ============================================================
  function registerTools() {
    if (!window.AERO_TOOLS) return;
    window.AERO_TOOLS.register({
      highlight: highlight,
      clearHighlight: clearHighlight,
      setState: (patch) => setState(patch),
      applyPreset: (name) => applyPreset(name),
      solve: () => solve(true),
      setCamera: (preset) => window.ENGINE_UI.setCamera(preset),
      getState: () => Object.assign({}, state),
      adjustEngine: (deltas) => window.ENGINE_UI.adjustEngine(deltas),
      analyzeSensitivity: (param, step) => window.ENGINE_UI.analyzeSensitivity(param, step),
      navigate: (kind, payload) => { if (kind === 'step' && window.ENGINE_UI) window.ENGINE_UI.startStep(payload.index); }
    });
  }

  // teaching_ui.js 用 window.TEACHING_SCRIPT；D 的工具用 window.AERO_SCRIPT
  function buildScriptShim() {
    if (window.AERO_SCRIPT || !Array.isArray(window.TEACHING_SCRIPT)) return;
    window.AERO_SCRIPT = {
      steps: window.TEACHING_SCRIPT.map((s, i) => ({
        index: i, part: s.part, title: s.title || ('第 ' + (i + 1) + ' 步'),
        camera: s.camera, text: (s.lines || []).join('')
      })),
      count: window.TEACHING_SCRIPT.length
    };
  }

  function runApiSelfTest() {
    const cases = [
      ['highlightPart fan', () => ENGINE_UI.highlightPart('fan'), true],
      ['setCutaway true 0.34', () => ENGINE_UI.setCutaway(true, 0.34), true],
      ['setCamera combustor', () => ENGINE_UI.setCamera('combustor'), true],
      ['setCamera core alias', () => ENGINE_UI.setCamera('core'), true],
      ['setCondition n1=90', () => ENGINE_UI.setCondition({ n1: 90 }), true],
      ['setCondition n1=999 clamp', () => ENGINE_UI.setCondition({ n1: 999 }), true],
      ['setCondition bprScale=1.3', () => ENGINE_UI.setCondition({ bprScale: 1.3 }), true],
      ['adjustEngine deltaN1=5', () => ENGINE_UI.adjustEngine({ deltaN1: 5 }), true],
      ['analyzeSensitivity n1', () => ENGINE_UI.analyzeSensitivity('n1', 5), true],
      ['runSimulation', () => ENGINE_UI.runSimulation(), true],
      ['injectFault bird_strike', () => ENGINE_UI.injectFault('bird_strike', 1), true],
      ['getState raw', () => { const st = ENGINE_UI.getState(); return { ok: typeof st.n1 === 'number' }; }, true],
      ['getResult raw', () => { const r = ENGINE_UI.getResult(); return { ok: typeof r.F === 'number' }; }, true],
      ['setCamera bogus', () => ENGINE_UI.setCamera('nope'), false],
      ['highlightPart wing', () => ENGINE_UI.highlightPart('wing'), false],
      ['setCondition empty', () => ENGINE_UI.setCondition({}), false],
      ['ask 高温', () => { const r = window.AERO_ROUTER.ask('夏天高温起飞会怎样'); return { ok: r.intent === 'kb:hot_day_isa', intent: r.intent }; }, true],
      ['reset clears extras', () => {
        window.AERO_TOOLS.call('set_condition', { deltaISA: 20, bprScale: 1.3 });
        window.AERO_TOOLS.call('set_condition', { preset: 'reset' });
        const st = ENGINE_UI.getState();
        return { ok: st.deltaISA === 0 && st.bprScale === 1 && st.etaFan === 1, state: { deltaISA: st.deltaISA, bprScale: st.bprScale } };
      }, true],
      ['sweep uses extras', () => {
        window.AERO_TOOLS.call('set_condition', { deltaISA: 20 });
        const before = ENGINE_UI.getResult().F;
        window.AERO_TOOLS.call('set_condition', { deltaISA: 0 });
        const after = ENGINE_UI.getResult().F;
        return { ok: Math.abs(before - after) > 1e-6, before, after };
      }, true]
    ];
    const rows = [];
    let pass = 0;
    cases.forEach((c) => {
      let r;
      try { r = c[1](); } catch (e) { r = { ok: 'THREW', reason: String(e) }; }
      const good = r && r.ok === c[2];
      if (good) pass += 1;
      rows.push({ label: c[0], expect: c[2], got: r && r.ok, pass: good, resp: r });
    });
    const pre = document.createElement('pre');
    pre.id = 'apiout';
    pre.style.cssText = 'position:fixed;left:0;top:0;z-index:9999;background:#fff;color:#000;font-size:10px;max-height:45%;overflow:auto';
    pre.textContent = JSON.stringify({ pass, total: cases.length, rows }, null, 1);
    document.body.appendChild(pre);
    document.title = 'ENGINE_UI ' + pass + '/' + cases.length;
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', start);
  } else {
    start();
  }
})();
