import { describe, expect, it } from "vitest";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { Readable } from "node:stream";
import { TelemetryStore, createTelemetryRouter, summarizeTelemetry } from "../src/telemetry.js";

describe("test-session telemetry", () => {
  it("serializes deletion with ingestion and releases storage without touching other sessions", async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), "buildkit-telemetry-delete-"));
    try {
      const store = new TelemetryStore(dir);
      const record = (sessionId: string) => ({ kind: "event", sessionId, testSession: true, ts: "2026-09-07T00:00:00Z", name: "fixture" });
      await store.append(record('keep'));
      await Promise.all([store.append(record('remove')), store.delete('remove')]);
      expect((await store.sessions()).map(s => s.sessionId)).toEqual(['keep']);
      await expect(store.read('remove')).rejects.toMatchObject({code:'ENOENT'});
      await expect(store.delete('../keep')).rejects.toThrow('invalid session id');
      await expect(store.delete('remove')).rejects.toMatchObject({code:'ENOENT'});
      await store.append(record('remove'));
      await Promise.all([store.delete('remove'), store.append(record('remove'))]);
      expect(await store.read('remove')).toHaveLength(1);
      expect(await store.read('keep')).toHaveLength(1);
      for (let i = 0; i < 257; i++) { await store.append(record('recycled')); await store.delete('recycled'); }
      expect(await store.sessions()).toHaveLength(2);
    } finally { await rm(dir, {recursive:true, force:true}); }
  });
  it("keeps perf and event records in one bounded JSONL session", async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), "buildkit-telemetry-"));
    try {
      const store = new TelemetryStore(dir);
      await store.append({ kind: "perf", sessionId: "studio-1", testSession: true, ts: "2026-09-07T00:00:00Z", stats: { FrameTime: 0.016, InstanceCount: 20 }, timings: { Spawn: 1.2 } });
      await store.append({ kind: "event", sessionId: "studio-1", testSession: true, ts: "2026-09-07T00:00:01Z", name: "purchase", data: { amount: 5 } });
      const records = await store.read("studio-1");
      expect(records).toHaveLength(2);
      expect(summarizeTelemetry(records).eventCounts).toEqual({ purchase: 1 });
      expect((await readFile(path.join(dir, "studio-1.jsonl"), "utf8")).trim().split("\n")).toHaveLength(2);
      await expect(store.append({ kind: "event", sessionId: "../escape", testSession: true, ts: "x", name: "bad" })).rejects.toThrow();
      await expect(store.append({ kind: "event", sessionId: "prod", testSession: false, ts: "x", name: "bad" })).rejects.toThrow("local Studio test session");
    } finally { await rm(dir, { recursive: true, force: true }); }
  });

  it("exposes explicit ingestion and selection handlers", async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), "buildkit-telemetry-router-"));
    try {
      const router = createTelemetryRouter(new TelemetryStore(dir));
      const make = (method: string, pathname: string, body = "") => {
        const req = Object.assign(new Readable({ read() { this.push(body); this.push(null); } }), { method, headers: { "content-type": "application/json" } });
        const chunks: Buffer[] = []; const res: any = { writeHead: (_status: number, headers: any) => { res.status = _status; res.headers = headers; }, end: (value: string) => { chunks.push(Buffer.from(value)); }, };
        return { req: req as any, res, done: () => JSON.parse(Buffer.concat(chunks).toString("utf8")) };
      };
      const ingest = make("POST", "/telemetry/ingest", JSON.stringify({ kind: "event", sessionId: "s1", testSession: true, ts: "2026-09-07T00:00:00Z", name: "start" }));
      expect(await router.handle(ingest.req, ingest.res, "/telemetry/ingest")).toBe(true);
      await new Promise((resolve) => setImmediate(resolve));
      expect(ingest.res.status).toBe(200);
      const list = make("GET", "/analytics/sessions");
      expect(await router.handle(list.req, list.res, "/analytics/sessions")).toBe(true);
      expect((await new Promise<any>((resolve) => { setImmediate(() => resolve(list.done())); }))).toEqual({ sessions: [{ sessionId: "s1", bytes: expect.any(Number), updatedAt: expect.any(String) }] });
      for (const [id, expected] of [['..%2Fs1', 400], ['s1', 200], ['s1', 404]] as const) {
        const route = `/analytics/session/${id}`, request = make('DELETE', route);
        expect(await router.handle(request.req, request.res, route)).toBe(true);
        expect(request.res.status).toBe(expected);
        expect(request.done().ok).toBe(expected === 200);
      }
    } finally { await rm(dir, { recursive: true, force: true }); }
  });
});
