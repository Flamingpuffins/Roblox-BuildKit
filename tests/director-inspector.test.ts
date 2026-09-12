import { afterAll, beforeAll, describe, expect, it } from "vitest";
import puppeteer, { type Browser } from "puppeteer";
import { createServer, type Server } from "node:http";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const viewer = fileURLToPath(new URL("../viewer/", import.meta.url));
let browser: Browser, server: Server, base: string;

beforeAll(async () => {
  server = createServer(async (req, res) => {
    const url = new URL(req.url || "/", "http://localhost");
    if (url.pathname === "/director-inspector-fixture.html") {
      // Use production markup/CSS, but only one inspector owns the panels.
      // The full Director's async defaults/avatar refresh must not overwrite this fixture.
      const html = await readFile(path.join(viewer, "director.html"), "utf8");
      res.writeHead(200, { "content-type": "text/html" });
      res.end(html.replace('<script type="module" src="./director.js"></script>', ""));
      return;
    }
    const file = path.resolve(viewer, `.${decodeURIComponent(url.pathname)}`);
    if (path.relative(viewer, file).startsWith("..")) { res.writeHead(403); res.end(); return; }
    try { const bytes = await readFile(file); res.writeHead(200, { "content-type": file.endsWith(".html") ? "text/html" : file.endsWith(".css") ? "text/css" : "text/javascript" }); res.end(bytes); }
    catch { res.writeHead(404); res.end(); }
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  base = `http://127.0.0.1:${(server.address() as any).port}`;
  browser = await puppeteer.launch({ headless: true, args: ["--no-sandbox", "--enable-unsafe-swiftshader"] });
}, 30_000);

afterAll(async () => { await browser?.close(); await new Promise<void>((resolve) => server?.close(() => resolve())); });

describe("Director inspector", () => {
  it("selects actual joints, commits pose changes, and preserves drafts across refresh", async () => {
    const page = await browser.newPage();
    try {
      await page.setViewport({ width: 1280, height: 900 });
      await page.goto(`${base}/director-inspector-fixture.html`, { waitUntil: "load" });
      const result = await page.evaluate(async () => {
        const THREE = await globalThis.eval('import("three")');
        const { mountDirectorInspector } = await globalThis.eval('import("./director-inspector.js")');
        const api = { scene: { cast: [] as any[], props: [] as any[] }, avatars: new THREE.Group(), root: new THREE.Group(), camera: new THREE.PerspectiveCamera() };
        api.scene.cast = [{ name: "Hero", position: [0, 0, 0], facing: 0, pose: "idle", scale: 1 }];
        api.scene.props = [{ name: "Crate", position: [0, 0, 0], rotation: [0, 0, 0], scale: 1, colour: "336699", source: "library" }];
        api.avatars.clear(); api.root.clear();
        const avatar = new THREE.Group(); const mesh = new THREE.Mesh(new THREE.BoxGeometry(1, 2, 1), new THREE.MeshBasicMaterial()); mesh.userData.avatarPartName = "Torso"; avatar.add(mesh);
        avatar.userData.joints = [{ name: "UpperTorso", part1: "Torso", pose: { position: [0, 0, 0], rotation: [0, 0, 0] } }]; api.avatars.add(avatar);
        api.root.add(new THREE.Group());
        const changes: any[] = [], canvas = document.createElement("canvas");
        document.querySelector("#director-viewport")!.append(canvas);
        const controls = { target: new THREE.Vector3(), update() {} };
        const inspector = mountDirectorInspector({ THREE, sceneState: api.scene, avatars: api.avatars, root: api.root, camera: api.camera, controls, canvas, onChange: (change: any) => changes.push(change) });
        inspector.refresh();
        const partButton = document.querySelector('.director-inspector-joint button')!;
        const primary = partButton.firstChild?.textContent, secondary = partButton.querySelector('small')?.textContent;
        const body = [...document.querySelectorAll('#explorer details')].find(node => node.querySelector('summary')?.textContent === 'Body parts') as HTMLDetailsElement;
        body.open = false; body.dispatchEvent(new Event('toggle')); inspector.refresh();
        const collapsed = [...document.querySelectorAll('#explorer details')].find(node => node.querySelector('summary')?.textContent === 'Body parts') as HTMLDetailsElement;
        const keptCollapsed = !collapsed.open;
        [...document.querySelectorAll("#explorer button")].find((node) => node.textContent === "Hero")?.click();
        const joint = document.querySelector("select[aria-label='Avatar joint']") as HTMLSelectElement; joint.value = "UpperTorso"; joint.dispatchEvent(new Event("change", { bubbles: true }));
        const number = document.querySelector("input[aria-label='X rotation degrees value']") as HTMLInputElement; number.value = "30"; number.dispatchEvent(new Event("input", { bubbles: true })); inspector.refresh();
        const preserved = (document.querySelector("input[aria-label='X rotation degrees value']") as HTMLInputElement).value;
        number.dispatchEvent(new Event("change", { bubbles: true }));
        return { preserved, pose: api.scene.cast[0].pose, geometry: changes.at(-1)?.geometry, jointOption: joint.options.length, primary, secondary, keptCollapsed };
      });
      expect(result).toMatchObject({ preserved: "30", geometry: true, jointOption: 2, primary: "Torso", secondary: "Joint: UpperTorso", keptCollapsed: true });
      expect(result.pose.poses.UpperTorso.rotation[0]).toBeCloseTo(Math.PI / 6);
      await page.setViewport({ width: 764, height: 900 });
      await page.waitForFunction(() => document.querySelector("#inspector .director-inspector-vector") !== null);
      const layout = await page.evaluate(() => {
        const panel = document.querySelector("#inspector") as HTMLElement;
        panel.style.width = "170px";
        const vector = panel.querySelector(".director-inspector-vector")!;
        return {
          columns: getComputedStyle(vector).gridTemplateColumns.split(" ").length,
          widths: [...vector.querySelectorAll("input")].map(input => input.getBoundingClientRect().width),
        };
      });
      expect(layout.columns).toBe(3);
      expect(Math.min(...layout.widths)).toBeGreaterThan(35);
      expect(Math.max(...layout.widths) - Math.min(...layout.widths)).toBeLessThan(1);
    } finally { await page.close(); }
  }, 45_000);
});
