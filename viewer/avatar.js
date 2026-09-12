// SPDX-License-Identifier: GPL-3.0-only
// Avatar renderer integration. RoAvatar Renderer: https://github.com/steinann/RoAvatar-Renderer
import { API, CFrame, FLAGS, Instance, RBXRenderer, Outfit, OutfitRenderer, Authentication, Vector3 } from "./avatar/vendor/renderer.js";
import { setupPanelLayout } from "./panel-layout.js";
import { formatLibraryCard } from './library-card.js';
import { avatarThumbnail, clearAvatarThumbnails } from './avatar-thumbnail.js';
import { applyWorkbenchNavigation } from "./workbench-nav.js";
import * as THREE from "three";
import { createViewport } from "./viewport.js";
import { parseAvatarModel, disposeAvatarModel, avatarMatrix, invertAvatarPose } from "./avatar-model.js";
import { avatarMeshSources, bindLiveAvatarModel, exportAvatarStageModel } from "./avatar-stage-export.js";
import { setupDirectorCamera } from "./director-camera.js";
import { setAvatarFaceHidden } from "./avatar-face.js";

// Upstream throws when a load label is stopped twice (happens when a body swap supersedes a pending load),
// which aborts the render. The label list is only a loading indicator, so dropping the duplicate is safe.
const stopLoading = API.Misc.stopCurrentlyLoadingAssets;
API.Misc.stopCurrentlyLoadingAssets = (label) => { try { stopLoading(label); } catch { /* already stopped */ } };

const $ = (id) => document.getElementById(id);
const status = $("status"), catalogStatus = $("catalog-status"), viewport = $("viewport");
const captureQuery = new URLSearchParams(location.search);
const captureMode = captureQuery.get("capture") === "1";
const animationPreviewMode = captureQuery.get("animation-preview") === "1";
let capturePayload = null;
if (captureQuery.has("outfit")) {
    try {
      const binary = atob(captureQuery.get("outfit").replace(/-/g, "+").replace(/_/g, "/"));
      capturePayload = JSON.parse(new TextDecoder().decode(Uint8Array.from(binary, (char) => char.charCodeAt(0))));
    } catch {
      window.__buildkitAvatarError = "Invalid avatar outfit payload";
      throw new Error(window.__buildkitAvatarError);
    }
}
if (captureMode) {
  document.documentElement.classList.add("capture-mode");
  for (const element of document.body.children) if (element.id !== "viewport" && element.tagName !== "SCRIPT") element.hidden = true;
  Object.assign(viewport.style, { position: "fixed", inset: "0", width: "100vw", height: "100vh", zIndex: "1" });
}
const assetUrl = (url, format = "") => `/avatar/asset?${new URLSearchParams({ url: String(url), format, ...(captureQuery.get('localOnly') === '1' ? { localOnly: '1' } : {}) })}`;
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
  if (captureQuery.get('localOnly') === '1') throw new Error('Catalog requests are disabled for cache-only Mirror avatars');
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
let view, visibleModel, navigation, modelGeneration = 0;
let hideHead = false, hideFace = false;
let pendingPreviewPose = null;
let authoredJointState = new Map();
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
  if (captureMode) {
    window.__buildkitAvatarError = `Avatar load failed: ${reason}`;
    report(window.__buildkitAvatarError, true);
    return;
  }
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
  let changed = setAvatarFaceHidden(head, faceHidden);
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
  if (view) renderer.stopAnimating(); else renderer.startAnimating();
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

/* ---------- shared viewport ---------- */
function ensureViewport() {
  if (view) return view;
  view = createViewport({ container: viewport, alpha: true, studio: true });
  view.camera.fov = 45; view.camera.position.set(0, 3, -12); view.controls.target.set(0, 3, 0);
  view.camera.updateProjectionMatrix();
  view.renderer.domElement.setAttribute("aria-label", "Avatar viewport. Right-drag to orbit; focus the canvas for WASD and Q/E movement.");
  navigation = setupDirectorCamera({ camera: view.camera, controls: view.controls, element: view.renderer.domElement, mode: "orbit", speed: 7, onFrame: view.onFrame });
  view.onFrame((now, elapsed) => {
    if (!renderer) return;
    if (playing && !captureMode) renderer.animateOnce(elapsed);
    visibleModel?.update();
  });
  return view;
}

