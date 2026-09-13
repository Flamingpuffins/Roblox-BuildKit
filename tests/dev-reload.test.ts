import { describe, expect, it } from "vitest";
import {
  buildDetachedRestartCommand,
  decideStalePid,
  parseNetstatListenerPid,
  runDetachedRestart,
  validateDetachedRestartCommand,
} from "../src/dev-reload.js";

const cwd = process.cwd();

it("restarts detached servers independently of stdin and the MCP parent", () => {
  const plan = command();
  expect(plan.start.args).toEqual([plan.entrypoint, "--standalone"]);
  expect(() => validateDetachedRestartCommand({...plan,start:{...plan.start,args:[plan.entrypoint]}})).toThrow();
});

function command() {
  return buildDetachedRestartCommand({
    cwd,
    port: 8642,
    stalePid: 4100,
    currentPid: 4200,
    platform: "win32",
    nodeExecutable: "node.exe",
  });
}

describe("parseNetstatListenerPid", () => {
  it("finds the TCP listener while ignoring headers, UDP, and nearby ports", () => {
    const output = [
      "Active Connections",
      "  Proto  Local Address          Foreign Address        State           PID",
      "  TCP    0.0.0.0:18642         0.0.0.0:0              LISTENING       9001",
      "  UDP    0.0.0.0:8642          *:*                                    9002",
      "  TCP    127.0.0.1:8642        0.0.0.0:0              LISTENING       4100",
      "  TCP    [::]:8642             [::]:0                 LISTENING       4100",
    ].join("\r\n");

    expect(parseNetstatListenerPid(output, 8642)).toBe(4100);
  });

  it("fails closed when two different processes claim the port", () => {
    const output = [
      "TCP    127.0.0.1:8642        0.0.0.0:0              LISTENING       4100",
      "TCP    [::]:8642             [::]:0                 LISTENING       4200",
    ].join("\n");

    expect(() => parseNetstatListenerPid(output, 8642)).toThrow(/multiple listener PIDs/);
  });
});

describe("PID safety", () => {
  it("never labels the current process as stale", () => {
    expect(decideStalePid(4200, 4200)).toEqual({
      listenerPid: 4200,
      currentPid: 4200,
      stalePid: null,
      action: "self",
    });
    expect(() => buildDetachedRestartCommand({ cwd, stalePid: 4200, currentPid: 4200 })).toThrow(/current BuildKit process/);
  });

  it("selects a different listener as stale", () => {
    expect(decideStalePid(4100, 4200).stalePid).toBe(4100);
    expect(decideStalePid(null, 4200).action).toBe("none");
  });
});

describe("detached restart command", () => {
  it("rebuilds, rechecks the listener, terminates, then starts detached", async () => {
    const plan = command();
    const events: string[] = [];

    const result = await runDetachedRestart(plan, {
      rebuild: async (build) => {
        events.push(`build:${build.args.join(" ")}`);
      },
      readListenerPid: async (port) => {
        events.push(`check:${port}`);
        return plan.stalePid;
      },
      terminate: async (pid) => {
        events.push(`terminate:${pid}`);
      },
      start: async (start) => {
        events.push(`start:${start.detached}:${start.stdio}`);
        return 4300;
      },
    });

    expect(events).toEqual([
      "build:/d /s /c npm.cmd run build",
      "check:8642",
      "terminate:4100",
      "start:true:ignore",
    ]);
    expect(result).toEqual({ stalePid: 4100, terminated: true, newPid: 4300 });
  });

  it("rejects altered sequencing and does not kill when the build fails", async () => {
    const plan = command();
    const invalid = { ...plan, build: { ...plan.build, args: ["/d", "/s", "/c", "npm.cmd", "run", "test"] } };
    expect(() => validateDetachedRestartCommand(invalid)).toThrow(/npm run build/);

    const events: string[] = [];
    await expect(runDetachedRestart(plan, {
      rebuild: async () => {
        events.push("build");
        throw new Error("build failed");
      },
      readListenerPid: async () => {
        events.push("check");
        return plan.stalePid;
      },
      terminate: async () => {
        events.push("terminate");
      },
      start: async () => {
        events.push("start");
        return 4300;
      },
    })).rejects.toThrow("build failed");
    expect(events).toEqual(["build"]);
  });

  it("refuses to kill a PID that changed ownership during the build", async () => {
    const plan = command();
    const events: string[] = [];

    await expect(runDetachedRestart(plan, {
      rebuild: async () => events.push("build"),
      readListenerPid: async () => 9999,
      terminate: async () => events.push("terminate"),
      start: async () => {
        events.push("start");
        return 4300;
      },
    })).rejects.toThrow(/listener changed/);
    expect(events).toEqual(["build"]);
  });
});
