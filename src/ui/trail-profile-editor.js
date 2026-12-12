import { t } from '../i18n/i18n.js';
import { TRAIL_GEOMETRY_LIMITS, validTrailGeometry } from '../state/particle-render-options.js';
import { palette } from './palette.js';
import '../../css/trail-profile.css';

const { maxPoints, maxCoordinate } = TRAIL_GEOMETRY_LIMITS;
const W = 560, H = 300, PLOT = H / 2 - 22;
const roundCoordinate = value => Math.round(value * 1000) / 1000;
const clampCoordinate = value => Math.max(-maxCoordinate, Math.min(maxCoordinate, roundCoordinate(value)));
const polar = (count, radiusAt, start = 0) => Array.from({ length: count }, (_, i) => {
  const theta = start + i * 2 * Math.PI / count;
  const radius = radiusAt(i);
  return [roundCoordinate(radius * Math.cos(theta)), roundCoordinate(radius * Math.sin(theta))];
});

const strip = { closed: false, points: [[-1, 0], [1, 0]] };
const presets = {
  strip,
  diamond: { closed: true, points: [[1, 0], [0, 1], [-1, 0], [0, -1]] },
  v: { closed: false, points: [[-1, 0.6], [0, -0.6], [1, 0.6]] },
  star: { closed: true, points: polar(10, i => i % 2 === 0 ? 1 : 0.45, Math.PI / 2) },
};

export const trailProfileOptions = () => [
  { value: '', label: '—' },
  { value: 'default', label: t('trail.profileDefault') },
  { value: 'custom', label: t('trail.profileCustom') },
  { value: 'strip', label: t('trail.profileStrip') },
  { value: 'diamond', label: t('trail.profileDiamond') },
  { value: 'v', label: t('trail.profileV') },
  { value: 'star', label: t('trail.profileStar') },
];

function button(key) {
  const control = document.createElement('button');
  control.type = 'button';
  control.className = 'pp-mini';
  control.textContent = t(key);
  return control;
}

function labeled(text, control) {
  const label = document.createElement('label');
  label.append(text, control);
  return label;
}

