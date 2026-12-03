/* 航发智擎 · 形式性气流（B1）——发光流带版
 * 目标形态（参考实拍/示意视频）：贴着流道走的"发光气体带"——
 *   进气与风扇段冷蓝 → 燃烧室附近炽白偏黄 → 涡轮后转橙；外涵一层淡蓝。
 *   再叠一层沿流线运动的发光粒子，表达"在流动、且流速随 N1 变"。
 *
 * 三层结构：
 *   1) 核心流：10 条发光管道（TubeGeometry），沿程颜色按温度斜坡渐变；
 *   2) 外涵流：14 条细一点的管道，保持冷蓝，不参与升温；
 *   3) 光点：约 140 个带径向渐变贴图的 Points，沿同一条路径前进。
 *
 * 契约不变（11_小任务派发 B1）：
 *   window.AERO_FLOW = { init(scene, host, api), update(dt, state, result), setEnabled(on), dispose() }
 *   api: { clipPlane }
 *
 * 依赖：只用 three.js 自带几何与 canvas 生成贴图，不引任何外部资源/库（断网可用）。
 */
(function () {
  'use strict';

  var CORE_PATHS = 16;        // 核心流：细而多，叠起来才像"气流束"
  var BYPASS_PATHS = 24;      // 外涵：更细更密
  var SAMPLES = 48;           // 每条路径的采样点数（贴图与粒子都用它）
  var DOTS = 210;             // 发光粒子数

  var X0 = -2.78;             // 进气口（略缩进机匣内，避免流线戳到唇口外）
  var X1 = 3.12;              // 尾喷口

  var group = null;
  var tubes = [];
  var tex = null;
  var dotGeo = null, dotMat = null, dots = null;
  var dotPos = null;
  var paths = [];             // 每条路径的采样点 + 是否核心 + 角速度
  var dotInfo = [];           // 每个粒子的 {path, u, speed}
  var phase = 0;
  var enabled = true;
  var started = false;

  var seed = 20261202;
  function rnd() {
    seed = (seed * 1103515245 + 12345) & 0x7fffffff;
    return seed / 0x7fffffff;
  }

  // 沿程半径：核心先收后放（收敛-扩张），外涵略鼓
  function radiusAt(u, isCore, r0) {
    if (isCore) return r0 * (1 - 0.42 * Math.sin(Math.PI * u)) + 0.02 * u;
    return r0 * (1 + 0.12 * Math.sin(Math.PI * u)) + 0.09 * u;
  }

  // 温度斜坡：冷蓝 → 炽白 → 橙（核心流用）
  var RAMP = [
    { u: 0.00, c: new THREE.Color(0x3fa9ff) },
    { u: 0.28, c: new THREE.Color(0x62d0ff) },
    { u: 0.44, c: new THREE.Color(0xbfe8ff) },
    { u: 0.52, c: new THREE.Color(0xffffff) },
    { u: 0.62, c: new THREE.Color(0xffd27a) },
    { u: 0.80, c: new THREE.Color(0xff8a3c) },
    { u: 1.00, c: new THREE.Color(0xff5a1f) }
  ];
  var BYPASS_C = new THREE.Color(0x5fc8ff);

  function rampColor(u, out) {
    var c = out || new THREE.Color();
    if (u <= RAMP[0].u) return c.copy(RAMP[0].c);
    for (var i = 1; i < RAMP.length; i += 1) {
      var a = RAMP[i - 1], b = RAMP[i];
      if (u <= b.u) {
        var k = (u - a.u) / (b.u - a.u);
        return c.copy(a.c).lerp(b.c, k);
      }
    }
    return c.copy(RAMP[RAMP.length - 1].c);
  }

  // ---------- 温度/压强映射（issue #13-2） ----------
  // 沿程温度按截面温度分段插值：进气 t2 → 压气机出口 t3 → 燃烧室出口 t4 → 涡轮出口 t5（EGT）
  function clamp01(v) { return v < 0 ? 0 : (v > 1 ? 1 : v); }

  function stationTempAt(u, st, t2) {
    if (u <= 0.12) return t2;
    if (u <= 0.45) return t2 + (st.t3C - t2) * (u - 0.12) / 0.33;
    if (u <= 0.60) return st.t3C + (st.t4C - st.t3C) * (u - 0.45) / 0.15;
    if (u <= 0.82) return st.t4C + (st.t5C - st.t4C) * (u - 0.60) / 0.22;
    return st.t5C;
  }

  // 颜色跟着温度走：288 K 附近冷蓝，越接近燃烧室出口越白、偏橙
  function stationColor(u, st, t2, out) {
    var span = Math.max(80, (st.t4C || 1000) - 288);
    var h = clamp01((stationTempAt(u, st, t2) - 288) / span);
    return rampColor(0.30 + 0.70 * h, out);
  }

  // 压强 → 亮度：OPR 越大，气流带越亮（"密度"的视觉近似）
  function pressureGain(result) {
    var opr = result && typeof result.opr === 'number' ? result.opr : 25;
    return 0.80 + 0.55 * clamp01((opr - 12) / 32);
  }

  var stationKey = '';

  // 结果变了才重算顶点色，避免每帧遍历所有顶点
  function applyStationColors(state, result) {
    if (!result || !result.stations || !tubes.length) return;
    var st = result.stations;
    if (typeof st.t3C !== 'number' || typeof st.t4C !== 'number') return;
    var key = [st.t3C, st.t4C, st.t45C, st.t5C, result.opr, result.fpr].join('|');
    if (key === stationKey) return;
    stationKey = key;

    var t2 = (state && typeof state.h === 'number') ? (288.15 - 0.0065 * state.h) : 288.15;
    var gain = pressureGain(result);
    var tmp = new THREE.Color();

    for (var t = 0; t < tubes.length; t += 1) {
      var mesh = tubes[t];
      if (!mesh.userData.core) continue;
      var geo = mesh.geometry;
      var pos = geo.attributes.position;
      var col = geo.attributes.color;
      if (!col) continue;
      for (var i = 0; i < pos.count; i += 1) {
        var x = pos.getX(i);
        var u = clamp01((x - X0) / (X1 - X0));
        stationColor(u, st, t2, tmp).multiplyScalar(gain);
        col.setXYZ(i, tmp.r, tmp.g, tmp.b);
      }
      col.needsUpdate = true;
    }
  }

  // 生成一张径向渐变贴图：给光点用，做出"发光"而不是"实心点"
  function makeGlowTexture() {
    var size = 64;
    var cv = document.createElement('canvas');
    cv.width = cv.height = size;
    var ctx = cv.getContext('2d');
    var g = ctx.createRadialGradient(size / 2, size / 2, 0, size / 2, size / 2, size / 2);
    g.addColorStop(0, 'rgba(255,255,255,1)');
    g.addColorStop(0.30, 'rgba(255,255,255,0.62)');
    g.addColorStop(0.65, 'rgba(255,255,255,0.16)');
    g.addColorStop(1, 'rgba(255,255,255,0)');
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, size, size);
    var t = new THREE.CanvasTexture(cv);
    t.needsUpdate = true;
    return t;
  }

  function buildPath(isCore, r0, ang0, swirl) {
    var pts = [];
    for (var k = 0; k < SAMPLES; k += 1) {
      var u = k / (SAMPLES - 1);
      var x = X0 + u * (X1 - X0);
      var r = radiusAt(u, isCore, r0);
      var a = ang0 + swirl * u;
      pts.push(new THREE.Vector3(x, Math.cos(a) * r, Math.sin(a) * r));
    }
    return { pts: pts, core: isCore };
  }

  function buildTube(path, radius, opacity) {
    var curve = new THREE.CatmullRomCurve3(path.pts);
    var geo = new THREE.TubeGeometry(curve, SAMPLES - 2, radius, 5, false);

    // 顶点色 = 沿程颜色；核心流走温度斜坡，外涵保持冷蓝
    var pos = geo.attributes.position;
    var colors = new Float32Array(pos.count * 3);
    var tmp = new THREE.Color();
    for (var i = 0; i < pos.count; i += 1) {
      var x = pos.getX(i);
      var u = Math.max(0, Math.min(1, (x - X0) / (X1 - X0)));
      if (path.core) {
        rampColor(u, tmp);
      } else {
        tmp.copy(BYPASS_C).lerp(new THREE.Color(0x9fe0ff), u * 0.5);
      }
      colors[i * 3] = tmp.r;
      colors[i * 3 + 1] = tmp.g;
      colors[i * 3 + 2] = tmp.b;
    }
    geo.setAttribute('color', new THREE.BufferAttribute(colors, 3));

    var mat = new THREE.MeshBasicMaterial({
      vertexColors: true,
      transparent: true,
      opacity: opacity,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
      side: THREE.DoubleSide,
      clippingPlanes: group.userData.clipPlanes
    });

    var mesh = new THREE.Mesh(geo, mat);
    mesh.frustumCulled = false;
    mesh.userData.core = !!path.core;
    mesh.userData.baseOpacity = opacity;
    return mesh;
  }

  function init(scene, host, api) {
    if (started || !scene || typeof THREE === 'undefined') return false;

    var opts = api || {};
    group = new THREE.Group();
    group.userData.clipPlanes = opts.clipPlane ? [opts.clipPlane] : [];
    scene.add(group);

    paths = [];
    tubes = [];

    // 核心流
    for (var i = 0; i < CORE_PATHS; i += 1) {
      var pc = buildPath(true, 0.30 + rnd() * 0.18, rnd() * Math.PI * 2, (rnd() - 0.5) * 1.1);
      paths.push(pc);
      var m1 = buildTube(pc, 0.026, 0.26);     // 主气带（细）
      tubes.push(m1);
      group.add(m1);
      var halo1 = buildTube(pc, 0.055, 0.045); // 外层光晕，模拟 bloom
      tubes.push(halo1);
      group.add(halo1);
    }

    // 外涵
    for (var j = 0; j < BYPASS_PATHS; j += 1) {
      var pb = buildPath(false, 0.60 + rnd() * 0.18, rnd() * Math.PI * 2, (rnd() - 0.5) * 0.9);
      paths.push(pb);
      var m2 = buildTube(pb, 0.014, 0.15);
      tubes.push(m2);
      group.add(m2);

    }

    // 光点
    tex = makeGlowTexture();
    dotPos = new Float32Array(DOTS * 3);
    var dotCol = new Float32Array(DOTS * 3);
    dotInfo = [];
    var cTmp = new THREE.Color();

    for (var d = 0; d < DOTS; d += 1) {
      var pi = Math.floor(rnd() * paths.length);
      var pth = paths[pi];
      dotInfo.push({ path: pth, u: rnd(), speed: 0.8 + rnd() * 0.5 });
      if (pth.core) rampColor(0.55 + rnd() * 0.3, cTmp);
      else cTmp.copy(BYPASS_C);
      dotCol[d * 3] = cTmp.r;
      dotCol[d * 3 + 1] = cTmp.g;
      dotCol[d * 3 + 2] = cTmp.b;
    }

    dotGeo = new THREE.BufferGeometry();
    dotGeo.setAttribute('position', new THREE.BufferAttribute(dotPos, 3));
    dotGeo.setAttribute('color', new THREE.BufferAttribute(dotCol, 3));

    dotMat = new THREE.PointsMaterial({
      map: tex,
      size: 0.12,
      sizeAttenuation: true,
      vertexColors: true,
      transparent: true,
      opacity: 0.9,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
      clippingPlanes: group.userData.clipPlanes
    });

    dots = new THREE.Points(dotGeo, dotMat);
    dots.frustumCulled = false;
    group.add(dots);

    started = true;
    group.visible = enabled;
    return true;
  }

  // 每帧：光点沿路径前进（速度 ∝ N1）；管道的亮度做整体呼吸
  function update(dt, state, result) {
    if (!started || !group || !group.visible) return;

    var n1 = (state && typeof state.n1 === 'number') ? state.n1 : 85;
    var base = 0.4 + 2.4 * (n1 / 100);        // 契约公式：0.4 ~ 2.8
    var step = Math.min(dt, 0.05);

    phase = (phase + base * 0.05 * step) % 1;

    // 截面温度/压强变了才重算管道颜色（内部按 key 去重）
    if (result && result.stations) applyStationColors(state, result);

    // 光点位置：在采样点之间线性插值，避免每帧调曲线求值
    var st = (result && result.stations) ? result.stations : null;
    var t2 = (state && typeof state.h === 'number') ? (288.15 - 0.0065 * state.h) : 288.15;
    var dCol = dotGeo ? dotGeo.attributes.color : null;
    var dTmp = dCol ? new THREE.Color() : null;
    var dGain = pressureGain(result);

    for (var i = 0; i < DOTS; i += 1) {
      var info = dotInfo[i];
      info.u += base * info.speed * 0.055 * step;
      if (info.u > 1) info.u -= 1;

      var pts = info.path.pts;
      var f = info.u * (pts.length - 1);
      var i0 = Math.floor(f);
      var i1 = Math.min(i0 + 1, pts.length - 1);
      var k = f - i0;
      var a = pts[i0], b = pts[i1];

      dotPos[i * 3] = a.x + (b.x - a.x) * k;
      dotPos[i * 3 + 1] = a.y + (b.y - a.y) * k;
      dotPos[i * 3 + 2] = a.z + (b.z - a.z) * k;

      // 光点颜色跟着它所在位置的温度走，外涵保持冷蓝
      if (dCol && dTmp) {
        if (st && info.path.core && typeof st.t4C === 'number') {
          stationColor(info.u, st, t2, dTmp).multiplyScalar(dGain);
        } else {
          dTmp.copy(BYPASS_C);
        }
        dCol.setXYZ(i, dTmp.r, dTmp.g, dTmp.b);
      }
    }
    dotGeo.attributes.position.needsUpdate = true;
    if (dCol) dCol.needsUpdate = true;

    // 整体亮度：EGT 高时核心流更亮一点（热端更"烧"）
    var hot = 0;
    if (result && typeof result.egt === 'number') {
      hot = Math.max(0, Math.min(1, (result.egt - 600) / 400));
    }
    dotMat.opacity = 0.72 + 0.22 * hot;

    for (var t = 0; t < tubes.length; t += 1) {
      var mesh = tubes[t];
      var isCore = mesh.userData.core;
      if (isCore === undefined) isCore = false;
      mesh.material.opacity = mesh.userData.baseOpacity * (0.85 + 0.3 * hot);
    }
  }

  function setEnabled(on) {
    enabled = !!on;
    if (group) group.visible = enabled;
    return enabled;
  }

  function isEnabled() { return enabled; }

  function dispose() {
    if (group && group.parent) group.parent.remove(group);
    tubes.forEach(function (m) { m.geometry.dispose(); m.material.dispose(); });
    if (dotGeo) dotGeo.dispose();
    if (dotMat) dotMat.dispose();
    if (tex) tex.dispose();
    group = dots = dotGeo = dotMat = tex = dotPos = null;
    tubes = []; paths = []; dotInfo = [];
    started = false;
  }

  window.AERO_FLOW = {
    init: init,
    update: update,
    setEnabled: setEnabled,
    isEnabled: isEnabled,
    dispose: dispose
  };
})();