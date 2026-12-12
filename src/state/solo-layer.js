// 独显只影响预览，按层对象识别。撤销或切换工程会换掉原来的层对象。
let soloLayer = null;

export function getSoloLayer(state) {
  if (soloLayer && (soloLayer.enabled === false || !state.effects?.some(fx => fx?.layers?.includes(soloLayer)))) {
    soloLayer = null;
  }
  return soloLayer;
}

export function setSoloLayer(layer) {
  soloLayer = layer && layer.enabled !== false ? layer : null;
}
