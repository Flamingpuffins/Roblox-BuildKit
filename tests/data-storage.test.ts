import { afterEach, expect, it } from "vitest";
import { mkdtemp, mkdir, readFile, readdir, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { migrateLegacyData } from "../src/data-migration.js";
import { DATA_DIR, BUILDKIT_ROOT } from "../src/data-paths.js";
import { CONFIG_PATH } from "../src/config.js";
import { saveGeneratedFiles } from "../src/generated-files.js";
import { loadAnimation, saveAnimation } from "../src/animation-store.js";
import { defaultAnimation } from "../src/animation.js";

const temporary: string[] = [];
afterEach(async () => { await Promise.all(temporary.splice(0).map(dir => rm(dir, {recursive:true,force:true}))); });
async function fixture() { const root=await mkdtemp(path.join(tmpdir(),"buildkit-storage-")); temporary.push(root); return root; }

it("keeps default generated data inside BuildKit and private config outside", () => {
  if (!process.env.BUILDKIT_DATA_DIR) expect(DATA_DIR).toBe(path.join(BUILDKIT_ROOT,".buildkit"));
  if (!process.env.BUILDKIT_CONFIG_DIR) {
    const relative = path.relative(BUILDKIT_ROOT,CONFIG_PATH);
    expect(relative === ".." || relative.startsWith(`..${path.sep}`) || path.isAbsolute(relative)).toBe(true);
  }
});

it("copies only generated stores, excludes credentials and links, preserves originals and existing destinations", async () => {
  const root=await fixture(), source=path.join(root,"private"), destination=path.join(root,"data");
  await mkdir(path.join(source,"director"),{recursive:true});await mkdir(destination);
  await writeFile(path.join(source,"config.json"),'PRIVATE-SENTINEL');
  await writeFile(path.join(source,"director","shots.json"),'[]');
  await writeFile(path.join(source,"director","config.json"),'PRIVATE-SENTINEL');
  await symlink(source,path.join(source,"director","linked-private"),"junction");
  await writeFile(path.join(source,"avatar-library.json"),'["old"]');
  await writeFile(path.join(destination,"avatar-library.json"),'["new"]');
  const result=await migrateLegacyData(source,destination);
  expect(result.copied).toEqual(["director"]);expect(result.existing).toEqual(["avatar-library.json"]);
  expect(await readdir(path.join(destination,"director"))).toEqual(["shots.json"]);
  expect(await readFile(path.join(source,"config.json"),"utf8")).toBe('PRIVATE-SENTINEL');
  expect(await readFile(path.join(destination,"avatar-library.json"),"utf8")).toBe('["new"]');
  await expect(readFile(path.join(destination,"config.json"))).rejects.toMatchObject({code:"ENOENT"});
  expect(await migrateLegacyData(source,destination)).toEqual({copied:[],existing:[]});
  await expect(migrateLegacyData(source,source)).rejects.toThrow("separate");
});

it("saves generated files without overwriting or accepting path traversal", async () => {
  const root=await fixture();
  const first=await saveGeneratedFiles("vfx",[{name:"effect.json",source:"first"}],root);
  const next=await saveGeneratedFiles("vfx",[{name:"effect.json",source:"next"}],root);
  expect(first.directory).not.toBe(next.directory);
  expect(await readFile(first.paths[0],"utf8")).toBe("first");
  for(const name of ["../config.json","C:\\private.key","CON.json","bad."])
    await expect(saveGeneratedFiles("vfx",[{name,source:"bad"}],root)).rejects.toThrow("filename");
});

it("persists animation saves across reload and rejects invalid replacements", async () => {
  const root=await fixture();expect(await loadAnimation(root)).toBeNull();
  const document=defaultAnimation(); const saved=await saveAnimation(document,root);
  expect(await loadAnimation(root)).toEqual(document);
  expect(JSON.parse(await readFile(saved.paths[0],"utf8"))).toEqual(document);
  await expect(saveAnimation({...document,rig:"bad"},root)).rejects.toThrow();
  expect(await loadAnimation(root)).toEqual(document);
});
