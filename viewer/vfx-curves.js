// Shared by the browser preview and server-side effect sampling.
export const MAX_CURVE_KEYS = 32;

export function normalizeCurve(keys, field = "curve", { color = false } = {}) {
  if (!Array.isArray(keys) || keys.length < 2 || keys.length > MAX_CURVE_KEYS) {
    throw new Error(`${field} must contain 2-${MAX_CURVE_KEYS} keys`);
  }
  const maxValue = color ? 255 : field === "size" ? 100 : 1;
  const result = keys.map((item, index) => {
    if (!item || typeof item !== "object") throw new Error(`${field}[${index}] must be an object`);
    const time = Number(item.time);
    if (!Number.isFinite(time) || time < 0 || time > 1) throw new Error(`${field}[${index}].time must be between 0 and 1`);
    if (color) {
      const rawColor = item.color;
      const value = Array.isArray(rawColor) && rawColor.length === 3 && rawColor.every((channel) => Number.isFinite(Number(channel)))
        ? rawColor.map((channel) => Math.min(255, Math.max(0, Number(channel))))
        : [255, 255, 255];
      return { time, color: value };
    }
    const value = Number(item.value);
    if (!Number.isFinite(value)) throw new Error(`${field}[${index}].value must be finite`);
    return { time, value: Math.min(maxValue, Math.max(0, value)) };
  }).sort((a, b) => a.time - b.time);
  if (result[0].time !== 0 || result.at(-1).time !== 1 || result.some((key, index) => index > 0 && key.time === result[index - 1].time)) {
    throw new Error(`${field} needs unique keys with endpoints at 0 and 1`);
  }
  return result;
}

export function sampleCurve(keys, time) {
  if (time <= keys[0].time) return keys[0];
  if (time >= keys.at(-1).time) return keys.at(-1);
  for (let i = 1; i < keys.length; i++) if (time <= keys[i].time) {
    const a = keys[i - 1], b = keys[i], amount = (time - a.time) / (b.time - a.time || 1);
    return 'color' in a ? { time, color: a.color.map((value, axis) => value + (b.color[axis] - value) * amount) } : { time, value: a.value + (b.value - a.value) * amount };
  }
  return keys.at(-1);
}
