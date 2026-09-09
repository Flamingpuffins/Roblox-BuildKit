export type ScriptSource = {
  path: string;
  dmPath?: string[];
  class?: string;
  source: string;
  currentSource?: string;
  revision?: string | number;
};

export type NormalizedScript = ScriptSource & { className: string; revision: string };

export type ScriptToolsDeps = {
  getScripts: () => Promise<unknown>;
  applyEdit: (request: { path: string; dmPath?: string[]; source: string; expectedSource: string; expectedRevision: string }) => Promise<unknown>;
  writeDocs?: (request: { path: string; content: string; generated: true }) => Promise<unknown>;
};

export const GENERATED_MARKER = "<!-- buildkit-generated: script-onboarding/v1 -->";
function asRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {};
}

function sourceItems(value: unknown): unknown[] {
  const record = asRecord(value);
  if (Array.isArray(value)) return value;
  if (Array.isArray(record.scripts)) return record.scripts;
  if (Array.isArray(record.results)) return record.results;
  return [];
}

export function normalizeScripts(value: unknown): NormalizedScript[] {
  return sourceItems(value).flatMap((item) => {
    const record = asRecord(item);
    const rawDmPath = Array.isArray(record.dmPath) && record.dmPath.every((part) => typeof part === "string") ? record.dmPath as string[] : undefined;
    const path = typeof record.path === "string" ? record.path : rawDmPath ? rawDmPath.join(".") : typeof record.fullPath === "string" ? record.fullPath : "";
    const source = typeof record.source === "string" ? record.source : typeof record.currentSource === "string" ? record.currentSource : "";
    if (!path || (typeof record.source !== "string" && typeof record.currentSource !== "string")) return [];
    const className = typeof record.class === "string" ? record.class : typeof record.className === "string" ? record.className : "ModuleScript";
    return [{ path, ...(rawDmPath ? { dmPath: rawDmPath } : {}), source, class: className, className, revision: String(record.revision ?? record.sourceRevision ?? "") }];
  }).sort((a, b) => a.path.localeCompare(b.path));
}

