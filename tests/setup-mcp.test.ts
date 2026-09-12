import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, expect, it, vi } from "vitest";
import { defaultSkillsDirectory, parseOptions, registerServer, setup, updateCodexServerPath } from "../scripts/setup-mcp.mjs";

const roots = [];
afterEach(() => { for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true }); });
function fixture() {
  const root = mkdtempSync(path.join(os.tmpdir(), "buildkit-setup-test-")); roots.push(root);
  const home = path.join(root, "user"), configHome = path.join(home, ".codex");
  mkdirSync(configHome, { recursive: true });
  return { root, home, configHome, env: { CODEX_HOME: configHome }, log: vi.fn() };
}
const success = (value = "") => ({ status: 0, stdout: value, stderr: "" });

it("defaults to a client-neutral install and rejects typo/conflicting setup options", () => {
  const scripts = JSON.parse(readFileSync(fileURLToPath(new URL('../package.json', import.meta.url)), 'utf8')).scripts;
  expect(scripts.build).toContain('gen-rbxmx.mjs --no-install'); // setup must back up before replacing an installed plugin.
  expect(parseOptions([]).client).toBe("generic");
  expect(parseOptions(["--client", "codex", "--dry-run"]).print).toBe(true);
  for (const args of [["--client", "other"], ["--skills"], ["--skills", ""], ["--no-skills", "--skills", "building"], ["--no-plugin", "--plugin-dir", "somewhere"], ["--bogus"]]) {
    expect(() => parseOptions(args)).toThrow();
  }
});

it("uses one existing Codex skill directory instead of creating a duplicate legacy copy", () => {
  const { home, env } = fixture();
  expect(defaultSkillsDirectory("codex", home, env)).toBe(path.join(home, ".agents", "skills"));
  const legacy = path.join(env.CODEX_HOME, "skills", "buildkit-testing");
  mkdirSync(legacy, { recursive: true }); writeFileSync(path.join(legacy, "SKILL.md"), "existing");
  expect(defaultSkillsDirectory("codex", home, env)).toBe(path.dirname(legacy));
  const modern = path.join(home, ".agents", "skills", "buildkit");
  mkdirSync(modern, { recursive: true }); writeFileSync(path.join(modern, "SKILL.md"), "existing");
  expect(() => defaultSkillsDirectory("codex", home, env)).toThrow("multiple Codex locations");
});

it("registers a missing Codex server once and leaves a matching entry unchanged", () => {
  const context = fixture(), entry = path.join(context.root, "dist", "index.js");
  let registered = false;
  const run = vi.fn((_command, args) => {
    if (args[1] === "get") return registered ? success(JSON.stringify({ transport: { type: "stdio", command: process.execPath, args: [entry] } })) : { status: 1, stdout: "", stderr: "Error: No MCP server named 'roblox-buildkit' found." };
    registered = true; return success();
  });
  registerServer({ ...context, client: "codex", entry, run });
  registerServer({ ...context, client: "codex", entry, run });
  expect(run.mock.calls.filter(([, args]) => args[1] === "add")).toHaveLength(1);
  expect(run.mock.calls[1][1]).toEqual(["mcp", "add", "roblox-buildkit", "--", process.execPath, entry]);
});

it("updates a moved Codex checkout while preserving env, timeouts, comments, and other servers", () => {
  const context = fixture(), config = path.join(context.configHome, "config.toml");
  const original = '# user comment\nmodel = "existing"\n[mcp_servers.roblox-buildkit]\ncommand = "node"\nargs = [\n  "old path", # previous checkout\n]\ntool_timeout_sec = 95\nenabled = false\n[mcp_servers.roblox-buildkit.env]\nBUILDKIT_PORT = "44555"\n[mcp_servers.other]\ncommand = "other"\nargs = ["keep"]\n';
  writeFileSync(config, original);
  const entry = path.join(context.root, "new checkout", "dist", "index.js");
  const run = vi.fn(() => success(JSON.stringify({ transport: { type: "stdio", command: "node", args: ["old path"] } })));
  registerServer({ ...context, client: "codex", entry, run });
  expect(run).toHaveBeenCalledTimes(1); // CLI add would erase the per-server settings.
  const updated = readFileSync(config, "utf8");
  expect(updated).toBe(original.replace('command = "node"\nargs = [\n  "old path", # previous checkout\n]\n', `command = ${JSON.stringify(process.execPath)}\nargs = ${JSON.stringify([entry])}\n`));
  const backup = readdirSync(context.configHome).find(name => name.startsWith("config.toml.buildkit-backup-"));
  expect(readFileSync(path.join(context.configHome, backup), "utf8")).toBe(original);
});

it("does not confuse TOML strings, comments, nested tables, or quoted keys with server fields", () => {
  const original = 'notes = """\n[mcp_servers.roblox-buildkit]\ncommand = "not a command"\n"""\n[mcp_servers."roblox-buildkit"] # real\n"command" = "node" # old\n\'args\' = ["old #path"]\n[mcp_servers.roblox-buildkit.env]\nargs = "not arguments"\n';
  const updated = updateCodexServerPath(original, "runtime", "new");
  expect(updated).toContain('command = "not a command"');
  expect(updated).toContain('command = "runtime"\nargs = ["new"]\n');
  expect(updated).toContain('args = "not arguments"');
  expect(updateCodexServerPath('[mcp_servers.roblox-buildkit]', "node", "entry")).toBe('[mcp_servers.roblox-buildkit]\ncommand = "node"\nargs = ["entry"]\n');
  expect(() => updateCodexServerPath('mcp_servers.roblox-buildkit = { command = "node" }', "node", "entry")).toThrow("standard user MCP table");
});

