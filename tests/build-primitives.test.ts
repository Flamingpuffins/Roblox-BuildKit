import { readFile } from "node:fs/promises";
import { describe, expect, it } from "vitest";
import { beamBetween, bridgeBetween, railingPath, type AuthoredConnection, type RawPart, type XYZ } from "../viewer/build-primitives.js";
import { BUILD_SPEC } from "../src/schemas.js";
import { runGeneratorSource } from "../src/generators.js";

// Independent CFrame.Angles XYZ application: rotate Z, then Y, then X.
function world(part: RawPart, local: XYZ): XYZ {
  const [rx, ry, rz] = part.rot.map(v => v * Math.PI / 180);
  let [x, y, z] = local;
  [x, y] = [x * Math.cos(rz) - y * Math.sin(rz), x * Math.sin(rz) + y * Math.cos(rz)];
  [x, z] = [x * Math.cos(ry) + z * Math.sin(ry), -x * Math.sin(ry) + z * Math.cos(ry)];
  [y, z] = [y * Math.cos(rx) - z * Math.sin(rx), y * Math.sin(rx) + z * Math.cos(rx)];
  return [x + part.pos[0], y + part.pos[1], z + part.pos[2]];
}
function close(a: number[], b: number[]) { a.forEach((v, i) => expect(v).toBeCloseTo(b[i], 7)); }

