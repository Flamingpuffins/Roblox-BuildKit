import { setupPanelLayout } from "./panel-layout.js";
import { applyWorkbenchNavigation } from "./workbench-nav.js";

const $ = (id) => document.getElementById(id);
const status = $("status"), list = $("session-list"), empty = $("empty");
const escapeText = (value) => String(value).replace(/[&<>"']/g, (c) => ({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;", "'":"&#39;"}[c]));
const line = (svg, points, color = "var(--select)") => { svg.innerHTML = points.length < 2 ? `<text x="12" y="24">No data</text>` : `<polyline class="line" stroke="${color}" points="${points.map((p) => p.join(",")).join(" ")}"/>`; };
const bars = (svg, values) => { const max = Math.max(1, ...values.map(([,v]) => v)); svg.innerHTML = values.length ? values.map(([name,value], i) => { const x = 8 + i * (620 / values.length), h = 138 * value / max; return `<rect class="bar" x="${x}" y="${160-h}" width="${Math.max(4, 600/values.length-6)}" height="${h}"/><text x="${x}" y="174">${escapeText(name).slice(0,12)}</text><text x="${x}" y="${154-h}">${value}</text>`; }).join("") : `<text x="12" y="24">No events</text>`; };
function render(data) {
  $("session-label").textContent = data.sessionId ? `Studio test session: ${data.sessionId}` : "No session selected.";
  const frame = data.stats.FrameTime?.avg;
  $("cards").innerHTML = [["Samples", data.samples], ["Events", data.events], ["Avg frame (s)", frame == null ? "—" : frame.toFixed(4)], ["Max memory (MB)", data.stats.totalMemoryMb?.max == null ? "—" : data.stats.totalMemoryMb.max.toFixed(1)]].map(([k,v]) => `<div class="card"><span>${k}</span><b>${v}</b></div>`).join("");
  const samples = data.records.filter((r) => r.kind === "perf" && typeof r.stats.FrameTime === "number");
  line($("perf-chart"), samples.slice(-80).map((r, i) => [12 + i * (616 / Math.max(1, samples.slice(-80).length - 1)), 160 - Math.min(140, r.stats.FrameTime * 1000)]));
  bars($("funnel-chart"), Object.entries(data.eventCounts));
  const economy = data.records.filter((r) => r.kind === "event" && /economy|currency|purchase|reward|spend/i.test(r.name));
  bars($("economy-chart"), Object.entries(Object.fromEntries(economy.reduce((m, r) => m.set(r.name, (m.get(r.name) || 0) + 1), new Map()))));
  const timings = data.records.flatMap((r) => r.kind === "perf" && r.timings ? Object.entries(r.timings) : []);
  $("timings").innerHTML = timings.length ? `<h2>Named custom timings (ms)</h2>${timings.slice(-30).map(([k,v]) => `<div>${escapeText(k)} ${Number(v).toFixed(2)}</div>`).join("")}` : "";
}
let selectedSession = null, loadVersion = 0;
async function loadSession(id) { const version = ++loadVersion; selectedSession = id; status.textContent = "Loading…"; const data = await (await fetch(`/analytics/session/${encodeURIComponent(id)}`)).json(); if (version !== loadVersion) return; if (!data.records) throw new Error(data.error || "session unavailable"); render(data); for (const node of list.children) node.classList.toggle("selected", node.dataset.id === id); status.textContent = "Ready"; }
async function loadTelemetrySettings() { const response = await fetch("/analytics/settings"); const data = await response.json(); if (!response.ok || data.error) throw new Error(data.error || "telemetry settings unavailable"); $("telemetry-enabled").checked = data.enabled === true; $("telemetry-interval").value = data.intervalSeconds ?? 2; $("telemetry-max-samples").value = data.maxSamples ?? 1800; $("telemetry-status").textContent = data.running ? `Running (${data.samples || 0} samples)` : "Stopped"; }
async function saveTelemetrySettings() { const target = $("telemetry-status"); target.textContent = "Saving…"; const payload = { action: "configure", enabled: $("telemetry-enabled").checked, intervalSeconds: Number($("telemetry-interval").value), maxSamples: Number($("telemetry-max-samples").value) }; const response = await fetch("/analytics/settings", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(payload) }); const data = await response.json(); if (!response.ok || data.error) throw new Error(data.error || "telemetry settings save failed"); target.textContent = data.running ? `Running (${data.samples || 0} samples)` : "Saved; starts on next Studio Play/Run"; }
const deleteDialog = $("delete-session-dialog");
let refreshBusy = false, refreshVersion = 0, deleting = false, pendingDelete = null;
async function refreshSessions(force = false) {
  if (deleteDialog.open || (!force && (refreshBusy || document.visibilityState !== "visible"))) return;
  refreshBusy = true; const version = ++refreshVersion;
  try {
    const response = await fetch("/analytics/sessions", { cache: "no-store" }), data = await response.json();
    if (!response.ok) throw Error(data.error || "Sessions unavailable");
    if (deleteDialog.open || version !== refreshVersion) return;
    const sessions = data.sessions || [];
    list.innerHTML = sessions.map(s => `<div class="session-row" data-id="${escapeText(s.sessionId)}"><button class="session"><b>${escapeText(s.sessionId)}</b><br><span>${new Date(s.updatedAt).toLocaleString()}</span></button><button class="session-delete" aria-label="Delete test session ${escapeText(s.sessionId)}" title="Delete test session">×</button></div>`).join("");
    empty.hidden = sessions.length > 0;
    for (const row of list.children) {
      row.querySelector('.session').onclick = () => loadSession(row.dataset.id).catch(e => { status.textContent = e.message; });
      row.querySelector('.session-delete').onclick = () => { pendingDelete = row.dataset.id; $("delete-session-name").textContent = pendingDelete; $("delete-session-error").textContent = ''; deleteDialog.showModal(); };
    }
    const id = sessions.some(s => s.sessionId === selectedSession) ? selectedSession : sessions[0]?.sessionId;
    if (id) await loadSession(id);
    else { ++loadVersion; selectedSession = null; render({sessionId:null, stats:{}, samples:0, events:0, eventCounts:{}, records:[]}); status.textContent = "No session"; }
  } finally { if (version === refreshVersion) refreshBusy = false; }
}
$("delete-session-cancel").onclick = () => deleteDialog.close();
deleteDialog.addEventListener('cancel', event => { if (deleting) event.preventDefault(); });
$("delete-session-confirm").onclick = async () => {
  if (deleting || !pendingDelete) return;
  deleting = true; $("delete-session-confirm").disabled = $("delete-session-cancel").disabled = true;
  try {
    const response = await fetch(`/analytics/session/${encodeURIComponent(pendingDelete)}`, {method:'DELETE'}), data = await response.json();
    if (!response.ok || !data.ok) throw Error(data.error || 'Could not delete session');
    ++loadVersion;
    if (selectedSession === pendingDelete) selectedSession = null;
    deleteDialog.close(); pendingDelete = null;
    await refreshSessions(true);
    (list.querySelector('.selected .session') || list.querySelector('.session') || $("telemetry-save")).focus();
  } catch (error) { $("delete-session-error").textContent = error.message; status.textContent = error.message; }
  finally { deleting = false; $("delete-session-confirm").disabled = $("delete-session-cancel").disabled = false; }
};
async function boot() { await refreshSessions(); loadTelemetrySettings().catch(e => { $("telemetry-status").textContent = e.message; }); setInterval(() => { refreshSessions().catch(e => { status.textContent = e.message; }); }, 5000); }
applyWorkbenchNavigation(document, { page: "analytics" });
setupPanelLayout({ panels: [$("sessions"), $("overview"), $("events"), $("settings")], toolbar: $("toolbar"), storageKey: "buildkit.analytics.panels.v1", defaultDock: { sessions: "left", overview: "right", events: "bottom", settings: "top" }, dockSizes: { left: 240, right: 460, bottom: 260, top: 120 } });
$("telemetry-save").onclick = () => saveTelemetrySettings().catch((e) => { $("telemetry-status").textContent = e.message; });
boot().catch((e) => { status.textContent = e.message; empty.hidden = false; });
