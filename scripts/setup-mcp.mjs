import { existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, renameSync, rmdirSync, writeFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { installSkills, validateSkills } from "./skill-package.mjs";
import { checkPluginArtifact } from "./gen-rbxmx.mjs";

const ROOT = fileURLToPath(new URL("..", import.meta.url));
const NAME = "roblox-buildkit";

export function parseOptions(argv) {
  const result = { client: "generic", print: false, skills: undefined, skillsDir: undefined, noSkills: false, noPlugin: false, pluginDir: undefined };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--print" || arg === "--dry-run") result.print = true;
    else if (arg === "--no-skills") result.noSkills = true;
    else if (arg === "--no-plugin") result.noPlugin = true;
    else if (["--client", "--skills", "--skills-dir", "--plugin-dir"].includes(arg)) {
      const value = argv[++i];
      if (!value || value.startsWith("--")) throw new Error(`Missing value for ${arg}`);
      if (arg === "--client") result.client = value;
      else if (arg === "--skills") result.skills = value.split(",").filter(Boolean);
      else if (arg === "--plugin-dir") result.pluginDir = path.resolve(value);
      else result.skillsDir = path.resolve(value);
    } else throw new Error(`Unknown setup option: ${arg}`);
  }
  if (!["generic", "claude", "codex"].includes(result.client)) throw new Error("--client must be generic, claude or codex");
  if (result.skills?.length === 0 || (result.noSkills && (result.skills || result.skillsDir))) throw new Error("Choose --no-skills or a skill selection, not both");
  if (result.noPlugin && result.pluginDir) throw new Error("Choose --no-plugin or --plugin-dir, not both");
  return result;
}

export function defaultSkillsDirectory(client, home = os.homedir(), env = process.env) {
  if (client === "claude") return path.join(home, ".claude", "skills");
  if (client === "generic") return path.join(home, ".agents", "skills");
  const candidates = [...new Set([path.join(home, ".agents", "skills"), path.join(env.CODEX_HOME || path.join(home, ".codex"), "skills")])];
  const existing = candidates.filter(directory => existsSync(directory) && readdirSync(directory).some(name =>
    (name === "buildkit" || name.startsWith("buildkit-") || ["roblox-building", "roblox-gui", "roblox-build-subagents", "roblox-extreme-quality"].includes(name)) && existsSync(path.join(directory, name, "SKILL.md"))));
  if (existing.length > 1) throw new Error("BuildKit skills exist in multiple Codex locations. Use --skills-dir to update the intended installation and review duplicate copies.");
  return existing[0] ?? candidates[0];
}

function samePath(left, right) {
  if (typeof left !== "string" || typeof right !== "string") return false;
  const normalize = value => process.platform === "win32" ? path.normalize(value).toLowerCase() : path.normalize(value);
  return normalize(left) === normalize(right);
}

// Split TOML into logical statements without mistaking arrays, quoted newlines,
// comments, or table-looking string contents for a new table. Only normal server
// tables are edited; unfamiliar inline/dotted representations fail untouched.
function statements(source) {
  const result = [];
  let start = 0, quote = "", triple = false, depth = 0, comment = false;
  for (let i = 0; i < source.length; i++) {
    const char = source[i];
    if (comment && char !== "\n") continue;
    if (!quote && char === "#") { comment = true; continue; }
    if (quote) {
      if (quote === '"' && char === "\\") { i++; continue; }
      if (char === quote && (!triple || source.slice(i, i + 3) === quote.repeat(3))) {
        if (triple) i += 2;
        quote = ""; triple = false;
      }
      continue;
    }
    if (char === '"' || char === "'") {
      quote = char; triple = source.slice(i, i + 3) === char.repeat(3);
      if (triple) i += 2;
    } else if (char === "[" || char === "{") depth++;
    else if (char === "]" || char === "}") depth--;
    else if (char === "\n" && depth === 0) {
      result.push({ start, end: i + 1, text: source.slice(start, i + 1) });
      start = i + 1;
    }
    if (char === "\n") comment = false;
  }
  if (quote || depth !== 0) throw new Error("Cannot safely update incomplete MCP configuration");
  if (start < source.length) result.push({ start, end: source.length, text: source.slice(start) });
  return result;
}