describe("endpoint build primitives", () => {
  it("places both local-X end faces exactly for all octants, verticals and gimbal cases", () => {
    const from: XYZ = [11, -3, 8];
    const directions: XYZ[] = [[0, 1, 0], [0, -1, 0], [0, 0, 1], [0, 0, -1], [1, 0, 0], [-1, 0, 0], [0, 2, 3], [0, -2, -3], [1e-10, 2, 3]];
    for (const x of [-4, 4]) for (const y of [-5, 5]) for (const z of [-6, 6]) directions.push([x, y, z]);
    for (const shape of ["box", "cylinder"] as const) for (const delta of directions) {
      const to = from.map((v, i) => v + delta[i]) as XYZ;
      const p = beamBetween({ from, to, width: 0.2, shape });
      close(world(p, [-p.size[0] / 2, 0, 0]), from);
      close(world(p, [p.size[0] / 2, 0, 0]), to);
      expect(p.size.slice(1)).toEqual([0.2, 0.2]);
    }
  });

  it.each([0, 0.4, 2.3, -2.3])("has exact endpoints and a supported, gap-free deck for rise %s", rise => {
    const from: XYZ = [3, 8, -9], to: XYZ = [-13, 8 + rise, 3];
    const args = { from, to, width: 3, name: "crossing", color: [80, 90, 100] as XYZ };
    const parts = bridgeBetween(args), deck = parts.filter(p => p.name.includes("/deck-"));
    expect(bridgeBetween(args)).toEqual(parts);
    expect(new Set(parts.map(p => p.id)).size).toBe(parts.length);
    expect(new Set(parts.map(p => p.name)).size).toBe(parts.length);
    expect(BUILD_SPEC.safeParse({ kind: "prop", center: [0, 0, 0], parts }).success).toBe(true);
    close(world(deck[0], [-deck[0].size[0] / 2, deck[0].size[1] / 2, 0]), from);
    const last = deck.at(-1)!;
    close(world(last, [last.size[0] / 2, last.size[1] / 2, 0]), to);
    const bottom = Math.min(from[1], to[1]) - 0.5;
    for (let i = 0; i < deck.length; i++) {
      const p = deck[i];
      expect(p.pos[1] - p.size[1] / 2).toBeCloseTo(bottom);
      if (!i) continue;
      const prev = deck[i - 1];
      // Full-width neighboring foundation faces meet exactly, without overlap.
      for (const edge of [-1.5, 0, 1.5]) close(
        world(prev, [prev.size[0] / 2, -prev.size[1] / 2, edge]),
        world(p, [-p.size[0] / 2, -p.size[1] / 2, edge]),
      );
      const top = p.pos[1] + p.size[1] / 2, prevTop = prev.pos[1] + prev.size[1] / 2;
      expect(Math.abs(top - prevTop)).toBeLessThanOrEqual(0.5 + 1e-8);
    }
    expect(deck[0].size[0]).toBeGreaterThanOrEqual(3);
    expect(last.size[0]).toBeGreaterThanOrEqual(3);
    // Every guard post foot is on a deck surface, including descending risers.
    for (const p of parts.filter(p => p.name.includes("/post-"))) {
      const foot = world(p, [-p.size[0] / 2, 0, 0]);
      expect(deck.some(d => {
        const dx = foot[0] - d.pos[0], dz = foot[2] - d.pos[2];
        const yaw = d.rot[1] * Math.PI / 180;
        return Math.abs(dx * Math.cos(yaw) - dz * Math.sin(yaw)) <= d.size[0] / 2 + 1e-7
          && Math.abs(foot[1] - d.pos[1] - d.size[1] / 2) < 1e-7;
      })).toBe(true);
    }
  });

  it("shares corner posts and bounds spacing on a sloped railing", () => {
    const parts = railingPath({ points: [[0, 0, 0], [6, 2, 0], [6, 2, 4]], postSpacing: 3 });
    const posts = parts.filter(p => p.name.includes("/post-"));
    expect(posts).toHaveLength(6);
    expect(parts.filter(p => p.name.includes("/top-"))).toHaveLength(2);
    const feet = posts.map(p => world(p, [-p.size[0] / 2, 0, 0]));
    for (let i = 1; i < feet.length; i++) expect(Math.hypot(...feet[i].map((v, j) => v - feet[i - 1][j]))).toBeLessThanOrEqual(3 + 1e-8);
  });

  it("rejects invalid, impossible and unbounded geometry", () => {
    for (const width of [0, -1, NaN, Infinity]) expect(() => beamBetween({ from: [0, 0, 0], to: [1, 2, 3], width })).toThrow();
    expect(() => beamBetween({ from: [0, 0, 0], to: [0, 0, 0], width: 1 })).toThrow();
    expect(() => beamBetween({ from: [NaN, 0, 0], to: [1, 0, 0], width: 1 })).toThrow();
    expect(() => beamBetween({ from: new Array(3) as XYZ, to: [1, 0, 0], width: 1 })).toThrow();
    for (const to of [[0, 2, 0], [2, 2, 0], [10, 20, 0]] as XYZ[]) expect(() => bridgeBetween({ from: [0, 0, 0], to, width: 3 })).toThrow();
    expect(() => bridgeBetween({ from: [0, 0, 0], to: [10000, 5000, 0], width: 3 })).toThrow();
    expect(() => railingPath({ points: [[0, 0, 0], [0, 0, 0]] })).toThrow();
    expect(() => railingPath({ points: [[0, 0, 0], [1e9, 0, 0]], postSpacing: 0.01 })).toThrow();
  });

  it("allows a deck without guards and separate stable assembly prefixes", () => {
    const args = { from: [0, 0, 0] as XYZ, to: [12, 0, 0] as XYZ, width: 3, guardrails: false };
    const a = bridgeBetween({ ...args, name: "a" }), b = bridgeBetween({ ...args, name: "b" });
    expect(a).toHaveLength(1);
    expect(a[0].size).toEqual([12, 0.5, 3]);
    expect(new Set([...a, ...b].map(p => p.id)).size).toBe(2);
  });

  it("authors stable joints with coincident rotated local points and supported post feet", () => {
    for (const rise of [0, 2.3, -2.3]) {
      const connections: AuthoredConnection[] = [];
      const args = { name: "bridge/post-prefix", from: [3, 8, -9] as XYZ, to: [-13, 8 + rise, 3] as XYZ, width: 3 };
      const parts = bridgeBetween({ ...args, connections });
      const again: AuthoredConnection[] = [];
      expect(bridgeBetween({ ...args, connections: again })).toEqual(parts);
      expect(again).toEqual(connections);
      expect(new Set(connections.map(c => c.id)).size).toBe(connections.length);
      const byId = new Map(parts.map(p => [p.id, p]));
      expect(connections.some(c => c.type === "supportedBy")).toBe(true);
      for (const c of connections) {
        const a = byId.get(c.a.part)!, b = byId.get(c.b.part)!;
        expect(a).toBeDefined(); expect(b).toBeDefined();
        close(world(a, c.a.point), world(b, c.b.point));
        for (const [p, point] of [[a, c.a.point], [b, c.b.point]] as const) point.forEach((v, i) => expect(Math.abs(v)).toBeLessThanOrEqual(p.size[i] / 2 + 1e-7));
        if (c.type === "supportedBy") expect(c.b.point[1]).toBeCloseTo(b.size[1] / 2);
      }
    }
    const connections: AuthoredConnection[] = [];
    const rails = railingPath({ points: [[1, 2, 3], [-4, 6, -2], [1, 2, 3]], connections });
    expect(connections).toHaveLength(8);
    const byId = new Map(rails.map(p => [p.id, p]));
    for (const c of connections) close(world(byId.get(c.a.part)!, c.a.point), world(byId.get(c.b.part)!, c.b.point));
    const saved = structuredClone(connections);
    expect(() => railingPath({ points: [[0, 0, 0], [1, 0, 0], [1, 0, 0]], connections })).toThrow();
    expect(connections).toEqual(saved);
    expect(() => bridgeBetween({ from: [0, 0, 0], to: [1, 50, 0], width: 3, connections })).toThrow();
    expect(connections).toEqual(saved);
  });

  it("runs a plain helper copy in the existing import-free sandbox", async () => {
    const source = await readFile(new URL("../viewer/build-primitives.js", import.meta.url), "utf8");
    const generator = `${source.replace(/export function /g, "function ")}\nexport function generate() {
      return [{action: 'build', args: {kind: 'prop', center: [0,0,0], parts:
        bridgeBetween({from:[0,0,0],to:[20,2,0],width:3,name:'sandbox'})}}];
    }`;
    expect(runGeneratorSource(generator)).toHaveLength(1);
  });
});
