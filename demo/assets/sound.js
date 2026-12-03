/* ============================================================
 * sound.js —— 发动机声音（Web Audio 现场合成，不加载任何音频文件）
 *
 * 为什么不用 mp3：
 *   1) 纯静态 + file:// 双击也能跑，不需要 fetch 音频；
 *   2) 声音要跟着 N1 / T4 / 故障实时变，采样循环做不到无缝变速；
 *   3) 没有版权与包体问题。
 *
 * 声层（全部由噪声 + 振荡器合成）：
 *   - 进气/风扇：粉红噪声 → 带通，中心频率随 N1 上升（约 250→1000 Hz）
 *   - 核心机低频：两个锯齿/正弦叠加，基频随 N1 上升（约 42→104 Hz）
 *   - 高压涡轮哨音：正弦 1.6→4.2 kHz，音量很小
 *   - 燃烧噪声：噪声 → 低通，随 T4 增大
 *   - 鸟击故障：低频 LFO 调制总音量（"喘、不稳"）
 *
 * 距离感：相机越远，空气低通越暗（截止 9000→2000 Hz）。
 * 讲解放映时自动 duck 到约 28%（0.4 s 平滑），切后台立刻归零。
 *
 * 对外契约（只增不改）：
 *   window.AERO_SOUND = {
 *     init, setEnabled, isEnabled, toggle, update, setDistance,
 *     debug, dispose
 *   }
 * 不参与 aero:state，纯表现层。
 * ============================================================ */