export function createTrailProfileEditor(initialProfile, sides) {
  let draft = initialProfile && structuredClone(initialProfile);
  let selected = 0;
  let drag = null;
  let choice;
  const panel = document.createElement('div');
  panel.className = 'trail-profile-editor';
  const canvas = document.createElement('canvas');
  canvas.width = W;
  canvas.height = H;
  canvas.setAttribute('aria-hidden', 'true');
  const ctx = canvas.getContext('2d');
  const hint = document.createElement('div');
  hint.className = 'ui-modal-status';
  hint.textContent = t('trail.profileHint');

  const closed = document.createElement('input');
  closed.type = 'checkbox';
  const closedLabel = labeled(t('trail.profileClosed'), closed);
  closedLabel.className = 'trail-profile-closed';
  const vertex = document.createElement('select');
  vertex.className = 'ui-modal-input';
  const axis = ['X', 'Y'].map(() => {
    const input = document.createElement('input');
    input.type = 'number';
    input.className = 'ui-modal-input';
    input.min = String(-maxCoordinate);
    input.max = String(maxCoordinate);
    input.step = 'any';
    input.required = true;
    return input;
  });
  const coordinates = document.createElement('div');
  coordinates.className = 'trail-profile-coordinates';
  coordinates.append(labeled(t('trail.profileVertex'), vertex), labeled('X', axis[0]), labeled('Y', axis[1]));
  const tools = document.createElement('div');
  tools.className = 'trail-profile-tools';
  const add = button('trail.profileAdd'), remove = button('trail.profileRemove');
  tools.append(closedLabel, add, remove);
  const workspace = document.createElement('div');
  workspace.className = 'trail-profile-workspace';
  workspace.append(canvas, coordinates, tools, hint);

  function extent() {
    const farthest = Math.max(1, ...draft.points.flatMap(point => point.map(Math.abs)));
    return Math.min(maxCoordinate, Math.ceil(farthest * 1.25 * 2) / 2);
  }

  function draw() {
    if (!ctx || !draft) return;
    const span = drag?.extent ?? extent();
    const scale = PLOT / span;
    const cx = W / 2, cy = H / 2;
    const project = ([x, y]) => [cx + x * scale, cy - y * scale];
    ctx.clearRect(0, 0, W, H);
    ctx.lineWidth = 1;
    const lines = span > 2 ? 1 : 0.5;
    for (let g = -Math.floor(span / lines) * lines; g <= span; g += lines) {
      ctx.strokeStyle = palette(g === 0 ? 'borderStrong' : 'border');
      ctx.beginPath();
      ctx.moveTo(cx + g * scale, 0);
      ctx.lineTo(cx + g * scale, H);
      ctx.moveTo(cx - PLOT, cy - g * scale);
      ctx.lineTo(cx + PLOT, cy - g * scale);
      ctx.stroke();
    }
    ctx.font = '14px system-ui';
    ctx.textBaseline = 'middle';
    ctx.fillStyle = palette('muted');
    ctx.fillText('X', cx + PLOT + 8, cy);
    ctx.fillText('Y', cx + 7, 12);
    ctx.beginPath();
    for (const [i, point] of draft.points.entries()) {
      const [x, y] = project(point);
      if (i === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    }
    if (draft.closed) {
      ctx.closePath();
      ctx.fillStyle = palette('accentSoft');
      ctx.fill();
    }
    ctx.strokeStyle = palette('accent');
    ctx.lineWidth = 2;
    ctx.stroke();
    for (const [i, point] of draft.points.entries()) {
      const [x, y] = project(point);
      ctx.beginPath();
      ctx.arc(x, y, i === selected ? 8 : 5, 0, 2 * Math.PI);
      ctx.fillStyle = palette(i === selected ? 'accent' : 'panel');
      ctx.fill();
      ctx.stroke();
      ctx.fillStyle = palette('text');
      ctx.fillText(String(i + 1), x + 10, y - 9);
    }
  }

  function refreshSelection() {
    const point = draft.points[selected];
    vertex.value = String(selected);
    for (const [i, input] of axis.entries()) {
      input.value = String(point[i]);
      input.classList.remove('input-invalid');
    }
    draw();
  }

  function refresh() {
    workspace.hidden = !draft;
    if (!draft) return;
    closed.checked = draft.closed;
    closed.disabled = draft.points.length < 3;
    add.disabled = draft.points.length >= maxPoints;
    remove.disabled = draft.points.length <= (draft.closed ? 3 : 2);
    vertex.replaceChildren(...draft.points.map((_, i) => new Option(String(i + 1), String(i))));
    refreshSelection();
  }

  function edited() {
    choice.value = 'custom';
  }

  closed.onchange = () => { draft.closed = closed.checked; edited(); refresh(); };
  vertex.onchange = () => { selected = Number(vertex.value); refreshSelection(); };
  for (const [i, input] of axis.entries()) {
    input.oninput = () => {
      input.classList.toggle('input-invalid', !input.validity.valid);
      if (!input.validity.valid) return;
      draft.points[selected][i] = input.valueAsNumber;
      edited();
      draw();
    };
  }
  add.onclick = () => {
    const neighbor = draft.points[selected + 1] || draft.points[draft.closed ? 0 : selected - 1];
    const midway = draft.points[selected].map((v, a) => (v + neighbor[a]) / 2);
    const insertAt = selected === draft.points.length - 1 && !draft.closed ? selected : selected + 1;
    draft.points.splice(insertAt, 0, midway);
    selected = insertAt;
    edited();
    refresh();
  };
  remove.onclick = () => {
    draft.points.splice(selected, 1);
    selected = Math.min(selected, draft.points.length - 1);
    edited();
    refresh();
  };

  function pointerPosition(event) {
    const rect = canvas.getBoundingClientRect();
    return [(event.clientX - rect.left) * W / rect.width - W / 2,
      H / 2 - (event.clientY - rect.top) * H / rect.height];
  }

  canvas.onpointerdown = event => {
    if (!event.isPrimary || event.button !== 0) return;
    const span = extent(), scale = PLOT / span;
    const [x, y] = pointerPosition(event);
    const hitRadius = 16 * W / canvas.clientWidth;
    let nearest = hitRadius, hit = -1;
    for (const [i, point] of draft.points.entries()) {
      const distance = Math.hypot(x - point[0] * scale, y - point[1] * scale);
      if (distance < nearest) { nearest = distance; hit = i; }
    }
    if (hit < 0) return;
    selected = hit;
    drag = { id: event.pointerId, extent: span, start: [x, y], point: draft.points[hit].slice() };
    canvas.setPointerCapture(event.pointerId);
    refreshSelection();
  };
  canvas.onpointermove = event => {
    if (event.pointerId !== drag?.id) return;
    const point = pointerPosition(event).map((v, i) => clampCoordinate(drag.point[i] + (v - drag.start[i]) * drag.extent / PLOT));
    draft.points[selected] = point;
    edited();
    refreshSelection();
  };
  canvas.onlostpointercapture = () => { drag = null; draw(); };

  return {
    decorate(select) {
      choice = select;
      select.options[0].disabled = true;
      select.onchange = () => {
        const value = select.value;
        const base = sides >= 3 ? { closed: true, points: polar(sides, () => 1) } : strip;
        draft = value === 'default' ? null : structuredClone(presets[value] || draft || base);
        selected = 0;
        refresh();
      };
      panel.append(select, workspace);
      refresh();
      return panel;
    },
    read() {
      if (choice.value === '') return undefined;
      if (!draft) return null;
      for (const [i, input] of axis.entries()) {
        if (!input.validity.valid) {
          input.focus();
          throw new Error(t('trail.profileHint'));
        }
        draft.points[selected][i] = input.valueAsNumber;
      }
      if (!validTrailGeometry({ profile: draft })) throw new Error(t('trail.profileInvalid'));
      return draft;
    },
  };
}