it("does not mutate configuration after CLI errors or unexpected existing transport", () => {
  const context = fixture();
  for (const response of [{ status: 1, stdout: "", stderr: "Failed to parse config.toml" }, success("invalid json"), success(JSON.stringify({ transport: { type: "streamable_http", url: "https://example.test" } }))]) {
    const run = vi.fn(() => response);
    expect(() => registerServer({ ...context, client: "codex", entry: "entry", run })).toThrow();
    expect(run).toHaveBeenCalledTimes(1);
    expect(readdirSync(context.configHome)).toEqual([]);
  }
});

it("dry run resolves dependency closure but never calls the CLI or writes skills/config", () => {
  const context = fixture();
  mkdirSync(path.join(context.root, "dist")); writeFileSync(path.join(context.root, "dist", "index.js"), "");
  cpSync(fileURLToPath(new URL("../skills", import.meta.url)), path.join(context.root, "skills"), { recursive: true });
  const run = vi.fn(() => { throw new Error("must not invoke CLI"); });
  const result = setup(["--client", "codex", "--skills", "roblox-building", "--print"], { ...context, run });
  expect(result.names).toContain("buildkit-mirror");
  expect(run).not.toHaveBeenCalled();
  expect(existsSync(result.destination)).toBe(false);
  expect(readdirSync(context.configHome)).toEqual([]);
});

it("updates skills even when MCP registration is already current", () => {
  const context = fixture(), entry = path.join(context.root, "dist", "index.js");
  mkdirSync(path.dirname(entry)); writeFileSync(entry, "");
  cpSync(fileURLToPath(new URL("../skills", import.meta.url)), path.join(context.root, "skills"), { recursive: true });
  const run = vi.fn(() => success(JSON.stringify({ transport: { type: "stdio", command: "node", args: [entry] } })));
  const result = setup(["--client", "codex", "--skills", "roblox-building", "--no-plugin"], { ...context, run });
  expect(run).toHaveBeenCalledTimes(1);
  expect(existsSync(path.join(result.destination, "buildkit-mirror", "SKILL.md"))).toBe(true);
  expect(readFileSync(path.join(result.destination, "roblox-building", "SKILL.md"))).toEqual(readFileSync(path.join(context.root, "skills", "roblox-building", "SKILL.md")));
});

it("installs skills and the checked Studio plugin for any client without calling an agent CLI", () => {
  const context = fixture(), repo = fileURLToPath(new URL('..', import.meta.url));
  mkdirSync(path.join(context.root, 'dist')); writeFileSync(path.join(context.root, 'dist', 'index.js'), '');
  for (const folder of ['skills', 'plugin']) cpSync(path.join(repo, folder), path.join(context.root, folder), { recursive: true });
  mkdirSync(path.join(context.root, 'viewer'));
  cpSync(path.join(repo, 'viewer', 'vfx-runtime.luau'), path.join(context.root, 'viewer', 'vfx-runtime.luau'));
  const pluginDir = path.join(context.home, 'studio-plugins'); mkdirSync(pluginDir);
  writeFileSync(path.join(pluginDir, 'BuildKitPlugin.rbxmx'), 'previous plugin');
  writeFileSync(path.join(pluginDir, 'OtherPlugin.rbxmx'), 'unrelated');
  const run = vi.fn(() => { throw new Error('generic setup must not invoke an agent CLI'); });
  const args = ['--plugin-dir', pluginDir, '--skills', 'roblox-building'];
  const preview = setup([...args, '--print'], { ...context, run });
  expect(readFileSync(path.join(pluginDir, 'BuildKitPlugin.rbxmx'), 'utf8')).toBe('previous plugin');
  expect(existsSync(preview.destination)).toBe(false);
  const result = setup(args, { ...context, run });
  expect(run).not.toHaveBeenCalled();
  expect(result.config.mcpServers['roblox-buildkit'].args).toEqual([path.join(context.root, 'dist', 'index.js')]);
  expect(readFileSync(path.join(pluginDir, 'BuildKitPlugin.rbxmx'))).toEqual(readFileSync(path.join(repo, 'plugin', 'BuildKitPlugin.rbxmx')));
  expect(readFileSync(path.join(pluginDir, 'OtherPlugin.rbxmx'), 'utf8')).toBe('unrelated');
  expect(existsSync(path.join(result.destination, 'buildkit-mirror', 'SKILL.md'))).toBe(true);
  const backups = readdirSync(context.home).filter(name => name.startsWith('.buildkit-plugin-backup-'));
  expect(backups).toHaveLength(1);
  expect(readFileSync(path.join(context.home, backups[0], 'BuildKitPlugin.rbxmx'), 'utf8')).toBe('previous plugin');
  setup(args, { ...context, run });
  expect(readdirSync(context.home).filter(name => name.startsWith('.buildkit-plugin-backup-'))).toEqual(backups);
});
