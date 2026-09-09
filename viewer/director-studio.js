const VIEWS = ["front", "side", "top", "iso"];

// Standalone Director Props panel. The host owns composition; this helper only
// browses Studio selection and hands real PNG sprites to onCapture.
export function mountDirectorStudioPanel({ root = document.body, onCapture, fetcher = fetch } = {}) {
  const panel = document.createElement("details");
  panel.className = "director-studio-capture";
  const heading = document.createElement("summary"); heading.textContent = "Capture from Studio";
  const body = document.createElement("div"); body.className = "director-studio-capture-body";
  const status = document.createElement("p"); status.setAttribute("role", "status");
  const selectionList = document.createElement("div"); selectionList.className = "director-studio-selection";
  const views = document.createElement("div"); views.className = "director-studio-views";
  const results = document.createElement("div"); results.className = "director-studio-results";
  const refreshButton = document.createElement("button"); refreshButton.type = "button"; refreshButton.textContent = "Refresh selection";
  const captureButton = document.createElement("button"); captureButton.type = "button"; captureButton.textContent = "Capture checked"; captureButton.disabled = true;
  body.append(refreshButton, selectionList, views, captureButton, status, results); panel.append(heading, body); root.append(panel);

  let selection = [];
  const setStatus = (message, error = false) => { status.textContent = message; status.dataset.error = error ? "true" : "false"; };
  const checkedTargets = () => [...selectionList.querySelectorAll("input[data-target]:checked")].map(input => input.value);
  const checkedViews = () => [...views.querySelectorAll("input:checked")].map(input => input.value);
  const updateButton = () => { const targets = checkedTargets(); const selectedViews = checkedViews(); captureButton.disabled = targets.length < 1 || targets.length > 4 || selectedViews.length < 1 || selectedViews.length > 4; };
  VIEWS.forEach(view => { const label = document.createElement("label"); const input = document.createElement("input"); input.type = "checkbox"; input.value = view; input.checked = true; input.addEventListener("change", updateButton); label.append(input, ` ${view[0].toUpperCase()}${view.slice(1)}`); views.append(label); });
  const renderSelection = () => {
    selectionList.replaceChildren();
    selection.forEach((entry, index) => { const label = document.createElement("label"); const input = document.createElement("input"); input.type = "checkbox"; input.dataset.target = "true"; input.value = entry.fullPath; input.checked = index < 4; input.addEventListener("change", updateButton); label.append(input, ` ${entry.name} (${entry.class})`); selectionList.append(label); selectionList.append(document.createElement("br")); });
    updateButton();
  };
  const refresh = async () => {
    const response = await fetcher("/director/studio-selection"); const body = await response.json();
    if (!response.ok || !body.ok || !Array.isArray(body.selection)) throw new Error(body.error || "Studio selection unavailable");
    selection = body.selection; renderSelection(); setStatus(`${selection.length} selected in Studio`); return selection;
  };
  const capture = async () => {
    const targets = checkedTargets(); const selectedViews = checkedViews();
    if (targets.length < 1 || targets.length > 4) throw new Error("Check 1–4 Studio targets");
    if (selectedViews.length < 1 || selectedViews.length > 4) throw new Error("Check 1–4 views");
    captureButton.disabled = true; setStatus("Capturing…");
    try {
      const response = await fetcher("/director/studio-capture", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ targets, views: selectedViews }) });
      const body = await response.json(); if (!response.ok || !body.ok) throw new Error(body.error || "Studio capture failed");
      results.replaceChildren();
      for (const image of body.batch.images || []) {
        const card = document.createElement("div"); card.className = "director-studio-result";
        const preview = document.createElement("img"); preview.src = image.imageUrl; preview.alt = `${image.target} ${image.view}`; preview.loading = "lazy"; preview.style.maxWidth = "100%";
        const add = document.createElement("button"); add.type = "button"; add.textContent = "Add to scene";
        add.addEventListener("click", () => onCapture?.({ image: image.imageUrl, position: [0, 1, 0], rotation: [0, 0, 0], scale: 1, size: image.size || [2, 2, 2], target: image.target, view: image.view, id: image.id }));
        card.append(preview, add); results.append(card);
      }
      setStatus(`${body.batch.images?.length || 0} Studio sprites captured`); return body.batch;
    } catch (error) { setStatus(error instanceof Error ? error.message : String(error), true); throw error; } finally { updateButton(); }
  };
  refreshButton.addEventListener("click", () => refresh().catch(error => setStatus(error instanceof Error ? error.message : String(error), true)));
  captureButton.addEventListener("click", () => capture().catch(() => {}));
  setStatus("Expand and click Refresh selection to read Studio");
  return { element: panel, refresh, capture, destroy() { panel.remove(); } };
}

export { VIEWS as DIRECTOR_STUDIO_VIEWS };
