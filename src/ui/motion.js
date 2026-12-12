// 仅在关闭时读取该元素的透明度过渡，等最后一帧再移除节点。
export function removeAfterFade(element) {
  const fade = element.getAnimations().find(animation => animation.transitionProperty === 'opacity');
  if (!fade) {
    element.remove();
    return Promise.resolve();
  }
  const remove = () => element.remove();
  return fade.finished.then(remove, remove);
}

export function fadeOutAndRemove(element) {
  element.inert = true;
  element.dataset.motionExit = '';
  return removeAfterFade(element);
}

export function reducedMotion() {
  return window.matchMedia('(prefers-reduced-motion: reduce)').matches;
}

// 只在主题、语言整页替换时交叉淡化。播放、拖动和面板编辑都走各自的局部更新。
export function switchAppearance(update) {
  if (!document.startViewTransition || reducedMotion()) return update();
  const transition = document.startViewTransition(update);
  // 紧接着的第二次切换会中止第一次的过渡，更新本身仍会执行。
  transition.ready.catch(() => {});
}
