/* 航发智擎 · 状态播报窗（B5）
 * 职责：只提供一个"家"——C/D 把"此刻发动机怎么样"的一句话塞进来，这里负责显示。
 *      本文件不写任何讲解内容，也不直接调 LLM。
 *
 * 对外契约（11_小任务派发 §5 C-3，改完不许再变）：
 *   window.AERO_NARRATOR = {
 *     open(), close(), isOpen(),
 *     render(html, meta),   // meta: { src: 'offline'|'llm', model, calls: [] }
 *     busy(on),             // 请求中状态
 *     onAsk(cb),            // 可选：注册「让 AI 讲一下」的回调
 *     last()                // 上一次 render 的内容与 meta
 *   }
 * 点「让 AI 讲一下」时 dispatch 'aero:narrate:request'（优先用事件，不抢回调）。
 */
(function () {
  'use strict';

  var lastHtml = '';
  var lastMeta = { src: 'offline', calls: [] };
  var askHandlers = [];
  var busyState = false;

  function $(id) { return document.getElementById(id); }

  function isOpen() {
    var el = $('narrator');
    return !!el && !el.hidden;
  }

  function open() {
    var el = $('narrator');
    if (!el) return false;
    el.hidden = false;
    el.classList.add('on');
    return true;
  }

  function close() {
    var el = $('narrator');
    if (!el) return false;
    el.hidden = true;
    el.classList.remove('on');
    return true;
  }

  function setSrc(meta) {
    var src = $('narratorSrc');
    if (!src) return;
    var m = meta || {};
    if (m.src === 'llm') {
      src.textContent = '在线讲解' + (m.model ? ' · ' + m.model : '') +
        (m.calls && m.calls.length ? ' · 调用了 ' + m.calls.join('、') : '');
      src.classList.add('llm');
    } else {
      src.textContent = '本地讲解 · 数字来自仿真';
      src.classList.remove('llm');
    }
  }

  function busy(on) {
    busyState = !!on;
    var btn = $('narratorAsk');
    var body = $('narratorBody');
    if (btn) {
      btn.disabled = busyState;
      btn.textContent = busyState ? '正在组织语言…' : '让 AI 讲一下';
    }
    var el = $('narrator');
    if (el) el.classList.toggle('busy', busyState);
    if (busyState && body && !body.textContent.trim()) {
      body.innerHTML = '<span class="muted">（正在组织语言…）</span>';
    }
    return busyState;
  }

  // C/D 唯一的入口：塞 HTML 进来
  function render(html, meta) {
    var body = $('narratorBody');
    if (!body) return { ok: false, error: 'narrator dom missing' };
    var next = html == null ? '' : String(html);
    var changed = next !== lastHtml;
    lastHtml = next;
    lastMeta = meta || { src: 'offline', calls: [] };
    body.innerHTML = lastHtml || '<span class="muted">（等待状态…）</span>';
    setSrc(lastMeta);
    busy(false);
    open();                       // 首次调用自动打开
    // 配音：只在内容真的变了时念，后台同步不会一直重复同一句
    if (changed && window.AERO_VOICE && window.AERO_VOICE.isEnabled()) {
      window.AERO_VOICE.speak(lastHtml);
    }
    return { ok: true };
  }

  function onAsk(cb) {
    if (typeof cb !== 'function') return askHandlers.length;
    askHandlers.push(cb);
    return askHandlers.length;
  }

  function last() {
    return { html: lastHtml, meta: lastMeta, open: isOpen(), busy: busyState };
  }

  function fireAsk() {
    if (busyState) return;
    try {
      window.dispatchEvent(new CustomEvent('aero:narrate:request'));
    } catch (e) { /* 老浏览器不支持 CustomEvent 构造，忽略 */ }
    askHandlers.forEach(function (fn) {
      try { fn(); } catch (e) { /* 单个回调失败不影响其他 */ }
    });
  }

  window.AERO_NARRATOR = {
    open: open,
    close: close,
    isOpen: isOpen,
    render: render,
    busy: busy,
    onAsk: onAsk,
    last: last
  };

  function bind() {
    var ask = $('narratorAsk');
    var closeBtn = $('narratorClose');
    if (ask) ask.addEventListener('click', fireAsk);
    if (closeBtn) closeBtn.addEventListener('click', close);
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', bind);
  } else {
    bind();
  }
})();