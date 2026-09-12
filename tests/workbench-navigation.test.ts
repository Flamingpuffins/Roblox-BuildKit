import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { applyWorkbenchNavigation, stageNavigationHref, WORKBENCH_NAV_IDS } from "../viewer/workbench-nav.js";

const stage = readFileSync(new URL("../viewer/stage.html", import.meta.url), "utf8");
const hudMenu = stage.match(/<details id="hud-menu" class="toolbar-menu">[\s\S]*?<\/details>/)?.[0] ?? "";
const toolbar = readFileSync(new URL("../viewer/toolbar.css", import.meta.url), "utf8");

describe("workbench navigation", () => {
  it("keeps the bounded native dropdown contract and destinations", () => {
    expect(stage).toMatch(/<details id="builder-menu" class="toolbar-menu">[\s\S]*id="mode-stage"[\s\S]*id="mode-mirror"[\s\S]*id="mode-avatar"[^>]+href="\.\/avatar\.html"[\s\S]*<\/details>/);
    expect(hudMenu).toMatch(/id="mode-connections"[^>]+href="\.\/ui\.html\?mode=connections"[\s\S]*id="mode-ui"[^>]+href="\.\/ui\.html"/);
    expect(stage).not.toContain("UI Workbench");
    expect(stage).toContain('id="panel-menu-list"');
    expect(toolbar).toMatch(/toolbar-menu > summary/);
    expect(toolbar).toMatch(/toolbar-menu-popover/);
  });

  it("preserves session-aware Stage and Mirror links", () => {
    expect(stageNavigationHref(false)).toBe("./stage.html");
    expect(stageNavigationHref(true)).toBe("./stage.html?mirror=1");
    expect(stageNavigationHref(false, "review one")).toBe("./stage.html?session=review%20one");
    expect(stageNavigationHref(true, "review one")).toBe("./stage.html?mirror=1&session=review%20one");
  });

  it("updates active navigation without owning panel menu state", () => {
    const elements = new Map(Object.values(WORKBENCH_NAV_IDS).map((id) => [id, {
      id,
      href: "",
      classList: { toggle() {} },
      setAttribute() {},
      removeAttribute() {},
    }]));
    const root = { getElementById: (id: string) => elements.get(id) };
    applyWorkbenchNavigation(root, { mirrorMode: true, stageSession: "session" });
    expect(elements.get("mode-stage")?.href).toBe("./stage.html?session=session");
    expect(elements.get("mode-mirror")?.href).toBe("./stage.html?mirror=1&session=session");
    expect(elements.get("mode-ui")?.href).toBe("./ui.html");
    expect(elements.get("mode-connections")?.href).toBe("./ui.html?mode=connections");
    expect(elements.get("mode-avatar")?.href).toBe("./avatar.html");
  });

  it("leaves Stage unhighlighted when another page pre-marks its own link", () => {
    const toggled: [string, boolean][] = [];
    const elements = new Map(Object.values(WORKBENCH_NAV_IDS).map((id) => [id, {
      id,
      href: "",
      classList: { toggle(name: string, on: boolean) { toggled.push([id, on]); } },
      setAttribute() {},
      removeAttribute() {},
      getAttribute: (name: string) => (id === "mode-avatar" && name === "aria-current" ? "page" : null),
    }]));
    const root = { getElementById: (id: string) => elements.get(id) };
    applyWorkbenchNavigation(root, {});
    expect(toggled).toContainEqual(["mode-stage", false]);
    expect(toggled).toContainEqual(["mode-mirror", false]);
  });
});