async function refreshVisibleModel() {
  const ticket = ++modelGeneration;
  const next = await createLiveModel({ preservePose: true });
  if (ticket !== modelGeneration) { next.dispose(); return; }
  ensureViewport();
  visibleModel?.object.removeFromParent(); visibleModel?.dispose();
  visibleModel = next; view.scene.add(next.object);
  const center = next.bounds.getCenter(new THREE.Vector3()), radius = next.bounds.getBoundingSphere(new THREE.Sphere()).radius;
  const direction = view.camera.position.clone().sub(view.controls.target).normalize();
  const vertical = view.camera.fov * Math.PI / 360, horizontal = Math.atan(Math.tan(vertical) * view.camera.aspect);
  view.controls.target.copy(center);
  view.camera.position.copy(center).addScaledVector(direction, radius / Math.sin(Math.min(vertical, horizontal)) * 1.12);
  view.controls.update(); view.render();
  document.body.dataset.avatarReady = "true";
}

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
  clearAvatarThumbnails(list);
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
      if (!confirm(`Delete "${entry.name}" from the avatar library? The open avatar is unchanged.`)) return;
      remove.disabled = true;
      try {
        const response = await fetch(`/avatar/library?${new URLSearchParams({ id: entry.id })}`, { method: "DELETE" });
        const body = await response.json();
        if (!body.ok) throw new Error(body.error);
        showOutfits(body.outfits);
        report(`Deleted ${entry.name}`);
      } catch (error) { report(`Could not delete the outfit: ${error.message}`, true); } finally { remove.disabled = false; }
    };
    row.append(avatarThumbnail(entry.outfit, entry.name), name, when, load, remove);
    formatLibraryCard(row);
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

/* ---------- authored pose bridge ---------- */
// The animation authoring page sends plain JSON. Keep the conversion here, next to the
// renderer, so authored poses reach the real Motor6D tree instead of a parallel preview rig.
const finiteVector = (value, label) => {
  if (!Array.isArray(value) || value.length !== 3 || !value.every((entry) => Number.isFinite(entry) && Math.abs(entry) <= 1000)) {
    throw new Error(`${label} must be a finite [x, y, z] vector`);
  }
  return value.map(Number);
};

function authoredCFrame(value) {
  if (value instanceof CFrame) return value.clone();
  if (Array.isArray(value)) return CFrame.Angles(...finiteVector(value, "rotation"));
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("transform must be a rotation vector or pose object");
  const position = finiteVector(value.position ?? value.translation ?? [0, 0, 0], "position");
  const rotation = finiteVector(value.rotation ?? value.euler ?? [0, 0, 0], "rotation");
  return new CFrame(...position).multiply(CFrame.Angles(...rotation));
}

function currentMotors() {
  const rig = renderer?.currentRig;
  if (!rig) return { rig: null, motors: new Map(), byPart: new Map(), duplicates: new Set() };
  const motors = new Map(), byPart = new Map(), duplicates = new Set();
  for (const instance of rig.GetDescendants()) {
    if (instance.className !== "Motor6D" || !instance.HasProperty?.("Transform")) continue;
    const name = String(instance.PropOrDefault("Name", ""));
    if (!name) continue;
    const part1 = instance.PropOrDefault("Part1", null)?.PropOrDefault?.("Name", "") || "";
    if (motors.has(name)) duplicates.add(name);
    else motors.set(name, instance);
    if (part1) {
      if (byPart.has(part1)) duplicates.add(`part:${part1}`);
      else byPart.set(part1, instance);
    }
  }
  return { rig, motors, byPart, duplicates };
}

function authoredEntries(payload) {
  const source = Array.isArray(payload)
    ? payload
    : payload?.poses ?? payload?.transforms ?? payload;
  if (Array.isArray(source)) return source.map((entry) => [entry?.name, entry?.transform ?? entry?.pose ?? entry]);
  if (!source || typeof source !== "object") throw new Error("pose payload must be an object or entry array");
  return Object.entries(source);
}

