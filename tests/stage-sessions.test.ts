import { afterEach, describe, expect, it, vi } from "vitest";
import {
  DEFAULT_STAGE_SESSION,
  MAX_STAGE_SESSIONS,
  StageSessionRegistry,
  stageSessionId,
} from "../src/stage-sessions.js";

afterEach(() => vi.useRealTimers());

describe("StageSessionRegistry", () => {
  it("defaults to an isolated default StageState", () => {
    const sessions = new StageSessionRegistry();
    const defaultState = sessions.get();
    const agentState = sessions.get("agent-1");

    defaultState.appendManual([{ action: "build", args: { name: "default" } }]);
    agentState.appendManual([{ action: "build", args: { name: "agent" } }]);

    expect(sessions.get(DEFAULT_STAGE_SESSION)).toBe(defaultState);
    expect(defaultState.getOps()).toEqual([{ action: "build", args: { name: "default" } }]);
    expect(agentState.getOps()).toEqual([{ action: "build", args: { name: "agent" } }]);
  });

  it("tracks activity and removes sessions", () => {
    vi.useFakeTimers();
    vi.setSystemTime(100);
    const sessions = new StageSessionRegistry();
    sessions.get("agent");
    vi.setSystemTime(200);
    sessions.get("agent");

    expect(sessions.list()).toMatchObject([{ id: "agent", lastActive: 200 }]);
    expect(sessions.remove("agent")).toBe(true);
    expect(sessions.list()).toEqual([]);
  });

  it("allows six total sessions and rejects a seventh", () => {
    const sessions = new StageSessionRegistry();
    sessions.get();
    for (let index = 1; index < MAX_STAGE_SESSIONS; index += 1) sessions.get(`agent-${index}`);

    expect(() => sessions.get("agent-overflow")).toThrow("maximum of 6 active stage sessions reached");
    expect(sessions.list()).toHaveLength(MAX_STAGE_SESSIONS);
  });

  it("accepts a custom session cap", () => {
    const sessions = new StageSessionRegistry(1);
    sessions.get();

    expect(() => sessions.get("agent")).toThrow("maximum of 1 active stage sessions reached");
  });

  it("rejects invalid session IDs", () => {
    expect(stageSessionId()).toBe(DEFAULT_STAGE_SESSION);
    for (const value of ["", "has spaces", "../escape", "x".repeat(65), 123]) {
      expect(() => stageSessionId(value)).toThrow("session must be 1-64");
    }
  });
});
