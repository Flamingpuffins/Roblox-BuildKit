// SPDX-License-Identifier: GPL-3.0-only
// Avatar renderer integration. RoAvatar Renderer: https://github.com/steinann/RoAvatar-Renderer
import { API, CFrame, FLAGS, Instance, RBXRenderer, Outfit, OutfitRenderer, Authentication, Vector3 } from "./avatar/vendor/renderer.js";
import { setupPanelLayout } from "./panel-layout.js";
import { applyWorkbenchNavigation } from "./workbench-nav.js";

// Upstream throws when a load label is stopped twice (happens when a body swap supersedes a pending load),
// which aborts the render. The label list is only a loading indicator, so dropping the duplicate is safe.
const stopLoading = API.Misc.stopCurrentlyLoadingAssets;
API.Misc.stopCurrentlyLoadingAssets = (label) => { try { stopLoading(label); } catch { /* already stopped */ } };

const $ = (id) => document.getElementById(id);
const status = $("status"), catalogStatus = $("catalog-status"), viewport = $("viewport");
const assetUrl = (url, format = "") => `/avatar/asset?${new URLSearchParams({ url: String(url), format })}`;
const storeUrl = (id, itemType) => `https://www.roblox.com/${itemType === "Bundle" ? "bundles" : "catalog"}/${id}/`;

// Upstream's online rig IDs require account auth; use its pinned public base assets instead.
FLAGS.ONLINE_ASSETS = false;
FLAGS.RIG_PATH = "https://raw.githubusercontent.com/steinann/RoAvatar/55ce29833a70411b541c53ed12b2b407523c99da/public/assets/";
FLAGS.ASSETS_PATH = `${FLAGS.RIG_PATH}rbxasset/`;
FLAGS.USE_WORKERS = true;
FLAGS.INCLUDE_REQUEST_CREDENTIALS_OVERRIDE = "omit";
FLAGS.API_REQUEST_RETRY = false;
FLAGS.GEAR_ENABLED = false;
FLAGS.AUDIO_ENABLED = false;
let lastAssetError = "";
FLAGS.FETCH_FUNC = async (url, options = {}) => {
  if (options.method && options.method !== "GET") throw new Error("Avatar preview is read-only");
  const response = await fetch(assetUrl(url, new Headers(options.headers).get("Roblox-AssetFormat") || ""));
  // Roblox gates some catalog items behind account auth; remember why so a stalled load can explain itself.
  if (!response.ok) lastAssetError = (await response.clone().json().catch(() => null))?.error || `asset request failed (HTTP ${response.status})`;
  return response;
};
FLAGS.IMAGE_FUNC = async (url) => assetUrl(url);

async function api(path, params) {
  const response = await fetch(`${path}?${new URLSearchParams(params ?? {})}`);
  const body = await response.json();
  if (!body.ok) throw new Error(body.error || `Request failed (HTTP ${response.status})`);
  return body;
}

function report(message, warn = false) {
  status.textContent = message;
  status.classList.toggle("warn", warn);
}

/* ---------- avatar state ---------- */
const LAST_AVATAR_KEY = "buildkit.avatar.last.v1";
const COLOR_PARTS = [["head", "headColor3", "Head"], ["torso", "torsoColor3", "Torso"], ["leftArm", "leftArmColor3", "Left arm"],
  ["rightArm", "rightArmColor3", "Right arm"], ["leftLeg", "leftLegColor3", "Left leg"], ["rightLeg", "rightLegColor3", "Right leg"]];
const SCALE_FIELDS = [["height", "Height", 0.5, 1.5, 0.01], ["width", "Width", 0.5, 1.5, 0.01], ["head", "Head", 0.5, 1.5, 0.01],
  ["depth", "Depth", 0.5, 1.5, 0.01], ["proportion", "Proportion", 0, 1, 0.01], ["bodyType", "Body type", 0, 1, 0.01]];

let outfit = new Outfit(), lastGood = outfit.clone(), renderer;
let hideHead = false, hideFace = false;
outfit.bodyColors.setAll($("skin").value.slice(1));

/* ---------- render queue ---------- */
// Changes run one at a time: starting a new outfit mid-render leaves body parts and layered
// clothing half-compiled, which shows up as detached floating garments. Progress is driven by
// polling the renderer's own state rather than its events, because a change that compiles no new
// meshes (an R6 swap, a colour tweak) reports no render at all, and a late event from the previous
// render would otherwise be mistaken for this one finishing.
let notice = "", renderIssue = "", busy = false, settled = true, retried = false, repairs = 0, graftRenders = 0, renderSeen = false, poll;
// Hiding a head or re-welding R6 accessories needs one more render; a rebuilt tree can need a second.
const MAX_REPAIRS = 2;
const queued = [];
const CHANGE_TIMEOUT = 60_000;
const IDLE_GRACE = 1_500;

function change(message, mutate) {
  queued.push([message, mutate]);
  if (!busy) startNext();
}

function startNext() {
  const job = queued.shift();
  if (!job) { busy = false; return; }
  const [message, mutate] = job;
  busy = true;
  settled = false;
  retried = false;
  repairs = 0;
  graftRenders = 0;
  renderSeen = false;
  notice = "";
  renderIssue = "";
  lastAssetError = "";
  report(`${message}…`);
  lastGood = outfit.clone();
  mutate();
  renderer.setOutfit(outfit);
  watchRender();
}

function watchRender() {
  clearInterval(poll);
  const startedAt = Date.now();
  let idleSince = 0;
  poll = setInterval(() => {
    if (settled) { clearInterval(poll); return; }
    const working = renderer.currentlyUpdating || renderer.hasNewUpdate || renderer.currentlyChangingRig;
    if (working) { idleSince = 0; }
    else if (!idleSince) { idleSince = Date.now(); }
    // The outfit is applied; wait for a render result, or accept a change that had nothing to compile.
    if (idleSince && (renderSeen || Date.now() - idleSince > IDLE_GRACE)) { finish(); return; }
    // An asset the renderer can neither load nor fail on leaves the change hanging; give it up.
    if (Date.now() - startedAt > CHANGE_TIMEOUT) rollback(lastAssetError || "the item did not load");
  }, 200);
}