function applyAuthoredJointTransforms(payload, options = {}) {
  const { rig, motors, byPart, duplicates } = currentMotors();
  if (!rig) return { applied: [], rejected: [{ name: "*", reason: "avatar renderer is not ready" }] };
  const rejected = [], changes = [], seenMotors = new Set();
  let entries;
  try { entries = authoredEntries(payload); }
  catch (error) { return { applied: [], rejected: [{ name: "*", reason: error.message }] }; }
  for (const [rawName, rawValue] of entries) {
    const name = String(rawName ?? "");
    // Animation addresses body parts; Roblox names the Motor6D after the connection.
    // The invisible HumanoidRootPart has no motor and is intentionally a valid no-op.
    const motor = motors.get(name) ?? byPart.get(name);
    if (name === "HumanoidRootPart") continue;
    if (duplicates.has(name) || duplicates.has(`part:${name}`) || (motor && duplicates.has(String(motor.PropOrDefault("Name", ""))))) { rejected.push({ name, reason: "joint name is ambiguous" }); continue; }
    if (!name || !motor) { rejected.push({ name, reason: "Motor6D joint was not found" }); continue; }
    if (seenMotors.has(motor)) { rejected.push({ name, reason: "joint supplied more than once" }); continue; }
    seenMotors.add(motor);
    try { changes.push({ name, motor, transform: authoredCFrame(rawValue) }); }
    catch (error) { rejected.push({ name, reason: error.message }); }
  }
  // Validation is complete before touching the rig: a malformed pose never partially applies.
  if (rejected.length || !changes.length) return { applied: [], rejected: rejected.length ? rejected : [{ name: "*", reason: "no joint transforms supplied" }] };
  if (options.pauseAnimation !== false) renderer.stopAnimating?.();
  const previous = changes.map(({ motor }) => [motor, motor.Prop("Transform")?.clone?.() ?? motor.Prop("Transform")]);
  try {
    for (const { motor, transform } of changes) motor.setProperty("Transform", transform);
    for (const [motor, transform] of previous) if (!authoredJointState.has(motor)) authoredJointState.set(motor, transform);
  } catch (error) {
    for (const [motor, transform] of previous) { try { motor.setProperty("Transform", transform); } catch { /* best effort rollback */ } }
    return { applied: [], rejected: [{ name: "*", reason: `could not apply authored pose: ${error.message}` }] };
  }
  return { applied: changes.map(({ name }) => name), rejected: [] };
}

function clearAuthoredJointTransforms({ resumeAnimation = false } = {}) {
  for (const [motor, transform] of authoredJointState) {
    if (motor.destroyed) continue;
    try { motor.setProperty("Transform", transform); } catch { /* rig was replaced */ }
  }
  authoredJointState = new Map();
  if (resumeAnimation) renderer?.startAnimating?.();
  return true;
}

function listAuthoredJoints() {
  const { rig, motors, duplicates } = currentMotors();
  return [...motors.entries()].map(([name, motor]) => ({
    name,
    parent: motor.parent ? String(motor.parent.PropOrDefault("Name", "")) : "",
    part0: motor.PropOrDefault("Part0", null)?.PropOrDefault?.("Name", "") || "",
    part1: motor.PropOrDefault("Part1", null)?.PropOrDefault?.("Name", "") || "",
    ambiguous: duplicates.has(name),
  })).sort((left, right) => left.name.localeCompare(right.name));
}

function notifyAnimationPreview(type, extra = {}) {
  if (!animationPreviewMode || window.parent === window) return;
  window.parent.postMessage({ protocol: 1, type, ...extra }, location.origin);
}

/* ---------- wiring ---------- */
// Exposed before the first render so automated checks can drive the builder while it is still loading.
window.avatarBuilder = {
  equip, search, importAvatar, fitLayeredOnR6, saveOutfit, refreshOutfits,
  get outfit() { return outfit; }, get renderer() { return renderer; },
  get hideHead() { return hideHead; }, get hideFace() { return hideFace; },
  getRendererRoot: () => renderer?.currentRig ?? null,
  getViewport: () => view,
  getModel: () => visibleModel,
  listJoints: listAuthoredJoints,
  applyJointTransforms: applyAuthoredJointTransforms,
  clearJointTransforms: clearAuthoredJointTransforms,
};

