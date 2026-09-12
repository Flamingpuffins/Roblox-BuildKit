const STAGE_PATH = "./stage.html";
import { installColorWheels } from "./color-wheel.js";

export const WORKBENCH_NAV_IDS = Object.freeze({
  builderMenu: "builder-menu",
  hudMenu: "hud-menu",
  insightsMenu: "insights-menu",
  stage: "mode-stage",
  mirror: "mode-mirror",
  avatar: "mode-avatar",
  react: "mode-react",
  director: "mode-director",
  vfx: "mode-vfx",
  animation: "mode-animation",
  photobooth: "mode-photobooth",
  analytics: "mode-analytics",
  positioning: "mode-ui",
  connections: "mode-connections",
});

export function stageNavigationHref(mirrorMode, stageSession = "default") {
  const href = mirrorMode ? `${STAGE_PATH}?mirror=1` : STAGE_PATH;
  return stageSession && stageSession !== "default"
    ? `${href}${href.includes("?") ? "&" : "?"}session=${encodeURIComponent(stageSession)}`
    : href;
}

export function applyWorkbenchNavigation(root, { mirrorMode, stageSession, page } = {}) {
  if (page === 'mirror' || page === 'stage') mirrorMode = page === 'mirror';
  installColorWheels(root);
  const toolbar = root.getElementById('toolbar');
  if (toolbar && typeof ResizeObserver !== 'undefined' && !toolbar.buildkitSizeObserver) {
    toolbar.buildkitSizeObserver = new ResizeObserver(() => {
      toolbar.style.setProperty('--toolbar-bottom', `${Math.ceil(toolbar.getBoundingClientRect().bottom)}px`);
    });
    toolbar.buildkitSizeObserver.observe(toolbar);
  }
  if (toolbar && root.createElement) {
    let nav = toolbar.querySelector('nav');
    if (!nav) { nav = root.createElement('nav'); toolbar.append(nav); }
    nav.classList.add('mode-actions'); nav.setAttribute('aria-label', 'Workbench navigation');
    for (const [id, title, links] of [
      ['builder-menu', 'Builder', [['stage', 'Stage'], ['mirror', 'Mirror'], ['avatar', 'Avatar'], ['director', 'Director'], ['vfx', 'VFX creator'], ['animation', 'Animator'], ['photobooth', 'Photobooth']]],
      ['hud-menu', 'HUD', [['connections', 'Connections'], ['positioning', 'Positioning'], ['react', 'React stories']]],
      ['insights-menu', 'Insights', [['analytics', 'Test-session analytics']]],
    ]) {
      let menu = root.getElementById(id);
      if (!menu) { menu = root.createElement('details'); menu.id = id; menu.innerHTML = `<summary>${title}</summary><div class="toolbar-menu-popover"></div>`; }
      menu.classList.add('toolbar-menu'); menu.querySelector('summary').classList.add('mode-button');
      const popover = menu.querySelector('.toolbar-menu-popover');
      for (const [key, label] of links) {
        const href = key === 'positioning' ? './ui.html' : key === 'connections' ? './ui.html?mode=connections' : key === 'mirror' ? './stage.html?mirror=1' : `./${key}.html`;
        let link = root.getElementById(WORKBENCH_NAV_IDS[key]) || popover.querySelector(`a[href="${href}"]`);
        if (!link) { link = root.createElement('a'); link.id = WORKBENCH_NAV_IDS[key]; link.textContent = label; link.href = `./${key}.html`; }
        link.id = WORKBENCH_NAV_IDS[key];
        link.textContent = label;
        link.classList.add('mode-button');
        if (id === 'hud-menu') { delete link.dataset.modeLink; link.dataset.hudModeLink = ''; }
        else link.dataset.modeLink = '';
        popover.append(link);
      }
      nav.append(menu);
    }
    const brand = toolbar.querySelector('.brand-lockup');
    if (brand) {
      const current = page || (mirrorMode ? 'mirror' : nav.querySelector('[aria-current="page"]')?.id.replace('mode-', '')) || 'stage';
      const label = { ui: 'UI', positioning: 'UI', vfx: 'VFX', animation: 'Animator', analytics: 'Analytics' }[current] || current[0].toUpperCase() + current.slice(1);
      let title = brand.querySelector('.toolbar-title, h1');
      if (!title) { brand.replaceChildren(); title = root.createElement('span'); title.className = 'toolbar-title'; brand.append(title); }
      let prefix = brand.querySelector('.eyebrow');
      if (!prefix) { prefix = root.createElement('span'); prefix.className = 'eyebrow'; brand.prepend(prefix); }
      prefix.textContent = 'BUILDKIT / '; title.textContent = label;
      toolbar.prepend(brand); brand.after(nav);
    }
    let tail = root.getElementById('hud') || nav;
    for (const child of [...nav.children]) if (!['builder-menu', 'hud-menu', 'insights-menu'].includes(child.id)) { tail.after(child); tail = child; }
  }
  if (page) {
    for (const link of root.querySelectorAll?.('.mode-actions a[aria-current="page"]') ?? []) {
      link.removeAttribute('aria-current'); link.classList.remove('active');
    }
    const current = root.getElementById(WORKBENCH_NAV_IDS[page]);
    current?.setAttribute('aria-current', 'page'); current?.classList.add('active');
  }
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
  const preMarked = Boolean(page && page !== 'stage' && page !== 'mirror') || [avatar, positioning, connections].some((link) => link?.getAttribute?.("aria-current") === "page")
    || [...(root.querySelectorAll?.('.mode-actions a[aria-current="page"]') ?? [])].some(link => link !== stage && link !== mirror);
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
