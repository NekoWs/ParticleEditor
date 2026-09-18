// 自定义下拉框：隐藏原生 select，选完写回 .value 并派发 change，读值/监听路径不变。
// 下拉列表单例挂在 body 下：避免被侧栏 transform/overflow 裁掉，fixed 定位也相对视口。

let sharedList = null;
let activeWrap = null;
let outsideBound = false;

function ensureList() {
  if (!sharedList) {
    sharedList = document.createElement('div');
    sharedList.className = 'csel-list';
    document.body.appendChild(sharedList);
  }
  return sharedList;
}

function closeActive() {
  if (activeWrap) {
    activeWrap.classList.remove('csel-open');
    activeWrap = null;
  }
  if (sharedList) sharedList.style.display = 'none';
}

function ensureOutsideClose() {
  if (outsideBound) return;
  outsideBound = true;
  document.addEventListener('pointerdown', (e) => {
    const t = e.target;
    if (!t || !t.closest) return;
    if (t.closest('.csel') || t.closest('.csel-list')) return;
    closeActive();
  }, true);
}

function position(btn, list) {
  const r = btn.getBoundingClientRect();
  list.style.visibility = 'hidden';
  list.style.display = 'block'; // 临时显示以测量尺寸
  const lw = list.offsetWidth;
  const lh = list.offsetHeight;
  let x = Math.max(8, Math.min(r.left, window.innerWidth - lw - 8));
  let y = r.bottom + 4;
  if (y + lh > window.innerHeight - 8) y = Math.max(8, r.top - lh - 4);
  list.style.left = x + 'px';
  list.style.top = y + 'px';
  list.style.visibility = '';
}

export function customSelect(selectEl) {
  if (!selectEl || selectEl.dataset.cselApplied) return selectEl;
  selectEl.dataset.cselApplied = '1';
  selectEl.style.display = 'none';
  ensureOutsideClose();
  const list = ensureList();

  const wrap = document.createElement('span');
  wrap.className = 'csel';
  const btn = document.createElement('button');
  btn.type = 'button';
  btn.className = 'csel-btn';
  wrap.appendChild(btn);

  const label = () => {
    const o = selectEl.options[selectEl.selectedIndex];
    btn.textContent = o ? (o.textContent || o.value) : (selectEl.value || '');
  };
  label();
  selectEl._cselRefresh = label;
  selectEl.parentNode.insertBefore(wrap, selectEl.nextSibling);

  const open = () => {
    label();
    list.innerHTML = '';
    for (const o of selectEl.options) {
      const item = document.createElement('button');
      item.type = 'button';
      item.className = 'csel-item' + (o.selected ? ' csel-sel' : '');
      item.textContent = o.textContent || o.value;
      item.addEventListener('click', () => {
        selectEl.value = o.value;
        selectEl.dispatchEvent(new Event('change', { bubbles: true }));
        label();
        closeActive();
      });
      list.appendChild(item);
    }
    closeActive();
    activeWrap = wrap;
    wrap.classList.add('csel-open');
    position(btn, list);
    list.style.display = 'block';
  };

  btn.addEventListener('click', (e) => {
    e.stopPropagation();
    if (activeWrap === wrap && list.style.display === 'block') closeActive();
    else open();
  });

  return { el: wrap, refresh: label };
}

// 选项变化后刷新按钮文本（如语言切换重建 option 列表）
export function refreshCustomSelect(selectEl) {
  if (selectEl && typeof selectEl._cselRefresh === 'function') selectEl._cselRefresh();
}