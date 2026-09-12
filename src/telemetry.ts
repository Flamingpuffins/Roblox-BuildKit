import { appendFile, mkdir, readFile, readdir, stat, unlink } from "node:fs/promises";
import path from "node:path";
import { DATA_DIR } from "./data-paths.js";

export type PerfRecord = {
  kind: "perf";
  sessionId: string;
  testSession: true;
  ts: string;
  stats: Record<string, number | boolean | null>;
  memoryCategories?: Record<string, number>;
  timings?: Record<string, number>;
};

export type EventRecord = {
  kind: "event";
  sessionId: string;
  testSession: true;
  ts: string;
  name: string;
  data?: Record<string, string | number | boolean | null>;
};

export type TelemetryRecord = PerfRecord | EventRecord;

export const TELEMETRY_DIR = path.join(DATA_DIR, "perf");
const SESSION_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,95}$/;
const MAX_RECORD_BYTES = 32 * 1024;
const MAX_SESSION_BYTES = 32 * 1024 * 1024;
const MAX_RECORDS = 100_000;
const MAX_TOTAL_BYTES = 128 * 1024 * 1024;
const MAX_SESSIONS = 256;
const ISO_TIMESTAMP_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?Z$/;

function json(res: import("node:http").ServerResponse, status: number, value: unknown) {
  res.writeHead(status, { "content-type": "application/json", "cache-control": "no-store" });
  res.end(JSON.stringify(value));
}

function validSession(id: unknown): id is string {
  return typeof id === "string" && SESSION_RE.test(id);
}

function fileFor(dir: string, sessionId: string) {
  if (!validSession(sessionId)) throw new Error("invalid session id");
  return path.join(dir, `${sessionId}.jsonl`);
}
function missing(error: unknown) { return !!error && typeof error === "object" && (error as NodeJS.ErrnoException).code === "ENOENT"; }

function scalar(value: unknown): value is string | number | boolean | null {
  return value === null || typeof value === "string" || typeof value === "number" || typeof value === "boolean";
}
function statValue(value: unknown): value is number | boolean | null {
  return value === null || typeof value === "boolean" || (typeof value === "number" && Number.isFinite(value));
}

function validTimestamp(value: unknown): value is string {
  if (typeof value !== "string" || !ISO_TIMESTAMP_RE.test(value)) return false;
  const parsed = Date.parse(value);
  return Number.isFinite(parsed);
}

function normalizeRecord(value: unknown): TelemetryRecord {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("telemetry record must be an object");
  const record = value as Record<string, unknown>;
  if (record.testSession !== true || !validSession(record.sessionId) || !validTimestamp(record.ts)) {
    throw new Error("telemetry requires a local Studio test session");
  }
  if (record.kind === "perf") {
    if (!record.stats || typeof record.stats !== "object" || Array.isArray(record.stats)) throw new Error("perf.stats must be an object");
    const stats: Record<string, number | boolean | null> = {};
    for (const [key, item] of Object.entries(record.stats as Record<string, unknown>)) {
      if (!/^[A-Za-z][A-Za-z0-9_]{0,63}$/.test(key) || !statValue(item)) throw new Error("invalid perf stat");
      stats[key] = item;
    }
    const timings = record.timings;
    if (timings !== undefined && (!timings || typeof timings !== "object" || Array.isArray(timings))) throw new Error("perf.timings must be an object");
    const memoryCategories: Record<string, number> = {};
    if (record.memoryCategories && typeof record.memoryCategories === "object" && !Array.isArray(record.memoryCategories)) for (const [key, value] of Object.entries(record.memoryCategories as Record<string, unknown>)) if (/^[A-Za-z][A-Za-z0-9_.-]{0,95}$/.test(key) && typeof value === "number" && Number.isFinite(value)) memoryCategories[key] = value;
    const cleanTimings: Record<string, number> = {};
    if (timings) for (const [key, value] of Object.entries(timings as Record<string, unknown>)) if (/^[A-Za-z][A-Za-z0-9_.-]{0,95}$/.test(key) && typeof value === "number" && Number.isFinite(value)) cleanTimings[key] = value;
    return { kind: "perf", sessionId: record.sessionId, testSession: true, ts: record.ts, stats, ...(Object.keys(memoryCategories).length ? { memoryCategories } : {}), ...(Object.keys(cleanTimings).length ? { timings: cleanTimings } : {}) };
  }
  if (record.kind === "event" && typeof record.name === "string" && record.name.length > 0 && record.name.length <= 128) {
    const data = record.data;
    if (data !== undefined && (!data || typeof data !== "object" || Array.isArray(data))) throw new Error("event.data must be an object");
    const clean: Record<string, string | number | boolean | null> = {};
    if (data) for (const [key, value] of Object.entries(data as Record<string, unknown>)) if (/^[A-Za-z][A-Za-z0-9_.-]{0,63}$/.test(key) && scalar(value) && !(typeof value === "number" && !Number.isFinite(value))) clean[key] = value;
    return { kind: "event", sessionId: record.sessionId, testSession: true, ts: record.ts, name: record.name, ...(clean && Object.keys(clean).length ? { data: clean } : {}) };
  }
  throw new Error("telemetry kind must be perf or event");
}

