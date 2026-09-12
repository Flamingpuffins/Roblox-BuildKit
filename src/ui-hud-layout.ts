import { z } from "zod";

export const hudLayoutSchema = z.object({
  device: z.enum(["pc", "mobile", "console"]).default("pc"),
  width: z.number().int().min(256).max(16384).optional(),
  height: z.number().int().min(256).max(16384).optional(),
  avoidDefaultHud: z.boolean().default(true),
  ignoreInset: z.boolean().default(false),
  placements: z.array(z.object({
    id: z.string().min(1).max(120), x: z.number().finite(), y: z.number().finite(),
    width: z.number().finite().positive().max(16384), height: z.number().finite().positive().max(16384),
  })).max(500).default([]),
});

/** Conservative planning regions, not Roblox's private CoreGui geometry. */
export function hudLayout(input: unknown = {}) {
  const args = hudLayoutSchema.parse(input);
  const mobile = args.device === "mobile";
  const width = args.width ?? (mobile ? 736 : 1920), height = args.height ?? (mobile ? 414 : 1080);
  const regions: { id: string; x: number; y: number; width: number; height: number }[] = [];
  const add = (id: string, x: number, y: number, w: number, h: number) => regions.push({
    id, x: Math.max(0, x), y: Math.max(0, y), width: Math.min(width - Math.max(0, x), w), height: Math.min(height - Math.max(0, y), h),
  });
  // ponytail: conservative preview rectangles; replace with measured client bounds for exact device QA.
  add("topbar", 0, 0, width, 64);
  add("chat", mobile ? 15 : 24, mobile ? 58 : 72, width * (args.device === "pc" ? .25 : .4), height * (mobile ? .37 : args.device === "console" ? .43 : .3));
  add("health", width - 184, 16, 160, 40);
  if (args.device === "pc") add("player-list", width * .91 - 24, 72, width * .09, 160);
  const hotbarWidth = width * (mobile ? .27 : args.device === "console" ? .55 : .34);
  const hotbarHeight = hotbarWidth / (mobile ? 3 : 10) + 10;
  add("hotbar", (width - hotbarWidth) / 2, height - hotbarHeight - 14, hotbarWidth, hotbarHeight);
  if (mobile) {
    add("movement", 0, height * .43, width * .4, height * .57);
    add("jump", width - 110, height - 104, 98, 92);
  }
  if (args.device === "console") {
    add("safe-left", 0, 0, 16, height); add("safe-right", width - 16, 0, 16, height);
    add("safe-bottom", 0, height - 16, width, 16);
  }
  const reserved = args.avoidDefaultHud ? regions : [];
  const overlaps = args.placements.flatMap(p => reserved.filter(r => p.x < r.x + r.width && p.x + p.width > r.x && p.y < r.y + r.height && p.y + p.height > r.y).map(r => ({ nodeId: p.id, region: r.id })));
  return {
    device: args.device, width, height, avoidDefaultHud: args.avoidDefaultHud, approximation: true,
    coordinates: "Full screen pixels, origin top-left; placements use bounding-box top-left, not AnchorPoint position.",
    previewContentOrigin: { x: 0, y: args.ignoreInset ? 0 : 42 },
    reserved, overlaps,
    policy: "Keep interactive HUD outside reserved rectangles by default. Use avoidDefaultHud=false only when the user explicitly requests ignoring/replacing Roblox HUD. ignoreInset alone is NOT an opt-out. Add an 8px gap. Decorative fullscreen backgrounds may overlap.",
    placement: "For a manually positioned node, choose a non-overlapping full-screen rectangle, subtract previewContentOrigin.y for BuildKit content coordinates, then add AnchorPoint * node size to get its position. Scale values use the parent content size. Nested/auto-layout parents require their own coordinate conversion.",
    runtime: "Preview's 42px content offset is not a Roblox guarantee. Use ScreenGui.ScreenInsets=CoreUISafeInsets and GuiService:GetInsetArea(CoreUISafeInsets) in a client playtest; verify chat, health, inventory, mobile movement/jump and optional menus separately. Insets do not reserve every HUD widget. Touch-capable PCs can also show touch controls; the Mobile preset models that layout.",
    conditional: ["Open backpack/inventory", "Emotes, self-view, captures and other user-enabled menus", "Device cutouts and user UI/text-size settings"],
    docs: "https://create.roblox.com/docs/ui/on-screen-containers",
  };
}