window.addEventListener("message", (event) => {
  if (!animationPreviewMode || event.source !== window.parent || event.origin !== location.origin) return;
  const message = event.data;
  if (!message || message.protocol !== 1) return;
  try {
    if (message.type === "buildkit-animation-preview-init") {
      pendingPreviewPose = null;
      if (window.__buildkitAvatarReady) notifyAnimationPreview("buildkit-animation-preview-ready", { joints: listAuthoredJoints() });
    } else if (message.type === "buildkit-animation-preview-pose") {
      pendingPreviewPose = message.poses ?? message.transforms ?? null;
      if (window.__buildkitAvatarReady && pendingPreviewPose) {
        const result = applyAuthoredJointTransforms(pendingPreviewPose);
        if (result.rejected.length) throw new Error(result.rejected.map((entry) => `${entry.name}: ${entry.reason}`).join("; "));
      }
    } else if (message.type === "buildkit-animation-preview-clear") {
      pendingPreviewPose = null;
      clearAuthoredJointTransforms({ resumeAnimation: false });
    }
  } catch (error) {
    notifyAnimationPreview("buildkit-animation-preview-error", { error: error.message });
  }
});

applyWorkbenchNavigation(document, {});
// Director capture must be deterministic and must never inherit the interactive builder's
// locally saved outfit unless the caller explicitly supplied an outfit payload.
const lastAvatar = capturePayload || (!captureMode ? readLastAvatar() : null);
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
$("send-stage").onclick = () => {
  const bytes = new TextEncoder().encode(JSON.stringify(currentOutfitPayload()));
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  const url = new URL("./stage.html", location.href);
  url.searchParams.set("avatar", btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, ""));
  url.searchParams.set("session", captureQuery.get("session") || "default");
  location.assign(url);
};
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
  storageKey: innerWidth <= 700 ? "buildkit.avatar.panels.v1.compact" : "buildkit.avatar.panels.v1",
  defaultDock: innerWidth <= 700 ? { catalog: "top", equipped: "top", appearance: "bottom", outfits: "bottom", account: "bottom" } : { catalog: "left", equipped: "right", appearance: "right", outfits: "right", account: "bottom" },
  dockSizes: { left: 288, right: 300, top: 220, bottom: innerWidth <= 700 ? 220 : 150 },
  onViewportChange: ({ left, top, width, height }) => {
    // The status strip sits along the bottom, so the renderer stops just above it.
    const usable = Math.max(1, height - 28);
    Object.assign(viewport.style, { left: `${left}px`, top: `${top}px`, width: `${width}px`, height: `${usable}px`, right: "auto", bottom: "auto" });
    view?.resize();
  },
});

try {
  if (!await RBXRenderer.fullSetup(true, true, false)) throw new Error("WebGL2 renderer could not start");
  RBXRenderer.setBackgroundColor(0x14161d);
  RBXRenderer.setRendererSize(256, 256);
  if (!captureMode) ensureViewport();
  renderer = new OutfitRenderer(new Authentication(), outfit);
  // Refit the camera whenever the avatar reloads, so a taller or wider body stays in frame.
  renderer.doCameraUpdateOnLoad = false;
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
    window.__buildkitAvatarReady = { payload: currentOutfitPayload() };
    if (captureMode) document.body.dataset.avatarReady = "true";
    else refreshVisibleModel().catch(error => report(`Avatar preview failed: ${error.message}`, true));
    if (animationPreviewMode) {
      // A rig swap invalidates the previous Motor6D references. Apply only after the new
      // tree has rendered, and tell the parent exactly when the live bridge is usable.
      authoredJointState = new Map();
      window.__buildkitAvatarReady = { payload: currentOutfitPayload() };
      notifyAnimationPreview("buildkit-animation-preview-ready", { joints: listAuthoredJoints() });
      if (pendingPreviewPose) {
        const result = applyAuthoredJointTransforms(pendingPreviewPose);
        if (result.rejected.length) notifyAnimationPreview("buildkit-animation-preview-error", { error: result.rejected.map((entry) => `${entry.name}: ${entry.reason}`).join("; ") });
      }
    }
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
    if (captureMode) window.__buildkitAvatarError = renderIssue || "avatar render failed";
    // A failed mesh aborts the rest of the batch, which can drop body parts that did load;
    // one re-render compiles the parts that are actually available.
    if (retried) { renderSeen = true; return; }
    retried = true;
    renderer.setOutfit(outfit);
  });
  renderer.forceAnimationLoop = true; // capture waits for the same render loop as the interactive builder
  if (!captureMode) playAnimation($("animation").value || "idle");
  else { renderer.startAnimating(); renderer.setOutfit(outfit); }
  showEquipped();
  if (!captureMode) {
    setSignedIn((await api("/avatar/auth")).signedIn);
    await refreshOutfits();
    categories = (await api("/avatar/catalog/categories")).categories;
    $("category").replaceChildren(...categories.map((entry) => new Option(entry.name || entry.category, entry.category)));
    $("category").value = categories.some((entry) => entry.category === "Clothing") ? "Clothing" : categories[0].category;
    fillSubcategories();
    await search();
  }
} catch (error) { report(error.message, true); }

