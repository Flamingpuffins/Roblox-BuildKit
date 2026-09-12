import { setupPanelLayout } from "./panel-layout.js";
import { applyWorkbenchNavigation } from "./workbench-nav.js";

const $ = (id) => document.getElementById(id);
const status = $("status"), list = $("session-list"), empty = $("empty");
const escapeText = (value) => String(value).replace(/[&<>"']/g, (c) => ({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;", "'":"&#39;"}[c]));
let timelineRecords = [], timelineSession = null, timelineEvidence = null;
const metrics = { FrameTime: ['Frame time', 'ms', 1000], totalMemoryMb: ['Memory', 'MB', 1], DataReceiveKbps: ['Network receive', 'Kbps', 1], DataSendKbps: ['Network send', 'Kbps', 1], PhysicsReceiveKbps: ['Physics receive', 'Kbps', 1], PhysicsSendKbps: ['Physics send', 'Kbps', 1] };
function renderTimeline() {
  const metric = $('timeline-metric').value, [label, unit, scale] = metrics[metric];
  const samples = timelineRecords.filter(record => record.kind === 'perf');
  const values = samples.map(record => typeof record.stats[metric] === 'number' ? record.stats[metric] * scale : null);
  const max = values.reduce((max, value) => value === null ? max : Math.max(max, value), 1);
  const start = Date.parse(samples[0]?.ts), end = Date.parse(samples.at(-1)?.ts);
  const x = record => 12 + (Date.parse(record.ts) - start) / Math.max(1, end - start) * 616;
  const segments = []; let points = [];
  samples.forEach((record, index) => { if (values[index] === null) { if (points.length) segments.push(points); points = []; } else points.push([x(record), 158 - values[index] / max * 140]); });
  if (points.length) segments.push(points);
  $('perf-chart').innerHTML = segments.length ? segments.map(points => `<polyline class="line" points="${points.map(point => point.join(',')).join(' ')}"/>`).join('') : '<text x="12" y="24">No measurements for this metric</text>';
  $('perf-chart').setAttribute('aria-label', `${label} over elapsed time, ${unit}`);
  $('timeline-scale').textContent = `${label}: 0–${max.toFixed(2)} ${unit} · ${samples.length ? ((end-start)/1000).toFixed(2) : 0} seconds`;
  const cursor = $('timeline-cursor'); cursor.max = Math.max(0, samples.length - 1); cursor.disabled = !samples.length;
  const index = Math.min(Number(cursor.value), samples.length - 1), record = samples[index];
  if (!record) { $('timeline-sample').textContent = 'No sample selected.'; $('timeline-evidence').textContent = ''; timelineEvidence = null; return; }
  const nearby = timelineRecords.filter(event => event.kind === 'event' && Date.parse(event.ts) > (index ? Date.parse(samples[index-1].ts) : Date.parse(record.ts) - 1) && Date.parse(event.ts) <= Date.parse(record.ts));
  timelineEvidence = { sessionId: timelineSession, sampleIndex: index, ...record, eventsSincePreviousSample: nearby,
    attribution: 'Memory and network are aggregate measurements. Named timings are explicitly instrumented regions. Nearby events are correlation, not proof of script causality. Per-script heap memory is not collected by this sampler.' };
  $('timeline-sample').textContent = `${record.ts} · sample ${index+1}/${samples.length} · ${values[index] === null ? 'unavailable' : values[index].toFixed(3) + ' ' + unit}`;
  $('timeline-evidence').textContent = JSON.stringify(timelineEvidence, null, 2);
  $('perf-chart').insertAdjacentHTML('beforeend', `<line x1="${x(record)}" x2="${x(record)}" y1="8" y2="170" stroke="var(--warn)"/>`);
}
$('timeline-metric').onchange = renderTimeline;
$('timeline-cursor').oninput = renderTimeline;
$('timeline-copy').onclick = async () => { if (!timelineEvidence) return; try { await navigator.clipboard.writeText(JSON.stringify(timelineEvidence, null, 2)); status.textContent = 'Sample evidence copied'; } catch { status.textContent = 'Clipboard unavailable; select and copy the evidence text.'; } };
const bars = (svg, values) => { const max = Math.max(1, ...values.map(([,v]) => v)); svg.innerHTML = values.length ? values.map(([name,value], i) => { const x = 8 + i * (620 / values.length), h = 138 * value / max; return `<rect class="bar" x="${x}" y="${160-h}" width="${Math.max(4, 600/values.length-6)}" height="${h}"/><text x="${x}" y="174">${escapeText(name).slice(0,12)}</text><text x="${x}" y="${154-h}">${value}</text>`; }).join("") : `<text x="12" y="24">No events</text>`; };
function render(data) {
  $("session-label").textContent = data.sessionId ? `Studio test session: ${data.sessionId}` : "No session selected.";
  const frame = data.stats.FrameTime?.avg;
  $("cards").innerHTML = [["Samples", data.samples], ["Events", data.events], ["Avg frame (s)", frame == null ? "—" : frame.toFixed(4)], ["Max memory (MB)", data.stats.totalMemoryMb?.max == null ? "—" : data.stats.totalMemoryMb.max.toFixed(1)]].map(([k,v]) => `<div class="card"><span>${k}</span><b>${v}</b></div>`).join("");
  if (timelineSession !== data.sessionId) $('timeline-cursor').value = 0;
  timelineSession = data.sessionId; timelineRecords = [...data.records].sort((a,b) => Date.parse(a.ts) - Date.parse(b.ts)); renderTimeline();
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
let refreshBusy = false, refreshVersion = 0, deleting = false, pendingDelete = null, sessionListSignature = '';
const checkedSessions = new Set();
function updateBulkSelection() {
  $('delete-selected').disabled = checkedSessions.size === 0;
  $('delete-selected').textContent = `Delete selected (${checkedSessions.size})`;
  const total = list.children.length;
  $('select-sessions').checked = total > 0 && checkedSessions.size === total;
  $('select-sessions').indeterminate = checkedSessions.size > 0 && checkedSessions.size < total;
}
function confirmDelete(ids) {
  if (!ids.length) return;
  pendingDelete = ids; $('delete-session-name').textContent = ids.join(', ');
  $('delete-session-error').textContent = ''; deleteDialog.showModal();
}
$('select-sessions').onchange = event => {
  checkedSessions.clear();
  for (const row of list.children) { row.querySelector('.session-check').checked = event.target.checked; if (event.target.checked) checkedSessions.add(row.dataset.id); }
  updateBulkSelection();
};
$('delete-selected').onclick = () => confirmDelete([...checkedSessions]);
async function refreshSessions(force = false) {
  if (deleteDialog.open || (!force && (refreshBusy || document.visibilityState !== "visible"))) return;
  refreshBusy = true; const version = ++refreshVersion;
  try {
    const response = await fetch("/analytics/sessions", { cache: "no-store" }), data = await response.json();
    if (!response.ok) throw Error(data.error || "Sessions unavailable");
    if (deleteDialog.open || version !== refreshVersion) return;
    const sessions = data.sessions || [];
    for (const id of checkedSessions) if (!sessions.some(session => session.sessionId === id)) checkedSessions.delete(id);
    const signature = JSON.stringify(sessions.map(s => [s.sessionId, s.updatedAt]));
    if (signature !== sessionListSignature) {
      list.innerHTML = sessions.map(s => `<div class="session-row" data-id="${escapeText(s.sessionId)}"><input class="session-check" type="checkbox" aria-label="Select test session ${escapeText(s.sessionId)}" ${checkedSessions.has(s.sessionId) ? 'checked' : ''}><button class="session"><b>${escapeText(s.sessionId)}</b><br><span>${new Date(s.updatedAt).toLocaleString()}</span></button><button class="session-delete" aria-label="Delete test session ${escapeText(s.sessionId)}" title="Delete test session">×</button></div>`).join("");
      sessionListSignature = signature;
    }
    empty.hidden = sessions.length > 0;
    for (const row of list.children) {
      row.querySelector('.session').onclick = () => loadSession(row.dataset.id).catch(e => { status.textContent = e.message; });
      row.querySelector('.session-delete').onclick = () => confirmDelete([row.dataset.id]);
      row.querySelector('.session-check').onchange = event => { if (event.target.checked) checkedSessions.add(row.dataset.id); else checkedSessions.delete(row.dataset.id); updateBulkSelection(); };
    }
    updateBulkSelection();
    const id = sessions.some(s => s.sessionId === selectedSession) ? selectedSession : sessions[0]?.sessionId;
    if (id) await loadSession(id);
    else { ++loadVersion; selectedSession = null; render({sessionId:null, stats:{}, samples:0, events:0, eventCounts:{}, records:[]}); status.textContent = "No session"; }
  } finally { if (version === refreshVersion) refreshBusy = false; }
}
$("delete-session-cancel").onclick = () => deleteDialog.close();
deleteDialog.addEventListener('cancel', event => { if (deleting) event.preventDefault(); });
deleteDialog.addEventListener('close', () => { if (!deleting) { pendingDelete = null; refreshSessions(true).catch(error => { status.textContent = error.message; }); } });
$("delete-session-confirm").onclick = async () => {
  if (deleting || !pendingDelete) return;
  deleting = true; $("delete-session-confirm").disabled = $("delete-session-cancel").disabled = true;
  try {
    while (pendingDelete.length) {
      const id = pendingDelete[0];
      const response = await fetch(`/analytics/session/${encodeURIComponent(id)}`, {method:'DELETE'}), data = await response.json();
      if (!response.ok || !data.ok) throw Error(`${id}: ${data.error || 'Could not delete session'}`);
      pendingDelete.shift(); checkedSessions.delete(id); ++loadVersion;
      if (selectedSession === id) selectedSession = null;
      $('delete-session-name').textContent = pendingDelete.join(', ');
    }
    deleteDialog.close(); pendingDelete = null;
    await refreshSessions(true);
    (list.querySelector('.selected .session') || list.querySelector('.session') || $("telemetry-save")).focus();
  } catch (error) { $("delete-session-error").textContent = error.message; status.textContent = error.message; }
  finally { deleting = false; $("delete-session-confirm").disabled = $("delete-session-cancel").disabled = false; }
};
async function boot() { await refreshSessions(); loadTelemetrySettings().catch(e => { $("telemetry-status").textContent = e.message; }); setInterval(() => { refreshSessions().catch(e => { status.textContent = e.message; }); }, 5000); }
applyWorkbenchNavigation(document, { page: "analytics" });
setupPanelLayout({ panels: [$("sessions"), $("events"), $("settings")], toolbar: $("toolbar"), storageKey: innerWidth <= 700 ? "buildkit.analytics.panels.v2.compact" : "buildkit.analytics.panels.v2", defaultDock: innerWidth <= 700 ? { sessions:"top", settings:"top", events:"bottom" } : { sessions: "left", events: "bottom", settings: "right" }, dockSizes: innerWidth <= 700 ? { top:180, bottom:150 } : { left: 230, right: 240, bottom: 200 }, onViewportChange: ({ left, top, width, height }) => Object.assign($('overview').style, { position:'fixed', left:`${left}px`, top:`${top}px`, width:`${width}px`, height:`${height}px` }) });
$("telemetry-save").onclick = () => saveTelemetrySettings().catch((e) => { $("telemetry-status").textContent = e.message; });
boot().catch((e) => { status.textContent = e.message; empty.hidden = false; });