function finish() {
  if (settled) return;
  settled = true;
  clearInterval(poll);
  persistLastAvatar();
  startNext();
}

function rollback(reason) {
  settled = true;
  clearInterval(poll);
  // The rollback render succeeds, so keep the failure visible instead of letting "Avatar ready" hide it.
  notice = `Change failed (${reason}); kept the previous avatar`;
  report(notice, true);
  if (outfit === lastGood) { startNext(); return; }
  outfit = lastGood;
  settled = false;
  renderSeen = false;
  syncControls();
  renderer.setOutfit(outfit);
  watchRender();
}

/* ---------- equipped ---------- */
const thumbnailCache = new Map();

function showEquipped() {
  const list = $("worn");
  list.replaceChildren();
  refreshAnimations();
  if (!outfit.assets.length) {
    const empty = document.createElement("p");
    empty.className = "empty";
    empty.textContent = "Nothing equipped.";
    list.append(empty);
    return;
  }
  for (const asset of outfit.assets) {
    const row = document.createElement("div");
    row.className = "worn";

    const thumb = document.createElement("div");
    thumb.className = "thumb";
    const image = document.createElement("img");
    image.alt = "";
    image.dataset.assetId = asset.id;
    const cached = thumbnailCache.get(asset.id);
    if (cached) image.src = assetUrl(cached);
    thumb.append(image);

    const details = document.createElement("div");
    details.className = "details";
    const link = document.createElement("a");
    link.className = "name";
    link.href = storeUrl(asset.id, "Asset");
    link.target = "_blank";
    link.rel = "noopener noreferrer";
    link.textContent = asset.name || `Asset ${asset.id}`;
    const slot = document.createElement("span");
    slot.className = "slot";
    slot.textContent = asset.assetType?.name ?? "";
    const price = document.createElement("span");
    price.className = "price";
    price.dataset.assetId = asset.id;
    price.textContent = describeAsset(detailsCache.get(asset.id));
    details.append(link, slot, price);

    const actions = document.createElement("div");
    actions.className = "actions";
    const animation = animationNameFor(asset);
    if (animation) {
      // An animation pack or emote is played on demand rather than worn on a slot.
      const use = document.createElement("button");
      use.textContent = "Use";
      use.title = `Play ${link.textContent} on the avatar`;
      use.onclick = () => {
        if (![...$("animation").options].some((option) => option.value === animation)) {
          $("animation").append(new Option(`${asset.name || asset.id}`, animation));
        }
        $("animation").value = animation;
        playAnimation(animation);
        report(`Playing ${link.textContent}`);
      };
      actions.append(use);
    }
    const remove = document.createElement("button");
    remove.textContent = "Remove";
    remove.onclick = () => change(`Removing ${link.textContent}`, () => outfit.removeAsset(asset.id));
    actions.append(remove);

    row.append(thumb, details, actions);
    list.append(row);
  }
  loadEquippedThumbnails();
  loadEquippedDetails();
}

// Creator and price, the way the catalog cards show them.
const detailsCache = new Map();

// Roblox labels a zero-price item "Free" rather than "0 R$".
function priceLabel(item) {
  if (item.price) return `${item.price} R$`;
  return item.priceStatus || (item.price === 0 ? "Free" : "");
}

function describeAsset(details) {
  return details ? [details.creator, priceLabel(details)].filter(Boolean).join(" · ") : "";
}

async function loadEquippedDetails() {
  const missing = [...new Set(outfit.assets.map((asset) => asset.id))].filter((id) => !detailsCache.has(id));
  if (missing.length) {
    try {
      const { details } = await api("/avatar/catalog/details", { ids: missing.join(",") });
      for (const id of missing) detailsCache.set(id, details[id] ?? null);
    } catch { return; } // the panel is still usable without prices
  }
  for (const label of document.querySelectorAll("#worn .price[data-asset-id]")) {
    label.textContent = describeAsset(detailsCache.get(Number(label.dataset.assetId)));
  }
}

async function loadEquippedThumbnails() {
  const missing = [...new Set(outfit.assets.map((asset) => asset.id))].filter((id) => !thumbnailCache.has(id));
  if (missing.length) {
    try {
      const { thumbnails } = await api("/avatar/catalog/thumbnails", { kind: "Asset", ids: missing.join(",") });
      for (const id of missing) thumbnailCache.set(id, thumbnails[id] ?? null);
    } catch { return; } // icons are decoration; a thumbnail outage must not disturb the avatar
  }
  for (const image of document.querySelectorAll("#worn img[data-asset-id]")) {
    const url = thumbnailCache.get(Number(image.dataset.assetId));
    if (url && !image.getAttribute("src")) image.src = assetUrl(url);
  }
}

// Layered clothing. Roblox fits these to an R6 body in a real place, but this preview cannot: the R6
// rig it renders has no cage for the clothing to wrap onto, so the item stays equipped and unshown.
const LAYERED_TYPES = new Set([64, 65, 66, 67, 68, 69, 70, 71, 72]);
// Body-part bundles, dynamic heads, animation packs and emotes have no R6 equivalent at all.
const R6_INCOMPATIBLE_TYPES = new Set([27, 28, 29, 30, 31, 48, 49, 50, 51, 52, 53, 54, 55, 56, 61, 78, 79]);
const onR6 = () => String(outfit.playerAvatarType) === "R6";

function addAssetToOutfit(asset) {
  outfit.addAsset(asset.id, asset.typeId ?? asset.type, asset.name || `Asset ${asset.id}`);
  const added = outfit.getAssetId(asset.id);
  if (added && asset.order != null) added.setOrder(asset.order);
}