export class TelemetryStore {
  readonly dir: string;
  private readonly metadata = new Map<string, { bytes: number; records: number }>();
  private appendQueue: Promise<void> = Promise.resolve();
  private initialized = false;
  private totalBytes = 0;
  private totalSessions = 0;
  constructor(dir = TELEMETRY_DIR) { this.dir = dir; }

  private async initialize() {
    if (this.initialized) return;
    const names = await readdir(this.dir).catch((error: unknown) => { if (missing(error)) return [] as string[]; throw error; });
    const files = names.filter((name) => name.endsWith(".jsonl") && validSession(name.slice(0, -6)));
    const sizes = await Promise.all(files.map(async (name) => {
      const info = await stat(path.join(this.dir, name)).catch((error: unknown) => { if (missing(error)) return null; throw error; });
      return info?.size ?? 0;
    }));
    this.totalSessions = sizes.length;
    this.totalBytes = sizes.reduce((sum, value) => sum + value, 0);
    this.initialized = true;
    if (this.totalSessions > MAX_SESSIONS || this.totalBytes > MAX_TOTAL_BYTES) throw new Error("telemetry storage cap reached");
  }

  private async metadataFor(file: string, sessionId: string) {
    const cached = this.metadata.get(sessionId);
    if (cached) return cached;
    const info = await stat(file).catch((error: unknown) => { if (missing(error)) return null; throw error; });
    if (!info) { const empty = { bytes: 0, records: 0 }; this.metadata.set(sessionId, empty); return empty; }
    const text = await readFile(file, "utf8");
    const loaded = { bytes: info.size, records: text.length === 0 ? 0 : (text.match(/\n/g) ?? []).length };
    this.metadata.set(sessionId, loaded);
    return loaded;
  }

  async append(value: unknown): Promise<TelemetryRecord> {
    const record = normalizeRecord(value);
    const line = JSON.stringify(record) + "\n";
    if (Buffer.byteLength(line) > MAX_RECORD_BYTES) throw new Error("telemetry record too large");
    const operation = this.appendQueue.then(async () => {
      await mkdir(this.dir, { recursive: true });
      await this.initialize();
      const file = fileFor(this.dir, record.sessionId);
      const meta = await this.metadataFor(file, record.sessionId);
      const bytes = Buffer.byteLength(line);
      if (meta.bytes === 0 && meta.records === 0) {
        if (this.totalSessions >= MAX_SESSIONS) throw new Error("telemetry storage cap reached");
      }
      if (meta.bytes + bytes > MAX_SESSION_BYTES || meta.records >= MAX_RECORDS || this.totalBytes + bytes > MAX_TOTAL_BYTES) throw new Error("telemetry storage cap reached");
      await appendFile(file, line, { encoding: "utf8", flag: "a" });
      if (meta.bytes === 0 && meta.records === 0) this.totalSessions += 1;
      meta.bytes += bytes; meta.records += 1; this.totalBytes += bytes;
      return record;
    });
    this.appendQueue = operation.then(() => undefined, () => undefined);
    return operation;
  }

  async delete(sessionId: string): Promise<void> {
    const file = fileFor(this.dir, sessionId);
    const operation = this.appendQueue.then(async () => {
      await unlink(file);
      this.metadata.delete(sessionId);
      this.initialized = false;
    });
    this.appendQueue = operation.then(() => undefined, () => undefined);
    return operation;
  }

