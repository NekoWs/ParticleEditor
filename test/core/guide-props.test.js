/* 教程「属性速查表」的覆盖度：属性定义表必须涵盖全部可动画属性，避免以后加属性漏更新 */
import { describe, it, expect } from 'vitest';
import { GUIDE_KINDS, GUIDE_PROP_DEFS, GUIDE_EXTRA_DEFS } from '../../src/ui/guide-prop-defs.js';
import { TRACK_COMPS, PROP_LABELS } from '../../src/state/constants.js';
import { LANGS } from '../../src/i18n/langs.js';

describe('引导属性定义表', () => {
  it('覆盖 TRACK_COMPS 的全部属性', () => {
    for (const prop of Object.keys(TRACK_COMPS)) {
      expect(GUIDE_PROP_DEFS[prop], `速查表缺少属性 ${prop}`).toBeTruthy();
    }
  });

  it('覆盖 PROP_LABELS 的全部属性', () => {
    for (const prop of Object.keys(PROP_LABELS)) {
      expect(GUIDE_PROP_DEFS[prop], `速查表缺少属性 ${prop}`).toBeTruthy();
    }
  });

  it('每个可动画属性都至少出现在一种对象类型下', () => {
    const listed = new Set();
    for (const k of GUIDE_KINDS) for (const p of k.props) listed.add(p);
    for (const prop of Object.keys(TRACK_COMPS)) {
      expect(listed.has(prop), `没有对象类型列出属性 ${prop}`).toBe(true);
    }
  });

  it('引用的 i18n 键都存在（中英齐全）', () => {
    const need = [];
    for (const k of GUIDE_KINDS) {
      need.push(k.label);
      for (const p of k.props) { const d = GUIDE_PROP_DEFS[p]; if (d) { need.push(d.label, d.desc); } }
      for (const p of k.extra) { const d = GUIDE_EXTRA_DEFS[p]; if (d) { need.push(d.label, d.desc); } }
    }
    for (const d of Object.values(GUIDE_PROP_DEFS)) need.push(d.desc);
    for (const d of Object.values(GUIDE_EXTRA_DEFS)) { need.push(d.label, d.desc); }
    for (const key of need) {
      expect(LANGS.zh[key], `zh 缺少 ${key}`).toBeTruthy();
      expect(LANGS.en[key], `en 缺少 ${key}`).toBeTruthy();
    }
  });

  it('速查表里提到的每一种对象类型都用到', () => {
    for (const k of GUIDE_KINDS) {
      expect(k.props.length + k.extra.length, `${k.kind} 没有任何字段`).toBeGreaterThan(0);
    }
  });
});