function setOutfitFromPayload(payload) {
  outfit = new Outfit();
  const assets = Array.isArray(payload?.assets) ? payload.assets.filter((asset) => Number.isSafeInteger(asset?.id) && Number.isSafeInteger(asset?.typeId)) : [];
  const requestedRig = payload?.rigType === "R6" ? "R6" : "R15";
  const requiresR15 = requestedRig === "R6" && assets.some((asset) => R6_INCOMPATIBLE_TYPES.has(asset.typeId));
  outfit.playerAvatarType = requiresR15 ? "R15" : requestedRig;
  const scales = payload?.scales && typeof payload.scales === "object" ? payload.scales : {};
  Object.assign(outfit.scale, Object.fromEntries(SCALE_FIELDS
    .map(([key]) => [key, Number(scales[key])])
    .filter(([, value]) => Number.isFinite(value))));
  for (const [key, field] of COLOR_PARTS) {
    if (typeof payload?.bodyColors?.[key] === "string") outfit.bodyColors[field] = payload.bodyColors[key];
  }
  for (const asset of assets) addAssetToOutfit(asset);
  hideHead = payload?.hideHead === true;
  hideFace = payload?.hideFace === true;
}

function readLastAvatar() {
  try {
    const value = JSON.parse(localStorage.getItem(LAST_AVATAR_KEY) || "null");
    return value && Array.isArray(value.assets) && value.assets.length <= 64 ? value : null;
  } catch { return null; }
}

function persistLastAvatar() {
  try { localStorage.setItem(LAST_AVATAR_KEY, JSON.stringify(currentOutfitPayload())); } catch { /* storage is optional */ }
}

async function equip(item) {
  // Gear is browsable because Roblox lists it under Accessories, but it is a tool, not a worn slot.
  if (item.itemType === "Asset" && item.typeId === 19) throw new Error(`${item.name} is gear, which an avatar cannot wear`);
  const assets = item.itemType === "Bundle"
    ? (await api("/avatar/catalog/bundle", { id: item.id })).items.map((entry) => ({ id: entry.id, type: entry.assetType, name: entry.name }))
    : [{ id: item.id, type: item.typeId, name: item.name }];
  if (!assets.length) throw new Error("That bundle has no wearable parts");
  if (onR6() && assets.every((asset) => R6_INCOMPATIBLE_TYPES.has(asset.type))) {
    throw new Error(`${item.name} has no R6 version; switch the rig to R15 to wear it`);
  }
  const wearable = onR6() ? assets.filter((asset) => !R6_INCOMPATIBLE_TYPES.has(asset.type)) : assets;
  change(`Equipping ${item.name}`, () => { for (const asset of wearable) addAssetToOutfit(asset); });

}

/* ---------- head replacement accessories ---------- */
// Items like Shadowed Head are hats whose mesh sits directly on the head's own surface. Roblox renders
// only the accessory; here the two surfaces fight and skin shows through, so hide the head underneath.
// Only near-coincident, fully enclosing accessories qualify - a helmet or a hood must keep the face.
const HEAD_COVER_SLACK = 1.25;

function headCoveredBy(rig) {
  const head = rig?.FindFirstChild?.("Head");
  if (!head) return null;
  const headSize = head.Prop("Size"), headAt = head.Prop("CFrame").Position;
  const dimensions = [headSize.X, headSize.Y, headSize.Z];
  for (const child of rig.GetChildren()) {
    if (child.className !== "Accessory") continue;
    const handle = child.FindFirstChild("Handle");
    if (!handle || !handle.HasProperty("Size") || !handle.HasProperty("CFrame")) continue;
    const size = handle.Prop("Size"), at = handle.Prop("CFrame").Position;
    const extents = [size.X, size.Y, size.Z];
    const encloses = extents.every((extent, axis) => {
      const scaled = extent >= dimensions[axis] && extent <= dimensions[axis] * HEAD_COVER_SLACK;
      const covered = at[axis] - extent / 2 <= headAt[axis] - dimensions[axis] / 2
        && at[axis] + extent / 2 >= headAt[axis] + dimensions[axis] / 2;
      return scaled && covered;
    });
    if (encloses) return head;
  }
  return null;
}

// Returns true when the head's visibility changed and the avatar needs one more render.
function applyHeadReplacement() {
  const rig = renderer.currentRig;
  const head = rig?.FindFirstChild?.("Head");
  if (!head) return false;
  const hidden = hideHead || headCoveredBy(rig) !== null;
  const faceHidden = hideFace || hidden;
  let changed = false;
  if (Boolean(head.PropOrDefault("Transparency", 0)) !== hidden) {
    head.setProperty("Transparency", hidden ? 1 : 0);
    changed = true;
  }
  for (const child of head.GetDescendants()) {
    if (child.className !== "Decal" && child.className !== "Texture") continue;
    if (Boolean(child.PropOrDefault("Transparency", 0)) !== faceHidden) {
      child.setProperty("Transparency", faceHidden ? 1 : 0);
      changed = true;
    }
  }
  return changed;
}

// R6 rigs never place their accessory handles: the renderer leaves each Handle at the CFrame it had
// in the asset file, so hats and hair sit around the legs. Re-weld them the way the weld describes.
function placeR6Accessories() {
  const rig = renderer.currentRig;
  if (!rig || String(outfit.playerAvatarType) !== "R6") return false;
  let moved = false;
  for (const child of rig.GetChildren()) {
    if (child.className !== "Accessory") continue;
    const handle = child.FindFirstChild("Handle");
    const weld = handle?.GetChildren().find((entry) => entry.className === "Weld" || entry.className === "Motor6D");
    const part0 = weld?.PropOrDefault("Part0", null), part1 = weld?.PropOrDefault("Part1", null);
    if (!handle || !weld || !part0?.HasProperty?.("CFrame") || !part1?.HasProperty?.("CFrame")) continue;
    const target = part1 === handle
      ? part0.Prop("CFrame").multiply(weld.Prop("C0")).multiply(weld.Prop("C1").inverse())
      : part0 === handle
        ? part1.Prop("CFrame").multiply(weld.Prop("C1")).multiply(weld.Prop("C0").inverse())
        : null;
    if (!target) continue;
    const at = handle.Prop("CFrame").Position;
    const orientation = handle.Prop("CFrame").Orientation, targetOrientation = target.Orientation;
    if (Math.hypot(at[0] - target.Position[0], at[1] - target.Position[1], at[2] - target.Position[2]) < 0.001
      && Math.hypot(orientation[0] - targetOrientation[0], orientation[1] - targetOrientation[1], orientation[2] - targetOrientation[2]) < 0.001) continue;
    handle.setProperty("CFrame", target);
    moved = true;
  }
  return moved;
}