function identifierQuery(query: string): string {
  return query.trim().replace(/^['"`]|['"`]$/g, "");
}

function fuzzyMatch(text: string, query: string): boolean {
  let index = 0;
  const lower = text.toLowerCase();
  for (const char of query.toLowerCase()) {
    index = lower.indexOf(char, index);
    if (index < 0) return false;
    index += 1;
  }
  return true;
}

export type ScriptSearchResult = { path: string; className: string; line: number; text: string; score: number; tier: "exact" | "path" | "substring" | "fuzzy" };

export function searchScripts(scripts: readonly ScriptSource[], query: string, limit = 100): ScriptSearchResult[] {
  const q = identifierQuery(query);
  if (!q) return [];
  if (!Number.isFinite(limit) || !Number.isInteger(limit) || limit < 1) throw new Error("limit must be a positive integer");
  const lowerQ = q.toLowerCase();
  const exactIdentifier = new RegExp(`(^|[^A-Za-z0-9_])${escapeRegExp(q)}([^A-Za-z0-9_]|$)`, "i");
  const out: ScriptSearchResult[] = [];
  for (const raw of scripts) {
    const script = normalizeScripts([raw])[0];
    if (!script) continue;
    const pathLower = script.path.toLowerCase();
    const fileName = pathLower.split(/[\\/.:]/).filter(Boolean).pop() ?? pathLower;
    const pathHit = pathLower.includes(lowerQ);
    const fuzzyPath = fuzzyMatch(fileName, lowerQ);
    const lines = script.source.split(/\r?\n/);
    lines.forEach((text, index) => {
      const lower = text.toLowerCase();
      const exact = exactIdentifier.test(text);
      const substring = lower.includes(lowerQ);
      if (!exact && !substring && !pathHit && !fuzzyPath) return;
      const tier = exact ? "exact" : pathHit ? "path" : substring ? "substring" : "fuzzy";
      const base = exact ? 400 : pathHit ? 300 : substring ? 200 : 100;
      out.push({ path: script.path, className: script.className, line: index + 1, text: text.slice(0, 240), score: base + (exact ? 20 : 0) + (pathHit ? 10 : 0) - index / 100000, tier });
    });
    if (!lines.length && (pathHit || fuzzyPath)) out.push({ path: script.path, className: script.className, line: 0, text: "", score: pathHit ? 310 : 100, tier: pathHit ? "path" : "fuzzy" });
  }
  return out.sort((a, b) => b.score - a.score || a.path.localeCompare(b.path) || a.line - b.line).slice(0, Math.max(1, Math.min(500, limit)));
}

function escapeRegExp(value: string): string { return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"); }

export type ScriptEditRequest = { path: string; expectedSource: string; expectedRevision?: string | number; oldSource: string; newSource: string };
export type ScriptEditPreview = ScriptEditRequest & { nextSource: string; occurrences: number; changed: boolean; diff: { removed: string; added: string } };

export function previewScriptEdit(scripts: readonly ScriptSource[], request: ScriptEditRequest): ScriptEditPreview {
  const script = normalizeScripts(scripts).find((item) => item.path === request.path);
  if (!script) throw new Error(`script not found: ${request.path}`);
  if (request.expectedRevision !== undefined && script.revision !== String(request.expectedRevision)) throw new Error("script revision is stale; refresh before previewing this edit");
  if (script.source !== request.expectedSource) throw new Error("script source is stale; refresh before previewing this edit");
  if (!request.oldSource) throw new Error("oldSource must be non-empty");
  const occurrences = script.source.split(request.oldSource).length - 1;
  if (occurrences !== 1) throw new Error(`edit requires exactly one oldSource occurrence; found ${occurrences}`);
  const nextSource = script.source.replace(request.oldSource, () => request.newSource);
  return { ...request, nextSource, occurrences, changed: nextSource !== script.source, diff: { removed: request.oldSource, added: request.newSource } };
}

export type ScriptAnalysis = {
  scripts: Array<{ path: string; className: string; side: "client" | "server" | "shared"; lines: number }>;
  services: Array<{ service: string; paths: string[] }>;
  requires: Array<{ from: string; target: string; dynamic: boolean }>;
  remotes: Array<{ path: string; operation: string; remote: string | null; dynamic: boolean }>;
  unresolved: Array<{ path: string; kind: "require" | "remote" | "service"; text: string }>;
};

type LexedSource = { code: string; strings: Map<string, string> };

function lexSource(source: string): LexedSource {
  const strings = new Map<string, string>();
  let code = "", index = 0, token = 0;
  const addSpace = (value: string) => { code += value.replace(/[^\n]/g, " "); };
  while (index < source.length) {
    const longComment = source.slice(index).match(/^--\[(=*)\[/);
    if (longComment) {
      const close = `]${longComment[1]}]`, end = source.indexOf(close, index + longComment[0].length); const value = source.slice(index, end < 0 ? source.length : end + close.length); addSpace(value); index += value.length; continue;
    }
    if (source.startsWith("--[[", index)) {
      const end = source.indexOf("]]", index + 4); const value = source.slice(index, end < 0 ? source.length : end + 2); addSpace(value); index += value.length; continue;
    }
    if (source.startsWith("--", index)) {
      const end = source.indexOf("\n", index + 2); const value = source.slice(index, end < 0 ? source.length : end); addSpace(value); index += value.length; continue;
    }
    const longString = source.slice(index).match(/^\[(=*)\[/);
    if (longString) {
      const close = `]${longString[1]}]`, end = source.indexOf(close, index + longString[0].length); const value = source.slice(index, end < 0 ? source.length : end + close.length); const key = `__BKSTR_${token++}__`; strings.set(key, value.slice(longString[0].length, Math.max(longString[0].length, value.length - close.length))); code += key; index += value.length; continue;
    }
    const quote = source[index];
    if (quote === "\"" || quote === "'" || quote === "`") {
      const start = index++; let value = "";
      while (index < source.length) { if (source[index] === "\\") { value += source[index + 1] ?? ""; index += 2; continue; } if (source[index] === quote) { index++; break; } value += source[index++]; }
      const key = `__BKSTR_${token++}__`; if (quote !== "`" || !value.includes("{")) strings.set(key, value); code += key; if (index === start + 1) index++; continue;
    }
    code += source[index++];
  }
  return { code, strings };
}

function literalToken(value: string, strings: Map<string, string>): string | null { return strings.get(value) ?? null; }

function scriptSide(script: NormalizedScript): "client" | "server" | "shared" {
  if (script.className === "LocalScript" || /StarterPlayerScripts|StarterGui|StarterPack|ReplicatedFirst/i.test(script.path)) return "client";
  if (script.className === "Script" || /ServerScriptService|ServerStorage/i.test(script.path)) return "server";
  return "shared";
}

export function analyzeScripts(input: readonly ScriptSource[]): ScriptAnalysis {
  const scripts = normalizeScripts(input);
  const services = new Map<string, Set<string>>();
  const requires: ScriptAnalysis["requires"] = [];
  const remotes: ScriptAnalysis["remotes"] = [];
  const unresolved: ScriptAnalysis["unresolved"] = [];
  for (const script of scripts) {
    const lexed = lexSource(script.source);
    for (const match of lexed.code.matchAll(/GetService\s*\(\s*([^)]*)\)/g)) {
      const argument = match[1].trim(); const service = literalToken(argument, lexed.strings);
      if (service) (services.get(service) ?? services.set(service, new Set()).get(service)!).add(script.path);
      else unresolved.push({ path: script.path, kind: "service", text: argument || "GetService(...)" });
    }
    for (const match of lexed.code.matchAll(/\brequire\s*\(([^)]*)\)/g)) {
      const arg = match[1].trim();
      const literal = literalToken(arg, lexed.strings);
      const staticTarget = /^(?:script(?:\.Parent|:WaitForChild\([^)]*\)|\.[A-Za-z_][A-Za-z0-9_]*)+)$/.test(arg) || literal !== null;
      if (staticTarget) requires.push({ from: script.path, target: literal ?? arg, dynamic: false });
      else { requires.push({ from: script.path, target: arg, dynamic: true }); unresolved.push({ path: script.path, kind: "require", text: arg || "require(...)" }); }
    }
    const remoteNames = new Map<string, string | null>();
    for (const match of lexed.code.matchAll(/(?:local\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*[^\n]*(?:WaitForChild|FindFirstChild)\s*\(\s*([^)]*)\)/g)) {
      const arg = match[2].trim();
      remoteNames.set(match[1], literalToken(arg, lexed.strings));
    }
    for (const match of lexed.code.matchAll(/([A-Za-z_][A-Za-z0-9_]*)(?:\.[A-Za-z_][A-Za-z0-9_]*)?\s*:\s*(FireServer|FireClient|OnServerEvent|OnClientEvent|InvokeServer|InvokeClient|OnServerInvoke|OnClientInvoke)\b/g)) {
      const remote = remoteNames.get(match[1]) ?? null;
      remotes.push({ path: script.path, operation: match[2], remote, dynamic: remote === null });
      if (!remote) unresolved.push({ path: script.path, kind: "remote", text: match[1] });
    }
    for (const match of lexed.code.matchAll(/([A-Za-z_][A-Za-z0-9_]*)\.(OnServerEvent|OnClientEvent)\s*:\s*(Connect|ConnectParallel)/g)) {
      const remote = remoteNames.get(match[1]) ?? null;
      remotes.push({ path: script.path, operation: match[2], remote, dynamic: remote === null });
      if (!remote) unresolved.push({ path: script.path, kind: "remote", text: match[1] });
    }
    for (const match of lexed.code.matchAll(/([A-Za-z_][A-Za-z0-9_]*)\.(OnServerInvoke|OnClientInvoke)\s*=/g)) {
      const remote = remoteNames.get(match[1]) ?? null;
      remotes.push({ path: script.path, operation: match[2], remote, dynamic: remote === null });
      if (!remote) unresolved.push({ path: script.path, kind: "remote", text: match[1] });
    }
  }
  return { scripts: scripts.map((script) => ({ path: script.path, className: script.className, side: scriptSide(script), lines: script.source.split(/\r?\n/).length })), services: [...services.entries()].map(([service, paths]) => ({ service, paths: [...paths].sort() })).sort((a, b) => a.service.localeCompare(b.service)), requires, remotes, unresolved };
}

export function renderOnboardingMarkdown(analysis: ScriptAnalysis): string {
  const lines = [GENERATED_MARKER, "# Script architecture", "", `Generated from ${analysis.scripts.length} synced script(s). Dynamic references are intentionally unresolved.`, "", "## Script tree", "", ...analysis.scripts.map((script) => `- \`${script.path}\` — ${script.className}, ${script.side}, ${script.lines} lines`), "", "## Services", "", ...analysis.services.map((entry) => `- **${entry.service}**: ${entry.paths.map((path) => `\`${path}\``).join(", ")}`), "", "## Requires", "", ...analysis.requires.map((entry) => `- \`${entry.from}\` → \`${entry.target}\`${entry.dynamic ? " (unresolved dynamic reference)" : ""}`), "", "## Remotes", "", ...analysis.remotes.map((entry) => `- \`${entry.path}\`: ${entry.operation}${entry.remote ? ` — \`${entry.remote}\`` : " — unresolved remote name"}`), "", "## Unresolved references", "", ...(analysis.unresolved.length ? analysis.unresolved.map((entry) => `- ${entry.kind}: \`${entry.path}\` — \`${entry.text}\``) : ["- None detected."]), ""];
  return lines.join("\n");
}

