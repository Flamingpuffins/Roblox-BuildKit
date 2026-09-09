function esc(value) {
  return String(value ?? "").replace(/[&<>"']/g, (char) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[char]));
}

export function mountScriptToolsPanel({ document: doc = globalThis.document, fetchImpl = globalThis.fetch, endpoint = "/scripts/state", searchEndpoint = "/scripts/search", previewEndpoint = "/scripts/edit/preview", applyEndpoint = "/scripts/edit/apply", docsEndpoint = "/scripts/docs" } = {}) {
  if (!doc.querySelector('link[href$="script-tools.css"]')) { const link = doc.createElement("link"); link.rel = "stylesheet"; link.href = "./script-tools.css"; doc.head?.append(link); }
  let snapshot = { scripts: [], analysis: {} }, selected = null, editVersion = 0;
  const panel = doc.createElement("aside");
  panel.id = "script-tools-panel"; panel.className = "panel"; panel.setAttribute("aria-label", "Scripts");
  panel.innerHTML = `<div class="panel-title">Scripts</div><div class="script-tools-body"><div class="script-tools-search"><input data-query type="search" placeholder="Search scripts..." aria-label="Search scripts" /><button type="button" data-search>Find</button></div><div class="script-tools-status" role="status" data-status>Loading synced scripts...</div><div class="script-tools-section"><div class="script-tools-heading">System inspector</div><div class="script-tools-list" data-analysis></div></div><div class="script-tools-section"><div class="script-tools-heading">Matches</div><div class="script-tools-list" data-results></div></div><div class="script-tools-section"><div class="script-tools-heading">Targeted edit</div><div data-editor><small>Select a search result to edit one exact source snippet.</small></div></div><div class="script-tools-section"><div class="script-tools-heading">Generated onboarding docs</div><div class="script-tools-search"><input data-doc-path placeholder="Absolute project path to SCRIPT_ARCHITECTURE.md" aria-label="Generated markdown path" /><button type="button" data-docs>Generate</button></div></div></div>`;
  const status = panel.querySelector("[data-status]"), analysis = panel.querySelector("[data-analysis]"), results = panel.querySelector("[data-results]"), editor = panel.querySelector("[data-editor]");
  const request = async (url, options) => { const response = await fetchImpl(url, options); const payload = await response.json(); if (!response.ok || payload?.error) throw new Error(payload.error || `request failed: ${response.status}`); return payload; };
  const renderInspector = () => {
    const report = snapshot.analysis || {}, scripts = snapshot.scripts || [];
    const scriptRows = (report.scripts || []).map((item) => `<tr><td><code>${esc(item.path)}</code></td><td>${esc(item.className)}</td><td>${esc(item.side)}</td><td>${item.lines}</td></tr>`).join("") || `<tr><td colspan="4">No scripts in the current snapshot.</td></tr>`;
    const serviceRows = (report.services || []).map((item) => `<tr><td>${esc(item.service)}</td><td>${item.paths.map(esc).join("<br>")}</td></tr>`).join("") || `<tr><td colspan="2">None</td></tr>`;
    const remoteRows = (report.remotes || []).map((item) => `<tr><td><code>${esc(item.path)}</code></td><td>${esc(item.operation)}</td><td>${esc(item.remote || "unresolved")}</td></tr>`).join("") || `<tr><td colspan="3">None</td></tr>`;
    const unresolved = (report.unresolved || []).map((item) => `<tr><td>${esc(item.kind)}</td><td><code>${esc(item.path)}</code></td><td>${esc(item.text)}</td></tr>`).join("") || `<tr><td colspan="3">None</td></tr>`;
    analysis.innerHTML = `<div class="script-tools-result"><small>Synced scripts</small><code>${scripts.length}</code></div><table class="script-tools-table"><caption>Scripts</caption><thead><tr><th>Path</th><th>Class</th><th>Side</th><th>Lines</th></tr></thead><tbody>${scriptRows}</tbody></table><table class="script-tools-table"><caption>Services</caption><thead><tr><th>Service</th><th>Consumers</th></tr></thead><tbody>${serviceRows}</tbody></table><table class="script-tools-table"><caption>Remote operations</caption><thead><tr><th>Script</th><th>Operation</th><th>Remote</th></tr></thead><tbody>${remoteRows}</tbody></table><table class="script-tools-table"><caption>Unresolved / heuristic references</caption><thead><tr><th>Kind</th><th>Script</th><th>Reference</th></tr></thead><tbody>${unresolved}</tbody></table>`;
  };
  const load = async () => { try { snapshot = await request(endpoint); status.textContent = snapshot.connected === false ? "Not connected to Studio mirror" : `${snapshot.scripts.length} synced script${snapshot.scripts.length === 1 ? "" : "s"}`; status.classList.toggle("error", snapshot.connected === false); renderInspector(); } catch (error) { status.textContent = "Not connected to Studio mirror"; status.classList.add("error"); analysis.textContent = error?.message || "Unable to load script analysis"; } };
  const renderEditor = () => {
    ++editVersion;
    if (!selected) { editor.innerHTML = "<small>Select a search result to edit one exact source snippet.</small>"; return; }
    editor.innerHTML = `<div class="script-tools-result"><code>${esc(selected.path)}:${selected.line}</code><label>Exact old source<textarea data-old rows="3">${esc(selected.text)}</textarea></label><label>Replacement<textarea data-new rows="3"></textarea></label><button type="button" data-preview-edit>Preview edit</button><div data-diff></div><button type="button" data-confirm-edit hidden>Confirm and apply</button></div>`;
    const target = selected, oldInput = editor.querySelector("[data-old]"), newInput = editor.querySelector("[data-new]"), diff = editor.querySelector("[data-diff]"), confirm = editor.querySelector("[data-confirm-edit]");
    let lastPreview = null;
    const invalidate = () => { ++editVersion; lastPreview = null; confirm.hidden = true; diff.textContent = ""; };
    oldInput.oninput = newInput.oninput = invalidate;
    editor.querySelector("[data-preview-edit]").onclick = async () => {
      invalidate();
      const version = editVersion;
      try {
        const result = await request(previewEndpoint, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ path: target.path, expectedSource: target.source, expectedRevision: target.revision, oldSource: oldInput.value, newSource: newInput.value }) });
        if (version !== editVersion) return;
        lastPreview = result;
        diff.textContent = `Preview: ${result.preview.occurrences} exact occurrence; apply is still uncommitted.`;
        confirm.hidden = false;
      } catch (error) { if (version === editVersion) diff.textContent = error?.message || "Preview failed"; }
    };
    confirm.onclick = async () => {
      if (!lastPreview) return;
      const preview = lastPreview.preview;
      invalidate();
      const version = editVersion;
      try {
        await request(applyEndpoint, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ ...preview, confirm: true }) });
        status.textContent = "Edit applied; refreshing snapshot";
        await load();
        if (version === editVersion) { selected = null; renderEditor(); }
      } catch (error) { if (version === editVersion) diff.textContent = error?.message || "Apply failed"; }
    };
  };
  panel.querySelector("[data-search]").onclick = async () => { const query = panel.querySelector("[data-query]").value.trim(); if (!query) return; try { const payload = await request(searchEndpoint, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ query, limit: 100 }) }); results.replaceChildren(...(payload.results || []).map((item) => { const row = doc.createElement("button"); row.type = "button"; row.className = "script-tools-result script-tools-result-button"; row.innerHTML = `<code>${esc(item.path)}:${item.line}</code><small>${esc(item.text)}</small>`; row.onclick = () => { selected = { ...item, source: snapshot.scripts.find((script) => script.path === item.path)?.source || "", revision: snapshot.scripts.find((script) => script.path === item.path)?.revision }; renderEditor(); }; return row; })); if (!payload.results?.length) results.innerHTML = "<small>No matches.</small>"; } catch (error) { results.textContent = error?.message || "Search unavailable"; } };
  panel.querySelector("[data-query]").onkeydown = (event) => { if (event.key === "Enter") panel.querySelector("[data-search]").click(); };
  panel.querySelector("[data-docs]").onclick = async () => { try { const result = await request(docsEndpoint, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ path: panel.querySelector("[data-doc-path]").value }) }); status.textContent = result.path ? `Generated ${result.path}` : "Generated onboarding docs"; } catch (error) { status.textContent = error?.message || "Docs generation unavailable"; status.classList.add("error"); } };
  void load();
  return panel;
}
