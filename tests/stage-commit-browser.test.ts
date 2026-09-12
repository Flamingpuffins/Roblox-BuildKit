import { readFileSync } from "node:fs";
import puppeteer, { type Browser, type Page } from "puppeteer";
import { afterAll, afterEach, beforeAll, expect, it } from "vitest";

let browser: Browser;
let page: Page;
beforeAll(async () => { browser = await puppeteer.launch({ headless: true, args: ["--no-sandbox"] }); }, 30_000);
afterEach(async () => { await page?.close(); });
afterAll(async () => { await browser?.close(); });
const source = readFileSync(new URL("../viewer/stage-commit.js", import.meta.url), "utf8");

async function openDialog({ pending = false, failCommit = false } = {}) {
  page = await browser.newPage();
  await page.setContent('<button id="port">Port</button>');
  await page.evaluate(({ pending, failCommit }) => {
    const w = window as any;
    w.requests = [];
    w.errors = [];
    w.currentSnapshot = { instanceEpoch: "instance-alpha", expectedRevision: 7 };
    w.pendingPreview = pending;
    w.failCommit = failCommit;
  }, { pending, failCommit });
  await page.addScriptTag({ type: "module", content: `${source}
    setupStageCommit({
      button: document.getElementById("port"), session: "workshop",
      current: () => window.currentSnapshot,
      report: (message,level) => window.errors.push({message,level}),
      post: async (url, body) => {
        window.requests.push({url,body:structuredClone(body)});
        if (body.action === "preview") {
          const result = { ...body, rootName: body.rootName || "ReviewedRoot", reviewToken: "review-token-1",
            target: { place: "Test place", sessionId: "studio-session-1" },
            root: {path:"Workspace.ReviewedRoot",exists:body.expectedExisting},
            ops:3, generators:["Floor","Trim"], payloadDigest:"exact-payload-digest",
            replacementScope:"complete owned payload; unrelated siblings remain", rollback:"temporary recovery" };
          if (window.pendingPreview) await new Promise(resolve => { window.resolvePreview = resolve; });
          return {ok:true,result};
        }
        if (window.failCommit) throw new Error("Stage changed since review");
        return {ok:true,result:{count:3}};
      },
    });
    window.dialogReady = true;
  ` });
  await page.waitForFunction(() => (window as any).dialogReady);
  await page.click("#port");
}

async function fill(name: string, value: string) {
  await page.$eval(`[name="${name}"]`, (element, value) => {
    (element as HTMLInputElement).value = value;
    element.dispatchEvent(new Event("input", { bubbles: true }));
  }, value);
}

async function review() {
  await page.click("[data-preview]");
  await page.waitForFunction(() => !(document.querySelector("[data-commit]") as HTMLButtonElement).disabled);
}

it("displays the exact reviewed target, generators, revision, and digest before sending that review token", async () => {
  await openDialog();
  expect(await page.$eval("[data-commit]", element => (element as HTMLButtonElement).disabled)).toBe(true);
  await fill("mode", "update-existing");
  await fill("buildId", "existing-map");
  await review();
  const status = await page.$eval('[role="status"]', element => element.textContent);
  for (const text of ["Test place", "Workspace.ReviewedRoot", "Floor, Trim", "Revision: 7", "exact-payload-digest", "complete owned payload", "temporary recovery"]) expect(status).toContain(text);
  await page.click("[data-commit]");
  await page.waitForFunction(() => !(document.querySelector("dialog") as HTMLDialogElement).open);
  expect(await page.evaluate(() => (window as any).requests)).toEqual([
    { url: "/stage/commit", body: { action: "preview", mode: "update-existing", buildId: "existing-map", expectedExisting: true, instanceEpoch: "instance-alpha", expectedRevision: 7 } },
    { url: "/stage/commit", body: { action: "commit", mode: "update-existing", buildId: "existing-map", rootName: "ReviewedRoot", expectedExisting: true, instanceEpoch: "instance-alpha", expectedRevision: 7, reviewToken: "review-token-1" } },
  ]);
});

it("invalidates a completed review when the user changes the requested root", async () => {
  await openDialog();
  await review();
  await fill("rootName", "DifferentRoot");
  expect(await page.$eval("[data-commit]", element => (element as HTMLButtonElement).disabled)).toBe(true);
  await page.click("[data-commit]");
  expect(await page.evaluate(() => (window as any).requests.length)).toBe(1);
});

it("ignores an in-flight preview after the user edits its build ID", async () => {
  await openDialog({ pending: true });
  await page.click("[data-preview]");
  await page.waitForFunction(() => typeof (window as any).resolvePreview === "function");
  await fill("buildId", "new-target");
  await page.evaluate(() => (window as any).resolvePreview());
  await page.waitForFunction(() => !(document.querySelector("[data-preview]") as HTMLButtonElement).disabled);
  expect(await page.$eval("[data-commit]", element => (element as HTMLButtonElement).disabled)).toBe(true);
  expect(await page.$eval('[name="rootName"]', element => (element as HTMLInputElement).value)).toBe("");
});

it("lets the user close an invalid form and discards an old preview after closing/reopening", async () => {
  await openDialog({ pending: true });
  await page.click("[data-preview]");
  await page.waitForFunction(() => typeof (window as any).resolvePreview === "function");
  await fill("buildId", "");
  await page.click('button[value="cancel"]');
  expect(await page.$eval("dialog", element => (element as HTMLDialogElement).open)).toBe(false);
  await page.click("#port");
  await page.evaluate(() => (window as any).resolvePreview());
  await page.waitForFunction(() => !(document.querySelector("[data-preview]") as HTMLButtonElement).disabled);
  expect(await page.$eval("[data-commit]", element => (element as HTMLButtonElement).disabled)).toBe(true);
});

it("rejects an invalid build ID before sending any request", async () => {
  await openDialog();
  await fill("buildId", "../other/root");
  await page.click("[data-preview]");
  expect(await page.evaluate(() => (window as any).requests.length)).toBe(0);
});

it("keeps a rejected commit visible and requires a new review instead of retrying the stale token", async () => {
  await openDialog({ failCommit: true });
  await review();
  await page.click("[data-commit]");
  await page.waitForFunction(() => (window as any).errors.length === 1);
  expect(await page.$eval("dialog", element => (element as HTMLDialogElement).open)).toBe(true);
  expect(await page.$eval("[data-commit]", element => (element as HTMLButtonElement).disabled)).toBe(true);
  expect(await page.$eval('[role="status"]', element => element.textContent)).toContain("Stage changed since review");
  await page.click("[data-commit]");
  expect(await page.evaluate(() => (window as any).requests.filter((item: any) => item.body.action === "commit").length)).toBe(1);
});
