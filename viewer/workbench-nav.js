const STAGE_PATH = "./stage.html";

export const WORKBENCH_NAV_IDS = Object.freeze({
  builderMenu: "builder-menu",
  hudMenu: "hud-menu",
  stage: "mode-stage",
  mirror: "mode-mirror",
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
  const stage = root.getElementById(WORKBENCH_NAV_IDS.stage);
  const mirror = root.getElementById(WORKBENCH_NAV_IDS.mirror);
  const positioning = root.getElementById(WORKBENCH_NAV_IDS.positioning);
  const connections = root.getElementById(WORKBENCH_NAV_IDS.connections);

  if (stage) stage.href = stageNavigationHref(false, stageSession);
  if (mirror) mirror.href = stageNavigationHref(true, stageSession);
  if (positioning) positioning.href = "./ui.html";
  if (connections) connections.href = "./ui.html?mode=connections";

  for (const [link, current] of [[stage, !mirrorMode], [mirror, Boolean(mirrorMode)]]) {
    if (!link) continue;
    link.classList.toggle("active", current);
    if (current) link.setAttribute("aria-current", "page");
    else link.removeAttribute("aria-current");
  }
}
