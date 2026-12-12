import { t, tf } from '../i18n/i18n.js';
import {
  DEFAULT_RENDER_OPTIONS, RENDER_OPTION_LIMITS, DEFAULT_TRAIL_STYLE, TRAIL_STYLE_LIMITS, validTrailStyle,
  DEFAULT_TRAIL_GEOMETRY, TRAIL_GEOMETRY_LIMITS, validTrailGeometry, SCENE_MATERIAL_LIMITS, MODEL_ID_PATTERN,
} from '../state/particle-render-options.js';
import { pushUndo } from '../state/undo.js';
import { buildModal, hexToRgba, rgbaToHex, rgbaGradientCss } from './ui.js';
import { openColorPicker, closeColorPicker, colorPickerOpen } from './color-picker.js';
import { createTrailProfileEditor, trailProfileOptions } from './trail-profile-editor.js';

const sameValue = (a, b) => a === b || (Array.isArray(a) && Array.isArray(b) && a.length === b.length && a.every((v, i) => v === b[i]));
const styleValue = (target, key) => target.renderOptions?.trailStyle?.[key] ?? DEFAULT_TRAIL_STYLE[key];
const geometryValue = (target, key) => target.renderOptions?.trailStyle?.geometry?.[key] ?? DEFAULT_TRAIL_GEOMETRY[key];
const sameProfile = (a, b) => a === b || (a && b && a.closed === b.closed && a.points.length === b.points.length &&
  a.points.every((point, i) => sameValue(point, b.points[i])));

function trailColorField(input, key, touched) {
  const wrap = document.createElement('div');
  wrap.className = 'trail-color-field';
  const picker = document.createElement('button');
  const inherit = document.createElement('button');
  picker.type = inherit.type = 'button';
  picker.className = 'color-swatch';
  picker.setAttribute('aria-label', t('blk.colorPicker') + ' · ' + t('trail.' + key));
  inherit.className = 'pp-mini';
  inherit.textContent = t('trail.inherit');
  function update() {
    const rgba = hexToRgba(input.value);
    picker.style.background = rgbaGradientCss(rgba || [0, 0, 0, 0]);
  }
  function set(text) {
    input.value = text;
    input.dispatchEvent(new Event('input', { bubbles: true }));
  }
  input.type = 'text';
  input.spellcheck = false;
  input.maxLength = 9;
  input.addEventListener('input', () => { touched.add(key); update(); });
  inherit.onclick = () => set('');
  picker.onclick = () => {
    const rect = picker.getBoundingClientRect();
    openColorPicker({ x: rect.left, y: rect.bottom, rgba: hexToRgba(input.value) || [1, 1, 1, 1],
      onInput: color => set(rgbaToHex(...color)) });
  };
  picker.onkeydown = event => {
    if (event.key === 'Escape' && colorPickerOpen()) {
      event.preventDefault();
      event.stopPropagation();
      closeColorPicker();
    }
  };
  update();
  wrap.append(input, picker, inherit);
  return wrap;
}

async function editTrailStyle(targets, changed) {
  if (!targets.length) return;
  const touched = new Set();
  const fields = Object.keys(DEFAULT_TRAIL_STYLE).filter(key => key !== 'geometry').map(key => {
    const first = styleValue(targets[0], key);
    const mixed = !targets.every(target => sameValue(styleValue(target, key), first));
    const base = { id: key, label: t('trail.' + key), placeholder: mixed ? '—' : '' };
    if (Object.hasOwn(TRAIL_STYLE_LIMITS, key)) {
      return { ...base, ...TRAIL_STYLE_LIMITS[key], value: mixed ? '' : String(first), type: 'number' };
    }
    return { ...base, type: 'text', value: first && !mixed ? rgbaToHex(...first) : '',
      placeholder: mixed ? '—' : t('trail.inherit'), decorate: input => trailColorField(input, key, touched) };
  });
  const patch = await buildModal({ title: t('trail.style'), message: t('trail.styleHint'), fields,
    buttons: [{ label: t('common.cancel') }, { label: t('common.ok'), primary: true, inputValue: true }],
    submitFields(values) {
      const out = {};
      for (const { id, type, value, label } of fields) {
        const text = values[id].trim();
        if (text === value && !touched.has(id)) continue;
        if (type === 'number') {
          if (!text) throw new Error(tf('points.invalidNumber', label));
          out[id] = Number(text);
        } else {
          out[id] = text ? hexToRgba(text) : null;
          if (text && !out[id]) throw new Error(tf('trail.invalidColor', label));
        }
        if (!validTrailStyle(out)) throw new Error(tf('points.invalidNumber', label));
      }
      return out;
    },
  });
  closeColorPicker();
  if (!patch || !targets.some(target => Object.entries(patch).some(([key, v]) => !sameValue(styleValue(target, key), v)))) return;
  pushUndo();
  for (const target of targets) {
    const options = target.renderOptions;
    target.renderOptions = { ...options, trailStyle: { ...options?.trailStyle, ...structuredClone(patch) } };
  }
  changed();
}

