import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
import { expect, it } from "vitest";

it("ignores older action snapshots and cancels interaction drafts when the server document changes", () => {
  const source = readFileSync(new URL("../viewer/ui.js", import.meta.url), "utf8");
  const accept = source.slice(source.indexOf("function acceptSnapshot("), source.indexOf("async function requestJson("));
  const context: any = {
    snapshotOf: (value: unknown) => value, serverRevision: 3,
    serverDocument: { name: "current" }, serverTheme: null, serverState: {}, serverRuntime: null,
    jsonKey: JSON.stringify, documentDirty: false, interactionDraft: {},
    closeInteractionEditor: () => { context.interactionDraft = null; },
    editingConnectionId: null, connectionLink: null, connectionDraft: {},
    pendingExplorerMove: null, validateDocument: () => {}, reconcileEditorHiddenNodes: () => {},
    editorHasFocus: () => false, ui: { documentEditor: {}, documentErrors: {} },
    pretty: JSON.stringify, draftDocument: null, stateDirty: false,
    renderPreview: () => {}, updateUi: () => {}, renderedDocumentKey: "", nodeElements: new Map(),
  };
  runInNewContext(`${accept}\nthis.acceptSnapshot = acceptSnapshot;`, context);
  expect(context.acceptSnapshot({ revision: 2, document: { name: "stale" } }, { source: "action", forceDocument: true })).toBe(false);
  expect(context.serverRevision).toBe(3);
  expect(context.serverDocument.name).toBe("current");
  expect(context.acceptSnapshot({ revision: 4, document: { name: "new" } })).toBe(true);
  expect(context.interactionDraft).toBeNull();
  expect(context.serverDocument.name).toBe("new");
});
