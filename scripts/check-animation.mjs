import { strict as assert } from "node:assert";
import { defaultAnimation, exportKeyframeSequence, sampleAnimation } from "../dist/animation.js";

for (const rig of ["R6", "R15"]) {
  const document = defaultAnimation(rig);
  const sequence = exportKeyframeSequence(document);
  assert.equal(sequence.className, "KeyframeSequence");
  assert.deepEqual(sequence.children.map((frame) => frame.properties.Time), [0, 0.8, 1.6]);
  assert.ok(Object.keys(sampleAnimation(document, 0.4)).length > 1);
}
console.log("animation check passed");
