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
  forge: "mode-forge",
  'mesh-studio': "mode-mesh-studio",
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
      ['builder-menu', 'Builder', [['stage', 'Stage'], ['mirror', 'Mirror'], ['avatar', 'Avatar'], ['director', 'Director'], ['vfx', 'VFX creator'], ['animation', 'Animator'], ['mesh-studio', 'Mesh Studio']]],
      ['hud-menu', 'HUD', [['connections', 'Connections'], ['positioning', 'Positioning'], ['react', 'React stories'], ['forge', 'Forge']]],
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
      const label = { ui: 'UI', positioning: 'UI', vfx: 'VFX', animation: 'Animator', analytics: 'Analytics', 'mesh-studio':'Mesh Studio' }[current] || current[0].toUpperCase() + current.slice(1);
      let title = brand.querySelector('.toolbar-title, h1');
      if (!title) { brand.replaceChildren(); title = root.createElement('span'); title.className = 'toolbar-title'; brand.append(title); }
      let prefix = brand.querySelector('.eyebrow');
      if (!prefix) { prefix = root.createElement('span'); prefix.className = 'eyebrow'; brand.prepend(prefix); }
      prefix.textContent = ''; title.textContent = label;
      mountUniversalSettings(root, prefix);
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

// Native modal gives focus trapping and top-layer priority over every renderer and panel.
function mountUniversalSettings(root, prefix) {
  let menu=root.getElementById('buildkit-menu');
  if(menu) { prefix.replaceWith(menu); return; }
  menu=root.createElement('details');menu.id='buildkit-menu';menu.className='toolbar-menu';
  menu.innerHTML='<summary class="mode-button">BUILDKIT</summary><div class="toolbar-menu-popover"><button type="button">Universal Settings</button></div>';
  prefix.replaceWith(menu);
  const dialog=root.createElement('dialog');dialog.id='universal-settings';dialog.setAttribute('aria-labelledby','universal-settings-title');
  dialog.innerHTML=`<style>
    #universal-settings{box-sizing:border-box;width:min(480px,calc(100vw - 24px));max-height:calc(100dvh - 24px);margin:auto;padding:0;border:1px solid var(--seam-strong);border-radius:5px;background:var(--chrome);color:var(--ink);font:12px system-ui;box-shadow:0 16px 48px #0008}
    #universal-settings::backdrop{background:#050a14bb}
    #universal-settings form{padding:20px;display:grid;gap:14px}#universal-settings header{display:flex;align-items:center;justify-content:space-between;gap:12px}#universal-settings h2{margin:0;font-size:19px}
    #universal-settings fieldset{min-width:0;display:grid;gap:9px;border:1px solid #304461;border-radius:8px;padding:12px}#universal-settings legend{padding:0 6px;color:#a7caff}
    #universal-settings label{display:grid;gap:5px}#universal-settings input:not([type=checkbox]),#universal-settings select{box-sizing:border-box;width:100%;min-height:34px;border:1px solid #304461;border-radius:6px;padding:6px 8px;background:#0c1421;color:#d9e7ff}
    #universal-settings button{padding:8px 12px;border:1px solid #42618a;border-radius:6px;background:#223752;color:#e3efff;cursor:pointer}#universal-settings button:disabled{opacity:.5}#universal-settings small{color:#aabbd2;line-height:1.45}#universal-settings .check{display:flex;align-items:center;gap:8px}#universal-settings :focus-visible{outline:2px solid #70b7ff;outline-offset:2px}
    #universal-settings label{grid-template-columns:minmax(0,1fr);text-align:left;width:auto}#universal-settings label input:not([type=checkbox]),#universal-settings label select{max-width:none;min-width:0}#universal-settings label small{overflow-wrap:anywhere}
    #universal-settings footer{display:flex;justify-content:space-between;align-items:center;gap:12px}#universal-settings [role=status]{overflow-wrap:anywhere}
    #universal-settings form{padding:12px;gap:10px}#universal-settings h2{font-size:13px;font-weight:700}#universal-settings header{border-bottom:1px solid var(--seam);padding-bottom:10px}
    #universal-settings fieldset{border:0;padding:10px;gap:8px;margin:0}#universal-settings .settings-group{border:1px solid var(--seam-strong);border-radius:4px;background:var(--control)}#universal-settings .settings-group>summary{padding:8px 10px;cursor:pointer;font-size:11px;font-weight:700;color:var(--ink-2);list-style:disclosure-closed inside}#universal-settings .settings-group[open]>summary{list-style-type:disclosure-open;border-bottom:1px solid var(--seam)}
    #universal-settings small{font-size:11px;color:var(--ink-3)}#universal-settings label{color:var(--ink-2)}#universal-settings input:not([type=checkbox]),#universal-settings select{min-height:28px;padding:5px 7px;border-color:var(--seam-strong);border-radius:3px;background:var(--chrome);color:var(--ink);font:inherit}
    #universal-settings button{padding:5px 9px;border-color:var(--seam-strong);border-radius:4px;background:var(--control);color:var(--ink-2);font:600 11px system-ui}#universal-settings button:hover{background:var(--control-hi);color:var(--ink)}#universal-settings button[type=submit]{color:var(--select);background:var(--select-dim);border-color:var(--select-edge)}#universal-settings :focus-visible{outline-color:var(--select)}#universal-settings input[type=checkbox]{accent-color:var(--select)}
  </style><form><header><h2 id="universal-settings-title">Universal Settings</h2><button type="button" data-close aria-label="Close Universal Settings">Close</button></header>
  <small>Shared by every BuildKit page. Existing settings are retained. Blank password fields keep the saved credentials.</small>
  <fieldset><legend>Roblox</legend>
  <label>Open Cloud API key <small data-secret="openCloudKey"></small><input name="openCloudKey" type="password" autocomplete="new-password"></label>
  <label>Creator type<select name="creatorType"><option value="user">User</option><option value="group">Group</option></select></label>
  <label>Creator ID<input name="creatorId" inputmode="numeric" pattern="[1-9][0-9]*" maxlength="20"></label>
  <label>.ROBLOSECURITY <small data-secret="robloSecurity"></small><input name="robloSecurity" type="password" autocomplete="new-password"></label>
  <small>Optional, for permitted avatar asset previews. This cookie grants account access. It stays in local config and is sent only to Roblox asset delivery—not exports, logs or third-party servers.</small>
  <label class="check"><input name="clearCookie" type="checkbox">Clear saved Roblox cookie</label>
  <label class="check"><input name="autoUploadImages" type="checkbox">Auto-upload HUD images on publish (never PNG export)</label></fieldset>
  <fieldset><legend>Local services</legend><label>ComfyUI URL<input name="comfyUrl" type="url" placeholder="http://127.0.0.1:8000"></label><label>Hunyuan3D URL<input name="hunyuanUrl" type="url"></label></fieldset>
  <fieldset><legend>Studio bridge</legend><label>Bridge token <small data-secret="bridgeToken"></small><input name="bridgeToken" type="password" autocomplete="new-password"></label><small>Changing the token requires restarting BuildKit and Studio. Credentials other than this bridge token are never sent to the plugin.</small><label class="check"><input name="autoQA" type="checkbox">Auto-QA every build (report only)</label></fieldset>
  <footer><span role="status" aria-live="polite"></span><button type="submit">Save settings</button></footer></form>`;
  root.body.append(dialog);
  for(const fieldset of dialog.querySelectorAll('fieldset')){
    const legend=fieldset.querySelector('legend'),section=root.createElement('details'),summary=root.createElement('summary');
    section.className='settings-group';section.open=legend.textContent==='Roblox';summary.textContent=legend.textContent;
    fieldset.setAttribute('aria-label',legend.textContent);legend.remove();fieldset.replaceWith(section);section.append(summary,fieldset);
  }
  const form=dialog.querySelector('form'),status=dialog.querySelector('[role=status]'),save=dialog.querySelector('[type=submit]');
  const fields=['creatorType','creatorId','autoUploadImages','comfyUrl','hunyuanUrl','autoQA'],secrets=['openCloudKey','robloSecurity','bridgeToken'];
  let current={},busy=false;
  const request=async(url,body)=>{const response=await fetch(url,body===undefined?{cache:'no-store'}:{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(body)});const data=await response.json();if(!response.ok||data.ok===false)throw Error(data.error||'Settings request failed');return data.settings??data;};
  function populate(settings){current=settings;for(const name of fields){const el=form.elements.namedItem(name);if(el.type==='checkbox')el.checked=name==='autoQA'?settings[name]!==false:settings[name]===true;else el.value=settings[name]??(name==='creatorType'?'user':'');}for(const name of secrets){form.elements.namedItem(name).value='';dialog.querySelector(`[data-secret="${name}"]`).textContent=settings[name+'Set']?'Saved (write-only)':'Not set';}form.elements.namedItem('clearCookie').checked=false;}
  menu.querySelector('button').onclick=async()=>{menu.open=false;dialog.showModal();save.disabled=true;status.textContent='Loading…';try{populate(await request('/ui/settings'));status.textContent='';save.disabled=false;}catch(error){status.textContent=error.message;}};
  dialog.querySelector('[data-close]').onclick=()=>{if(!busy)dialog.close();};
  dialog.addEventListener('cancel',event=>{if(busy)event.preventDefault();});
  // Keep renderer shortcuts from reacting to keys inside the modal, including buttons.
  dialog.addEventListener('keydown',event=>event.stopPropagation());
  dialog.addEventListener('keyup',event=>event.stopPropagation());
  dialog.addEventListener('close',()=>{for(const name of secrets)form.elements.namedItem(name).value='';if(root.activeElement===root.body||dialog.contains(root.activeElement)||menu.contains(root.activeElement))menu.querySelector('summary').focus();});
  form.onsubmit=async event=>{
    event.preventDefault();if(busy)return;busy=true;save.disabled=true;status.textContent='Saving…';
    const payload={};
    for(const name of fields){const el=form.elements.namedItem(name),value=el.type==='checkbox'?el.checked:el.value.trim();if(value!==(current[name]??(el.type==='checkbox'?(name==='autoQA'):name==='creatorType'?'user':'')))payload[name]=value;}
    for(const name of secrets)if(form.elements.namedItem(name).value)payload[name]=form.elements.namedItem(name).value;
    if(form.elements.namedItem('clearCookie').checked)payload.robloSecurity='';
    try{
      const settings=await request('/ui/settings',payload);populate(settings);root.dispatchEvent(new CustomEvent('buildkit-settings-saved',{detail:settings}));
      status.textContent='Settings saved';
      for(const key of ['bridgeToken','autoQA'])if(key in payload){try{await request('/plugin/settings',{key,value:payload[key]});}catch{status.textContent='Settings saved; Studio sync pending. Reconnect the plugin.';break;}}
    }catch(error){status.textContent=error.message;}finally{for(const name of secrets)form.elements.namedItem(name).value='';busy=false;save.disabled=false;}
  };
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