async function editTrailGeometry(targets, changed) {
  if (!targets.length) return;
  const first = targets[0];
  const shared = (key, equal = sameValue) => targets.every(target => equal(geometryValue(first, key), geometryValue(target, key)));
  const profileMixed = !shared('profile', sameProfile);
  const profile = profileMixed ? null : geometryValue(first, 'profile');
  const editor = createTrailProfileEditor(profile, first.renderOptions?.trailSides);
  const { maxTwist } = TRAIL_GEOMETRY_LIMITS;
  const numberInputs = new Map();
  const numbers = [
    { id: 'twistDegrees', label: t('trail.twistDegrees'), min: -maxTwist, max: maxTwist },
    { id: 'maxLength', label: t('trail.maxLength'), min: 0 },
  ].map(field => {
    const mixed = !shared(field.id);
    const unlimited = field.id === 'maxLength' && !mixed;
    const current = geometryValue(first, field.id);
    return { ...field, type: 'number', step: 'any', value: mixed || (unlimited && current === 0) ? '' : String(current),
      placeholder: mixed ? '—' : unlimited ? t('trail.unlimited') : '', unlimited,
      decorate(input) { numberInputs.set(field.id, input); return input; } };
  });
  const initialHideHead = shared('hideHead') ? String(geometryValue(first, 'hideHead')) : '';
  const fields = [
    ...numbers,
    { id: 'hideHead', label: t('trail.hideHead'), value: initialHideHead,
      options: [{ value: '', label: '—' }, { value: 'false', label: t('eff.panel.alignVelocity.off') },
        { value: 'true', label: t('eff.panel.alignVelocity.on') }], decorate(select) { select.options[0].disabled = true; return select; } },
    { id: 'profile', label: t('trail.profile'), value: profileMixed ? '' : profile ? 'custom' : 'default',
      options: trailProfileOptions(), decorate: editor.decorate },
  ];
  const patch = await buildModal({ title: t('trail.geometry'), fields,
    buttons: [{ label: t('common.cancel') }, { label: t('common.ok'), primary: true, inputValue: true }],
    submitFields(values) {
      const out = {};
      for (const { id, label, value, unlimited } of numbers) {
        if (!numberInputs.get(id).validity.valid) throw new Error(tf('points.invalidNumber', label));
        const raw = values[id];
        if (raw === value) continue;
        const number = Number(raw);
        if ((!raw && !unlimited) || !validTrailGeometry({ [id]: number })) throw new Error(tf('points.invalidNumber', label));
        out[id] = number;
      }
      if (values.hideHead && values.hideHead !== initialHideHead) out.hideHead = values.hideHead === 'true';
      const custom = editor.read();
      if (custom !== undefined && (profileMixed || !sameProfile(profile, custom))) out.profile = custom;
      return out;
    },
  });
  if (!patch || !targets.some(target => Object.entries(patch).some(([key, value]) =>
    !(key === 'profile' ? sameProfile : sameValue)(geometryValue(target, key), value)))) return;
  pushUndo();
  for (const target of targets) {
    const options = target.renderOptions;
    target.renderOptions = { ...options, trailStyle: { ...options?.trailStyle,
      geometry: { ...options?.trailStyle?.geometry, ...structuredClone(patch) } } };
  }
  changed();
}

