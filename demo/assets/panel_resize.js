(function () {
  const divider = document.getElementById('panelDivider');
  const panel = divider.parentElement;
  const chat = document.getElementById('engineAssistant');
  let drag = null;

  function getBounds() {
    const height = panel.getBoundingClientRect().height;
    const style = getComputedStyle(panel);
    const min = parseFloat(style.getPropertyValue('--chat-min'));
    const max = height - divider.getBoundingClientRect().height
      - parseFloat(style.getPropertyValue('--controls-min'));
    return { height, min, max };
  }

  function syncSeparator() {
    const { height, min, max } = getBounds();
    divider.setAttribute('aria-valuemin', Math.round(100 * min / height));
    divider.setAttribute('aria-valuemax', Math.round(100 * max / height));
    divider.setAttribute('aria-valuenow', Math.round(100 * chat.getBoundingClientRect().height / height));
  }

  function resizeChat(pixels) {
    const { height, min, max } = getBounds();
    const size = Math.min(Math.max(pixels, min), max);
    panel.style.setProperty('--chat-size', `${100 * size / height}%`);
    syncSeparator();
  }

  divider.addEventListener('pointerdown', (event) => {
    if (!event.isPrimary || event.button !== 0) return;
    const offset = event.clientY - divider.getBoundingClientRect().top;
    divider.setPointerCapture(event.pointerId);
    drag = { pointerId: event.pointerId, offset };
  });

  divider.addEventListener('pointermove', (event) => {
    if (drag?.pointerId !== event.pointerId) return;
    resizeChat(event.clientY - panel.getBoundingClientRect().top - drag.offset);
  });

  divider.addEventListener('lostpointercapture', (event) => {
    if (drag?.pointerId === event.pointerId) drag = null;
  });

  divider.addEventListener('keydown', (event) => {
    const { min, max } = getBounds();
    const size = chat.getBoundingClientRect().height;
    const target = { ArrowUp: size - 24, ArrowDown: size + 24, Home: min, End: max }[event.key];
    if (target === undefined) return;
    event.preventDefault();
    resizeChat(target);
  });

  syncSeparator();
  new ResizeObserver(syncSeparator).observe(panel);
})();
