import { describe, expect, it } from "vitest";
import { runInputQa } from "../src/input-qa.js";

const document = {
  version: 1, id: "hud", name: "Hud", root: { id: "root", type: "panel", size: "100%,100%", children: [
    { id: "small", type: "button", size: "32,40", text: "Buy" },
    { id: "good", type: "button", size: "48,48", text: "Open" },
  ] }, initialState: {}, interactions: [], bindings: [], images: [],
};

describe("static mobile and console input QA", () => {
  it("checks authored touch dimensions and reports missing gamepad bindings", () => {
    const report = runInputQa({ document });
    expect(report.ok).toBe(false);
    expect(report.issues.map((entry) => entry.code)).toContain("small-touch-target");
    expect(report.skipped).toContain("gamepad mapping is not represented by UiDocument; compiled selection readback is required");
  });

  it("checks compiled Roblox selection properties instead of trusting authored nodes", () => {
    const report = runInputQa({ document, compiledOps: [{ args: { root: { id: "compiled", className: "Frame", children: [{ id: "a", className: "TextButton", Selectable: false }, { id: "b", className: "TextButton", Selectable: true, NextSelectionRight: "b" }] } } }] });
    expect(report.issues.some((entry) => entry.code === "not-selectable")).toBe(true);
    expect(report.issues.some((entry) => entry.code === "missing-next-selection")).toBe(true);
  });

  it("fails closed for malformed UI documents", () => {
    const report = runInputQa({ document: { version: 1 } });
    expect(report.ok).toBe(false);
    expect(report.issues[0].code).toBe("invalid-document");
  });

  it("fails closed for invalid targets and resolves nested percentages against the immediate parent", () => {
    const invalid = runInputQa({ document }, { target: { width: Number.NaN, height: 414 } });
    expect(invalid.issues[0].code).toBe("invalid-target");
    const nested = { ...document, root: { ...document.root, size: "200,100", children: [{ id: "panel", type: "panel", size: "50%,50%", children: [{ id: "nested", type: "button", size: "50%,50%" }] }] } };
    const report = runInputQa({ document: nested });
    expect(report.issues.some((entry) => entry.code === "small-touch-target" && entry.path.includes("children[0].children[0]"))).toBe(true);
  });
});