export function updateCodexServerPath(source, command, entry) {
  const table = /^\s*\[\s*(?:mcp_servers|"mcp_servers"|'mcp_servers')\s*\.\s*(?:roblox-buildkit|"roblox-buildkit"|'roblox-buildkit')\s*\]\s*(?:#[^\r\n]*)?\r?\n?$/;
  let active = false, header = null;
  const replacements = [], found = new Set();
  for (const statement of statements(source)) {
    if (/^\s*\[/.test(statement.text)) {
      active = table.test(statement.text);
      if (active) {
        if (header) throw new Error("Duplicate BuildKit MCP tables; configuration was not changed");
        header = statement;
      }
      continue;
    }
    if (!active) continue;
    const key = statement.text.match(/^\s*(command|args|"command"|"args"|'command'|'args')\s*=/)?.[1]?.replace(/["']/g, "");
    if (!key) continue;
    if (found.has(key)) throw new Error(`Duplicate MCP ${key}; configuration was not changed`);
    found.add(key);
    replacements.push({ ...statement, value: `${key} = ${JSON.stringify(key === "command" ? command : [entry])}\n` });
  }
  if (!header) throw new Error("BuildKit is not in a standard user MCP table. Update its command/args in the owning configuration; setup left it untouched.");
  const missing = ["command", "args"].filter(key => !found.has(key));
  if (missing.length) replacements.push({ start: header.end, end: header.end, value: `${header.text.endsWith("\n") ? "" : "\n"}${missing.map(key => `${key} = ${JSON.stringify(key === "command" ? command : [entry])}`).join("\n")}\n` });
  return replacements.sort((a, b) => b.start - a.start).reduce((text, edit) => text.slice(0, edit.start) + edit.value + text.slice(edit.end), source);
}

function runChecked(run, command, args, options) {
  const result = run(command, args, options);
  if (result.error) throw result.error;
  if (result.status !== 0) throw new Error(`${command} ${args.slice(0, 3).join(" ")} failed: ${result.stderr || result.stdout || result.status}`);
  return result;
}

export function registerServer({ client, entry, home = os.homedir(), env = process.env, run = spawnSync, log = console.log }) {
  const configHome = env.CODEX_HOME || path.join(home, ".codex");
  const options = { encoding: "utf8", env, cwd: home, windowsHide: true };
  const getArgs = ["mcp", "get", NAME, ...(client === "codex" ? ["--json"] : [])];
  const current = run(client, getArgs, options);
  if (current.error) {
    if (current.error.code === "ENOENT") throw new Error(`${client} was not found on PATH. Install its CLI, then rerun setup (use --print to preview).`);
    throw current.error;
  }
  if (client === "codex") {
    if (current.status === 0) {
      let parsed;
      try { parsed = JSON.parse(current.stdout); } catch { throw new Error("Codex returned invalid MCP JSON; configuration was not changed"); }
      const transport = parsed.transport;
      if (transport?.type !== "stdio") throw new Error(`${NAME} uses a non-stdio transport; setup left that configuration untouched`);
      if ((samePath(transport.command, process.execPath) || transport.command === "node") && transport.args?.length === 1 && samePath(transport.args[0], entry)) {
        log(`${NAME} is already registered at ${entry}`); return;
      }
      const config = path.join(configHome, "config.toml");
      const before = readFileSync(config, "utf8");
      const after = updateCodexServerPath(before, process.execPath, entry);
      const backup = `${config}.buildkit-backup-${Date.now()}`;
      writeFileSync(backup, before, { flag: "wx", mode: 0o600 });
      if (readFileSync(config, "utf8") !== before) throw new Error("Codex configuration changed during setup; rerun setup");
      writeFileSync(config, after);
      log(`Updated ${NAME} path; retained other settings. Backup: ${backup}`);
      return;
    }
    if (!/No MCP server named ['"]roblox-buildkit['"] found/.test(current.stderr ?? "")) {
      throw new Error(`Cannot inspect Codex configuration: ${current.stderr || current.stdout || current.status}`);
    }
    runChecked(run, client, ["mcp", "add", NAME, "--", process.execPath, entry], options);
  } else {
    const currentText = `${current.stdout ?? ""}\n${current.stderr ?? ""}`;
    if (current.status === 0 && currentText.replaceAll("\\", "/").includes(entry.replaceAll("\\", "/"))) {
      log(`${NAME} is already registered at ${entry}`); return;
    }
    if (current.status === 0) {
      if (!/Scope:\s*User config/i.test(currentText)) throw new Error("BuildKit is registered outside Claude user scope; update the owning configuration");
      runChecked(run, client, ["mcp", "remove", NAME, "--scope", "user"], options);
    } else if (!/(?:No MCP server|not found|does not exist)/i.test(currentText)) throw new Error(`Cannot inspect Claude configuration: ${currentText}`);
    runChecked(run, client, ["mcp", "add", "--scope", "user", NAME, "--", process.execPath, entry], options);
  }
  log(`Registered ${NAME} at ${entry}`);
}

export function setup(argv, { root = ROOT, home = os.homedir(), env = process.env, platform = process.platform, run = spawnSync, log = console.log } = {}) {
  const options = parseOptions(argv);
  const entry = path.join(root, "dist", "index.js");
  if (!existsSync(entry)) throw new Error("dist/index.js is missing. Run `npm run build` first.");
  const source = path.join(root, "skills");
  const { names } = validateSkills(source, options.skills);
  const destination = options.noSkills ? null : (options.skillsDir ?? defaultSkillsDirectory(options.client, home, env));
  const pluginDir = options.noPlugin ? null : (options.pluginDir ?? (platform === "win32" ? path.join(env.LOCALAPPDATA || path.join(home, "AppData", "Local"), "Roblox", "Plugins") : platform === "darwin" ? path.join(home, "Documents", "Roblox", "Plugins") : null));
  const config = { mcpServers: { [NAME]: { command: process.execPath, args: [entry] } } };
  if (options.client === "generic") {
    log("Add this local stdio server to your MCP client's configuration (adapt the enclosing key if required):");
    log(JSON.stringify(config, null, 2));
    log("Generic setup does not modify an agent's MCP configuration. Use --client codex or --client claude for CLI registration.");
  }
  if (options.print) {
    const quote = value => process.platform === "win32" ? `'${value.replaceAll("'", "''")}'` : `'${value.replaceAll("'", "'\\''")}'`;
    if (options.client !== "generic") log(`${options.client} mcp add ${options.client === "claude" ? "--scope user " : ""}${NAME} -- ${quote(process.execPath)} ${quote(entry)}`);
    log("Setup reuses a matching registration and preserves Codex settings when updating a moved checkout.");
    if (destination) log(`Install/update ${names.join(", ")} in ${destination}; previous changed copies are backed up.`);
    if (pluginDir) log(`Install/update BuildKitPlugin.rbxmx in ${pluginDir}; retain a backup if replacing a different plugin.`);
    else if (!options.noPlugin) log("No default Studio plugin directory on this OS. Use --plugin-dir with Studio's Plugins Folder.");
    log("Print only: no configuration, skills or plugin were changed.");
    return { names, destination, pluginDir, config };
  }
  const plugin = pluginDir ? readFileSync(checkPluginArtifact(root).out) : null;
  const pluginTarget = pluginDir && path.join(pluginDir, "BuildKitPlugin.rbxmx");
  if (pluginDir && [pluginDir, pluginTarget].some(file => existsSync(file) && lstatSync(file).isSymbolicLink())) throw new Error("Plugin installation must not replace symbolic links");
  if (options.client !== "generic") registerServer({ client: options.client, entry, home, env, run, log });
  if (destination) {
    const result = installSkills(source, destination, names);
    log(result.installed.length ? `Installed/updated ${result.installed.length} skills in ${destination}` : `All ${names.length} installed skills match source`);
    if (result.backup) log(`Previous skill copies: ${result.backup}`);
  }
  if (pluginTarget) {
    mkdirSync(pluginDir, { recursive: true });
    const previous = existsSync(pluginTarget) ? readFileSync(pluginTarget) : null;
    if (!previous?.equals(plugin)) {
      const staging = mkdtempSync(path.join(path.dirname(pluginDir), ".buildkit-plugin-backup-"));
      if (previous) writeFileSync(path.join(staging, "BuildKitPlugin.rbxmx"), previous, { flag: "wx" });
      const next = path.join(staging, "next.rbxmx");
      writeFileSync(next, plugin, { flag: "wx" });
      renameSync(next, pluginTarget);
      if (!previous) rmdirSync(staging);
      log(`Installed ${pluginTarget}${previous ? `; previous plugin: ${staging}` : ""}`);
    } else log(`Installed plugin already matches ${pluginTarget}`);
  } else if (!options.noPlugin) log("Plugin not installed on this OS; use --plugin-dir with Studio's Plugins Folder.");
  log("Reconnect BuildKit MCP, reload the agent's skills, and restart Studio to load the installed plugin. Setup does not start Studio or install the separate official Studio MCP.");
  return { names, destination, pluginDir, config };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try { setup(process.argv.slice(2)); }
  catch (error) { console.error(`[setup] ${error.message}`); process.exitCode = 1; }
}
