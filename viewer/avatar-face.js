// Keep source textures on the instance, not the outfit, so head swaps cannot
// restore another head's texture. Clearing decal content also handles renderers
// that omit Decal.Transparency when compositing a humanoid head.
const textures = new WeakMap();
const hiddenHeads = new WeakSet();
export function hasHiddenDefaultFace(head) {
  return hiddenHeads.has(head) && /(?:[?&]id=|rbxassetid:\/\/)138332934635504(?:&|$)/.test(head.PropOrDefault('MeshId',''));
}
export function setAvatarFaceHidden(head, hidden) {
  if (hidden) hiddenHeads.add(head); else hiddenHeads.delete(head);
  let changed = false;
  const set = (instance, property) => {
    const current = instance.PropOrDefault(property, "");
    if (!textures.has(instance)) textures.set(instance, current);
    if (!hidden && current) textures.set(instance, current);
    const next = hidden ? "" : textures.get(instance);
    if (current !== next) { instance.setProperty(property, next); changed = true; }
  };
  if (head.HasProperty("TextureID")) set(head, "TextureID");
  for (const child of head.GetDescendants()) {
    if (child.className === "Decal" || child.className === "Texture") set(child, "Texture");
  }
  return changed;
}