// Layered clothing on an R6 body. Roblox does this with an "adapter": the invisible R15 body parts,
// which carry the standard clothing cages, welded inside the R6 blocks. The garment deforms onto those
// cages and so follows the R6 silhouette. These offsets are Roblox's own, read out of its
// content/avatar/unification/AdapterReference model; the parts and cages themselves come from the R15
// rig the renderer already loads, so nothing of Roblox's is redistributed here.
const R6_ADAPTER = [
  ["Torso", "UpperTorso", [0, 0.225, 0], [2, 1.68, 1]],
  ["Torso", "LowerTorso", [0, -0.825, 0], [2, 0.4201, 1]],
  ["Left Arm", "LeftHand", [0, -0.9456, 0], [1, 0.3151, 1]],
  ["Left Arm", "LeftLowerArm", [0, -0.2884, 0], [1, 1.1045, 1]],
  ["Left Arm", "LeftUpperArm", [0, 0.334, 0], [1, 1.2271, 1]],
  ["Right Arm", "RightHand", [0, -0.9456, 0], [1, 0.3151, 1]],
  ["Right Arm", "RightLowerArm", [0, -0.2884, 0], [1, 1.1045, 1]],
  ["Right Arm", "RightUpperArm", [0, 0.334, 0], [1, 1.2271, 1]],
  // Roblox's reference model has its right leg posed 0.2 lower than its left; the rig is symmetric.
  ["Left Leg", "LeftFoot", [0, -0.8274, 0], [1, 0.315, 1]],
  ["Left Leg", "LeftLowerLeg", [0, -0.1458, 0], [1, 1.2528, 1]],
  ["Left Leg", "LeftUpperLeg", [0, 0.6733, 0], [1, 1.2774, 0.9999]],
  ["Right Leg", "RightFoot", [0, -0.8274, 0], [1, 0.315, 1]],
  ["Right Leg", "RightLowerLeg", [0, -0.1458, 0], [1, 1.2528, 1]],
  ["Right Leg", "RightUpperLeg", [0, 0.6733, 0], [1, 1.2774, 0.9999]],
];
let cagedRig;

// Welds the caged R15 parts inside the R6 blocks. They are invisible: only their cages matter.
async function mountR6Cages() {
  const rig = renderer.currentRig;
  if (!rig || !onR6()) return false;
  if (cagedRig === rig && rig.FindFirstChild("Torso")?.FindFirstChild("UpperTorso")) return false;
  const caged = (await API.Asset.GetRBX("roavatar://RigR15.rbxm", undefined))?.generateTree?.();
  if (!caged) return false;
  const pieces = new Map(caged.GetDescendants().filter((part) => part.className === "MeshPart").map((part) => [String(part.Prop("Name")), part]));
  let mounted = 0;
  for (const [blockName, pieceName, offset, size] of R6_ADAPTER) {
    const block = rig.FindFirstChild(blockName), piece = pieces.get(pieceName);
    if (!block || !piece || block.FindFirstChild(pieceName)) continue;
    piece.setProperty("Transparency", 1);
    piece.setProperty("Size", new Vector3(...size));
    const at = new CFrame(...offset);
    piece.setProperty("CFrame", block.Prop("CFrame").multiply(at));
    for (const child of piece.GetChildren()) if (child.className === "Motor6D" || child.className === "Weld") child.Destroy();
    const weld = new Instance("Weld");
    weld.setProperty("Name", "BuildKitAdapterWeld");
    weld.setProperty("Part0", block);
    weld.setProperty("Part1", piece);
    weld.setProperty("C0", at);
    weld.setProperty("C1", new CFrame());
    weld.setParent(piece);
    piece.setParent(block);
    mounted++;
  }
  cagedRig = rig;
  return mounted > 0;
}

// The renderer refuses to parent a layered accessory into an R6 rig (`!isLayered || avatarType === R15`
// in applyDescription), so put it there once the body has cages to wrap onto.
const LAYERED_PREFIX = "BuildKitLayered:";

async function addLayeredOnR6() {
  const rig = renderer.currentRig;
  if (!rig) return false;
  let changed = false;
  for (const child of rig.GetChildren()) {
    const name = String(child.PropOrDefault("Name", ""));
    if (child.className !== "Accessory" || !name.startsWith(LAYERED_PREFIX)) continue;
    const id = Number(name.slice(LAYERED_PREFIX.length));
    if (onR6() && outfit.assets.some((asset) => asset.id === id)) continue;
    child.Destroy();
    changed = true;
  }
  if (!onR6()) return changed;
  for (const asset of outfit.assets) {
    if (!LAYERED_TYPES.has(asset.assetType?.id)) continue;
    const name = `${LAYERED_PREFIX}${asset.id}`;
    if (rig.GetChildren().some((child) => String(child.PropOrDefault("Name", "")) === name)) continue;
    const rbx = await API.Asset.GetRBX(`rbxassetid://${asset.id}`, { "Roblox-AssetFormat": "avatar_meshpart_accessory" });
    const accessory = rbx?.generateTree?.().GetChildren()[0];
    if (accessory?.className !== "Accessory") continue;
    accessory.setProperty("Name", name);
    accessory.setParent(rig);
    changed = true;
  }
  return changed;
}

async function fitLayeredOnR6() {
  const cages = await mountR6Cages();
  const clothes = await addLayeredOnR6();
  return cages || clothes;
}

/* ---------- appearance controls ---------- */
// Drops the current rig so the next render builds a fresh one from the rig model.
function rebuildRig() {
  renderer.currentRig?.Destroy();
  renderer.currentRig = undefined;
}

