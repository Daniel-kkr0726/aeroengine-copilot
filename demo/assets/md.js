/* 航发智擎 · 极简 Markdown 渲染（B3）
 * 为什么手写：模型会输出 **加粗**、- 列表、`工具名()`，现在这些符号原样露出来很突兀。
 * 约束（11_小任务派发 B3）：不许引 marked.js 之类的库；不支持链接/图片/表格（用不上，还容易被注入）。
 *
 * 用法：window.AERO_MD.toHtml(text, { numbers: true })
 *   numbers: 是否把「57.3 kN」这类数字+单位包成 <span class="num">（llm.js 的原有美化）
 *
 * 处理顺序（顺序错了会出错，别乱改）：
 *   1. esc() 转义 HTML —— 先把 < > & " 变安全
 *   2. 抽出 `行内代码`，用占位符保护起来，免得里面的 * 被当成斜体
 *   3. 数字美化（此时还没插入任何 HTML 标签，不会误伤属性里的数字）
 *   4. 行内：**粗** → <strong>，*斜* → <em>（要求星号后紧跟非空格）
 *   5. 还原行内代码为 <code>
 *   6. 块级：- / * 列表、1. 列表、空行分段
 */
(function () {
  'use strict';

  function esc(s) {
    return String(s == null ? '' : s)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  var NUM_RE = /(\d+(?:\.\d+)?)\s*(kN|°C|℃|%|kg\/\(kN·h\))/g;

  function inline(text, numbers) {
    var codes = [];

    // 1) 保护行内代码
    text = text.replace(/`([^`\n]+)`/g, function (_, code) {
      codes.push(code);
      return '\u0001' + (codes.length - 1) + '\u0001';
    });

    // 2) 数字美化（在插入任何标签之前做，避免把标签里的数字也包了）
    if (numbers) {
      text = text.replace(NUM_RE, '<span class="num">$1 $2</span>');
    }

    // 3) 粗体，再斜体。斜体要求 * 后面紧跟非空格，落单的 * 不会被误判
    text = text.replace(/\*\*([^*\n]+?)\*\*/g, '<strong>$1</strong>');
    text = text.replace(/\*([^*\s][^*\n]*?)\*/g, '<em>$1</em>');

    // 4) 还原代码
    text = text.replace(/\u0001(\d+)\u0001/g, function (_, i) {
      return '<code>' + codes[Number(i)] + '</code>';
    });

    return text;
  }

  function toHtml(src, opts) {
    var options = opts || {};
    var lines = String(src == null ? '' : src).replace(/\r\n?/g, '\n').split('\n');
    var out = [];
    var list = null;   // 'ul' | 'ol' | null

    function closeList() {
      if (list) { out.push('</' + list + '>'); list = null; }
    }

    for (var i = 0; i < lines.length; i += 1) {
      var raw = lines[i];
      var line = raw.replace(/\s+$/, '');

      if (!line.trim()) { closeList(); continue; }

      // 单独一个 * 或 -：模型常拿它当项目符号，别渲染成斜体，转成间隔点
      if (/^\s*[*-]\s*$/.test(line)) {
        closeList();
        out.push('<p class="md-dot">·</p>');
        continue;
      }

      var ul = line.match(/^\s*[-*•]\s+(.*)$/);
      if (ul) {
        if (list !== 'ul') { closeList(); out.push('<ul>'); list = 'ul'; }
        out.push('<li>' + inline(esc(ul[1]), options.numbers) + '</li>');
        continue;
      }

      var ol = line.match(/^\s*(\d+)[.)、]\s+(.*)$/);
      if (ol) {
        if (list !== 'ol') { closeList(); out.push('<ol>'); list = 'ol'; }
        out.push('<li>' + inline(esc(ol[2]), options.numbers) + '</li>');
        continue;
      }

      closeList();

      var head = line.match(/^\s*#{1,6}\s+(.*)$/);
      if (head) {
        out.push('<p class="md-h">' + inline(esc(head[1]), options.numbers) + '</p>');
        continue;
      }

      out.push('<p>' + inline(esc(line), options.numbers) + '</p>');
    }

    closeList();
    return out.join('');
  }

  window.AERO_MD = { toHtml: toHtml, esc: esc };
})();