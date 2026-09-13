import { readFileSync, readdirSync, existsSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { expect, it } from "vitest";
import { validateAnimation as validateProjectDocument } from "../src/animation-project.js";
import { sampleActor } from "../viewer/animation-project.js";
import { validateVfxEffect, toRobloxInsert } from "../src/vfx.js";
import { parseUiDocument, compileUiRuntime } from "../src/ui-workbench.js";
import { parseGameSchema, simulateEconomy } from "../src/game-scaffolds.js";
import { validateAnimation } from "../viewer/ui-effects.js";
import { readGuidance, GUIDANCE_INSTRUCTIONS } from "../src/guidance.js";
import { WORKBENCH_TOOLS, WORKBENCH_SKILLS, guidanceForTools } from "../src/workbench-catalog.js";

const root = fileURLToPath(new URL("../skills/", import.meta.url));

it("keeps human setup concise and links the complete skill and workflow guides", () => {
  const readme = readFileSync(path.join(root, '..', 'README.md'), 'utf8');
  const scripts = JSON.parse(readFileSync(path.join(root, '..', 'package.json'), 'utf8')).scripts;
  const skillIndex = readFileSync(path.join(root, 'README.md'), 'utf8');
  const guide = readFileSync(path.join(root, '..', 'GUIDE.md'), 'utf8');
  expect(readme.split('\n').length).toBeLessThan(150);
  expect(readme).toContain('(skills/README.md)');
  expect(readme).toContain('(GUIDE.md)');
  expect(readme).toContain('src="viewer/buildkit-hammer.png"');
  expect(existsSync(path.join(root, '..', 'viewer/buildkit-hammer.png'))).toBe(true);
  for (const document of [readme, skillIndex, guide]) {
    for (const [, command] of document.matchAll(/npm run ([a-z][a-z0-9:-]*)/g)) expect(scripts, command).toHaveProperty(command);
  }
  for (const skill of Object.keys(JSON.parse(readFileSync(path.join(root, 'manifest.json'), 'utf8')).skills)) expect(skillIndex).toContain(skill);
});

it("resolves every Workbench skill route to packaged guidance", async () => {
  for (const page of WORKBENCH_TOOLS) {
    expect(WORKBENCH_SKILLS[page.page]?.length, page.page).toBeGreaterThan(0);
    for (const skill of WORKBENCH_SKILLS[page.page]) {
      expect(await readGuidance(`skills/${skill}/SKILL.md`)).toContain(`name: ${skill}`);
      if (page.tools.length) expect(guidanceForTools([...page.tools])).toContain(`skills/${skill}/SKILL.md`);
    }
  }
  expect(guidanceForTools(['rbx_animation'])).toEqual(['skills/buildkit-character-animation/SKILL.md']);
  for (const [tool, skill] of [['rbx_game_scaffold','buildkit-gameplay'],['rbx_sync','buildkit-tooling'],['rbx_status','buildkit-studio-mcp'],['rbx_qa','buildkit-testing'],['rbx_stage_commit','roblox-building']]) {
    expect(guidanceForTools([tool])).toContain(`skills/${skill}/SKILL.md`);
  }
  const entry = await readGuidance('skills/buildkit/SKILL.md');
  const nav = readFileSync(path.join(root, '..', 'viewer/workbench-nav.js'), 'utf8');
  const modes = [...nav.matchAll(/(?:'([^']+)'|(\w+)):\s*"mode-[^"]+"/g)].map(match => match[1] || match[2]);
  expect(WORKBENCH_TOOLS.map(page => page.page).sort()).toEqual(modes.sort());
  expect(entry).not.toMatch(/[A-Z]:[\\/]|\/Users\/|\/home\//);
});

it("routes file and MCP authoring to the same packaged guidance and rejects outside paths", async () => {
  const index = await readGuidance();
  expect(index).toContain("before writing");
  expect(index).toContain("Feature coverage");
  expect(index).not.toContain('## Install');
  expect(await readGuidance('skills/README.md')).toContain('## Install');
  for (const folder of readdirSync(root, { withFileTypes: true }).filter(entry => entry.isDirectory())) {
    const relative = `${folder.name}/SKILL.md`;
    expect(await readGuidance(`skills/${relative}`)).toBe(readFileSync(path.join(root, relative), "utf8"));
    expect(index).toContain(folder.name);
  }
  const reference = "roblox-gui/references/workbench.md";
  expect(await readGuidance(`skills/${reference}`)).toBe(readFileSync(path.join(root, reference), "utf8"));
  for (const invalid of ["../package.json", "skills/../README.md", "skills/../../private.md", "C:/private.md", "skills\\README.md", "skills/README.md:stream", "skills/%2e%2e/private.md", "src/index.ts"]) {
    await expect(readGuidance(invalid)).rejects.toThrow("repo-relative Markdown");
  }
  await expect(readGuidance("skills/missing/SKILL.md")).rejects.toThrow();
  const server = readFileSync(fileURLToPath(new URL("../src/index.ts", import.meta.url)), "utf8");
  expect(server).toContain("instructions: GUIDANCE_INSTRUCTIONS");
  expect(server.match(/const ALWAYS_ENABLED_TOOLS = new Set\(\[([\s\S]*?)\]\)/)?.[1]).toContain('"rbx_guidance"');
  expect(GUIDANCE_INSTRUCTIONS).toContain("local generator");
});
function example(relative: string) {
  const text = readFileSync(path.join(root, relative), "utf8");
  const block = /```json\s*\n([\s\S]*?)\n```/.exec(text);
  if (!block) throw new Error(`Missing JSON example in ${relative}`);
  return JSON.parse(block[1]);
}

it("packages standalone skill entrypoints with resolvable local Markdown references", () => {
  const folders = readdirSync(root, { withFileTypes: true }).filter(entry => entry.isDirectory());
  expect(folders.length).toBeGreaterThan(0);
  function checkLinks(directory: string) {
    for (const entry of readdirSync(directory, { withFileTypes: true })) {
      const file = path.join(directory, entry.name);
      if (entry.isDirectory()) { checkLinks(file); continue; }
      if (!entry.name.endsWith(".md")) continue;
      for (const [, link] of readFileSync(file, "utf8").matchAll(/\]\(([^\s)]+)\)/g)) {
        if (/^(?:[a-z]+:|#)/i.test(link)) continue;
        expect(existsSync(path.resolve(directory, decodeURIComponent(link.split("#")[0]))), `${file}: ${link}`).toBe(true);
      }
    }
  }
  for (const folder of folders) {
    const directory = path.join(root, folder.name);
    const skill = readFileSync(path.join(directory, "SKILL.md"), "utf8");
    expect(skill).toMatch(/^---\r?\n/);
    expect(skill).toContain(`name: ${folder.name}`);
    expect(skill).toMatch(/^description: .+/m);
    if (folder.name.startsWith("buildkit-")) expect(existsSync(path.join(directory, "LICENSE"))).toBe(true);
    checkLinks(directory);
  }
});

it("runs the documented HUD, animation, VFX, motion, and economy examples through real contracts", () => {
  const hud = parseUiDocument(example("roblox-gui/references/workbench.md"));
  expect(compileUiRuntime(hud).interactions[0].actions[0].type).toBe("increment");
  const animation = validateProjectDocument(example("buildkit-character-animation/SKILL.md"));
  if (animation.version !== 2) throw new Error("Expected current animation project example");
  expect(sampleActor(animation.actors[0], 0.5).Head.rotation[1]).toBeCloseTo(0.2);
  const effect = validateVfxEffect(example("buildkit-vfx/SKILL.md"));
  expect(toRobloxInsert(effect).effects[0].className).toBe("ParticleEmitter");
  validateAnimation(example("roblox-gui/references/effects.md"));
  const schema = parseGameSchema(example("buildkit-gameplay/references/scaffolds.md"));
  const report = simulateEconomy(schema, { days: 7, players: 10, seed: 1, dailySources: { coins: 20 }, dailySpending: { coins: 10 }, dropsPerPlayer: { daily: 1 } });
  expect(report.final).toEqual({ currency: { coins: 700 }, items: { potion: 70 } });
});
