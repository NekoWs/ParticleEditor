// UI 弹窗：替代浏览器原生 prompt / alert / confirm，风格跟着主题走。

import { t } from '../i18n/i18n.js';

export function rgbToHex(r, g, b) {
  const c = v => Math.round(Math.min(1, Math.max(0, v)) * 255).toString(16).padStart(2, '0');
  return '#' + c(r) + c(g) + c(b);
}

export function hexToRgb(hex) {
  const n = parseInt(hex.slice(1), 16);
  return [(n >> 16 & 255) / 255, (n >> 8 & 255) / 255, (n & 255) / 255];
}

/** 解析 #rgb/#rrggbb/#rrggbbaa 为 [r,g,b,a]（0..1）；非法返回 null。 */
export function hexToRgba(hex) {
  let h = String(hex || '').trim().replace(/^#/, '');
  if (/^[0-9a-fA-F]{3}$/.test(h)) h = h.split('').map(c => c + c).join('');
  if (/^[0-9a-fA-F]{6}$/.test(h)) {
    return [parseInt(h.slice(0, 2), 16) / 255, parseInt(h.slice(2, 4), 16) / 255, parseInt(h.slice(4, 6), 16) / 255, 1];
  }
  if (/^[0-9a-fA-F]{8}$/.test(h)) {
    return [parseInt(h.slice(0, 2), 16) / 255, parseInt(h.slice(2, 4), 16) / 255, parseInt(h.slice(4, 6), 16) / 255, parseInt(h.slice(6, 8), 16) / 255];
  }
  return null;
}

/** rgba（0..1）→ #rrggbbaa。 */
export function rgbaToHex(r, g, b, a) {
  const c = v => Math.round(Math.min(1, Math.max(0, v)) * 255).toString(16).padStart(2, '0');
  return '#' + c(r) + c(g) + c(b) + c(a == null ? 1 : a);
}

// 取色器按钮底色：纯色叠透明棋盘格（透明度<1 时露出棋盘）。
export function rgbaGradientCss(rgba) {
  const r = Math.round(rgba[0] * 255), g = Math.round(rgba[1] * 255), b = Math.round(rgba[2] * 255), a = rgba[3];
  const solid = 'rgba(' + r + ',' + g + ',' + b + ',' + a + ')';
  return 'linear-gradient(' + solid + ', ' + solid + '), repeating-conic-gradient(var(--checker-b) 0 25%, var(--checker-a) 0 50%) 0 0 / 10px 10px';
}

export let uiModalOverlay = null;
export let uiModalClosePromise = Promise.resolve();

// 播放消失动画后再移除 DOM；Promise 在移除后 resolve，buildModal 靠它避免新旧弹窗动画重叠。
export function closeUIModal() {
  if (!uiModalOverlay) return Promise.resolve();
  const ov = uiModalOverlay;
  uiModalOverlay = null;
  ov.classList.add('closing');
  uiModalClosePromise = new Promise((res) => {
    let done = false;
    const finish = () => {
      if (done) return;
      done = true;
      ov.remove();
      res();
    };
    // 等遮罩淡出动画结束：只靠定时器时主线程被渲染占满可能一帧都没画就移除（偶发没有关闭动画）。
    ov.addEventListener('animationend', (ev) => { if (ev.animationName === 'modalFadeOut') finish(); });
    setTimeout(finish, 300); // 保底：动画被禁用/没触发时也要移除
  });
  return uiModalClosePromise;
}

// 底层：构建弹窗，返回 Promise<resolve 值>。input 单输入框；fields 多输入框表单。
// status(fields) 显示状态文本；validate(fields) 返回 { ok, message }，ok=false 时红字并禁用 primary。
export async function buildModal(opts) {
  const { title, message, input, fields, buttons, content, status, validate } = opts;
  const cancelValue = opts.cancelValue == null ? null : opts.cancelValue;
  void closeUIModal();
  await uiModalClosePromise; // 等旧弹窗动画结束再显示新弹窗（避免重叠）
  // 同一 tick 里连开两个弹窗时，两者等的是同一个 promise，先插入的那个遮罩没人回收，这里补一次
  if (uiModalOverlay) await closeUIModal();
  return new Promise((resolve) => {
    const overlay = document.createElement('div');
    overlay.className = 'ui-modal-overlay';
    const box = document.createElement('div');
    box.className = 'ui-modal';
    if (title) {
      const t = document.createElement('div'); t.className = 'ui-modal-title'; t.textContent = title;
      box.appendChild(t);
    }
    if (message) {
      const m = document.createElement('div'); m.className = 'ui-modal-msg'; m.textContent = message;
      box.appendChild(m);
    }
    if (content) box.appendChild(content);
    let inp = null, inpErr = null;
    if (input) {
      inp = document.createElement('input');
      inp.className = 'ui-modal-input';
      inp.type = 'text';
      if (input.maxlength) inp.maxLength = input.maxlength;
      inp.value = input.value != null ? String(input.value) : '';
      if (input.placeholder) inp.placeholder = input.placeholder;
      box.appendChild(inp);
      if (typeof input.validate === 'function') {
        inpErr = document.createElement('div');
        inpErr.className = 'ui-modal-error';
        inpErr.hidden = true;
        box.appendChild(inpErr);
      }
    }
    const fieldInputs = {};
    let statusEl = null, errorEl = null;
    if (fields && fields.length) {
      const wrap = document.createElement('div');
      wrap.className = 'ui-modal-fields';
      let advanced;
      for (const f of fields) {
        const row = document.createElement(f.decorate ? 'div' : 'label');
        row.className = 'ui-modal-field-row';
        const lab = document.createElement(f.decorate ? 'label' : 'span');
        lab.textContent = f.label;
        const fin = document.createElement(f.options ? 'select' : (f.type === 'textarea' ? 'textarea' : 'input'));
        fin.className = 'ui-modal-input';
        if (f.options) {
          for (const opt of f.options) fin.add(new Option(opt.label, opt.value));
        } else if (fin.tagName === 'INPUT') {
          fin.type = f.type || 'number';
        }
        if (f.min != null) fin.min = f.min;
        if (f.max != null) fin.max = f.max;
        if (f.step != null) fin.step = f.step;
        if (f.placeholder) fin.placeholder = f.placeholder;
        fin.value = f.value != null ? String(f.value) : '';
        fin.setAttribute('aria-label', f.label);
        if (f.decorate) {
          fin.id = 'ui-modal-field-' + f.id;
          lab.htmlFor = fin.id;
        }
        row.append(lab, f.decorate ? f.decorate(fin) : fin);
        if (f.advanced && !advanced) {
          const details = document.createElement('details');
          const summary = document.createElement('summary');
          summary.textContent = t('eff.panel.advanced');
          advanced = document.createElement('div');
          advanced.className = 'ui-modal-fields';
          details.append(summary, advanced);
          wrap.appendChild(details);
        }
        (f.advanced ? advanced : wrap).appendChild(row);
        fieldInputs[f.id] = fin;
      }
      box.appendChild(wrap);
      statusEl = document.createElement('div');
      statusEl.className = 'ui-modal-status';
      statusEl.hidden = true;
      box.appendChild(statusEl);
      errorEl = document.createElement('div');
      errorEl.className = 'ui-modal-error';
      errorEl.hidden = true;
      box.appendChild(errorEl);
    }
    const btns = document.createElement('div');
    btns.className = 'ui-modal-btns';
    let settled = false;
    let primaryBtnEl = null;
    const readFields = () => {
      const o = {};
      for (const k in fieldInputs) o[k] = fieldInputs[k].value;
      return o;
    };
    const refreshStatus = () => {
      if (!fields || !fields.length) return;
      if (typeof status === 'function') {
        const txt = status(readFields()) || '';
        statusEl.textContent = txt;
        statusEl.hidden = !txt;
      }
      let bad = false;
      if (typeof validate === 'function') {
        const res = validate(readFields());
        bad = !!res && res.ok === false;
        errorEl.textContent = bad ? (res.message || '') : '';
        errorEl.hidden = !bad;
      }
      if (primaryBtnEl) primaryBtnEl.disabled = bad;
    };
    const validateInput = () => {
      if (!inp || typeof input.validate !== 'function') return true;
      const res = input.validate(inp.value);
      const bad = !!res && res.ok === false;
      inp.classList.toggle('input-invalid', bad);
      if (inpErr) {
        inpErr.textContent = bad ? (res.message || '') : '';
        inpErr.hidden = !bad;
      }
      if (primaryBtnEl) primaryBtnEl.disabled = bad;
      return !bad;
    };
    const close = (v) => { if (settled) return; settled = true; resolve(v); closeUIModal(); };
    const submitFields = () => {
      const values = readFields();
      if (validate?.(values)?.ok === false) return;
      try { close(opts.submitFields ? opts.submitFields(values) : values); }
      catch (e) {
        errorEl.textContent = e.message;
        errorEl.hidden = false;
      }
    };
    for (const b of buttons) {
      const btn = document.createElement('button');
      btn.className = 'ui-modal-btn' + (b.primary ? ' primary' : '') + (b.danger ? ' danger' : '');
      btn.textContent = b.label;
      if (b.primary) primaryBtnEl = btn;
      btn.onclick = () => {
        if (b.inputValue) {
          if (inp) {
            if (!validateInput()) return;
            close(inp.value);
          } else if (fields && fields.length) {
            submitFields();
          } else {
            close(b.value);
          }
          return;
        }
        close(b.value);
      };
      btns.appendChild(btn);
    }
    box.appendChild(btns);
    overlay.appendChild(box);
    document.body.appendChild(overlay);
    uiModalOverlay = overlay;
    overlay.addEventListener('pointerdown', (e) => { if (e.target === overlay) close(cancelValue); });
    const onKey = (e) => {
      if (e.key === 'Escape') { close(cancelValue); return; }
      if (e.key === 'Enter' && !e.isComposing && !['SELECT', 'TEXTAREA', 'BUTTON'].includes(e.target.tagName) && (inp || (fields && fields.length))) {
        const primary = buttons.find(b => b.primary);
        if (!primary || !primary.inputValue) return;
        if (inp) { if (!validateInput()) return; close(inp.value); return; }
        submitFields();
      }
    };
    overlay.addEventListener('keydown', onKey);
    if (fields && fields.length) {
      for (const k in fieldInputs) fieldInputs[k].addEventListener('input', refreshStatus);
    }
    if (inp && typeof input.validate === 'function') inp.addEventListener('input', validateInput);
    if (inp) setTimeout(() => { inp.focus(); inp.select(); }, 0);
    else if (fields && fields.length) setTimeout(() => {
      const first = fieldInputs[fields[0].id];
      first.focus();
      first.select?.();
    }, 0);
    refreshStatus();
    validateInput();
    invisibleFocus(overlay);
  });
}
// 无输入框弹窗也能响应 Esc
export function invisibleFocus(el) {
  el.tabIndex = -1;
  el.focus();
}

export function modalPrompt(title, def, placeholder, opts = {}) {
  return buildModal({
    title,
    input: {
      value: def,
      placeholder,
      maxlength: opts.maxlength,
      validate: opts.validate,
    },
    buttons: [{ label: t('common.cancel'), value: null }, { label: t('common.ok'), value: null, primary: true, inputValue: true }],
  });
}
export function modalAlert(title, message) {
  return buildModal({
    title, message,
    buttons: [{ label: t('common.ok'), value: undefined, primary: true }],
  });
}
export function modalConfirm(title, message) {
  return buildModal({
    title, message,
    buttons: [{ label: t('common.cancel'), value: false }, { label: t('common.ok'), value: true, primary: true }],
  });
}

export function showAboutModal() {
  const content = document.createElement('div');
  content.className = 'about-body';
  const desc = document.createElement('div');
  desc.className = 'about-desc';
  desc.textContent = t('about.desc');
  content.appendChild(desc);
  const mkRow = (label, href) => {
    const row = document.createElement('div');
    row.className = 'about-row';
    const lab = document.createElement('span');
    lab.className = 'about-label';
    lab.textContent = t(label);
    row.appendChild(lab);
    if (href) {
      const a = document.createElement('a');
      a.className = 'about-link';
      a.href = href;
      a.target = '_blank';
      a.rel = 'noopener';
      a.textContent = href;
      row.appendChild(a);
    } else {
      const v = document.createElement('span');
      v.className = 'about-value';
      v.textContent = 'NekoW';
      row.appendChild(v);
    }
    content.appendChild(row);
  };
  mkRow('about.developer', null);
  mkRow('GitHub', 'https://github.com/NekoWs/ParticleDrawing/');
  mkRow('BiliBili', 'https://space.bilibili.com/593877814');
  void buildModal({
    title: t('about.title'),
    content,
    buttons: [{ label: t('common.ok'), value: undefined, primary: true }],
  });
}
