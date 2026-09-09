// ponytail: bounded full snapshots; use structural deltas if large scenes exhaust the history budget.
export function createDirectorHistory(initial, { limit = 100, maxChars = 16 * 1024 * 1024 } = {}) {
  let entries = [{ label: 'Initial scene', json: JSON.stringify(initial) }], index = 0;
  return {
    reset(scene) { entries = [{ label: 'Initial scene', json: JSON.stringify(scene) }]; index = 0; },
    record(scene, label = 'Scene edit') {
      const json = JSON.stringify(scene);
      if (json === entries[index].json) return false;
      entries.splice(index + 1);
      entries.push({ label, json }); index++;
      let chars = entries.reduce((total, entry) => total + entry.json.length, 0);
      while (entries.length > 2 && (entries.length > limit || chars > maxChars)) { chars -= entries.shift().json.length; index--; }
      return true;
    },
    select(next) {
      if (!Number.isInteger(next) || next < 0 || next >= entries.length) return null;
      index = next; return JSON.parse(entries[index].json);
    },
    current: () => JSON.parse(entries[index].json),
    state: () => ({ index, entries: entries.map(({ label }, index) => ({ index, label })), canUndo: index > 0, canRedo: index < entries.length - 1 }),
  };
}
