import { describe, expect, it } from "vitest";
// @ts-expect-error shared browser ESM module intentionally has no declaration file.
import { parseFbxPreview } from "../viewer/mesh-import.js";
import { validateMeshPreview } from "../src/mesh-import.js";

const TINY_ASCII_FBX = `; FBX 7.4.0 project file
FBXHeaderExtension:  {
	FBXHeaderVersion: 1003
	FBXVersion: 7400
	Creator: "BuildKit browser parser test"
}
GlobalSettings:  {
	Version: 1000
	Properties70:  {
		P: "UpAxis", "UpAxis", "", "Integer",1
		P: "UpAxisSign", "UpAxisSign", "", "Integer",1
		P: "FrontAxis", "FrontAxis", "", "Integer",2
		P: "FrontAxisSign", "FrontAxisSign", "", "Integer",1
		P: "CoordAxis", "CoordAxis", "", "Integer",0
		P: "CoordAxisSign", "CoordAxisSign", "", "Integer",1
		P: "UnitScaleFactor", "UnitScaleFactor", "", "Double",1
	}
}
Definitions:  {
	Version: 100
	ObjectType: "Geometry" {
		Count: 1
	}
	ObjectType: "Model" {
		Count: 1
	}
}
Objects:  {
	Geometry: 1, "Geometry::Triangle", "Mesh" {
		GeometryVersion: 124
		Vertices: *9 {
			a: 0,0,0, 2,0,0, 0,1,0
		}
		PolygonVertexIndex: *3 {
			a: 0,1,-3
		}
	}
	Model: 2, "Model::Triangle", "Mesh" {
		Version: 232
		Properties70:  {
			P: "Lcl Translation", "Lcl Translation", "", "A",3,4,5
		}
	}
}
Connections:  {
	C: "OO",1,2
}
`;

describe("FBX browser preview contract", () => {
  it("emits a server-valid transformed preview from a genuine ASCII FBX", () => {
    const bytes = new TextEncoder().encode(TINY_ASCII_FBX);
    const raw = parseFbxPreview(bytes.buffer, "triangle.fbx");
    const preview = validateMeshPreview(raw);

    expect(preview.triangles).toBe(1);
    expect(preview.bounds).toEqual({ min: [3, 4, 5], max: [5, 5, 5], center: [4, 4.5, 5], size: [2, 1, 0] });
    expect(preview.pivot).toEqual([3, 4, 5]);
    expect(preview.meshes[0].transform).toHaveLength(16);
    expect(preview.meshes[0].transform.every(Number.isFinite)).toBe(true);
  });
});