function buildAppearanceControls() {
  for (const [key, label, min, max, step] of SCALE_FIELDS) {
    const field = document.createElement("div");
    field.className = "field";
    const name = document.createElement("label");
    name.htmlFor = `scale-${key}`;
    name.textContent = label;
    const input = document.createElement("input");
    Object.assign(input, { id: `scale-${key}`, type: "range", min, max, step, value: outfit.scale[key] });
    const value = document.createElement("output");
    value.id = `scale-${key}-value`;
    input.oninput = () => { value.textContent = Number(input.value).toFixed(2); };
    input.onchange = () => change(`Setting ${label.toLowerCase()}`, () => {
      outfit.scale[key] = Number(input.value);
      // Rescaling a rig that is already built leaves the head floating off the neck, so start over.
      rebuildRig();
    });
    field.append(name, input, value);
    $("scales").append(field);
  }
  for (const [, field, label] of COLOR_PARTS) {
    const row = document.createElement("div");
    row.className = "field";
    const name = document.createElement("label");
    name.htmlFor = `color-${field}`;
    name.textContent = label;
    const input = document.createElement("input");
    Object.assign(input, { id: `color-${field}`, type: "color" });
    input.onchange = () => change(`Setting the ${label.toLowerCase()} colour`, () => { outfit.bodyColors[field] = input.value.slice(1); });
    row.append(name, input, document.createElement("span"));
    $("body-colors").append(row);
  }
}

// Pushes the outfit back into the controls after a reset, import or rollback changed it underneath.
function syncControls() {
  $("rig").value = String(outfit.playerAvatarType) === "R6" ? "R6" : "R15";
  $("hide-head").checked = hideHead;
  $("hide-face").checked = hideFace;
  for (const [key] of SCALE_FIELDS) {
    const input = $(`scale-${key}`);
    if (!input) continue;
    input.value = outfit.scale[key];
    $(`scale-${key}-value`).textContent = Number(input.value).toFixed(2);
  }
  for (const [, field] of COLOR_PARTS) {
    const input = $(`color-${field}`);
    if (input) input.value = `#${String(outfit.bodyColors[field] ?? "c08e6c").replace("#", "")}`;
  }
  $("skin").value = $("color-headColor3")?.value ?? $("skin").value;
}

/* ---------- animation playback ---------- */
// Animation and emote assets are played rather than worn; the renderer names them "id.<assetId>"
// and "emote.<assetId>".
const ANIMATION_TYPES = new Set([48, 49, 50, 51, 52, 53, 54, 55, 56, 78]);
// roavatar-renderer ships the dance IDs in a legacy table but does not load them into
// animNamesR15, so setMainAnimation("dance1") has no track to select. Load the final
// default tracks explicitly when one of these controls is chosen.
const DEFAULT_ANIMATION_IDS = {
  R15: { mood: 7715096377, dance1: 507772104, dance2: 507776879, dance3: 507777623 },
  R6: { dance1: 182491065, dance2: 182491277, dance3: 182491423 },
};
let playing = true;

// Equipped emotes become playable poses, the way they are in Roblox's own editor.
function refreshAnimations() {
  const select = $("animation");
  const chosen = select.value;
  for (const option of [...select.options]) if (option.value.startsWith("emote.")) option.remove();
  for (const asset of outfit.assets) {
    if (asset.assetType?.id !== 61) continue;
    select.append(new Option(`Emote: ${asset.name || asset.id}`, `emote.${asset.id}`));
  }
  select.value = [...select.options].some((option) => option.value === chosen) ? chosen : "idle";
}

function animationNameFor(asset) {
  const type = asset.assetType?.id;
  if (type === 61) return `emote.${asset.id}`;
  return ANIMATION_TYPES.has(type) ? `id.${asset.id}` : null;
}

async function playAnimation(name) {
  if (!name) {
    renderer.stopAnimating();
    playing = false;
    $("play").textContent = "Play";
    $("play").setAttribute("aria-pressed", "false");
    return;
  }
  renderer.startAnimating();
  const fallbackId = DEFAULT_ANIMATION_IDS[onR6() ? "R6" : "R15"][name];
  const target = fallbackId ? `id.${fallbackId}` : name;
  if (fallbackId && renderer.animatorW) {
    try {
      const id = BigInt(fallbackId);
      const track = renderer.animatorW.data.animationTracks.get(id);
      if (track) track.looped = true;
      else await renderer.animatorW.loadAnimation(id, true);
    } catch (error) {
      report(`Could not load ${name}: ${error.message}`, true);
      return;
    }
  }
  const started = await renderer.setMainAnimation(target);
  if (!started && name === "mood" && onR6()) report("Mood animation is unavailable on R6", true);
  playing = true;
  $("play").textContent = "Pause";
  $("play").setAttribute("aria-pressed", "true");
}

/* ---------- camera ---------- */
// WASD flies the camera the way Stage does: W towards what you are looking at, S back, A and D
// strafe along the camera's own right, Q down and E up in world space. Held keys move every frame.
const held = new Set();
const CAMERA_SPEED = 7;
const CAMERA_KEYS = new Set(["w", "a", "s", "d", "q", "e"]);
const typing = (target) => target instanceof HTMLElement
  && (target.isContentEditable || ["INPUT", "SELECT", "TEXTAREA"].includes(target.tagName));

addEventListener("keydown", (event) => {
  const key = event.key.toLowerCase();
  if (!CAMERA_KEYS.has(key) || typing(event.target) || event.ctrlKey || event.metaKey || event.altKey) return;
  held.add(key);
  event.preventDefault();
});
addEventListener("keyup", (event) => held.delete(event.key.toLowerCase()));
addEventListener("blur", () => held.clear());

let lastFrame = performance.now();
function flyCamera(now) {
  requestAnimationFrame(flyCamera);
  const delta = Math.min(0.1, (now - lastFrame) / 1000);
  lastFrame = now;
  const camera = RBXRenderer.camera, controls = RBXRenderer.controls;
  if (!camera || !held.size) return;
  // three.js is not exported by the renderer, so vectors are cloned from ones it already owns.
  const forward = camera.getWorldDirection(camera.position.clone());
  const right = forward.clone().cross(camera.up).normalize();
  const move = camera.position.clone().set(0, 0, 0);
  if (held.has("w")) move.add(forward);
  if (held.has("s")) move.sub(forward);
  if (held.has("d")) move.add(right);
  if (held.has("a")) move.sub(right);
  if (held.has("e")) move.add(camera.up);
  if (held.has("q")) move.sub(camera.up);
  if (!move.lengthSq()) return;
  move.normalize().multiplyScalar(CAMERA_SPEED * delta);
  camera.position.add(move);
  // Orbiting keeps working because the point it orbits travels with the camera.
  if (controls) { controls.target.add(move); controls.update(); }
}
requestAnimationFrame(flyCamera);

