import { t, tf } from '../i18n/i18n.js';
import { insertPointEffect } from './effect-panel.js';
import { state, getParticle } from '../state/constants.js';
import { pushUndo } from '../state/undo.js';
import { checkPoints, MAX_POINT_SETS, MAX_SET_POINTS } from '../project/point-sets.js';
import { pointFormationEffect, samplePointFormula, orderPoints, MORPH_ALLOCATIONS, MORPH_EASINGS } from '../effects/point-formation.js';
import { checkMorphOptions } from '../script/morph.js';
import { particlePosition, velOffsetAt } from '../objects/animation-eval.js';
import { textMemberIds } from '../objects/text-objects.js';
import { previewEffect } from '../effects/effect-preview.js';
import { buildModal, modalAlert } from './ui.js';
import { showContextMenu } from './object-tree.js';
import { openObj, samplingMenu } from './point-sampling.js';

const field = (id, label, value, type = 'text') => ({ id, label: t(label), value, type });
const optionsOf = values => values.map(value => ({ value, label: value }));
const menuItem = (key, action) => ({ label: t(key), action });
const setsAsOptions = () => state.pointSets.map(({ name }) => ({ value: name, label: name }));

function form(title, fields, submitFields, message) {
  return buildModal({ title: t(title), message, fields, submitFields,
    buttons: [{ label: t('common.cancel') }, { label: t('common.ok'), primary: true, inputValue: true }] });
}

function nextName(base) {
  let name = base;
  for (let n = 2; state.pointSets.some(s => s.name === name); n++) name = base + ' ' + n;
  return name;
}

// 先算出并验证所有点，再留撤销快照，取消或公式报错时保留原工程。
async function editSet(title, base, fields, compute, refresh, original = null, message) {
  const result = await form(title, [field('name', 'points.name', original ? original.name : nextName(base)), ...fields], values => {
    const name = values.name.trim();
    if (!name || state.pointSets.some(s => s !== original && s.name === name)) throw new Error(t('points.nameInvalid'));
    if (!original && state.pointSets.length >= MAX_POINT_SETS) throw new Error(tf('points.setLimit', MAX_POINT_SETS));
    return { name, points: checkPoints(compute(values), true) };
  }, message);
  if (!result) return;
  pushUndo();
  if (original) state.pointSets.splice(state.pointSets.indexOf(original), 1, result);
  else state.pointSets.push(result);
  refresh(result);
}

export function sampleMeshForLayer(onCreated) {
  openObj(editSet, onCreated);
}

function particleSnapshot(ids) {
  return ids.map(id => {
    const p = getParticle(id);
    if (!p) throw new Error(tf('points.missingParticle', id));
    const offset = velOffsetAt(p, state.time);
    return particlePosition(p, state.time).map((x, d) => x + offset[d]);
  });
}

// 场景快照以质心为原点；公式与手填坐标保留自己的原点。
function localSnapshot(points) {
  checkPoints(points);
  const center = [0, 1, 2].map(d => points.reduce((s, p) => s + p[d], 0) / points.length);
  return points.map(p => p.map((x, d) => x - center[d]));
}

function sources() {
  const list = [];
  if (state.selected.size) list.push({ label: t('points.selected'), sample: () => particleSnapshot([...state.selected]) });
  for (const [name, ids] of Object.entries(state.groups)) {
    list.push({ label: tf('points.group', name), sample: () => particleSnapshot(ids) });
  }
  for (const tx of state.texts) {
    list.push({ label: tf('points.text', tx.name), sample: () => particleSnapshot(textMemberIds(tx)) });
  }
  for (const fx of state.effects) {
    list.push({ label: tf('points.effect', fx.name), sample() {
      const frame = previewEffect(fx, { timeMs: state.time, layerCap: MAX_SET_POINTS + 1 });
      if (frame.errors.length) throw new Error(frame.errors.join('\n'));
      if (frame.count > MAX_SET_POINTS || !frame.count) throw new Error(tf('points.countRange', MAX_SET_POINTS));
      return Array.from({ length: frame.count }, (_, i) => Array.from(frame.positions.subarray(i * 3, i * 3 + 3)));
    } });
  }
  return list;
}

function coordinates(refresh, original) {
  return editSet('points.coordinates', t('points.set'), [{
    ...field('coords', 'points.xyz', JSON.stringify(original?.points ?? [[0, 0, 0]])), type: 'textarea',
  }], v => JSON.parse(v.coords), refresh, original, t('points.xyzHint'));
}