if (captureMode) {
  window.__buildkitAvatarCapture = async ({ width = 640, height = 640, camera: shotCamera, pose } = {}) => {
    if (!window.__buildkitAvatarReady) throw new Error("avatar renderer is not ready");
    if (pose && typeof pose === "object") {
      const result = applyAuthoredJointTransforms(pose);
      if (result.rejected.length) throw new Error(result.rejected.map((entry) => `${entry.name}: ${entry.reason}`).join("; "));
    } else if (typeof pose === "string" && pose.trim()) {
      // Reuse the page's loader so names such as "idle" resolve to the pinned default
      // animation asset before the renderer is asked to select the track.
      await playAnimation(pose.trim());
    }
    const captureView = ensureViewport();
    captureView.scene.background = null;
    if (!visibleModel) await refreshVisibleModel();
    visibleModel.update();
    const renderCamera = captureView.camera;
    const source = Array.isArray(shotCamera?.position) ? shotCamera.position : [12, 8, 12];
    const look = Array.isArray(shotCamera?.target) ? shotCamera.target : [0, 3, 0];
    const dx = look[0] - source[0], dy = look[1] - source[1], dz = look[2] - source[2];
    const length = Math.hypot(dx, dy, dz) || 1;
    renderCamera.position.set(...source);
    // RoAvatar's exported Vector3 uses X/Y/Z; use Three's numeric lookAt overload so
    // the camera matrix remains finite (passing the RoAvatar object produces a blank frame).
    renderCamera.lookAt(look[0], look[1], look[2]);
    renderCamera.fov = Number.isFinite(shotCamera?.fov) ? shotCamera.fov : 45;
    renderCamera.aspect = width / height;
    renderCamera.updateProjectionMatrix();
    // Keep the sprite's original viewport coordinates. The Director can project these
    // onto its own camera plane at the cast's depth instead of guessing a fixed height.
    const forward = [dx / length, dy / length, dz / length];
    const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
    const magnitude = (value) => Math.hypot(...value) || 1;
    const rightAxis = cross(forward, [0, 1, 0]);
    const rightLength = magnitude(rightAxis);
    const cameraRight = rightAxis.map((value) => value / rightLength);
    const up = cross(cameraRight, forward);
    const projectLocal = (point) => {
      const relative = [point[0] - source[0], point[1] - source[1], point[2] - source[2]];
      const depth = relative[0] * forward[0] + relative[1] * forward[1] + relative[2] * forward[2];
      if (depth <= 0) return null;
      const halfHeight = depth * Math.tan((renderCamera.fov * Math.PI / 180) / 2);
      const halfWidth = halfHeight * renderCamera.aspect;
      return {
        ndc: [
          (relative[0] * cameraRight[0] + relative[1] * cameraRight[1] + relative[2] * cameraRight[2]) / halfWidth,
          (relative[0] * up[0] + relative[1] * up[1] + relative[2] * up[2]) / halfHeight,
        ],
        depth,
      };
    };
    const anchorProjection = projectLocal([0, 0, 0]);
    if (!anchorProjection) throw new Error("avatar origin is behind the capture camera");
    const anchor = anchorProjection.ndc;
    const depth = anchorProjection.depth;
    const captured = captureView.capture({ width, height });
    const sourceCanvas = new Image(); sourceCanvas.src = captured.dataUrl; await sourceCanvas.decode();
    const canvas = document.createElement("canvas"); canvas.width = sourceCanvas.width; canvas.height = sourceCanvas.height;
    const context = canvas.getContext("2d"); context.drawImage(sourceCanvas, 0, 0);
    const pixels = context.getImageData(0, 0, canvas.width, canvas.height).data;
    let left = canvas.width, top = canvas.height, right = -1, bottom = -1;
    for (let y = 0; y < canvas.height; y++) for (let x = 0; x < canvas.width; x++) {
      if (pixels[(y * canvas.width + x) * 4 + 3] > 2) { left = Math.min(left, x); top = Math.min(top, y); right = Math.max(right, x); bottom = Math.max(bottom, y); }
    }
    const projection = { viewport: { width: canvas.width, height: canvas.height }, alphaBounds: null, subject: null, depth, anchor: { world: [0, 0, 0], ndc: anchor } };
    if (right < left || bottom < top) throw new Error("avatar is entirely outside the capture frame");
    const pixelWidth = right - left + 1, pixelHeight = bottom - top + 1;
    const centerX = (left + right + 1) / 2, centerY = (top + bottom + 1) / 2;
    projection.alphaBounds = { left, top, right: right + 1, bottom: bottom + 1 };
    projection.subject = { center: [centerX / canvas.width * 2 - 1, 1 - centerY / canvas.height * 2], size: [pixelWidth / canvas.width * 2, pixelHeight / canvas.height * 2] };
    const crop = document.createElement("canvas"); crop.width = right - left + 1; crop.height = bottom - top + 1;
    crop.getContext("2d").putImageData(context.getImageData(left, top, crop.width, crop.height), 0, 0);
    return { width: crop.width, height: crop.height, transparent: true, dataUrl: crop.toDataURL("image/png"), projection };
  };
}

