/* 航发智擎 · 形式性气流（B1）
 * 目标：让发动机"看起来在吸气、在喷气"，速度随 N1 变化。不追求物理精度。
 *
 * 契约（11_小任务派发 B1）：
 *   window.AERO_FLOW = { init(scene, host, api), update(dt, state, result), setEnabled(on), dispose() }
 *   api: { clipPlane }  —— app.js 传进来，保证剖切时气流不穿帮
 *
 * 性能约束：必须用 THREE.Points + 一个 BufferGeometry（不要一个粒子一个 Mesh），
 *          每帧只改 position 数组，不新建对象。目标 ≥30 FPS。
 */
(function () {
  'use strict';

  var COUNT = 520;          // 总粒子数（400—600）
  var ENTRY_X = -3.05;      // 进气口（风扇前）
  var EXIT_X = 3.35;        // 尾喷口
  var CORE_END_X = 3.10;

  var points = null;
  var geom = null;
  var mat = null;
  var pos = null;           // Float32Array，每帧原地改
  var speed = null;         // 每颗粒子的速度系数
  var lane = null;          // 0 = 外涵道，1 = 核心流
  var enabled = true;
  var started = false;

  // 轻量伪随机：固定种子，保证每次打开画面一致，也便于复现问题
  var seed = 20261202;
  function rnd() {
    seed = (seed * 1103515245 + 12345) & 0x7fffffff;
    return seed / 0x7fffffff;
  }

  function tubeY(r, ang, offY) {
    return Math.cos(ang) * r + offY;
  }
  function tubeZ(r, ang) {
    return Math.sin(ang) * r;
  }

  function init(scene, host, api) {
    if (started || !scene || typeof THREE === 'undefined') return false;

    var opts = api || {};
    geom = new THREE.BufferGeometry();
    pos = new Float32Array(COUNT * 3);
    speed = new Float32Array(COUNT);
    lane = new Uint8Array(COUNT);

    var colors = new Float32Array(COUNT * 3);
    var cBypass = new THREE.Color(0x6fc8ff);   // 外涵：浅蓝
    var cCore = new THREE.Color(0xffa060);     // 核心：偏橙

    for (var i = 0; i < COUNT; i += 1) {
      var isCore = i % 5 >= 3;                 // 约 40% 走核心机
      var x0 = isCore ? -2.60 : ENTRY_X;
      var xEnd = isCore ? CORE_END_X : EXIT_X;
      var r;                                    // 径向半径
      if (isCore) {
        r = 0.16 + rnd() * 0.34;
      } else {
        r = 0.78 + rnd() * 0.34;
      }
      var ang = rnd() * Math.PI * 2;
      var offY = 0;                             // 机匣中心线在 y≈0

      pos[i * 3] = x0 + rnd() * (xEnd - x0);
      pos[i * 3 + 1] = tubeY(r, ang, offY);
      pos[i * 3 + 2] = tubeZ(r, ang);
      speed[i] = 0.75 + rnd() * 0.5;
      lane[i] = isCore ? 1 : 0;

      var c = isCore ? cCore : cBypass;
      var dim = 0.65 + rnd() * 0.45;
      colors[i * 3] = c.r * dim;
      colors[i * 3 + 1] = c.g * dim;
      colors[i * 3 + 2] = c.b * dim;
    }

    geom.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    geom.setAttribute('color', new THREE.BufferAttribute(colors, 3));

    mat = new THREE.PointsMaterial({
      size: 0.05,
      sizeAttenuation: true,
      vertexColors: true,
      transparent: true,
      opacity: 0.82,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
      // 剖切兼容：和机体用同一个裁剪面，气流不会"穿透"切口
      clippingPlanes: opts.clipPlane ? [opts.clipPlane] : []
    });

    points = new THREE.Points(geom, mat);
    points.frustumCulled = false;      // 粒子一直在动，别被包围盒裁掉
    points.renderOrder = 2;
    scene.add(points);

    started = true;
    points.visible = enabled;
    return true;
  }

  // 每帧调用：速度 ∝ N1，到尾部就回到起点
  function update(dt, state, result) {
    if (!started || !points || !points.visible) return;

    var n1 = (state && typeof state.n1 === 'number') ? state.n1 : 85;
    var base = 0.4 + 2.4 * (n1 / 100);          // 契约给的公式：0.4 ~ 2.8
    var step = Math.min(dt, 0.05);

    for (var i = 0; i < COUNT; i += 1) {
      var k = i * 3;
      pos[k] += base * speed[i] * step;

      var isCore = lane[i] === 1;
      var xEnd = isCore ? CORE_END_X : EXIT_X;
      if (pos[k] > xEnd) {
        pos[k] = isCore ? -2.60 : ENTRY_X;
      }
    }

    geom.attributes.position.needsUpdate = true;

    // 尾喷段随 EGT 偏暖：整体亮度轻微呼吸，避免每帧重建颜色
    if (result && typeof result.egt === 'number') {
      var hot = Math.max(0, Math.min(1, (result.egt - 600) / 400));
      mat.opacity = 0.66 + 0.26 * hot;
    }
  }

  function setEnabled(on) {
    enabled = !!on;
    if (points) points.visible = enabled;
    return enabled;
  }

  function isEnabled() { return enabled; }

  function dispose() {
    if (points && points.parent) points.parent.remove(points);
    if (geom) geom.dispose();
    if (mat) mat.dispose();
    points = geom = mat = pos = speed = lane = null;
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