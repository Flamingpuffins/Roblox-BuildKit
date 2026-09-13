import { readFileSync } from "node:fs";
import { expect, it } from "vitest";

it("wires selection previews with isolated clones, resize framing, close and unload cleanup", () => {
  const source = readFileSync(new URL("../plugin/src/120-toolbar.luau", import.meta.url), "utf8");
  expect(source).toContain('Instance.new("ViewportFrame")');
  expect(source).toContain('Instance.new("WorldModel")');
  expect(source).toContain("local copy = item:Clone()");
  expect(source).toContain('viewport:GetPropertyChangedSignal("AbsoluteSize"):Connect(frame)');
  expect(source).toContain('selection.SelectionChanged:Connect(refreshPhoto)');
  expect(source).toContain('if photo.Enabled and #roots <= 100 then');
  expect(source).toContain('selectionConnection:Disconnect(); clearPhotoCards(); photo:Destroy()');
  expect(source).toContain('photoButton:SetActive(photo.Enabled); refreshPhoto()');
  expect(source).not.toContain('item.Archivable =');
});