function createMenu(refresh) {
  const base = t('points.set');
  const scene = sources();
  return [
    menuItem('points.formula', () => editSet('points.formula', base, [
      { ...field('count', 'points.count', 48, 'number'), min: 1, max: MAX_SET_POINTS, step: 1 },
      field('expr', 'points.expression', 'vec3(cos(TAU*i/n), 0, sin(TAU*i/n))'),
    ], v => samplePointFormula(Number(v.count), v.expr), refresh, null, t('points.formulaHint'))),
    menuItem('points.coordinates', () => coordinates(refresh)),
    ...samplingMenu(editSet, refresh),
    { ...menuItem('points.snapshot', () => editSet('points.snapshot', base, [{
      ...field('source', 'points.source', '0'), options: scene.map((s, i) => ({ value: String(i), label: s.label })),
    }], v => localSnapshot(scene[Number(v.source)].sample()), refresh, null, t('points.snapshotHint'))), disabled: !scene.length },
  ];
}

export async function chooseMorph(current, sourceName) {
  const opt = current?.options || {};
  const targets = state.pointSets.flatMap((s, i) => s.points.length ? [{ value: String(i), label: s.name }] : []);
  if (current?.target) targets.unshift({ value: 'saved', label: tf('points.saved', current.target.name) });
  const initial = current ? targets[0] : targets.find(s => s.label !== sourceName) || targets[0];
  if (!initial) return null;
  const numeric = (id, fallback, min, advanced = false, step = 1) => ({
    ...field(id, 'points.' + id, opt[id] ?? fallback, 'number'), min, step, advanced,
  });
  const choices = (id, fallback, values, advanced = false) => {
    const value = opt[id] ?? fallback;
    const options = values.map(key => ({ value: key, label: t('points.choice.' + key) }));
    if (!values.includes(value)) options.unshift({ value, label: value });
    return { ...field(id, 'points.' + id, value), options, advanced };
  };
  const nums = [numeric('ticks', 40, 0), numeric('stagger', 0, 0), numeric('loop', 0, -1)];
  const limits = [numeric('strength', 0, 0, true, 'any'), numeric('peaks', 1, undefined, true, 'any'),
    numeric('max_speed', 0, 0, true, 'any'), numeric('max_accel', 0, 0, true, 'any'), numeric('eps', 0.05, 0, true, 'any')];
  return form('points.configureMorph', [
    { ...field('to', 'points.target', initial.value), options: targets },
    ...nums,
    { ...field('allocation', 'points.allocation', opt.allocation ?? 'index'), options: MORPH_ALLOCATIONS.map(value => ({ value, label: t('points.alloc.' + value) })) },
    choices('easing', 'in_out_quad', MORPH_EASINGS),
    choices('path', 'straight', ['straight', 'quadratic', 'cubic'], true),
    choices('wobble', 'none', ['none', 'bell', 'noise', 'vortex'], true),
    ...limits,
    { ...field('keep_velocity', 'points.keep_velocity', String(opt.keep_velocity ?? false)), advanced: true,
      options: [{ value: 'false', label: t('points.stop') }, { value: 'true', label: t('points.continue') }] },
  ], v => {
    const options = { ...opt, allocation: v.allocation, easing: v.easing, path: v.path, wobble: v.wobble, keep_velocity: v.keep_velocity === 'true' };
    for (const { id, min, step } of [...nums, ...limits]) {
      const value = Number(v[id]);
      if (!v[id].trim() || !Number.isFinite(value) || value < min || (step === 1 && !Number.isSafeInteger(value))) {
        throw new Error(tf('points.invalidNumber', t('points.' + id)));
      }
      options[id] = value;
    }
    checkMorphOptions(options);
    const target = v.to === 'saved' ? current.target : state.pointSets[Number(v.to)];
    return { target: { name: target.name, points: checkPoints(target.points).map(p => [...p]) }, options };
  }, t('points.morphHint'));
}

export function choosePlacementSet() {
  const choices = setsAsOptions().filter((_, i) => state.pointSets[i].points.length);
  if (!choices.length) return null;
  return form('eff.placement.pointset', [
    { ...field('name', 'points.source', choices[0].value), options: choices },
  ], v => structuredClone(state.pointSets.find(s => s.name === v.name)));
}

