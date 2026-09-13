import { beforeEach, describe, expect, it, vi } from "vitest";

const saveConfig = vi.hoisted(() => vi.fn());

vi.mock("../src/config.js", async () => {
  const actual = await vi.importActual<typeof import("../src/config.js")>("../src/config.js");
  return { ...actual, saveConfig };
});

import { Bridge } from "../src/bridge.js";

describe("Bridge UI settings persistence", () => {
  it('clears optional endpoints and cookies in owner and client caches but preserves blank keys', async () => {
    for (const client of [false,true]) {
      const bridge=new Bridge();
      await bridge.persistConfig({robloSecurity:'test-cookie',comfyUrl:'http://localhost:8188',openCloudKey:'test-key'});
      if(client) {
        (bridge as any).mode='client';
        vi.spyOn(bridge as any,'httpJson').mockResolvedValue({ok:true});
      }
      await expect(bridge.persistConfig({robloSecurity:'',comfyUrl:'',openCloudKey:''})).resolves.toBe(true);
      expect(bridge.getConfig()).toEqual({openCloudKey:'test-key'});
    }
  });
  beforeEach(() => {
    saveConfig.mockReset();
    saveConfig.mockResolvedValue(undefined);
  });

  it("does not commit the owner cache when durable persistence fails", async () => {
    const bridge = new Bridge();
    await expect(bridge.persistConfig({ openCloudKey: "old-secret", creatorId: "11", creatorType: "user" })).resolves.toBe(true);
    expect(bridge.getConfig()).toMatchObject({ openCloudKey: "old-secret", creatorId: "11", creatorType: "user" });

    saveConfig.mockRejectedValueOnce(new Error("disk failure"));
    await expect(bridge.persistConfig({ openCloudKey: "new-secret", creatorId: "22", creatorType: "group" })).resolves.toBe(false);
    expect(bridge.getConfig()).toMatchObject({ openCloudKey: "old-secret", creatorId: "11", creatorType: "user" });
  });

  it("serializes concurrent durable updates and retains both committed fields", async () => {
    let active = 0;
    let maximumActive = 0;
    const saved: Array<Record<string, unknown>> = [];
    saveConfig.mockImplementation(async (config: Record<string, unknown>) => {
      active += 1;
      maximumActive = Math.max(maximumActive, active);
      saved.push({ ...config });
      await new Promise((resolve) => setTimeout(resolve, 5));
      active -= 1;
    });

    const bridge = new Bridge();
    await expect(Promise.all([
      bridge.persistConfig({ creatorId: "101" }),
      bridge.persistConfig({ creatorType: "group" }),
    ])).resolves.toEqual([true, true]);
    expect(maximumActive).toBe(1);
    expect(saved).toHaveLength(2);
    expect(saved[1]).toMatchObject({ creatorId: "101", creatorType: "group" });
    expect(bridge.getConfig()).toMatchObject({ creatorId: "101", creatorType: "group" });
  });
});