export function canOverwriteGeneratedMarkdown(existing: string | null | undefined): boolean { return !existing || existing.startsWith(GENERATED_MARKER); }
export function validateDocsPath(value: unknown): string {
  if (typeof value !== "string" || value.length > 2048 || !/\.md$/i.test(value) || !(/^[A-Za-z]:[\\/]/.test(value) || value.startsWith("/")) || value.split(/[\\/]/).includes("..") || /[\x00-\x1f]/.test(value)) throw new Error("docs path must be an absolute project .md path without ..");
  return value;
}

export function createScriptTools(deps: ScriptToolsDeps) {
  let applyTail: Promise<unknown> = Promise.resolve();
  const load = async () => normalizeScripts(await deps.getScripts());
  const state = async () => { const scripts = await load(); return { connected: true, scripts, analysis: analyzeScripts(scripts) }; };
  const apply = async (request: ScriptEditRequest & { confirm?: boolean }) => {
    if (request.confirm !== true) throw new Error("edit requires confirm:true after preview");
    const run = applyTail.then(async () => {
      const scripts = await load();
      const preview = previewScriptEdit(scripts, request);
      const current = scripts.find((script) => script.path === request.path);
      return deps.applyEdit({ path: request.path, ...(current?.dmPath ? { dmPath: current.dmPath } : {}), source: preview.nextSource, expectedSource: request.expectedSource, expectedRevision: String(request.expectedRevision ?? "") });
    });
    applyTail = run.then(() => undefined, () => undefined);
    return run;
  };
  const tools = {
    rbx_script_search: async (args: { query: string; limit?: number }) => ({ results: searchScripts(await load(), args.query, args.limit ?? 100) }),
    rbx_system_inspect: async () => ({ analysis: (await state()).analysis }),
    rbx_script_edit_preview: async (args: ScriptEditRequest) => ({ preview: previewScriptEdit(await load(), args) }),
    rbx_script_edit_apply: apply,
    rbx_onboarding_docs: async (args: { path: string; existing?: string | null }) => {
      if (!deps.writeDocs) throw new Error("docs writer is not connected");
      validateDocsPath(args.path);
      if (!canOverwriteGeneratedMarkdown(args.existing)) throw new Error("refusing to overwrite a non-generated markdown file");
      const content = renderOnboardingMarkdown((await state()).analysis);
      return deps.writeDocs({ path: args.path, content, generated: true });
    },
  };
  const route = async (method: string, pathname: string, body: any = {}) => {
    if (method === "GET" && pathname === "/scripts/state") { try { return await state(); } catch (error) { return { connected: false, scripts: [], error: error instanceof Error ? error.message : String(error) }; } }
    if (method === "POST" && pathname === "/scripts/search") return tools.rbx_script_search(body);
    if (method === "POST" && pathname === "/scripts/inspect") return tools.rbx_system_inspect();
    if (method === "POST" && pathname === "/scripts/edit/preview") return tools.rbx_script_edit_preview(body);
    if (method === "POST" && pathname === "/scripts/edit/apply") return tools.rbx_script_edit_apply(body);
    if (method === "POST" && pathname === "/scripts/docs") return tools.rbx_onboarding_docs(body);
    throw new Error("unknown script tools route");
  };
  return { load, state, route, tools };
}