// 同一套控件用于效果层和独立粒子；多选时按字段比较，只改用户操作的那一项。
export function addRenderOptionControls(addRow, getTargets, changed, numberClass) {
  const controls = [];
  function bind(key, labelKey, input, read) {
    input.dataset.renderOption = key;
    addRow(t(labelKey), input);
    const sceneProperty = Object.hasOwn(SCENE_MATERIAL_LIMITS, key);
    const valueOf = target => sceneProperty ? target?.renderOptions?.sceneMaterial?.[key] ?? 0
      : target?.renderOptions?.[key] ?? DEFAULT_RENDER_OPTIONS[key];
    controls.push([input, valueOf]);
    input.addEventListener('change', () => {
      const targets = getTargets();
      if (!input.reportValidity()) { refresh(targets); return; }
      const value = read();
      if (targets.every(target => valueOf(target) === value)) return;
      pushUndo();
      for (const target of targets) {
        const options = target.renderOptions;
        target.renderOptions = sceneProperty
          ? { ...options, sceneMaterial: { ...options?.sceneMaterial, [key]: value } }
          : { ...options, [key]: value };
      }
      refresh(targets);
      changed();
    });
  }
  function select(key, labelKey, choices, read) {
    const input = document.createElement('select');
    // 值各不相同时显示横线，不能把它写回工程。
    for (const [value, label] of [['', '—'], ...choices]) {
      const option = document.createElement('option');
      option.value = String(value);
      option.textContent = label;
      option.disabled = value === '';
      input.appendChild(option);
    }
    bind(key, labelKey, input, () => read(input.value));
  }
  select('alignVelocity', 'eff.panel.alignVelocity', [
    [false, t('eff.panel.alignVelocity.off')], [true, t('eff.panel.alignVelocity.on')],
  ], value => value === 'true');
  for (const [key, { min, max, step }] of Object.entries({ ...RENDER_OPTION_LIMITS, ...SCENE_MATERIAL_LIMITS })) {
    const input = document.createElement('input');
    input.type = 'number';
    input.required = true;
    input.className = numberClass;
    input.min = String(min);
    input.max = String(max);
    input.step = String(step);
    input.placeholder = '—';
    bind(key, 'eff.renderOption.' + key, input, () => input.valueAsNumber);
  }
  const model = document.createElement('input');
  model.type = 'text';
  model.className = numberClass;
  model.pattern = MODEL_ID_PATTERN;
  model.maxLength = 256;
  model.spellcheck = false;
  model.placeholder = 'namespace:path.obj';
  bind('model', 'eff.renderOption.model', model, () => model.value);
  const sides = Array.from({ length: 10 }, (_, i) => [i + 3, String(i + 3)]);
  select('trailSides', 'eff.panel.trailSides', [[0, t('eff.panel.trailSides.flat')], ...sides], Number);
  const styleButton = document.createElement('button');
  styleButton.type = 'button';
  styleButton.className = 'pp-mini';
  styleButton.dataset.renderOption = 'trailStyle';
  styleButton.textContent = t('trail.edit');
  styleButton.onclick = () => editTrailStyle(getTargets(), changed);
  addRow(t('trail.style'), styleButton);
  const geometryButton = document.createElement('button');
  geometryButton.type = 'button';
  geometryButton.className = 'pp-mini';
  geometryButton.dataset.renderOption = 'trailGeometry';
  geometryButton.textContent = t('trail.editGeometry');
  geometryButton.onclick = () => editTrailGeometry(getTargets(), changed);
  addRow(t('trail.geometry'), geometryButton);

  function refresh(targets = getTargets(), keepFocused = false) {
    geometryButton.disabled = styleButton.disabled = !targets.length;
    for (const [input, valueOf] of controls) {
      if (keepFocused && document.activeElement === input) continue;
      const first = valueOf(targets[0]);
      const same = targets.every(target => valueOf(target) === first);
      const value = same ? String(first) : '';
      if (input.value !== value) input.value = value;
      input.disabled = !targets.length;
    }
  }
  refresh();
  return refresh;
}
