import { describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import puppeteer from "puppeteer";
import { analyzeScripts, canOverwriteGeneratedMarkdown, createScriptTools, previewScriptEdit, renderOnboardingMarkdown, searchScripts, validateDocsPath } from "../src/script-tools.js";

const scripts = [
  { path: "ServerScriptService/Main.server.luau", class: "Script", revision: 3, source: 'local ReplicatedStorage = game:GetService("ReplicatedStorage")\nlocal Remote = script.Parent:WaitForChild("Ping")\nRemote:FireClient(player)\nlocal M = require(script.Parent.Module)' },
  { path: "StarterPlayerScripts/Hud.client.luau", class: "LocalScript", revision: 4, source: 'local Remote = game:GetService("ReplicatedStorage"):WaitForChild(makeName())\nRemote.OnClientEvent:Connect(function() end)\nlocal M = require(getModule())' },
];

describe("script tools", () => {
  it("ranks exact text ahead of path and fuzzy matches", () => {
    const result = searchScripts(scripts, "FireClient");
    expect(result[0]).toMatchObject({ path: scripts[0].path, tier: "exact", line: 3 });
  });

  it("refuses stale or ambiguous targeted edits", () => {
    expect(() => previewScriptEdit(scripts, { path: scripts[0].path, expectedSource: "wrong", oldSource: "Remote", newSource: "Event", expectedRevision: 3 })).toThrow(/stale/);
    expect(() => previewScriptEdit([{ ...scripts[0], source: "x x" }], { path: scripts[0].path, expectedSource: "x x", oldSource: "x", newSource: "y" })).toThrow(/exactly one/);
  });

  it("reports client/server, services, remotes and dynamic uncertainty", () => {
    const report = analyzeScripts(scripts);
    expect(report.scripts.map((entry) => entry.side)).toEqual(["server", "client"]);
    expect(report.services).toEqual([{ service: "ReplicatedStorage", paths: [scripts[0].path, scripts[1].path] }]);
    expect(report.unresolved.some((entry) => entry.kind === "require")).toBe(true);
    expect(report.unresolved.some((entry) => entry.kind === "remote")).toBe(true);
  });

  it("skips comments and strings, and recognizes invoke assignments", () => {
    const report = analyzeScripts([{ path: "ServerScriptService/Remote.server.luau", class: "Script", source: '-- game:GetService("Fake")\nlocal Remote = folder:WaitForChild("Ping")\nRemote.OnServerInvoke = function() end\nlocal text = "game:GetService(\\\"Fake\\\")"' }]);
    expect(report.services).toEqual([]);
    expect(report.remotes).toEqual([{ path: "ServerScriptService/Remote.server.luau", operation: "OnServerInvoke", remote: "Ping", dynamic: false }]);
  });

  it("accepts bounded plugin snapshots and treats replacement text literally", () => {
    const result = previewScriptEdit([{ dmPath: ["ServerScriptService", "Main"], currentSource: "return old", class: "Script", source: "return old" }], { path: "ServerScriptService.Main", expectedSource: "return old", oldSource: "old", newSource: "$&-$1" });
    expect(result.nextSource).toBe("return $&-$1");
    expect(validateDocsPath("C:/project/docs/ARCH.md")).toBe("C:/project/docs/ARCH.md");
    expect(() => validateDocsPath("docs/ARCH.md")).toThrow();
    expect(() => validateDocsPath("../ARCH.md")).toThrow();
  });

  it("generates docs and only overwrites generated markdown", () => {
    const doc = renderOnboardingMarkdown(analyzeScripts(scripts));
    expect(doc).toContain("<!-- buildkit-generated: script-onboarding/v1 -->");
    expect(canOverwriteGeneratedMarkdown(doc)).toBe(true);
    expect(canOverwriteGeneratedMarkdown("# human notes")).toBe(false);
  });

  it("serializes applies and requires explicit confirmation", async () => {
    const applyEdit = vi.fn(async (request) => request);
    const tools = createScriptTools({ getScripts: async () => scripts, applyEdit });
    await expect(tools.tools.rbx_script_edit_apply({ path: scripts[0].path, expectedSource: scripts[0].source, oldSource: "FireClient", newSource: "FireServer" })).rejects.toThrow(/confirm/);
    await tools.tools.rbx_script_edit_apply({ path: scripts[0].path, expectedSource: scripts[0].source, expectedRevision: 3, oldSource: "FireClient", newSource: "FireServer", confirm: true });
    expect(applyEdit).toHaveBeenCalledTimes(1);
  });

  it("smoke-tests the native browser panel search, edit confirm, and docs actions", async () => {
    const browser = await puppeteer.launch({ headless: true, args: ["--no-sandbox", "--disable-setuid-sandbox"] });
    try {
      const page = await browser.newPage();
      const source = readFileSync(new URL("../viewer/script-tools.js", import.meta.url), "utf8");
      const moduleUrl = `data:text/javascript;charset=utf-8,${encodeURIComponent(`${source}\nwindow.__mountScriptToolsPanel = mountScriptToolsPanel;`)}`;
      await page.setContent(`<script type="module" src="${moduleUrl}"></script>`);
      await page.waitForFunction(() => typeof window.__mountScriptToolsPanel === "function");
      const result = await page.evaluate(async (url) => {
        const calls: string[] = [];
        const script = { path: "ServerScriptService/Main", source: "return old", revision: "hash" };
        const analysis = { scripts: [{ path: script.path, className: "Script", side: "server", lines: 1 }], services: [], requires: [], remotes: [], unresolved: [] };
        const fetchImpl = async (endpoint, options) => {
          calls.push(`${options?.method || "GET"} ${endpoint}`);
          if (endpoint === "/scripts/state") return { ok: true, json: async () => ({ connected: true, scripts: [script], analysis }) };
          if (endpoint === "/scripts/search") return { ok: true, json: async () => ({ results: [{ path: script.path, line: 1, text: "return old", score: 420, tier: "exact" }] }) };
          if (endpoint === "/scripts/edit/preview") return { ok: true, json: async () => ({ preview: { occurrences: 1 } }) };
          if (endpoint === "/scripts/edit/apply") return { ok: true, json: async () => ({ ok: true }) };
          return { ok: true, json: async () => ({ path: "docs/ARCH.md" }) };
        };
        const mountScriptToolsPanel = window.__mountScriptToolsPanel;
        const panel = mountScriptToolsPanel({ document, fetchImpl });
        document.body.append(panel);
        await new Promise((resolve) => setTimeout(resolve, 20));
        panel.querySelector("[data-query]").value = "old";
        panel.querySelector("[data-search]").click();
        await new Promise((resolve) => setTimeout(resolve, 20));
        panel.querySelector(".script-tools-result-button").click();
        panel.querySelector("[data-new]").value = "new";
        panel.querySelector("[data-preview-edit]").click();
        await new Promise((resolve) => setTimeout(resolve, 20));
        panel.querySelector("[data-new]").value = "changed after preview";
        panel.querySelector("[data-new]").dispatchEvent(new Event("input"));
        if (!panel.querySelector("[data-confirm-edit]").hidden) throw new Error("Edited preview remained confirmable");
        panel.querySelector("[data-confirm-edit]").click();
        if (calls.includes("POST /scripts/edit/apply")) throw new Error("Applied stale preview");
        // A result from the previous editor must not authorize the new editor.
        panel.querySelector("[data-preview-edit]").click();
        panel.querySelector(".script-tools-result-button").click();
        await new Promise((resolve) => setTimeout(resolve, 20));
        if (!panel.querySelector("[data-confirm-edit]").hidden) throw new Error("Old editor preview leaked into new selection");
        panel.querySelector("[data-new]").value = "new";
        panel.querySelector("[data-preview-edit]").click();
        await new Promise((resolve) => setTimeout(resolve, 20));
        panel.querySelector("[data-confirm-edit]").click();
        panel.querySelector("[data-confirm-edit]").click();
        panel.querySelector("[data-docs]").click();
        await new Promise((resolve) => setTimeout(resolve, 20));
        return { calls, tables: panel.querySelectorAll("table").length, editor: panel.querySelector("[data-editor]").textContent };
      }, moduleUrl);
      expect(result.tables).toBeGreaterThan(2);
      expect(result.calls.filter((call) => call === "POST /scripts/edit/apply")).toHaveLength(1);
      expect(result.calls).toEqual(expect.arrayContaining(["POST /scripts/search", "POST /scripts/edit/preview", "POST /scripts/edit/apply", "POST /scripts/docs"]));
    } finally { await browser.close(); }
  }, 30_000);
});
