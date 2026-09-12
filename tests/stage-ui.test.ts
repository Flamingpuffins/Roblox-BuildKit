import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
import { describe, expect, it } from "vitest";

const stage = readFileSync(new URL("../viewer/stage.html", import.meta.url), "utf8");

describe("Stage/Mirror UI contracts", () => {
  it("keeps only the final CSG resources and cleans every operand on failure", () => {
    const body = stage.slice(stage.indexOf("function csgOp("), stage.indexOf("function isEmptyPropOp("));
    for (const fail of [false, true]) {
      const resources: any[] = [];
      const resource = () => { const value = { disposed: 0, dispose() { this.disposed++; } }; resources.push(value); return value; };
      class Brush {
        userData = {}; position = { copy() {} }; quaternion = { copy() {} };
        constructor(public geometry = resource(), public material = resource()) {}
        updateMatrixWorld() {}
        traverse(callback: (value: unknown) => void) { callback(this); }
      }
      let kept: any;
      const context: any = {
        Brush, Evaluator: class { evaluate() { if (fail) throw new Error("CSG failed"); return new Brush(); } },
        meshForPart: () => new Brush(), xyzDegToYxzRad: () => [0, 0, 0], ADDITION: 1, SUBTRACTION: 2, INTERSECTION: 3,
      };
      runInNewContext(body, context);
      expect(context.renderCsgProp({ center: [0, 0, 0], parts: [{}, {}] }, { add(value: unknown) { kept = value; } }, 0)).toBe(!fail);
      for (const item of resources) expect(item.disposed).toBe(item === kept?.geometry || item === kept?.material ? 0 : 1);
    }
  });

  it("does not apply the browser keepalive byte limit to large UTF-8 edits", async () => {
    const body = stage.slice(stage.indexOf("function sendStage("), stage.indexOf("function postStage("));
    const requests: any[] = [];
    const context: any = { TextEncoder, stageRequestUrl: (path: string) => path, fetch: async (_path: string, options: unknown) => { requests.push(options); return { ok: true, json: async () => ({ ok: true }) }; }, loadHistory() {}, setStatus() {} };
    runInNewContext(body, context);
    await context.sendStage("/stage/patch", { text: "small" }, "edit");
    await context.sendStage("/stage/patch", { text: "界".repeat(21_000) }, "edit");
    expect(requests.map(request => request.keepalive)).toEqual([true, false]);
  });

  it("copies the whole selection with avatar and mesh metadata intact", async () => {
    const selection = stage.slice(stage.indexOf("function selectedLibraryOps()"), stage.indexOf("function libraryPreview(ops)"));
    const clipboard = stage.slice(stage.indexOf("let stageClipboard = null;"), stage.indexOf('document.getElementById("frame").addEventListener'));
    const avatar = { action: "build", args: { id: "avatar", name: "Hero", kind: "prop", center: [0, 0, 0], avatar: { rigType: "R15" }, parts: [{ id: "body", size: [2, 5, 1] }] } };
    const mesh = { action: "build", args: { id: "mesh", kind: "prop", center: [4, 0, 0], meshImport: { assetId: 123 }, parts: [{ id: "mesh-part", size: [1, 1, 1] }] } };
    const posted: any[] = [];
    runInNewContext(`${selection}\n${clipboard}\ncopyStageSelection(); pasteStageClipboard();`, {
      clone: structuredClone, stageOps: [avatar, mesh], mirrorMode: false,
      selected: { opIndex: 0, partIndex: 0 }, selectedObjects: [{ opIndex: 0, partIndex: 0 }, { opIndex: 1, partIndex: 0 }],
      setStatus() {}, postStage: (_route: string, body: unknown) => { posted.push(body); return Promise.resolve(); },
    });
    expect(posted[0].ops).toHaveLength(2);
    expect(posted[0].ops[0].args.avatar).toEqual(avatar.args.avatar);
    expect(posted[0].ops[1].args.meshImport).toEqual(mesh.args.meshImport);
    expect(posted[0].ops.map((op: any) => op.args.center)).toEqual([[2, 0, 2], [6, 0, 2]]);
    expect(avatar.args.center).toEqual([0, 0, 0]);
  });
  it("removes duplicate topbar actions while preserving panel controls and shortcuts", () => {
    const toolbar = stage.match(/<header id="toolbar"[\s\S]*?<\/header>/)![0];
    for (const id of ["undo", "redo", "tool-translate", "tool-rotate", "tool-scale"]) expect(toolbar).not.toContain(`id="${id}"`);
    for (const id of ["history-undo", "history-redo"]) expect(stage.match(new RegExp(`id="${id}"`, "g"))).toHaveLength(1);
    for (const id of ["tool-translate", "tool-rotate", "tool-scale"]) expect(stage).not.toContain(`id="${id}"`);
    expect(stage).toContain('setTransformMode(mode, true)');
    expect(stage).toContain('event.shiftKey ? "/stage/redo" : "/stage/undo"');
  });

  it("keeps empty prop ops non-renderable with a recovery action", () => {
    expect(stage).toMatch(/function isEmptyPropOp\(op\)/);
    expect(stage).toMatch(/if \(isEmptyPropOp\(op\)\) return;/);
    expect(stage).toMatch(/tree-row\.invalid/);
    expect(stage).toMatch(/function removeStaleStageOp\(opIndex\)/);
    expect(stage).toMatch(/patch: \{ remove: true \}/);
  });

  it("exposes generator state through the existing authoritative route", () => {
    expect(stage).toMatch(/function setGenerationEnabled\(name, enabled/);
    expect(stage).toMatch(/postStage\("\/generations", \{ name, enabled \}/);
    expect(stage).toMatch(/applyStageResponseSnapshot\(data\)/);
    const cards = stage.slice(stage.indexOf('function renderLibrary()'),stage.indexOf('function renderLibraryCategories()'));
    expect(cards).not.toMatch(/Generator disabled|generatorToggle/);
    expect(stage).toContain("save.textContent = 'Add to your library'");
    expect(stage).toContain('addLibraryPreset(preset, displayName)');
    expect(stage).toContain('downloadLibraryPreset(preset)');
    expect(stage).toContain("filter.addEventListener('drop'");
    expect(cards).toContain("card.classList.add('library-dragging')");
    expect(cards).toContain('event.dataTransfer.setDragImage(card,');
    expect(cards).toContain("card.classList.remove('library-dragging')");
    expect(stage).toContain("action:'category-set'");
  });

  it("frames and describes the whole selection", () => {
    expect(stage).toMatch(/function selectionBounds\(\)/);
    expect(stage).toMatch(/renderSelectionSummary\(propertyContent/);
    expect(stage).toMatch(/const box = selectionBounds\(\)/);
    expect(stage).not.toMatch(/\["undo", "redo", "delete", "detach", "group", "ungroup", "frame", "commit"\]/);
  });

  it("uses centered append placement and reselects Mirror copies", () => {
    expect(stage).toMatch(/function appendStageOpsAtRendererCenter\(rawOps/);
    expect(stage).toMatch(/const target = rendererCenterOnGround\(\)/);
    expect(stage).toMatch(/setSelection\(insertedObjects, insertedObjects\[0\]\)/);
    expect(stage).toMatch(/copyMirrorPartsToStage\(parts, `\$\{parts\.length\} selected`/);
    expect(stage).toMatch(/appendStageOpsAtRendererCenter\(ops, name,/);
  });

  it("keeps Mirror read-only with Explorer as its only dock panel", () => {
    expect(stage).not.toMatch(/id="mirror-mode"/);
    expect(stage).not.toMatch(/mirrorEditing|mirrorModeButton|setMirrorEditing|commitMirrorTransform/);
    expect(stage).toMatch(/const layoutPanelIds = mirrorMode \? \["explorer"\] : \["explorer", "properties", "generations", "history"\]/);
    expect(stage).toMatch(/\["properties", "generations", "history", "tool-translate", "tool-rotate", "tool-scale"\]/);
    expect(stage).toMatch(/body\.mirror-mode #properties,[^{}]+#tool-scale \{\s*display:none !important;\s*\}/);
    expect(stage).toMatch(/if \(!transform \|\| !selected \|\| mirrorMode\)/);
    expect(stage).toMatch(/if \(!mirrorMode\) try \{/);
    expect(stage).toMatch(/id="mirror-copy"/);
    expect(stage).toMatch(/id="frame"/);
    expect(stage).toMatch(/id="options-button"/);
    expect(stage).toMatch(/id="force-sync"/);
    expect(stage).toMatch(/id="options-ground"/);
    expect(stage).toMatch(/id="ground-set"/);
    expect(stage).toMatch(/id="ground-clear"/);
    expect(stage).toMatch(/fetch\("\.\/mirror\/ground-target"/);
    expect(stage).toMatch(/JSON\.stringify\(\{ mode: "set", target \}\)/);
    expect(stage).toMatch(/JSON\.stringify\(\{ mode: "clear" \}\)/);
  });

  it("exposes persistent stage-only selection locking", () => {
    expect(stage).toContain('id="lock"');
    expect(stage).toMatch(/import \{ lockPatchesForSelection \} from "\.\/stage-lock\.js"/);
    expect(stage).toMatch(/function toggleStageSelectionLock\(\)/);
    expect(stage).toMatch(/const path = patches\.length === 1 \? "\/stage\/patch" : "\/stage\/patches"/);
    expect(stage).toMatch(/event\.key\.toLowerCase\(\) === "l"/);
    expect(stage).toMatch(/"delete", "lock", "detach"/);
  });

  it("labels incomplete Mirror snapshots and rejects unknown coverage", () => {
    expect(stage).toMatch(/\["complete", "truncated", "missing"\]/);
    expect(stage).toMatch(/function mirrorCoverageText\(dump\)/);
    expect(stage).toMatch(/target missing/);
    expect(stage).toMatch(/partial \/ truncated/);
    expect(stage).toMatch(/invalid mirror-sync - keeping last-good Explorer/);
  });

  it("keeps edge-only docking and the renderer adaptive", () => {
    expect(stage).toContain('href="./toolbar.css"');
    expect(readFileSync(new URL("../viewer/toolbar.css", import.meta.url), "utf8")).toMatch(/#toolbar \{[^}]*flex-wrap:\s*wrap/);
    for (const slot of ["left", "right", "top", "bottom"]) {
      expect(stage).toContain(`class="dock-slot" data-slot="${slot}"`);
    }
    expect(stage).not.toMatch(/dock-center|data-slot="center"|dockStacks\.get\("center"\)/);
    expect(stage).toMatch(/view\.resize\(\{ width, height \}\)/);
  });

  it("isolates Stage requests and events by the URL session", () => {
    expect(stage).toMatch(/const stageSession = searchParams\.get\("session"\) \|\| "default"/);
    expect(stage).toMatch(/function stageRequestUrl\(path\)/);
    expect(stage).toMatch(/url\.searchParams\.set\("session", stageSession\)/);
    expect(stage).toMatch(/fetch\(stageRequestUrl\(path\)/);
    expect(stage).toMatch(/fetch\(stageRequestUrl\("\/generations"\)/);
    expect(stage).toMatch(/fetch\(stageRequestUrl\("\/library"\)/);
    expect(stage).toMatch(/new EventSource\(stageRequestUrl\(mirrorMode \? "\/live\/events" : "\/stage\/events"\)\)/);
  });

  it("renders Library v2 buckets and user-managed categories", () => {
    for (const [id, label] of [["user", "My Library"], ["ai", "AI Library"], ["recent", "Recent"]]) {
      expect(stage).toContain(`data-library-tab="${id}">${label}`);
    }
    expect(stage).toMatch(/libraryTab === "recent" \? item\.kind === "recent" : item\.kind === "saved" && item\.origin === libraryTab/);
    expect(stage).toContain('libraryPresets.filter((item) => item.librarySource ? libraryTab === "ai" : (');
    expect(stage).toContain('libraryRecentActions.hidden = libraryTab !== "recent"');
    expect(stage).toMatch(/\[1, 2\]\.includes\(value\.version\)/);
    expect(stage).toMatch(/action: "category-create"/);
    expect(stage).toMatch(/confirm\(`Delete category/);
    expect(stage).toMatch(/action: "category-delete"/);
    expect(stage).toMatch(/category = librarySaveCategory\.value \|\| null/);
    expect(stage).toMatch(/item\.librarySource \? friendlyLabel\(preset\.name\) : preset\.name/);
  });

  it("paints library footprints first and lazily caches 3D thumbnails", () => {
    expect(stage).toMatch(/function scheduleLibraryPreview\(canvas, preset, cacheKey\)/);
    expect(stage).toMatch(/drawFlatLibraryPreview\(canvas, preset\.preview, preset\.ops\)/);
    expect(stage).toMatch(/new IntersectionObserver/);
    expect(stage).toMatch(/const libraryPreviewCache = new Map\(\)/);
    expect(stage).toContain('snapshot.getContext("2d").drawImage(canvas, 0, 0)');
    expect(stage).not.toMatch(/generationsList\.append\(card\);\s*drawLibraryPreview\(/);
  });
});