// One geometry/material boundary for frozen models, live editing and captures.
  function nonEmptyPose(value) {
    if (typeof value === "string") return value.trim().length > 0;
    if (Array.isArray(value)) return value.length > 0;
    return Boolean(value && typeof value === "object" && Object.keys(value).length > 0);
  }
  function cframe12(cframe) {
    const matrix = cframe?.getMatrix?.();
    if (!Array.isArray(matrix) || matrix.length !== 16 || !matrix.every(Number.isFinite)) throw new Error("avatar root CFrame is unavailable");
    // getMatrix() is Three's column-major array; return Roblox CFrame.new(x,y,z,R00...R22) order.
    return [matrix[12], matrix[13], matrix[14], matrix[0], matrix[4], matrix[8], matrix[1], matrix[5], matrix[9], matrix[2], matrix[6], matrix[10]];
  }
  async function exportGlb({ pose, preservePose = false } = {}) {
    if (!window.__buildkitAvatarReady || !renderer?.currentRig) throw new Error("avatar renderer is not ready");
    if (window.__buildkitAvatarError) throw new Error(window.__buildkitAvatarError);
    if (!preservePose) {
      renderer.stopAnimating?.();
      clearAuthoredJointTransforms({ resumeAnimation: false });
      for (const motor of currentMotors().motors.values()) motor.setProperty("Transform", new CFrame());
    }
    // Anchor every pose to the same neutral rig, not its changing arm/leg bounds.
    renderer.currentRig.preRender();
    const neutralRoot = cframe12(renderer.currentRig.FindFirstChild("HumanoidRootPart")?.Prop("CFrame"));
    const feet = ["LeftFoot", "RightFoot", "Left Leg", "Right Leg"].map(name => renderer.currentRig.FindFirstChild(name)).filter(Boolean);
    const floor = feet.map(part => {
      const cf = cframe12(part.Prop("CFrame")), size = part.Prop("Size");
      return cf[1] - (Math.abs(cf[6]) * size.X + Math.abs(cf[7]) * size.Y + Math.abs(cf[8]) * size.Z) / 2;
    });
    const stageAnchor = floor.length ? [neutralRoot[0], Math.min(...floor), neutralRoot[2]] : undefined;
    if (nonEmptyPose(pose)) {
      if (typeof pose === "string") { await playAnimation(pose.trim()); renderer.stopAnimating?.(); }
      else {
        const result = applyAuthoredJointTransforms(pose, { pauseAnimation: true });
        if (result.rejected.length) throw new Error(result.rejected.map((entry) => `${entry.name}: ${entry.reason}`).join("; "));
      }
    }
    // Pausing the animation timer also pauses its rig traversal. Apply the authored
    // Motor6D transforms to body-part CFrames before exporting the frozen mesh.
    renderer.currentRig.preRender();
    RBXRenderer.addInstance(renderer.currentRig, renderer.auth, renderer.renderScene);
    await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    RBXRenderer.renderScene(RBXRenderer.firstScene);
    const rootPart = renderer.currentRig.FindFirstChild?.("HumanoidRootPart");
    const rootCFrame = cframe12(rootPart?.Prop?.("CFrame"));
    const result = await exportAvatarStageModel({ RBXRenderer, renderer });
    if (!(result instanceof ArrayBuffer) || result.byteLength === 0) throw new Error("avatar GLB export returned no buffer");
    const motors = currentMotors().motors;
    const joints = listAuthoredJoints().map(joint => {
      const motor = motors.get(joint.name);
      return { ...joint, transform: cframe12(motor.Prop("Transform")), basis: cframe12(motor.Prop("Part0").Prop("CFrame").multiply(motor.Prop("C0"))) };
    });
    return { buffer: result, rootCFrame, joints, stageAnchor, outfit: currentOutfitPayload() };
  }
  window.__buildkitAvatarExportModel = exportGlb;