/* ---------- catalog ---------- */
let categories = [], cursor = null, searching = false;

function fillSubcategories() {
  const category = categories.find((entry) => entry.category === $("category").value);
  $("subcategory").replaceChildren(new Option("All of category", ""));
  for (const sub of category?.subcategories ?? []) $("subcategory").append(new Option(sub.name || sub.subcategory, sub.subcategory));
}

function card(item) {
  const button = document.createElement("button");
  button.className = "card";
  button.type = "button";
  button.title = `Equip ${item.name}`;
  if (item.thumbnail) {
    const image = document.createElement("img");
    image.loading = "lazy";
    image.alt = "";
    image.src = assetUrl(item.thumbnail);
    button.append(image);
  }
  // The name links to the item's Roblox store page; the rest of the card equips it.
  const link = document.createElement("a");
  link.className = "name";
  link.href = storeUrl(item.id, item.itemType);
  link.target = "_blank";
  link.rel = "noopener noreferrer";
  link.textContent = item.name;
  link.onclick = (event) => event.stopPropagation();
  const meta = document.createElement("span");
  meta.className = "meta";
  meta.textContent = [item.creator, priceLabel(item)].filter(Boolean).join(" · ");
  button.append(link, meta);
  button.onclick = async () => {
    button.disabled = true;
    try { await equip(item); } catch (error) { report(error.message, true); } finally { button.disabled = false; }
  };
  return button;
}

async function search(more = false) {
  if (searching) return;
  searching = true;
  $("more").disabled = true;
  catalogStatus.textContent = "Searching the catalog…";
  try {
    const result = await api("/avatar/catalog/search", {
      keyword: $("keyword").value, category: $("category").value, sort: $("sort").value,
      ...($("subcategory").value ? { subcategory: $("subcategory").value } : {}),
      ...(more && cursor ? { cursor } : {}),
    });
    if (!more) $("results").replaceChildren();
    $("results").append(...result.items.map(card));
    cursor = result.nextCursor;
    $("more").hidden = !cursor;
    catalogStatus.textContent = [$("results").childElementCount ? "" : "No matching catalog items.", ...result.warnings].filter(Boolean).join(" ");
  } catch (error) {
    catalogStatus.textContent = error.message;
  } finally {
    searching = false;
    $("more").disabled = false;
  }
}

/* ---------- import an existing Roblox avatar ---------- */
async function importAvatar(query = $("import-query").value.trim()) {
  if (!query) return;
  $("import").disabled = true;
  report(`Looking up ${query}…`);
  try {
    const { avatar } = await api("/avatar/catalog/user", { query });
    const requiresR15 = avatar.rigType === "R6" && avatar.assets.some((asset) => R6_INCOMPATIBLE_TYPES.has(asset.typeId));
    change(`Importing ${avatar.username}'s avatar${requiresR15 ? " (using R15 for R15-only items)" : ""}`, () => {
      // R6 cannot faithfully place dynamic heads or play avatar animation assets; keep those
      // imported items instead of rendering a broken R6 head by promoting the imported outfit.
      setOutfitFromPayload(avatar);
      rebuildRig(); // the imported body type and proportion morph the rig, so start from a clean one
      syncControls();
    });
  } catch (error) {
    report(`Import failed: ${error.message}`, true);
  } finally {
    $("import").disabled = false;
  }
}

/* ---------- saved outfits ---------- */
// An outfit is only ids, colours and scales, so saving one is the same payload Studio receives.
function currentOutfitPayload() {
  return {
    assets: outfit.assets.map((asset) => ({
      id: asset.id, typeId: asset.assetType.id, name: asset.name || "",
      ...(asset.meta?.order == null ? {} : { order: asset.meta.order }),
    })),
    bodyColors: Object.fromEntries(COLOR_PARTS.map(([key, field]) => [key, String(outfit.bodyColors[field] ?? "c08e6c").replace("#", "")])),
    scales: Object.fromEntries(SCALE_FIELDS.map(([key]) => [key, outfit.scale[key]])),
    rigType: onR6() ? "R6" : "R15",
    hideHead,
    hideFace,
  };
}

function showOutfits(entries) {
  const list = $("outfit-list");
  list.replaceChildren();
  if (!entries.length) {
    const empty = document.createElement("p");
    empty.className = "empty";
    empty.textContent = "No saved outfits yet.";
    list.append(empty);
    return;
  }
  for (const entry of entries) {
    const row = document.createElement("div");
    row.className = "outfit";
    const name = document.createElement("span");
    name.className = "name";
    name.textContent = entry.name;
    const when = document.createElement("span");
    when.className = "when";
    const items = entry.outfit.assets.length;
    when.textContent = `${entry.outfit.rigType} · ${items} item${items === 1 ? "" : "s"} · ${new Date(entry.savedAt).toLocaleDateString()}`;
    const load = document.createElement("button");
    load.textContent = "Load";
    load.onclick = () => loadOutfit(entry);
    const remove = document.createElement("button");
    remove.textContent = "Delete";
    remove.onclick = async () => {
      remove.disabled = true;
      try {
        const response = await fetch(`/avatar/library?${new URLSearchParams({ id: entry.id })}`, { method: "DELETE" });
        const body = await response.json();
        if (!body.ok) throw new Error(body.error);
        showOutfits(body.outfits);
        report(`Deleted ${entry.name}`);
      } catch (error) { report(`Could not delete the outfit: ${error.message}`, true); } finally { remove.disabled = false; }
    };
    row.append(name, when, load, remove);
    list.append(row);
  }
}

function loadOutfit(entry) {
  change(`Loading ${entry.name}`, () => {
    setOutfitFromPayload(entry.outfit);
    rebuildRig(); // a saved outfit can carry a different body type, which morphs the rig
    syncControls();
  });
}

