const STAGE_PATH = "./stage.html";

export const WORKBENCH_NAV_IDS = Object.freeze({
  builderMenu: "builder-menu",
  hudMenu: "hud-menu",
  stage: "mode-stage",
  mirror: "mode-mirror",
  avatar: "mode-avatar",
  positioning: "mode-ui",
  connections: "mode-connections",
});

export function stageNavigationHref(mirrorMode, stageSession = "default") {
  const href = mirrorMode ? `${STAGE_PATH}?mirror=1` : STAGE_PATH;
  return stageSession && stageSession !== "default"
    ? `${href}${href.includes("?") ? "&" : "?"}session=${encodeURIComponent(stageSession)}`
    : href;
}

export function applyWorkbenchNavigation(root, { mirrorMode, stageSession } = {}) {
  wireExclusiveToolbarMenus(root);
  const stage = root.getElementById(WORKBENCH_NAV_IDS.stage);
  const mirror = root.getElementById(WORKBENCH_NAV_IDS.mirror);
  const positioning = root.getElementById(WORKBENCH_NAV_IDS.positioning);
  const connections = root.getElementById(WORKBENCH_NAV_IDS.connections);
  const avatar = root.getElementById(WORKBENCH_NAV_IDS.avatar);

  if (stage) stage.href = stageNavigationHref(false, stageSession);
  if (mirror) mirror.href = stageNavigationHref(true, stageSession);
  if (positioning) positioning.href = "./ui.html";
  if (connections) connections.href = "./ui.html?mode=connections";
  // The avatar builder has no session or mirror variants, so its link is always the same page.
  if (avatar) avatar.href = "./avatar.html";

  // A page that already marks its own link current (avatar.html pre-marks Avatar) wins;
  // otherwise a non-stage page calling this with no mirrorMode would also light up Stage.
  const preMarked = [avatar, positioning, connections].some((link) => link?.getAttribute?.("aria-current") === "page");
  for (const [link, current] of [[stage, !mirrorMode && !preMarked], [mirror, Boolean(mirrorMode) && !preMarked]]) {
    if (!link) continue;
    link.classList.toggle("active", current);
    if (current) link.setAttribute("aria-current", "page");
    else link.removeAttribute("aria-current");
  }
}

// The toolbar menus are plain <details>, so without this two of them can sit open at once.
export function wireExclusiveToolbarMenus(root = document) {
  // Callers may pass a minimal root (the navigation tests do), so nothing here is assumed to exist.
  const menus = [...(root.querySelectorAll?.("details.toolbar-menu") ?? [])];
  for (const menu of menus) {
    if (menu.dataset.exclusiveMenu === "true") continue; // wiring twice would stack listeners
    menu.dataset.exclusiveMenu = "true";
    menu.addEventListener("toggle", () => {
      if (!menu.open) return;
      for (const other of menus) if (other !== menu) other.open = false;
    });
  }
  // Clicking anywhere else closes whichever menu is open, the way a menu is expected to behave.
  // Passive: this only closes menus and must never interfere with a click on the page behind them.
  root.addEventListener?.("pointerdown", (event) => {
    for (const menu of menus) if (menu.open && !menu.contains(event.target)) menu.open = false;
  }, { passive: true });
  return menus.length;
}
