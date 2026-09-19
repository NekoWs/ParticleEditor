// 教程「属性速查表」的属性定义都集中在这里；属性名与分量和 constants.js 的 TRACK_COMPS 对齐
// （test/guide-props.test.js 检查覆盖范围），说明文字走 i18n（guide.prop.* / guide.ex.*）。

// 可打关键帧的属性
export const GUIDE_PROP_DEFS = {
  pos: { label: 'prop.pos', comps: ['x', 'y', 'z'], def: '0 / 0 / 0', desc: 'guide.prop.pos.desc' },
  rot: { label: 'prop.rot', comps: ['x', 'y', 'z'], def: '0 / 0 / 0', desc: 'guide.prop.rot.desc' },
  spin: { label: 'prop.spin', comps: ['x', 'y', 'z'], def: '0 / 0 / 0', desc: 'guide.prop.spin.desc' },
  center: { label: 'prop.center', comps: ['x', 'y', 'z'], def: '0 / 0 / 0', desc: 'guide.prop.center.desc' },
  vel: { label: 'prop.vel', comps: ['x', 'y', 'z'], def: '0 / 0 / 0', desc: 'guide.prop.vel.desc' },
  col: { label: 'prop.col', comps: ['r', 'g', 'b', 'a'], def: '1 / 1 / 1 / 1', desc: 'guide.prop.col.desc' },
  scl: { label: 'prop.scl', comps: ['x', 'y'], def: '1 / 1', desc: 'guide.prop.scl.desc' },
  fov: { label: 'prop.fov', comps: [], def: '50', desc: 'guide.prop.fov.desc' },
  target: { label: 'prop.target', comps: ['x', 'y', 'z'], def: '0 / 0 / 0', desc: 'guide.prop.target.desc' },
  vol: { label: 'prop.vol', comps: [], def: '1', desc: 'guide.prop.vol.desc' },
  speed: { label: 'prop.speed', comps: [], def: '1', desc: 'guide.prop.speed.desc' },
  pan: { label: 'prop.pan', comps: [], def: '0', desc: 'guide.prop.pan.desc' },
  fadeIn: { label: 'prop.fadeIn', comps: [], def: '0', desc: 'guide.prop.fadeIn.desc' },
  fadeOut: { label: 'prop.fadeOut', comps: [], def: '0', desc: 'guide.prop.fadeOut.desc' },
};

// 非关键帧字段（静态属性或对象级设置）
export const GUIDE_EXTRA_DEFS = {
  life: { label: 'guide.ex.life', comps: [], def: '-1', desc: 'guide.ex.life.desc' },
  glow: { label: 'guide.ex.glow', comps: [], def: '关', desc: 'guide.ex.glow.desc' },
  lightLevel: { label: 'guide.ex.lightLevel', comps: [], def: '0', desc: 'guide.ex.lightLevel.desc' },
  billboard: { label: 'guide.ex.billboard', comps: [], def: '开', desc: 'guide.ex.billboard.desc' },
  spinSpace: { label: 'guide.ex.spinSpace', comps: [], def: 'local', desc: 'guide.ex.spinSpace.desc' },
  rotSpace: { label: 'guide.ex.rotSpace', comps: [], def: 'local', desc: 'guide.ex.rotSpace.desc' },
  duration: { label: 'guide.ex.duration', comps: [], def: '0 = 不限', desc: 'guide.ex.duration.desc' },
  st: { label: 'guide.ex.st', comps: [], def: '0', desc: 'guide.ex.st.desc' },
  seed: { label: 'guide.ex.seed', comps: [], def: '0', desc: 'guide.ex.seed.desc' },
  fastMath: { label: 'guide.ex.fastMath', comps: [], def: '关', desc: 'guide.ex.fastMath.desc' },
  frameSync: { label: 'guide.ex.frameSync', comps: [], def: '关', desc: 'guide.ex.frameSync.desc' },
  roll: { label: 'guide.ex.roll', comps: [], def: '0', desc: 'guide.ex.roll.desc' },
  bpm: { label: 'guide.ex.bpm', comps: [], def: '—', desc: 'guide.ex.bpm.desc' },
  beats: { label: 'guide.ex.beats', comps: [], def: '—', desc: 'guide.ex.beats.desc' },
  loud: { label: 'guide.ex.loud', comps: [], def: '—', desc: 'guide.ex.loud.desc' },
  onset: { label: 'guide.ex.onset', comps: [], def: '—', desc: 'guide.ex.onset.desc' },
  centroid: { label: 'guide.ex.centroid', comps: [], def: '—', desc: 'guide.ex.centroid.desc' },
  rolloff: { label: 'guide.ex.rolloff', comps: [], def: '—', desc: 'guide.ex.rolloff.desc' },
};

// 速查表按对象类型分组；props 是可打关键帧的属性，extra 是其余字段
export const GUIDE_KINDS = [
  {
    kind: 'particle',
    label: 'guide.kind.particle',
    props: ['pos', 'rot', 'spin', 'center', 'vel', 'col', 'scl'],
    extra: ['life', 'glow', 'lightLevel', 'billboard', 'spinSpace'],
  },
  {
    kind: 'group',
    label: 'guide.kind.group',
    props: ['pos', 'rot', 'spin', 'center', 'vel', 'col', 'scl'],
    extra: ['life', 'billboard', 'spinSpace', 'rotSpace'],
  },
  {
    kind: 'fx',
    label: 'guide.kind.fx',
    props: ['pos', 'rot', 'spin', 'center', 'scl'],
    extra: ['duration', 'st', 'seed', 'fastMath', 'frameSync', 'spinSpace', 'rotSpace'],
  },
  {
    kind: 'text',
    label: 'guide.kind.text',
    props: ['pos', 'rot', 'spin', 'center', 'vel', 'col', 'scl'],
    extra: ['life', 'billboard', 'spinSpace', 'rotSpace'],
  },
  {
    kind: 'camera',
    label: 'guide.kind.camera',
    props: ['pos', 'rot', 'target', 'fov'],
    extra: ['roll'],
  },
  {
    kind: 'audio',
    label: 'guide.kind.audio',
    props: ['vol', 'speed', 'pan', 'fadeIn', 'fadeOut'],
    extra: ['bpm', 'beats', 'loud', 'onset', 'centroid', 'rolloff'],
  },
];