async function refreshOutfits() {
  try { showOutfits((await api("/avatar/library")).outfits); }
  catch (error) { report(`Saved outfits unavailable: ${error.message}`, true); }
}

async function saveOutfit() {
  const name = $("outfit-name").value.trim();
  if (!name) { report("Name the outfit before saving it", true); return; }
  $("outfit-save").disabled = true;
  try {
    const response = await fetch("/avatar/library", {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ name, outfit: currentOutfitPayload() }),
    });
    const body = await response.json();
    if (!body.ok) throw new Error(body.error);
    showOutfits(body.outfits);
    $("outfit-name").value = "";
    report(`Saved ${name}`);
  } catch (error) {
    report(`Could not save the outfit: ${error.message}`, true);
  } finally { $("outfit-save").disabled = false; }
}

/* ---------- Roblox sign-in ---------- */
// The cookie is posted to the local BuildKit server, which stores it and attaches it to Roblox
// asset requests. It is never read back into the page.
function setSignedIn(signedIn) {
  $("auth-summary").textContent = `Roblox sign-in: ${signedIn ? "signed in" : "not signed in"}`;
  $("cookie").value = "";
}

async function saveCookie(cookie) {
  $("cookie-save").disabled = true;
  $("cookie-clear").disabled = true;
  try {
    const response = await fetch("/avatar/auth", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ cookie }) });
    const body = await response.json();
    if (!body.ok) throw new Error(body.error);
    setSignedIn(body.signedIn);
    report(body.signedIn ? "Signed in to Roblox; re-equip items to load account-only parts" : "Signed out of Roblox");
  } catch (error) {
    report(`Sign-in failed: ${error.message}`, true);
  } finally {
    $("cookie-save").disabled = false;
    $("cookie-clear").disabled = false;
  }
}

/* ---------- send to Studio ---------- */
// Roblox rebuilds the outfit from these ids, so only the description crosses over - no meshes are copied.
async function insertIntoStudio() {
  $("insert").disabled = true;
  report("Inserting the avatar into Studio…");
  try {
    persistLastAvatar();
    const response = await fetch("/avatar/insert", {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({
        assets: outfit.assets.map((asset) => ({ id: asset.id, typeId: asset.assetType.id, ...(asset.meta?.order == null ? {} : { order: asset.meta.order }) })),
        bodyColors: Object.fromEntries(COLOR_PARTS.map(([key, field]) => [key, String(outfit.bodyColors[field] ?? "c08e6c").replace("#", "")])),
        scales: Object.fromEntries(SCALE_FIELDS.map(([key]) => [key, outfit.scale[key]])),
        rigType: String(outfit.playerAvatarType) === "R6" ? "R6" : "R15",
        hideHead,
        hideFace,
      }),
    });
    const body = await response.json();
    if (!body.ok) throw new Error(body.error);
    // Surface the assembly diagnostics the plugin reports: adapterParts/layeredPorted
    // of 0 on an R6 layered outfit means the Studio fix-up never ran (stale plugin or
    // donor failure), which is exactly the floating-garment symptom.
    const result = body.result ?? {};
    const notes = [];
    if (result.rigAdjusted) notes.push(`built as ${result.rigType} (requested ${result.requestedRigType})`);
    if (Number.isInteger(result.adapterParts) || Number.isInteger(result.layeredPorted)) {
      notes.push(`adapter ${result.adapterParts ?? 0}, layered ${result.layeredPorted ?? 0}, refit ${result.refit ?? 0}, seated ${result.seated ?? 0}`);
    }
    if (Array.isArray(result.seatIssues) && result.seatIssues.length) {
      notes.push(`seat issues: ${result.seatIssues.map((issue) => `${issue.accessory || "?"}=${issue.reason || "?"}`).join("; ")}`);
    }
    if (Array.isArray(result.seatDebug) && result.seatDebug.length) {
      const fmt = (v) => Array.isArray(v) ? `[${v.join(",")}]` : (v ?? "?");
      notes.push(`seat: ${result.seatDebug.map((d) => `${d.accessory || "?"} via=${d.via || "?"} anchor=${d.anchor || "?"} target=${fmt(d.targetPos)} handle=${fmt(d.handlePos)}`).join("; ")}`);
    }
    if (result.torsoPos || result.adapterPos) {
      const fmt = (v) => Array.isArray(v) ? `[${v.join(",")}]` : "?";
      notes.push(`torso=${fmt(result.torsoPos)} cage=${fmt(result.adapterPos)}`);
    }
    if (Array.isArray(result.skipped) && result.skipped.length) notes.push(`${result.skipped.length} skipped`);
    report(`Inserted the avatar into Studio${notes.length ? ` (${notes.join("; ")})` : ""}`);
  } catch (error) {
    report(`Could not insert into Studio: ${error.message}`, true);
  } finally {
    $("insert").disabled = false;
  }
}

/* ---------- wiring ---------- */
// Exposed before the first render so automated checks can drive the builder while it is still loading.
window.avatarBuilder = {
  equip, search, importAvatar, fitLayeredOnR6, saveOutfit, refreshOutfits,
  get outfit() { return outfit; }, get renderer() { return renderer; },
  get hideHead() { return hideHead; }, get hideFace() { return hideFace; },
};

applyWorkbenchNavigation(document, {});
const lastAvatar = readLastAvatar();
if (lastAvatar) setOutfitFromPayload(lastAvatar);
buildAppearanceControls();
syncControls();

