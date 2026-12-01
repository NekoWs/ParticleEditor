// 效果包与模板共用工程贴图。重名时先检查像素，只有不同的内容才占用新名字。
export function mergeEffectTextures(effect, projectTextures, incoming) {
  const renames = Object.create(null);
  const merged = [];
  for (const [name, texture] of Object.entries(incoming)) {
    let target = name;
    let suffix = 2;
    while (Object.hasOwn(projectTextures, target)) {
      const existing = projectTextures[target];
      if (existing.width === texture.width && existing.height === texture.height &&
        existing.data.length === texture.data.length && existing.data.every((v, i) => v === texture.data[i])) break;
      target = name + '-' + suffix++;
    }
    if (!Object.hasOwn(projectTextures, target)) {
      Object.defineProperty(projectTextures, target, {
        value: { ...texture, name: target }, enumerable: true, writable: true, configurable: true,
      });
    }
    if (target !== name) renames[name] = target;
    merged.push(target);
  }
  for (const layer of effect.layers) {
    const name = layer.uv?.texture;
    if (name && renames[name]) layer.uv.texture = renames[name];
  }
  return { merged, renames, renamed: Object.keys(renames).length };
}
