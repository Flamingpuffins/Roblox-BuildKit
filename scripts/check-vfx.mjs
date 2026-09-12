import { readFile } from "node:fs/promises";
import { defaultVfxEffect, sampleVfx, toRobloxInsert, validateVfxEffect } from "../dist/vfx.js";

for (const kind of ["emitter", "beam", "trail"]) {
  const effect = validateVfxEffect({ ...defaultVfxEffect("magic"), kind });
  if (sampleVfx(effect, 12, 19).length !== 12) throw new Error(`${kind}: sampling failed`);
  const request = toRobloxInsert(effect);
  if (request.effects[0].className !== ({ emitter: "ParticleEmitter", beam: "Beam", trail: "Trail" })[kind]) throw new Error(`${kind}: export failed`);
  if (kind === "trail" && (!request.effects[0].properties.WidthScale || request.effects[0].properties.Width0 !== undefined)) throw new Error("trail: invalid width export");
}
const plugin = await readFile(new URL("../plugin/src/140-vfx.luau", import.meta.url), "utf8");
for (const token of ["handlers.vfx_insert", "NumberRange.new", "NumberSequence.new", "ColorSequence.new", "recorded"]) if (!plugin.includes(token)) throw new Error(`plugin handler missing ${token}`);
console.log("VFX checks passed: defaults, deterministic sampling, Roblox contracts");
