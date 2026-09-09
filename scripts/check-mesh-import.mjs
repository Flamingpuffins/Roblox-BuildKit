import { validateMeshPreview } from "../dist/mesh-import.js";
import { readFile } from "node:fs/promises";

const preview = { version: 1, triangles: 1, meshes: [{ name: "fixture", vertices: [0, 0, 0, 1, 0, 0, 0, 1, 0], indices: [0, 1, 2], transform: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1] }], bounds: { min: [0, 0, 0], max: [1, 1, 0], center: [0.5, 0.5, 0], size: [1, 1, 0] }, pivot: [0, 0, 0] };
if (validateMeshPreview(preview).triangles !== 1) throw new Error("preview validation failed");
const plugin = await readFile(new URL("../plugin/src/145-mesh-import.luau", import.meta.url), "utf8");
for (const token of ["MeshImport.build", "InsertService:LoadAsset", "cleanScripts", "MeshPart"]) if (!plugin.includes(token)) throw new Error(`mesh plugin missing ${token}`);
console.log("Mesh import checks passed: bounded preview and triangle contract");
