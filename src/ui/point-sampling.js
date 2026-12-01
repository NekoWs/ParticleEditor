import { t } from '../i18n/i18n.js';
import { state } from '../state/constants.js';
import { MAX_SET_POINTS } from '../project/point-sets.js';
import { MAX_OBJ_BYTES, readObjSurface, sampleProjectMesh, sampleSurface, sampleTexture } from '../effects/point-sampling.js';
import { modalAlert } from './ui.js';

const numeric = (id, key, value, min, max, step) => ({ id, label: t(key), type: 'number', value, min, max, step });
const number = text => text.trim() === '' ? NaN : Number(text);
const options = names => names.map(value => ({ value, label: value }));

export function openObj(editSet, refresh) {
  const input = document.createElement('input');
  input.type = 'file';
  input.accept = '.obj';
  input.addEventListener('change', async () => {
    const file = input.files?.[0];
    if (!file) return;
    try {
      if (file.size > MAX_OBJ_BYTES) throw new Error(t('sampling.objSize'));
      const faces = readObjSurface(await file.text());
      await editSet('sampling.obj', file.name.replace(/\.obj$/i, ''), [
        numeric('count', 'points.count', 128, 1, MAX_SET_POINTS, 1),
        numeric('seed', 'sampling.seed', 0, -2147483648, 2147483647, 1),
      ], v => sampleSurface(faces, number(v.count), number(v.seed)), refresh, null, t('sampling.objHint'));
    } catch (error) {
      await modalAlert(t('sampling.obj'), error.message);
    }
  }, { once: true });
  input.click();
}

export function samplingMenu(editSet, refresh) {
  const textures = Object.keys(state.textures);
  const meshes = state.meshes.filter(asset => asset?.id);
  const selected = textures.includes(state.currentTexture) ? state.currentTexture : textures[0];
  return [
    { label: t('sampling.obj'), action: () => openObj(editSet, refresh) },
    ...(meshes.length ? [{ label: t('sampling.mesh'), action: () => editSet('sampling.mesh', meshes[0].name || meshes[0].id, [
      { id: 'mesh', label: t('eff.param.meshId'), value: '0', options: meshes.map((m, i) => ({ value: String(i), label: m.name || m.id })) },
      { id: 'mode', label: t('sampling.meshMode'), value: 'surface', options: ['surface', 'edge', 'vertex'].map(value =>
        ({ value, label: t('eff.opt.placement.mode.' + value) })) },
      numeric('count', 'points.count', 128, 1, MAX_SET_POINTS, 1),
      numeric('seed', 'sampling.seed', 0, -2147483648, 2147483647, 1),
    ], v => sampleProjectMesh(meshes[Number(v.mesh)], v.mode, number(v.count), number(v.seed)), refresh) }] : []),
    { label: t('sampling.texture'), disabled: !textures.length, action: () => editSet('sampling.texture', selected, [
      { id: 'texture', label: t('sampling.textureSource'), options: options(textures), value: selected },
      { id: 'plane', label: t('sampling.plane'), options: options(['XY', 'XZ', 'YZ']), value: 'XY' },
      numeric('stride', 'sampling.stride', 1, 1, 256, 1),
      numeric('spacing', 'sampling.spacing', 0.05, 0, undefined, 'any'),
      numeric('alpha', 'sampling.alpha', 0, 0, 1, 'any'),
    ], v => sampleTexture(state.textures[v.texture], { stride: number(v.stride), spacing: number(v.spacing),
      alpha: number(v.alpha), plane: v.plane }), refresh, null, t('sampling.imageHint')) },
  ];
}