$("search").onclick = () => search();
$("keyword").onkeydown = (event) => { if (event.key === "Enter") search(); };
$("category").onchange = () => { fillSubcategories(); search(); };
$("subcategory").onchange = () => search();
$("sort").onchange = () => search();
$("more").onclick = () => search(true);
$("skin").oninput = () => { for (const [, field] of COLOR_PARTS) $(`color-${field}`).value = $("skin").value; };
$("skin-all").onclick = () => change("Applying the skin tone", () => {
  outfit.bodyColors.setAll($("skin").value.slice(1));
  syncControls();
});
$("hide-head").onchange = () => change($("hide-head").checked ? "Hiding the head" : "Showing the head", () => {
  hideHead = $("hide-head").checked;
});
$("hide-face").onchange = () => change($("hide-face").checked ? "Hiding the face texture" : "Showing the face texture", () => {
  hideFace = $("hide-face").checked;
});
$("rig").onchange = () => {
  const rig = $("rig").value;
  const dropped = rig === "R6" ? outfit.assets.filter((asset) => R6_INCOMPATIBLE_TYPES.has(asset.assetType?.id)) : [];
  // Dropping the items and swapping the rig in one update leaves the renderer waiting forever,
  // so take off the R15-only pieces first and change the rig on the next render.
  if (dropped.length) {
    change(`Removing ${dropped.length} R15-only item${dropped.length === 1 ? "" : "s"}`, () => {
      for (const asset of dropped) outfit.removeAsset(asset.id);
    });
  }
  change(`Switching to ${rig}`, () => { outfit.playerAvatarType = rig; });
};
$("animation").onchange = () => playAnimation($("animation").value);
$("play").onclick = () => {
  if (playing) {
    renderer.stopAnimating();
    playing = false;
    $("play").textContent = "Play";
    $("play").setAttribute("aria-pressed", "false");
    report("Animation paused");
    return;
  }
  playAnimation($("animation").value || "idle");
  report("Animation playing");
};
$("stop").onclick = () => {
  $("animation").value = "";
  playAnimation("");
  report("Animation stopped");
};
$("outfit-save").onclick = () => saveOutfit();
$("outfit-name").onkeydown = (event) => { if (event.key === "Enter") saveOutfit(); };
$("import").onclick = () => importAvatar();
$("import-query").onkeydown = (event) => { if (event.key === "Enter") importAvatar(); };
$("cookie-save").onclick = () => saveCookie($("cookie").value.trim());
$("cookie-clear").onclick = () => saveCookie("");
$("insert").onclick = () => insertIntoStudio();
$("reset").onclick = () => change("Clearing the avatar", () => {
  outfit = new Outfit();
  outfit.bodyColors.setAll($("skin").value.slice(1));
  hideHead = false;
  hideFace = false;
  syncControls();
});

setupPanelLayout({
  panels: ["catalog", "equipped", "appearance", "outfits", "account"].map((id) => $(id)),
  toolbar: $("toolbar"),
  menu: $("panel-menu-list"),
  storageKey: "buildkit.avatar.panels.v1",
  defaultDock: { catalog: "left", equipped: "right", appearance: "right", outfits: "right", account: "bottom" },
  dockSizes: { left: 288, right: 300, top: 180, bottom: 150 },
  onViewportChange: ({ left, top, width, height }) => {
    // The status strip sits along the bottom, so the renderer stops just above it.
    const usable = Math.max(1, height - 28);
    Object.assign(viewport.style, { left: `${left}px`, top: `${top}px`, width: `${width}px`, height: `${usable}px`, right: "auto", bottom: "auto" });
    RBXRenderer.setRendererSize(width, usable);
  },
});

try {
  if (!await RBXRenderer.fullSetup(true, true)) throw new Error("WebGL2 renderer could not start");
  RBXRenderer.setBackgroundColor(0x14161d);
  viewport.append(RBXRenderer.getRendererElement());
  RBXRenderer.setRendererSize(viewport.clientWidth, viewport.clientHeight);
  renderer = new OutfitRenderer(new Authentication(), outfit);
  // Refit the camera whenever the avatar reloads, so a taller or wider body stays in frame.
  renderer.doCameraUpdateOnLoad = true;
  // Equipped only follows the avatar that actually loaded, so a failed change never shows as worn.
  renderer.onSuccess.Connect(() => {
    showEquipped();
    // Hiding the head or re-welding R6 accessories changes what has to be drawn; one extra render
    // per change picks it up, and the flag keeps that from turning into a loop.
    const fixed = [applyHeadReplacement(), placeR6Accessories()].some(Boolean);
    if (fixed && repairs < MAX_REPAIRS) {
      repairs++;
      renderer.setOutfit(outfit);
      return;
    }
    // Fitting layered clothing needs the item's own mesh, so it lands a render later than the rest.
    // It gets its own budget: the repair budget above is usually spent by then.
    fitLayeredOnR6().then((added) => {
      if (!added || graftRenders >= MAX_REPAIRS) return;
      graftRenders++;
      renderer.setOutfit(outfit);
    }, (error) => report(`Could not fit layered clothing on R6: ${error.message}`, true));
  });
  renderer.onRenderSuccess.Connect(() => {
    renderSeen = true;
    report(notice || renderIssue || "Avatar ready", Boolean(notice || renderIssue));
    document.body.dataset.avatarReady = "true";
  });
  renderer.onError.Connect((kind) => rollback(kind));
  // Roblox serves some newer assets (dynamic heads especially) only to signed-in requests. The rest of the
  // avatar still renders, so name what is missing instead of failing the whole change.
  renderer.onRenderError.Connect(() => {
    renderIssue = lastAssetError
      ? `Avatar ready, but Roblox requires an account for some parts (${lastAssetError})`
      : "Avatar ready, but a mesh or texture failed to render";
    report(notice || renderIssue, true);
    document.body.dataset.avatarReady = "true";
    // A failed mesh aborts the rest of the batch, which can drop body parts that did load;
    // one re-render compiles the parts that are actually available.
    if (retried) { renderSeen = true; return; }
    retried = true;
    renderer.setOutfit(outfit);
  });
  renderer.forceAnimationLoop = true; // an animation the user picks should keep playing
  playAnimation($("animation").value || "idle");
  showEquipped();
  setSignedIn((await api("/avatar/auth")).signedIn);
  await refreshOutfits();
  categories = (await api("/avatar/catalog/categories")).categories;
  $("category").replaceChildren(...categories.map((entry) => new Option(entry.name || entry.category, entry.category)));
  $("category").value = categories.some((entry) => entry.category === "Clothing") ? "Clothing" : categories[0].category;
  fillSubcategories();
  await search();
} catch (error) { report(error.message, true); }