  async sessions() {
    const names = await readdir(this.dir).catch((error: unknown) => { if (missing(error)) return [] as string[]; throw error; });
    const result = [] as { sessionId: string; bytes: number; updatedAt: string }[];
    for (const name of names.filter((n) => n.endsWith(".jsonl"))) {
      const sessionId = name.slice(0, -6);
      if (!validSession(sessionId)) continue;
      const info = await stat(path.join(this.dir, name)).catch((error: unknown) => { if (missing(error)) return null; throw error; });
      if (info) result.push({ sessionId, bytes: info.size, updatedAt: info.mtime.toISOString() });
    }
    return result.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  }

  async read(sessionId: string): Promise<TelemetryRecord[]> {
    const text = await readFile(fileFor(this.dir, sessionId), "utf8");
    const records: TelemetryRecord[] = [];
    for (const line of text.split(/\r?\n/)) if (line.trim()) records.push(normalizeRecord(JSON.parse(line)));
    return records;
  }
}

export function summarizeTelemetry(records: TelemetryRecord[]) {
  const perf = records.filter((r): r is PerfRecord => r.kind === "perf");
  const events = records.filter((r): r is EventRecord => r.kind === "event");
  const numeric = (key: string) => perf.map((r) => r.stats[key]).filter((v): v is number => typeof v === "number" && Number.isFinite(v));
  const stats = Object.fromEntries([...new Set(perf.flatMap((r) => Object.keys(r.stats)))].map((key) => {
    const values = numeric(key);
    let min = Infinity, max = -Infinity, total = 0;
    for (const value of values) { if (value < min) min = value; if (value > max) max = value; total += value; }
    return [key, values.length ? { min, max, avg: total / values.length } : null];
  }));
  const eventCounts: Record<string, number> = {};
  for (const event of events) eventCounts[event.name] = (eventCounts[event.name] ?? 0) + 1;
  return { sessionId: records[0]?.sessionId ?? null, testSession: true, samples: perf.length, events: events.length, stats, eventCounts, records };
}

const MAX_REQUEST_BYTES = MAX_RECORD_BYTES + 1;
function readBoundedBody(req: import("node:http").IncomingMessage): Promise<string> {
  return new Promise((resolve, reject) => {
    let size = 0, text = "", settled = false;
    const fail = (error: Error) => { if (settled) return; settled = true; req.pause(); reject(error); };
    const setEncoding = (req as import("node:http").IncomingMessage & { setEncoding?: (encoding: BufferEncoding) => void }).setEncoding;
    if (setEncoding) setEncoding.call(req, "utf8");
    req.on("data", (chunk) => {
      if (settled) return;
      const textChunk = typeof chunk === "string" ? chunk : Buffer.from(chunk).toString("utf8");
      size += Buffer.byteLength(textChunk);
      if (size > MAX_REQUEST_BYTES) { fail(new Error("request too large")); return; }
      text += textChunk;
    });
    req.on("end", () => { if (!settled) { settled = true; resolve(text); } });
    req.on("error", (error) => fail(error instanceof Error ? error : new Error(String(error))));
  });
}

export function createTelemetryRouter(store = new TelemetryStore()) {
  return {
    async handle(req: import("node:http").IncomingMessage, res: import("node:http").ServerResponse, pathname: string): Promise<boolean> {
      if (req.method === "POST" && pathname === "/telemetry/ingest") {
        try {
          const body = await readBoundedBody(req);
          json(res, 200, { ok: true, record: await store.append(JSON.parse(body || "{}")) });
        } catch (error) { json(res, 400, { ok: false, error: error instanceof Error ? error.message : String(error) }); }
        return true;
      }
      if (req.method === "GET" && pathname === "/analytics/sessions") { json(res, 200, { sessions: await store.sessions() }); return true; }
      const match = pathname.match(/^\/analytics\/session\/([^/]+)$/);
      if (req.method === "DELETE" && match) {
        try { await store.delete(decodeURIComponent(match[1])); json(res, 200, { ok: true }); }
        catch (error) { json(res, missing(error) ? 404 : 400, { ok: false, error: error instanceof Error ? error.message : String(error) }); }
        return true;
      }
      if (req.method === "GET" && match) {
        try { json(res, 200, summarizeTelemetry(await store.read(decodeURIComponent(match[1])))); }
        catch (error) { json(res, 404, { ok: false, error: error instanceof Error ? error.message : String(error) }); }
        return true;
      }
      return false;
    },
  };
}