async function createLiveModel(options, existingModel) {
  const rig = renderer?.currentRig;
  const model = existingModel || await parseAvatarModel(await exportGlb(options));
  if (rig !== renderer.currentRig) throw new Error("Avatar changed while preparing the model");
  const sources = avatarMeshSources({ RBXRenderer, renderer });
  let disposed = false;
  let sync;
  try { sync = bindLiveAvatarModel(model.object, sources); }
  catch (error) { disposeAvatarModel(model.object); throw error; }
  model.object.traverse(node => { if (node.isMesh) node.castShadow = node.receiveShadow = true; });
  return {
    ...model,
    setPose(poses, { space = "avatar" } = {}) {
      if (disposed || renderer.currentRig !== rig) throw new Error("Avatar model is no longer active");
      // Validate before converting too: NaN and malformed vectors must not reach Three.
      const entries = authoredEntries(poses);
      for (const [, pose] of entries) authoredCFrame(pose);
      const converted = space === "studio" ? { poses: Object.fromEntries(entries.map(([name, pose]) => [name, invertAvatarPose(pose)])) } : poses;
      const result = applyAuthoredJointTransforms(converted);
      if (result.rejected.length) throw new Error(result.rejected.map(entry => `${entry.name}: ${entry.reason}`).join("; "));
      this.update();
    },
    getJointFrames() {
      if (disposed || renderer.currentRig !== rig) throw new Error("Avatar model is no longer active");
      const { motors } = currentMotors();
      return model.joints.map(joint => {
        const motor = motors.get(joint.name);
        return { ...joint, transform: cframe12(motor.Prop("Transform")), basis: cframe12(motor.Prop("Part0").Prop("CFrame").multiply(motor.Prop("C0"))) };
      });
    },
    getJointPose(name, { space = "avatar" } = {}) {
      const { motors, byPart } = currentMotors(), motor = motors.get(name) || byPart.get(name);
      if (!motor) return null;
      const matrix = avatarMatrix(cframe12(motor.Prop("Transform")));
      if (space === "studio") matrix.invert();
      const rotation = new THREE.Euler().setFromRotationMatrix(matrix, "XYZ");
      return { position: new THREE.Vector3().setFromMatrixPosition(matrix).toArray(), rotation: [rotation.x, rotation.y, rotation.z] };
    },
    update() {
      if (disposed || renderer.currentRig !== rig) return;
      rig.preRender(); RBXRenderer.addInstance(rig, renderer.auth, renderer.renderScene);
      RBXRenderer.firstScene.scene.updateMatrixWorld(true); sync();
    },
    dispose() { if (!disposed) { disposed = true; disposeAvatarModel(model.object); } },
  };
}
window.__buildkitAvatarCreateModel = createLiveModel;
let avatarDisposed = false;
window.__buildkitAvatarDispose = () => {
  if (avatarDisposed) return; avatarDisposed = true;
  modelGeneration++; clearInterval(poll); renderer?.stopAnimating();
  visibleModel?.dispose(); visibleModel = null; navigation?.dispose(); view?.dispose();
  renderer?.destroy(); RBXRenderer.firstScene?.destroy(); RBXRenderer.renderer?.dispose();
};
addEventListener("pagehide", event => { if (!event.persisted) window.__buildkitAvatarDispose(); });
