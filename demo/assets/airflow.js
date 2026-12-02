/* 航发智擎 · 形式性气流（B1）——流线型版本
 * 目标：让发动机"看起来在吸气、在喷气"，速度随 N1 变化。不追求物理精度。
 * 形态：每颗粒子不是一个小点，而是一条沿 X 轴的短线段（流线），
 *      线段长度随转速变长——转速越高，拉出的流线越长，一眼能看出"快了"。
 *
 * 契约（11_小任务派发 B1，接口不变）：
 *   window.AERO_FLOW = { init(scene, host, api), update(dt, state, result), setEnabled(on), dispose() }
 *   api: { clipPlane }  —— app.js 传进来，保证剖切时气流不穿帮
 *
 * 性能约束：用一个 THREE.LineSegments + 一个 BufferGeometry（每颗粒子两个顶点：尾、头），
 *          每帧只改 position 数组里的 x，不新建对象。目标 ≥30 FPS。
 */
(function () {
  'use strict';

  var COUNT = 420;          // 流线条数：420 条 = 840 个顶点，一次 draw call
  var ENTRY_X = -3.05;      // 进气口（风扇前）
  var EXIT_X = 3.35;        // 尾喷口
  var CORE_END_X = 3.10;

  var lines = null;
  var geom = null;
  var mat = null;
  var pos = null;           // Float32Array，[尾xyz, 头xyz] * COUNT
  var meta = null;          // 每条流线的固定参数（起点/终点/半径/速度系数）
  var enabled = true;
  var started = false;

  // 轻量伪随机：固定种子，保证每次打开画面一致，便于复现问题
  var seed = 20261202;
  function rnd() {
    seed = (seed * 1103515245 + 12345) & 0x7fffffff;
    return seed / 0x7fffffff;
  }

  function init(scene, host, api) {
    if (started || !scene || typeof THREE === 'undefined') return false;

    var opts = api || {};
    geom = new THREE.BufferGeometry();
    pos = new Float32Array(COUNT * 6);       // 每条流线 2 个顶点 × 3 分量
    meta = new Array(COUNT);

    var colors = new Float32Array(COUNT * 6);
    var cBypass = new THREE.Color(0x6fc8ff);   // 外涵：浅蓝
    var cCore = new THREE.Color(0xffa060);     // 核心：偏橙

    for (var i = 0; i < COUNT; i += 1) {
      var isCore = i % 5 >= 3;                 // 约 40% 走核心机
      var xStart = isCore ? -2.60 : ENTRY_X;
      var xEnd = isCore ? CORE_END_X : EXIT_X;

      var r = isCore ? (0.16 + rnd() * 0.34) : (0.78 + rnd() * 0.34);
      var ang = rnd() * Math.PI * 2;
      var y = Math.cos(ang) * r;
      var z = Math.sin(ang) * r;

      var head = xStart + rnd() * (xEnd - xStart);

      meta[i] = {
        xStart: xStart,
        xEnd: xEnd,
        y: y,
        z: z,
        speed: 0.8 + rnd() * 0.45,             // 每条流线速度略有差异，避免整齐划一
        core: isCore
      };

      var t = i * 6;
      pos[t] = head - 0.12; pos[t + 1] = y; pos[t + 2] = z;      // 尾
      pos[t + 3] = head;    pos[t + 4] = y; pos[t + 5] = z;      // 头

      // 头亮尾暗，让线段有方向感
      var c = isCore ? cCore : cBypass;
      var dim = 0.7 + rnd() * 0.3;
      colors[t] = c.r * dim * 0.25; colors[t + 1] = c.g * dim * 0.25; colors[t + 2] = c.b * dim * 0.25;
      colors[t + 3] = c.r * dim;    colors[t + 4] = c.g * dim;        colors[t + 5] = c.b * dim;
    }

    geom.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    geom.setAttribute('color', new THREE.BufferAttribute(colors, 3));

    mat = new THREE.LineBasicMaterial({
      vertexColors: true,
      transparent: true,
      opacity: 0.72,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
      // 剖切兼容：和机体用同一个裁剪面，气流不会"穿透"切口
      clippingPlanes: opts.clipPlane ? [opts.clipPlane] : []
    });

    lines = new THREE.LineSegments(geom, mat);
    lines.frustumCulled = false;      // 流线一直在动，别被包围盒裁掉
    lines.renderOrder = 2;
    scene.add(lines);

    started = true;
    lines.visible = enabled;
    return true;
  }

  // 每帧调用：速度 ∝ N1，流线长度也随转速变长，到尾部就回到起点
  function update(dt, state, result) {
    if (!started || !lines || !lines.visible) return;

    var n1 = (state && typeof state.n1 === 'number') ? state.n1 : 85;
    var base = 0.4 + 2.4 * (n1 / 100);        // 契约公式：0.4 ~ 2.8
    var step = Math.min(dt, 0.05);

    // 转速越高，拉出的流线越长（0.10 ~ 0.46），一眼能看出快慢
    var len = 0.10 + 0.36 * (n1 / 100);

    for (var i = 0; i < COUNT; i += 1) {
      var m = meta[i];
      var t = i * 6;

      var head = pos[t + 3] + base * m.speed * step;
      if (head > m.xEnd) head = m.xStart;

      var tail = head - len;
      if (tail < m.xStart) tail = m.xStart;

      pos[t] = tail;     pos[t + 1] = m.y; pos[t + 2] = m.z;
      pos[t + 3] = head; pos[t + 4] = m.y; pos[t + 5] = m.z;
    }

    geom.attributes.position.needsUpdate = true;

    // 尾喷段随 EGT 偏暖：整体亮度轻微呼吸，避免每帧重建颜色
    if (result && typeof result.egt === 'number') {
      var hot = Math.max(0, Math.min(1, (result.egt - 600) / 400));
      mat.opacity = 0.58 + 0.26 * hot;
    }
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
    lines = geom = mat = pos = meta = null;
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