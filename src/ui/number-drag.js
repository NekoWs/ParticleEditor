import { t } from '../i18n/i18n.js';

const DRAG_THRESHOLD = 4;
const PX_PER_STEP = 4;
const FINE_RATIO = 0.25;

export function installNumberWheelGuard(root = document) {
  root.addEventListener('wheel', (event) => {
    const input = event.target;
    // 先提交正在输入的数值，浏览器就会把滚轮交给当前滚动区。
    if (input.matches?.('input[type="number"]:focus:enabled:not([readonly])')) input.blur();
  }, { passive: true });
}

function numberAttr(value, fallback) {
  return value !== '' && Number.isFinite(Number(value)) ? Number(value) : fallback;
}

// 输入期间只更新数字框，在松手时沿用控件自己的提交和撤销逻辑。
export function bindNumberDrag(input, handle, { step } = {}) {
  if (!handle) return;
  const win = input.ownerDocument.defaultView;
  handle.classList.add('number-drag-handle');
  handle.dataset.i18nTitle = 'num.drag.hint';
  handle.title = t('num.drag.hint');
  let drag;

  function finish(commit) {
    const current = drag;
    drag = null;
    current.listeners.abort();
    handle.classList.remove('is-number-dragging');
    if (handle.hasPointerCapture(current.id)) handle.releasePointerCapture(current.id);
    if (!current.started || !input.isConnected) return;
    if (commit && !input.disabled && !input.readOnly && current.value !== current.base) {
      input.value = String(current.value);
      input.dispatchEvent(new win.Event('input', { bubbles: true }));
      input.dispatchEvent(new win.Event('change', { bubbles: true }));
    } else {
      input.value = current.original;
    }
    if (input === input.ownerDocument.activeElement) input.blur();
  }

  handle.addEventListener('pointerdown', (event) => {
    if (drag || !event.isPrimary || event.button !== 0 || event.pointerType === 'touch') return;
    if (input.disabled || input.readOnly || !Number.isFinite(input.valueAsNumber)) return;
    event.preventDefault();
    const listeners = new win.AbortController();
    const { signal } = listeners;
    drag = { id: event.pointerId, x: event.clientX, listeners, started: false, units: 0 };
    handle.setPointerCapture(event.pointerId);
    win.addEventListener('blur', () => finish(false), { signal });
    win.addEventListener('pointerup', (up) => {
      if (drag.id === up.pointerId) finish(true);
    }, { capture: true, signal });
    win.addEventListener('pointercancel', (cancel) => {
      if (drag.id === cancel.pointerId) finish(false);
    }, { capture: true, signal });
    input.addEventListener('blur', () => { if (drag.started) finish(false); }, { signal });
    win.addEventListener('keydown', (key) => {
      if (key.key === 'Escape') {
        key.preventDefault();
        key.stopImmediatePropagation();
        finish(false);
      } else if (drag.started && key.target === input) {
        key.preventDefault();
      }
    }, { capture: true, signal });
  });

  handle.addEventListener('pointermove', (event) => {
    if (drag?.id !== event.pointerId) return;
    const dx = event.clientX - drag.x;
    if (!drag.started) {
      if (Math.abs(dx) < DRAG_THRESHOLD) return;
      const { activeElement } = input.ownerDocument;
      // 先结束键盘编辑，再读取拖动起点，避免覆盖尚未提交的文字输入。
      activeElement?.blur();
      const base = input.valueAsNumber;
      if (!input.isConnected || !Number.isFinite(base)) {
        finish(false);
        return;
      }
      const nativeStep = numberAttr(input.step, input.step === 'any' ? 0.1 : 1);
      const amount = Number.isFinite(step) && step > 0 ? step : Math.max(0, nativeStep) || 1;
      drag.started = true;
      drag.original = input.value;
      drag.base = base;
      drag.value = base;
      drag.step = amount;
      drag.min = numberAttr(input.min, -Infinity);
      drag.max = numberAttr(input.max, Infinity);
      input.focus({ preventScroll: true });
      handle.classList.add('is-number-dragging');
    }
    drag.x = event.clientX;
    const delta = dx * (event.shiftKey ? FINE_RATIO : 1) / PX_PER_STEP;
    const minUnits = (drag.min - drag.base) / drag.step;
    const maxUnits = (drag.max - drag.base) / drag.step;
    drag.units = Math.max(Math.floor(minUnits), Math.min(Math.ceil(maxUnits), drag.units + delta));
    const wholeUnits = Math.sign(drag.units) * Math.floor(Math.abs(drag.units));
    const next = Number((drag.base + wholeUnits * drag.step).toPrecision(15));
    drag.value = wholeUnits ? Math.max(drag.min, Math.min(drag.max, next)) : drag.base;
    input.value = drag.value === drag.base ? drag.original : String(drag.value);
  });

  handle.addEventListener('lostpointercapture', (event) => {
    if (drag?.id === event.pointerId) finish(false);
  });
}
