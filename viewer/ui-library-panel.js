// Shared by Connections and React Stories; the host owns document edits and navigation.
export function mountUiLibrary(element) {
  if (!document.querySelector('link[data-ui-library]')) {
    const style=document.createElement('link');style.rel='stylesheet';style.href='./ui-library-panel.css';style.dataset.uiLibrary='';document.head.append(style);
  }
  element.innerHTML = `
<div id="library-tabs" class="library-tabs" role="tablist" aria-label="Library buckets">
<button type="button" role="tab" data-library-bucket="my" aria-selected="true">My Library</button>
<button type="button" role="tab" data-library-bucket="ai" aria-selected="false">AI Library</button>
<button type="button" role="tab" data-library-bucket="recent" aria-selected="false">Recent</button>
<button type="button" role="tab" data-library-bucket="images" aria-selected="false">Images</button>
</div>
<div class="library-layout">
<aside class="library-sidebar" aria-label="Library categories">
<div class="library-section-title">Categories</div>
<div id="library-category-list" class="library-category-list"></div>
<div class="library-category-row">
<input id="new-category-name" type="text" maxlength="80" placeholder="New category" />
<button id="create-category-button" type="button">Add</button>
</div>
<label class="library-filter-compat" for="library-category-filter">Category<select id="library-category-filter"><option value="">All categories</option></select></label>
</aside>
<div class="library-main">
<div id="library-documents-view" class="library-view">
<label>UI type<select id="library-type"><option value="">All UI types</option><option value="hud">HUD documents</option><option value="react">React stories</option></select></label>
<div id="library-items" class="library-items" aria-live="polite"></div>
<div class="library-save">
<input id="save-name" type="text" maxlength="100" placeholder="Optional library name" />
<button id="save-button" type="button">Save</button>
<select id="save-category" aria-label="Save category"><option value="">Uncategorized</option></select>
</div>
<details class="library-more-options">
<summary>More options</summary>
<label for="save-bucket">Save bucket<select id="save-bucket"><option value="my">My Library</option><option value="ai">AI Library</option></select></label>
<label class="check-row"><input id="include-preview-state" type="checkbox" /> include preview state</label>
<button id="move-category-button" type="button">Move selected to category</button>
</details>
<div class="load-row library-legacy-load" hidden>
<label for="library-select">Saved documents</label>
<select id="library-select" aria-label="Saved UI documents"><option value="">No documents loaded</option></select>
<button id="load-button" type="button" disabled>Load</button>
</div>
</div>
<div id="library-images-view" class="library-view" role="tabpanel" aria-label="Reusable images" hidden>
<label class="file-drop library-image-drop" for="image-file">
<span class="file-drop-title">Choose PNG or JPEG</span>
<span class="file-drop-help">Embed a source in the current document.</span>
<input id="image-file" type="file" accept="image/png,image/jpeg" />
</label>
<p id="image-guidance" class="field-help">Use the resulting <code>image:&lt;id&gt;</code> reference on an icon or root icon node.</p>
<div id="image-list" class="image-list" aria-live="polite"></div>
<div id="reusable-image-list" class="reusable-image-list" aria-live="polite"></div>
</div>
</div>
</div>
`;
}
import { formatLibraryCard, replaceLibraryCards } from './library-card.js';
import { uiLibraryThumbnail } from './ui-library-thumbnail.js';
export function createUiLibrary(root, { loadLibraryItem, deleteLibraryItem, renderReusableImages = () => {}, previewHud, addHud }) {
 const ui = Object.fromEntries([...root.querySelectorAll('[id]')].map(el=>[el.id.replace(/-([a-z])/g,(_,c)=>c.toUpperCase()),el]));
 const isRecord=value=>value && typeof value==='object' && !Array.isArray(value);
 let libraryItems=[],libraryCategories=[],libraryBucket='my';
 const LIBRARY_ALL_CATEGORY='\u0000all';
 let libraryCategory=LIBRARY_ALL_CATEGORY;
 function normalizedLibraryItem(item) {
  if (!isRecord(item) || typeof item.id !== "string") return null;
  const bucket = item.bucket === "ai" || item.bucket === "recent" ? item.bucket : "my";
  return {
    id: item.id,
    type: item.type === "react" ? "react" : "hud",
    name: typeof item.name === "string" && item.name ? item.name : item.id,
    bucket,
    category: typeof item.category === "string" ? item.category : "",
    ...(typeof item.updatedAt === "string" ? { updatedAt: item.updatedAt } : {}),
  };
}

function libraryCategoryLabel(category) {
  return category || "Uncategorized";
}

function libraryDomValue(item) {
  return `${item.bucket}:${item.id}`;
}

function selectedLibraryItem() {
  const value = ui.librarySelect?.value || "";
  return libraryItems.find((item) => libraryDomValue(item) === value) || null;
}

function visibleLibraryItems() {
  return libraryItems.filter((item) =>
    (libraryBucket === "recent" ? item.bucket === "recent" : item.bucket === libraryBucket)
    && (libraryCategory === LIBRARY_ALL_CATEGORY || item.category === libraryCategory)
    && (!ui.libraryType.value || item.type === ui.libraryType.value));
}

function renderLibraryCategories(categories) {
  if (!ui.libraryCategoryList) return;
  ui.libraryCategoryList.replaceChildren();
  const values = [LIBRARY_ALL_CATEGORY, "", ...categories];
  for (const category of [...new Set(values)]) {
    const button = document.createElement("button");
    button.type = "button";
    button.className = `library-category${libraryCategory === category ? " active" : ""}`;
    button.dataset.category = category;
    button.setAttribute("aria-pressed", String(libraryCategory === category));
    button.textContent = category === LIBRARY_ALL_CATEGORY ? "All categories" : libraryCategoryLabel(category);
    button.onclick = () => {
      libraryCategory = category;
      if (ui.libraryCategoryFilter) ui.libraryCategoryFilter.value = category;
      renderLibraryControls();
    };
    ui.libraryCategoryList.append(button);
  }
}

function renderLibraryControls() {
  const categories = [...new Set(["", ...libraryCategories, ...libraryItems.map((item) => item.category)])].sort((left, right) => libraryCategoryLabel(left).localeCompare(libraryCategoryLabel(right)));
  ui.libraryTabs?.querySelectorAll("button[data-library-bucket]").forEach((tab) => tab.setAttribute("aria-selected", String(tab.dataset.libraryBucket === libraryBucket)));
  renderLibraryCategories(categories);
  const fill = (select, includeAll) => {
    if (!select) return;
    const current = select.value;
    select.replaceChildren();
    if (includeAll) {
      const all = document.createElement("option");
      all.value = LIBRARY_ALL_CATEGORY;
      all.textContent = "All categories";
      select.append(all);
    }
    for (const category of categories) {
      const option = document.createElement("option");
      option.value = category;
      option.textContent = libraryCategoryLabel(category);
      select.append(option);
    }
    if (includeAll) {
      const selectedCategory = [...select.options].some((option) => option.value === libraryCategory)
        ? libraryCategory
        : LIBRARY_ALL_CATEGORY;
      libraryCategory = selectedCategory;
      select.value = selectedCategory;
    } else if ([...select.options].some((option) => option.value === current)) select.value = current;
    else if (select.options.length) select.value = "";
  };
  fill(ui.libraryCategoryFilter, true);
  fill(ui.saveCategory, false);
  const imageView = libraryBucket === "images";
  const librarySidebar = ui.libraryCategoryList?.closest(".library-sidebar");
  if (ui.libraryDocumentsView) ui.libraryDocumentsView.hidden = imageView;
  if (ui.libraryImagesView) ui.libraryImagesView.hidden = !imageView;
  if (librarySidebar) librarySidebar.hidden = imageView;
  if (imageView) renderReusableImages();
  const visible = visibleLibraryItems();
  const selectedValue = ui.librarySelect?.value || "";
  ui.librarySelect?.replaceChildren();
  if (ui.librarySelect) {
    for (const item of visible) {
      const option = document.createElement("option");
      option.value = libraryDomValue(item);
      option.textContent = item.name;
      ui.librarySelect.append(option);
    }
    if (!visible.length) {
      const option = document.createElement("option");
      option.value = "";
      option.textContent = "No documents in this view";
      ui.librarySelect.append(option);
    } else if (visible.some((item) => libraryDomValue(item) === selectedValue)) {
      ui.librarySelect.value = selectedValue;
    } else {
      ui.librarySelect.selectedIndex = 0;
    }
    ui.loadButton.disabled = !selectedLibraryItem();
  }
  const cards = [];
  for (const item of visible) {
    const row = document.createElement("div");
    row.className = "library-item";
    row.dataset.libraryId = item.id;
    row.dataset.libraryType = item.type;
    row.addEventListener('click', () => { if (ui.librarySelect) ui.librarySelect.value = libraryDomValue(item); });
    const name = document.createElement("strong");
    name.textContent = item.name;
    const meta = document.createElement("span");
    meta.textContent = `${item.type === "react" ? "React · linked workspace" : "HUD document"} · ${libraryCategoryLabel(item.category)} · ${item.bucket}${item.updatedAt ? ` · ${item.updatedAt}` : ""}`;
    const select = document.createElement("button");
    select.type = "button";
    select.textContent = item.type === "react" ? "Open React Stories" : "Open HUD";
    select.onclick = () => void loadLibraryItem(item, select);
    row.append(uiLibraryThumbnail(item), name, meta, select);
    if (item.type === "hud" && previewHud) { const preview=document.createElement("button");preview.type="button";preview.textContent="Preview in React";preview.onclick=()=>previewHud(item,preview);row.append(preview); }
    if (item.type === "hud" && addHud) { const add=document.createElement("button");add.type="button";add.textContent="Add to Positioning";add.dataset.libraryAdd=item.id;add.onclick=()=>addHud(item,add);row.append(add); }
    cards.push(row);
    if (deleteLibraryItem) {
      const remove = document.createElement("button"); remove.type = "button"; remove.textContent = "Delete";
      remove.dataset.libraryDelete = item.id;
      remove.onclick = () => {
        if (window.confirm(`Delete "${item.name}" from ${item.bucket === "my" ? "My Library" : item.bucket === "ai" ? "AI Library" : "Recent"}? The open document and shared images will remain unchanged.`)) void deleteLibraryItem(item, remove);
      };
      row.append(remove);
    }
    formatLibraryCard(row);
  }
  replaceLibraryCards(ui.libraryItems,cards);
  if (!visible.length) {
    const empty = document.createElement("span");
    empty.className = "muted-readout";
    empty.textContent = "No documents in this view";
    ui.libraryItems.append(empty);
  }
}

let libraryDataKey = null;
function renderLibrary(data) {
  const source = Array.isArray(data) ? data : data?.items ?? data?.entries;
  const key = JSON.stringify([source, data?.categories]);
  if (key === libraryDataKey) return;
  libraryDataKey = key;
  libraryItems = Array.isArray(source) ? source.map(normalizedLibraryItem).filter(Boolean) : [];
  if (Array.isArray(data?.categories)) libraryCategories = data.categories.filter((category) => typeof category === "string");
  renderLibraryControls();
}


   ui.libraryTabs?.addEventListener("click", (event) => {
    const target = event.target instanceof Element ? event.target.closest("button[data-library-bucket]") : null;
    if (!target) return;
    libraryBucket = ["ai", "recent", "images"].includes(target.dataset.libraryBucket) ? target.dataset.libraryBucket : "my";
    libraryCategory = LIBRARY_ALL_CATEGORY;
    for (const tab of ui.libraryTabs.querySelectorAll("button[data-library-bucket]")) tab.setAttribute("aria-selected", String(tab === target));
    renderLibraryControls();
  });
  ui.libraryCategoryFilter?.addEventListener("change", () => { libraryCategory = ui.libraryCategoryFilter.value; renderLibraryControls(); });

 ui.libraryType.addEventListener('change',renderLibraryControls);
 return { render: renderLibrary, renderControls: renderLibraryControls, selected: selectedLibraryItem, setCategories(value) { libraryCategories=value;renderLibraryControls(); } };
}
