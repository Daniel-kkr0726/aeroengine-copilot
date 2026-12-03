/* 航发智擎 · 讲解配音（issue #13-3）
 * 职责：用浏览器自带 speechSynthesis 把讲解词念出来，默认关，用户点开才出声。
 *
 * 契约：
 *   window.AERO_VOICE = {
 *     supported, init(), isEnabled(), setEnabled(on), toggle(),
 *     speak(text, opts), cancel(), setRate(k), onStateChange(cb)
 *   }
 *
 * 设计原则：
 *   1. 换行、Markdown 标记、HTML 标签一律剥掉再念，否则会念出"星号星号"；
 *   2. 每次说话先 cancel：讲解自动切步时不能叠音；
 *   3. 只挑中文音色，挑不到就交给浏览器默认；语音列表是异步的，等 voiceschanged。
 */
(function () {
  'use strict';

  var STORE_KEY = 'aero.voice.v1';
  var supported = !!(window.speechSynthesis && window.SpeechSynthesisUtterance);
  var enabled = false;
  var rate = 1.0;
  var voice = null;
  var listeners = [];
  var lastLang = 'zh-CN';

  function loadPref() {
    try {
      var v = localStorage.getItem(STORE_KEY);
      return v === null ? false : v === '1';
    } catch (e) { return false; }
  }
  function savePref(v) {
    try { localStorage.setItem(STORE_KEY, v ? '1' : '0'); } catch (e) { /* 隐私模式忽略 */ }
  }

  function notify() {
    var state = { enabled: enabled, supported: supported, rate: rate };
    listeners.forEach(function (fn) { try { fn(state); } catch (e) { /* 回调互不影响 */ } });
  }

  function pickVoice() {
    if (!supported) return null;
    var list = window.speechSynthesis.getVoices() || [];
    if (!list.length) return null;
    var zh = list.filter(function (v) { return /^zh/i.test(v.lang); });
    var pool = zh.length ? zh : list;
    // 优先本地音色（离线也能响），其次名字里带 Chinese/普通话
    var local = pool.filter(function (v) { return v.localService; });
    var named = (local.length ? local : pool).filter(function (v) {
      return /Chinese|Mandarin|普通话|中文/i.test(v.name);
    });
    return (named[0] || (local[0] || pool[0]) || null);
  }

  function refreshVoice() {
    voice = pickVoice();
    if (voice) lastLang = voice.lang || 'zh-CN';
    return voice;
  }

  // 把 Markdown/HTML 剥成能念的纯文本
  function plain(text) {
    var s = String(text == null ? '' : text);
    s = s.replace(/<br\s*\/?>/gi, '。')
      .replace(/<[^>]+>/g, '')
      .replace(/&nbsp;/g, ' ')
      .replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&')
      .replace(/`{1,3}([^`]*)`{1,3}/g, '$1')
      .replace(/\*\*([^*]+)\*\*/g, '$1')
      .replace(/[_*]{1,2}([^_*]+)[_*]{1,2}/g, '$1')
      .replace(/\s+/g, ' ')
      .trim();
    return s;
  }

  function cancel() {
    if (!supported) return false;
    try { window.speechSynthesis.cancel(); } catch (e) { /* 忽略 */ }
    return true;
  }

  function speak(text, opts) {
    if (!supported || !enabled) return false;
    var body = plain(text);
    if (!body) return false;
    var o = opts || {};
    cancel();                              // 新一句之前先停掉旧的，避免叠音
    var u = new window.SpeechSynthesisUtterance(body);
    u.lang = lastLang;
    if (!voice) refreshVoice();
    if (voice) u.voice = voice;
    u.rate = Math.max(0.5, Math.min(2, typeof o.rate === 'number' ? o.rate : rate));
    u.pitch = typeof o.pitch === 'number' ? o.pitch : 1;
    u.volume = typeof o.volume === 'number' ? o.volume : 1;
    if (typeof o.onend === 'function') u.onend = o.onend;
    if (typeof o.onerror === 'function') u.onerror = o.onerror;
    try { window.speechSynthesis.speak(u); } catch (e) { return false; }
    return true;
  }

  function setEnabled(on) {
    var next = !!on;
    if (next && !supported) return false;
    enabled = next;
    savePref(enabled);
    if (!enabled) cancel();
    else refreshVoice();
    notify();
    return enabled;
  }

  function toggle() { return setEnabled(!enabled); }
  function isEnabled() { return enabled; }

  function setRate(k) {
    var v = Number(k);
    if (isFinite(v)) rate = Math.max(0.5, Math.min(2, v));
    notify();
    return rate;
  }

  function onStateChange(cb) {
    if (typeof cb !== 'function') return listeners.length;
    listeners.push(cb);
    return listeners.length;
  }

  // 勾选框与状态双向同步：UI 改了 → 状态改；状态改了 → UI 跟着改
  function bindCheckbox() {
    var box = document.getElementById('voiceOn');
    if (!box) return;
    box.checked = enabled;
    box.disabled = !supported;
    box.addEventListener('change', function () { setEnabled(box.checked); });
    onStateChange(function (state) { box.checked = state.enabled; });
  }

  function init() {
    enabled = loadPref();
    if (!supported) { notify(); return false; }
    refreshVoice();
    if (typeof window.speechSynthesis.addEventListener === 'function') {
      window.speechSynthesis.addEventListener('voiceschanged', refreshVoice);
    } else {
      window.speechSynthesis.onvoiceschanged = refreshVoice;
    }
    bindCheckbox();
    notify();
    return true;
  }

  window.AERO_VOICE = {
    supported: supported,
    init: init,
    isEnabled: isEnabled,
    setEnabled: setEnabled,
    toggle: toggle,
    speak: speak,
    cancel: cancel,
    setRate: setRate,
    onStateChange: onStateChange
  };

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }
})();