(function () {
  'use strict';

  var STORE_KEY = 'aero.sound.v1';
  var VOL = 0.22;       // 总音量上限：默认开，所以整体压得比较低（约 -13 dB）
  var MIN_MS = 90;      // 参数刷新节流
  var DUCK_LEVEL = 0.72; // 讲解放映时压掉的幅度
  var DEFAULT_ON = false; // 没存过偏好时默认关：音效是加分项，不该在观众没同意时先出声

  var ctx = null;
  var built = false;
  var on = false;
  var lastAt = 0;
  var lastDebug = {};
  var duck = 0;          // 0 = 正常，1 = 完全压低
  var hidden = false;

  var master = null, comp = null, airLP = null, wobble = null;
  var fanSrc = null, fanBP = null, fanGain = null;
  var coreSrc = null, coreLP = null, coreGain = null;
  var whine = null, whineGain = null;
  var rumbleA = null, rumbleB = null, rumbleLP = null, rumbleGain = null;
  var lfo = null, lfoGain = null;

  function clamp(v, lo, hi) { return v < lo ? lo : (v > hi ? hi : v); }
  function now() { return ctx ? ctx.currentTime : 0; }

  function loadPref() {
    try {
      var v = localStorage.getItem(STORE_KEY);
      if (v === null) return DEFAULT_ON;   // 从没设置过 → 默认开
      return v === '1';
    } catch (e) { return DEFAULT_ON; }
  }
  function savePref(v) {
    try { localStorage.setItem(STORE_KEY, v ? '1' : '0'); } catch (e) { /* 隐私模式忽略 */ }
  }

  // 粉红噪声：Paul Kellet 近似，比白噪声更像"风"
  function pinkNoiseBuffer(c) {
    var len = Math.floor(c.sampleRate * 2);
    var buf = c.createBuffer(1, len, c.sampleRate);
    var d = buf.getChannelData(0);
    var b0 = 0, b1 = 0, b2 = 0, i, w;
    for (i = 0; i < len; i += 1) {
      w = Math.random() * 2 - 1;
      b0 = 0.99765 * b0 + w * 0.0990460;
      b1 = 0.96300 * b1 + w * 0.2965164;
      b2 = 0.57000 * b2 + w * 1.0526913;
      d[i] = (b0 + b1 + b2 + w * 0.1848) * 0.11;
    }
    return buf;
  }

  function smooth(param, value, tc) {
    if (!param) return;
    var t = now();
    if (typeof param.setTargetAtTime === 'function') {
      param.setTargetAtTime(value, t, tc || 0.2);
    } else {
      param.value = value;
    }
  }

  function ensure() {
    if (built) return true;
    var AC = window.AudioContext || window.webkitAudioContext;
    if (!AC) return false;
    try { ctx = new AC(); } catch (e) { return false; }

    master = ctx.createGain();
    master.gain.value = 0;

    comp = ctx.createDynamicsCompressor();
    comp.threshold.value = -18;
    comp.knee.value = 12;
    comp.ratio.value = 4;
    comp.attack.value = 0.01;
    comp.release.value = 0.25;

    airLP = ctx.createBiquadFilter();
    airLP.type = 'lowpass';
    airLP.frequency.value = 8000;
    airLP.Q.value = 0.5;

    wobble = ctx.createGain();
    wobble.gain.value = 1;

    wobble.connect(airLP);
    airLP.connect(master);
    master.connect(comp);
    comp.connect(ctx.destination);

    var buf = pinkNoiseBuffer(ctx);

    // 风扇 / 进气
    fanSrc = ctx.createBufferSource();
    fanSrc.buffer = buf;
    fanSrc.loop = true;
    fanBP = ctx.createBiquadFilter();
    fanBP.type = 'bandpass';
    fanBP.Q.value = 0.75;
    fanBP.frequency.value = 600;
    fanGain = ctx.createGain();
    fanGain.gain.value = 0;
    fanSrc.connect(fanBP); fanBP.connect(fanGain); fanGain.connect(wobble);

    // 核心机噪声（中低频"沙"）
    coreSrc = ctx.createBufferSource();
    coreSrc.buffer = buf;
    coreSrc.loop = true;
    coreSrc.playbackRate.value = 0.83;   // 与风扇错开，避免完全同相
    coreLP = ctx.createBiquadFilter();
    coreLP.type = 'lowpass';
    coreLP.frequency.value = 900;
    coreLP.Q.value = 0.4;
    coreGain = ctx.createGain();
    coreGain.gain.value = 0;
    coreSrc.connect(coreLP); coreLP.connect(coreGain); coreGain.connect(wobble);

    // 高压涡轮哨音
    whine = ctx.createOscillator();
    whine.type = 'sine';
    whine.frequency.value = 2600;
    whineGain = ctx.createGain();
    whineGain.gain.value = 0;
    whine.connect(whineGain); whineGain.connect(wobble);

    // 核心机低频轰鸣
    rumbleA = ctx.createOscillator();
    rumbleA.type = 'sawtooth';
    rumbleA.frequency.value = 70;
    rumbleB = ctx.createOscillator();
    rumbleB.type = 'sine';
    rumbleB.frequency.value = 105;
    rumbleLP = ctx.createBiquadFilter();
    rumbleLP.type = 'lowpass';
    rumbleLP.frequency.value = 320;
    rumbleGain = ctx.createGain();
    rumbleGain.gain.value = 0;
    rumbleA.connect(rumbleLP);
    rumbleB.connect(rumbleLP);
    rumbleLP.connect(rumbleGain);
    rumbleGain.connect(wobble);

    // 故障时的"喘振"调制
    lfo = ctx.createOscillator();
    lfo.type = 'sine';
    lfo.frequency.value = 5.2;
    lfoGain = ctx.createGain();
    lfoGain.gain.value = 0;
    lfo.connect(lfoGain);
    lfoGain.connect(wobble.gain);

    fanSrc.start(0);
    coreSrc.start(0);
    whine.start(0);
    rumbleA.start(0);
    rumbleB.start(0);
    lfo.start(0);

    built = true;
    return true;
  }

  function applyMaster(tc) {
    if (!master) return;
    var level = on && !hidden ? VOL * (1 - DUCK_LEVEL * duck) : 0;
    smooth(master.gain, level, tc || 0.25);
  }

  function resumeCtx() {
    if (!ctx) return;
    if (ctx.state === 'suspended' && typeof ctx.resume === 'function') {
      var p = ctx.resume();
      if (p && p.catch) p.catch(function () {});
    }
  }

  // state: app.js 的 state；result: 仿真结果；opts: { dist }
  function update(state, result, opts) {
    if (!built || !state) return;
    var t = (window.performance && performance.now) ? performance.now() : Date.now();
    if (t - lastAt < MIN_MS) return;
    lastAt = t;

    var n = clamp((state.n1 || 0) / 100, 0.15, 1);
    var r = result || {};
    var dist = clamp((opts && opts.dist) || 12, 4, 26);

    // 风扇：随 N1 变亮变响
    var fanF = 250 + 780 * Math.pow(n, 1.15);
    var fanLv = 0.30 * Math.pow(n, 1.7);
    smooth(fanBP.frequency, fanF, 0.25);
    smooth(fanGain.gain, fanLv, 0.25);

    // 核心机噪声
    var coreF = 240 + 760 * n;
    var coreLv = 0.13 * Math.pow(n, 1.35);
    smooth(coreLP.frequency, coreF, 0.25);
    smooth(coreGain.gain, coreLv, 0.25);

    // 涡轮哨音（细，只有一点）
    smooth(whine.frequency, 1500 + 2900 * n, 0.2);
    smooth(whineGain.gain, 0.010 * Math.pow(n, 1.6), 0.3);

    // 低频轰鸣
    var base = 40 + 66 * n;
    smooth(rumbleA.frequency, base, 0.3);
    smooth(rumbleB.frequency, base * 1.5, 0.3);
    smooth(rumbleLP.frequency, 240 + 220 * n, 0.3);
    smooth(rumbleGain.gain, 0.16 * Math.pow(n, 1.25), 0.3);

    // T4（燃烧）越高，"沙"越明显；EGT 高时再加一点
    var t4 = clamp((state.t4 || 1880) - 1600, 0, 400) / 400;
    var egtHot = clamp(((r.egt || 800) - 820) / 130, 0, 1);
    smooth(coreGain.gain, coreLv + 0.05 * t4 + 0.03 * egtHot, 0.3);

    // 鸟击：音量抖动 + 高频暗淡，"喘"的感觉
    var fault = !!state.fault;
    smooth(lfoGain.gain, fault ? 0.30 : 0, 0.4);
    smooth(whineGain.gain, fault ? 0.004 * n : 0.010 * Math.pow(n, 1.6), 0.4);

    // 距离感：远了变暗
    var far = clamp((dist - 5) / 12, 0, 1);
    smooth(airLP.frequency, 9000 - 7000 * far, 0.35);

    // 讲解放映 / 切后台 → duck
    var speaking = !!(window.AERO_NARRATOR && typeof window.AERO_NARRATOR.isOpen === 'function' && window.AERO_NARRATOR.isOpen());
    var wantDuck = (hidden || speaking) ? 1 : 0;
    if (wantDuck !== duck) { duck = wantDuck; applyMaster(0.4); }

    lastDebug = {
      n1: state.n1,
      fault: fault,
      fanHz: Math.round(fanF), fanGain: +fanLv.toFixed(3),
      coreHz: Math.round(coreF), coreGain: +coreGain.gain.value.toFixed(3),
      whineHz: Math.round(1500 + 2900 * n),
      rumbleHz: Math.round(base),
      airHz: Math.round(9000 - 7000 * far),
      master: +master.gain.value.toFixed(3),
      duck: duck,
      dist: +dist.toFixed(1)
    };
  }

  function init() {
    if (!ensure()) return false;
    resumeCtx();
    // 建图后 master 还是 0，这里补一次淡入（默认开的场景不会走 setEnabled）
    applyMaster(0.35);
    return true;
  }

  function setEnabled(v) {
    v = !!v;
    if (v && !init()) { on = false; return false; }
    on = v;
    savePref(v);
    applyMaster(0.35);
    return on;
  }

  function toggle() { return setEnabled(!on); }
  function isEnabled() { return on; }
  function setDistance(d) { update(null, null, { dist: d }); }

  function debug() {
    return {
      supported: !!(window.AudioContext || window.webkitAudioContext),
      built: built,
      enabled: on,
      ctxState: ctx ? ctx.state : 'none',
      params: lastDebug
    };
  }

  function dispose() {
    try { if (ctx && ctx.state !== 'closed') ctx.close(); } catch (e) {}
    ctx = null; built = false; on = false;
  }

  function onVisibility() {
    hidden = !!document.hidden;
    if (built) { duck = hidden ? 1 : (window.AERO_NARRATOR && window.AERO_NARRATOR.isOpen ? 1 : 0); applyMaster(0.15); }
  }

  on = loadPref();
  if (typeof document !== 'undefined' && document.addEventListener) {
    document.addEventListener('visibilitychange', onVisibility);
  }
  // 记住上次开着的话，等第一次用户手势再真正启动（浏览器自动播放策略）
  if (on) {
    window.addEventListener('pointerdown', function boot() {
      window.removeEventListener('pointerdown', boot);
      if (on) init();
    }, { once: true });
  }

  window.AERO_SOUND = {
    init: init,
    setEnabled: setEnabled,
    isEnabled: isEnabled,
    toggle: toggle,
    update: update,
    setDistance: setDistance,
    debug: debug,
    dispose: dispose
  };
})();