async function insertFormation(from, morph) {
  const formation = morph ? await chooseMorph(null, from.name) : null;
  if (morph && !formation) return;
  try {
    const definition = pointFormationEffect(from, formation?.target, formation?.options);
    insertPointEffect(definition);
  } catch (error) {
    await modalAlert(t('points.draw'), error.message);
  }
}

function setMenu(s, refresh) {
  const derivedName = nextName(s.name);
  const byFormula = (filter) => editSet(filter ? 'points.filter' : 'points.transform', derivedName, [
    field('expr', 'points.expression', filter ? 'x >= 0' : 'vec3(x, y, z).scale(2)'),
  ], v => samplePointFormula(s.points.length, v.expr, s.points, filter), refresh, null, t('points.transformHint'));
  const transform = (key, fields, expression) => menuItem(key, () => editSet(key, derivedName, fields, v => {
    const val = id => {
      const x = Number(v[id]);
      if (!v[id]?.trim() || !Number.isFinite(x)) throw new Error(tf('points.invalidNumber', id));
      return x;
    };
    return samplePointFormula(s.points.length, expression(v, val), s.points);
  }, refresh));
  const axis = { id: 'axis', label: t('points.axis'), value: 'y', options: optionsOf(['x', 'y', 'z']) };
  const amount = (id, label, value) => ({ ...field(id, label, value, 'number'), step: 'any' });
  return [
    { ...menuItem('points.draw', () => insertFormation(s, false)), disabled: !s.points.length },
    { ...menuItem('points.morph', () => insertFormation(s, true)), disabled: !s.points.length },
    null,
    menuItem('points.coordinates', () => coordinates(refresh, s)),
    menuItem('points.copy', () => editSet('points.copy', derivedName, [], () => s.points, refresh)),
    { label: t('points.transform'), disabled: !s.points.length, submenu: [
      transform('points.translate', ['x', 'y', 'z'].map(id => amount(id, 'eff.param.' + id, 0)),
        (_, num) => 'vec3(x+' + num('x') + ',y+' + num('y') + ',z+' + num('z') + ')'),
      transform('points.rotate', [axis, amount('degrees', 'points.degrees', 90)],
        (v, num) => 'vec3(x,y,z).rotate' + v.axis.toUpperCase() + '(' + num('degrees') + '*DEG2RAD)'),
      transform('points.resize', [amount('factor', 'points.factor', 2)],
        (_, num) => 'vec3(x,y,z).scale(' + num('factor') + ')'),
      transform('points.mirror', [axis], v => 'vec3(' + ['x', 'y', 'z'].map(k => k === v.axis ? '-' + k : k).join(',') + ')'),
      menuItem('points.expression', () => byFormula(false)),
    ] },
    { ...menuItem('points.filter', () => byFormula(true)), disabled: !s.points.length },
    menuItem('points.combine', () => editSet('points.combine', derivedName, [{
      ...field('other', 'points.append', s.name), options: setsAsOptions(),
    }], v => s.points.concat(state.pointSets.find(set => set.name === v.other).points), refresh)),
    menuItem('points.order', () => editSet('points.order', derivedName, [
      { ...field('order', 'points.orderBy', 'x'), options: [...optionsOf(['x', 'y', 'z']), { value: 'index', label: t('points.indexOrder') }, { value: 'shuffle', label: t('points.shuffle') }] },
      field('seed', 'points.seed', '0'),
    ], v => orderPoints(s.points, v.order, v.seed), refresh)),
    null,
    { ...menuItem('common.delete', () => {
      pushUndo();
      state.pointSets.splice(state.pointSets.indexOf(s), 1);
      refresh();
    }), danger: true },
  ];
}

export function renderPointSets(host, refresh) {
  const heading = document.createElement('h3');
  heading.textContent = t('points.library');
  host.appendChild(heading);
  const button = (parent, label, onClick) => {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'pp-mini';
    btn.textContent = label;
    btn.addEventListener('click', () => {
      const rect = btn.getBoundingClientRect();
      showContextMenu(rect.left, rect.bottom, onClick());
    });
    parent.appendChild(btn);
  };
  button(host, t('points.create'), () => createMenu(refresh));
  for (const s of state.pointSets) {
    const row = document.createElement('div');
    row.className = 'prow pp-lib-item pp-row-head';
    const label = document.createElement('span');
    label.textContent = tf('points.summary', s.name, s.points.length);
    row.appendChild(label);
    button(row, t('points.actions'), () => setMenu(s, refresh));
    host.appendChild(row);
  }
}
