/* 航发智擎 · 形式性气流（B1）——贯通流线版
 * 目标：让发动机"看起来在吸气、在喷气"，速度随 N1 变化。不追求物理精度。
 *
 * 形态：每条流线从进气口（x=-3.05）一直贯通到尾喷口（x=3.35），
 *      不是短线段；用"半径变化 + 螺旋相位"做出弯曲，避免一根根直棍。
 *      沿线有一个亮斑在跑，跑的速度 ∝ N1 —— 这就是"气流在动"的读数。
 *
 * 契约（11_小任务派发 B1，接口不变）：
 *   window.AERO_FLOW = { init(scene, host, api), update(dt, state, result), setEnabled(on), dispose() }
 *   api: { clipPlane }
 *
 * 性能：36 条流线 × 25 段 × 2 顶点 = 1800 个顶点，仍然只有一个 BufferGeometry、
 *      一次 draw call。每帧只重写 color 属性，不动 position（几何是静态的）。
 */
(function () {
  'use strict';

  var PATHS = 36;           // 流线条数
  var SEG = 26;             // 每条流线的采样点数（段数 = SEG-1）
  var X0 = -3.05;           // 进气口
  var X1 = 3.35;            // 尾喷口
  var PER_PATH = (SEG - 1) * 2;          // 每条流线占用的顶点数
  var TOTAL = PATHS * PER_PATH;

  var lines = null;
  var geom = null;
  var mat = null;
  var col = null;           // Float32Array，每帧重写的顶点色
  var uArr = null;          // 每个顶点在路径上的归一化位置 0—1
  var baseCol = null;       // 每个顶点的基色（r,g,b）
  var phase = 0;            // 亮斑的相位，随时间推进
  var enabled = true;
  var started = false;

  var seed = 20261202;
  function rnd() {
    seed = (seed * 1103515245 + 12345) & 0x7fffffff;
    return seed / 0x7fffffff;
  }

  // 半径沿程变化：外涵略鼓、核心先收后放（收敛-扩张），这是"弯曲"的一部分
  function radiusAt(u, isCore, r0) {
    if (isCore) {
      return r0 * (1 - 0.42 * Math.sin(Math.PI * u)) + 0.02 * u;
    }
    return r0 * (1 + 0.12 * Math.sin(Math.PI * u)) + 0.09 * u;
  }

  function init(scene, host, api) {
    if (started || !scene || typeof THREE === 'undefined') return false;

    var opts = api || {};
    var pos = new Float32Array(TOTAL * 3);
    col = new Float32Array(TOTAL * 3);
    uArr = new Float32Array(TOTAL);
    baseCol = new Float32Array(TOTAL * 3);

    geom = new THREE.BufferGeometry();

    var cBypass = new THREE.Color(0x6fc8ff);   // 外涵：浅蓝
    var cCore = new THREE.Color(0xffa060);     // 核心：偏橙

    var vi = 0;                                // 顶点写指针

    for (var p = 0; p < PATHS; p += 1) {
      var isCore = p % 3 === 2;                // 约 1/3 走核心机
      var r0 = isCore ? (0.34 + rnd() * 0.16) : (0.80 + rnd() * 0.30);
      var ang0 = rnd() * Math.PI * 2;
      // 螺旋相位：沿程慢慢拧一点，流线就有了弯曲感（不是必需的物理，只是好看）
      var swirl = (rnd() - 0.5) * 0.85;

      var pts = [];
      for (var k = 0; k < SEG; k += 1) {
        var u = k / (SEG - 1);
        var x = X0 + u * (X1 - X0);
        var r = radiusAt(u, isCore, r0);
        var a = ang0 + swirl * u;
        pts.push([x, Math.cos(a) * r, Math.sin(a) * r]);
      }

      var c = isCore ? cCore : cBypass;
      var dim = 0.75 + rnd() * 0.25;

      // 折线 → LineSegments 需要成对顶点
      for (var s = 0; s < SEG - 1; s += 1) {
        var a0 = pts[s], a1 = pts[s + 1];
        var u0 = s / (SEG - 1), u1 = (s + 1) / (SEG - 1);

        var pair = [[a0, u0], [a1, u1]];
        for (var q = 0; q < 2; q += 1) {
          var pt = pair[q][0];
          pos[vi * 3] = pt[0];
          pos[vi * 3 + 1] = pt[1];
          pos[vi * 3 + 2] = pt[2];
          uArr[vi] = pair[q][1];
          baseCol[vi * 3] = c.r * dim;
          baseCol[vi * 3 + 1] = c.g * dim;
          baseCol[vi * 3 + 2] = c.b * dim;
          vi += 1;
        }
      }
    }

    geom.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    geom.setAttribute('color', new THREE.BufferAttribute(col, 3));   // 全 0，靠 update 点亮

    mat = new THREE.LineBasicMaterial({
      vertexColors: true,
      transparent: true,
      opacity: 0.9,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
      clippingPlanes: opts.clipPlane ? [opts.clipPlane] : []
    });

    lines = new THREE.LineSegments(geom, mat);
    lines.frustumCulled = false;
    lines.renderOrder = 2;
    scene.add(lines);

    started = true;
    lines.visible = enabled;
    return true;
  }

  // 每帧：推进相位 → 按"沿路径的位置 - 相位"算出亮斑亮度 → 写颜色
  function update(dt, state, result) {
    if (!started || !lines || !lines.visible) return;

    var n1 = (state && typeof state.n1 === 'number') ? state.n1 : 85;
    var base = 0.4 + 2.4 * (n1 / 100);          // 契约公式：0.4 ~ 2.8
    var step = Math.min(dt, 0.05);

    phase = (phase + base * 0.30 * step) % 1;

    // 亮斑宽度：转速高时拖尾长一点，看起来更快
    var width = 0.10 + 0.06 * (n1 / 100);
    var hot = 0;
    if (result && typeof result.egt === 'number') {
      hot = Math.max(0, Math.min(1, (result.egt - 600) / 400));
    }
    var gain = 0.20 + 0.16 * hot;

    for (var i = 0; i < TOTAL; i += 1) {
      var u = uArr[i];

      // 两个亮斑（间隔半程），让整条流线都在"流动"，不会一大段全黑
      var d1 = u - phase; d1 -= Math.floor(d1 + 0.5);   // 折叠到 [-0.5, 0.5)
      var d2 = u - phase - 0.5; d2 -= Math.floor(d2 + 0.5);

      var g1 = 1 - (d1 / width) * (d1 / width);
      var g2 = 1 - (d2 / width) * (d2 / width);
      var g = (g1 > g2 ? g1 : g2);
      if (g < 0) g = 0;

      var k = gain + 1.35 * g;
      col[i * 3] = baseCol[i * 3] * k;
      col[i * 3 + 1] = baseCol[i * 3 + 1] * k;
      col[i * 3 + 2] = baseCol[i * 3 + 2] * k;
    }

    geom.attributes.color.needsUpdate = true;
  }

  function setEnabled(on) {
    enabled = !!on;
    if (lines) lines.visible = enabled;
    return enabled;
  }

  function isEnabled() { return enabled; }

  function dispose() {
    if (lines && lines.parent) lines.parent.remove(lines);
    if (geom) geom.dispose();
    if (mat) mat.dispose();
    lines = geom = mat = col = uArr = baseCol = null;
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