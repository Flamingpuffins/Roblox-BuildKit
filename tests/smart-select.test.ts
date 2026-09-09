import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const stage = readFileSync(new URL("../viewer/stage.html", import.meta.url), "utf8");
const smartSelect = stage.slice(stage.indexOf("function addSmartSelectGroup"), stage.indexOf("function finishMarquee"));

describe("optional smart-select contract", () => {
  it("exposes a persisted, disabled-by-default Options control with an explanatory label", () => {
    expect(stage).toMatch(/id="smart-select" type="checkbox"/);
    expect(stage).toMatch(/aria-label="Smart select: include missed parts when 90% of an unlocked group is marquee-selected"/);
    expect(stage).toMatch(/const SMART_SELECT_STORAGE_KEY = "buildkit-smart-select"/);
    expect(stage).toMatch(/let smartSelectEnabled = false/);
    expect(stage).toMatch(/localStorage\.getItem\(SMART_SELECT_STORAGE_KEY\) === "true"/);
    expect(stage).toMatch(/localStorage\.setItem\(SMART_SELECT_STORAGE_KEY, String\(smartSelectEnabled\)\)/);
  });

  it("requires the documented 90% majority and uses stable group paths", () => {
    expect(Number(stage.match(/const SMART_SELECT_THRESHOLD = ([0-9.]+)/)?.[1])).toBe(0.9);
    expect(smartSelect).toMatch(/parentPath/);
    expect(smartSelect).toMatch(/fullPath/);
    expect(smartSelect).toMatch(/mirrorPartIndicesUnder\(node\)/);
    expect(smartSelect).toMatch(/node\.locked === true/);
    expect(smartSelect).toMatch(/filter\(isSelectableStageObject\)/);
    expect(smartSelect).toMatch(/hitCount \/ group\.members\.length >= SMART_SELECT_THRESHOLD/);
    expect(stage).toMatch(/const selectedObjectsForMarquee = smartSelectMarqueeObjects\(objects\)/);
    expect(stage).toMatch(/setSelection\(selectedObjectsForMarquee, objects\[0\]\)/);
  });

  it("offers edge docking without a center renderer slot", () => {
    for (const slot of ["left", "right", "top", "bottom"]) {
      expect(stage).toContain(`class="dock-slot" data-slot="${slot}"`);
    }
    expect(stage).not.toMatch(/dock-center|data-slot="center"|dockStacks\.get\("center"\)/);
  });
});
