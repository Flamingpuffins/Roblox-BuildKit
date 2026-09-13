// Shared presentation only: retain the original buttons and their action handlers.
export function formatLibraryCard(card) {
  card.classList.add('bk-library-card');
  card.querySelector(':scope > strong, :scope > .name, :scope > .library-card-name')?.classList.add('bk-library-title');
  card.querySelector(':scope > .when, :scope > .library-card-meta, :scope > span:not(.name)')?.classList.add('bk-library-meta');
  let actions = card.querySelector(':scope > .library-card-actions, :scope > .library-avatar-actions');
  if (!actions) { actions = document.createElement('div'); actions.className = 'library-card-actions'; actions.append(...card.querySelectorAll(':scope > button')); card.append(actions); }
  actions.classList.add('bk-library-actions');
  return card;
}
export function createLibraryCard(name, meta, actions, preview) {
  const card = document.createElement('div'), title = document.createElement('strong'), description = document.createElement('span');
  title.textContent = name; description.textContent = meta;
  card.append(title, description); if (preview) card.append(preview); card.append(...actions);
  return formatLibraryCard(card);
}
export function libraryDeleteButton(name, url, refresh, body) {
  const button = document.createElement('button'); button.textContent = 'Delete'; button.setAttribute('aria-label', `Delete ${name}`);
  button.onclick = async event => {
    event.stopPropagation();
    if (!confirm(`Delete "${name}" from the saved library? Open scenes and Roblox assets are unchanged. This cannot be undone.`)) return;
    button.disabled = true;
    try {
      const response = await fetch(url, body ? {method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)} : {method:'DELETE'});
      const result = await response.json(); if (!response.ok || result.ok === false) throw Error(result.error || 'Delete failed');
      await refresh();
    } catch(error) { alert(error.message); } finally { button.disabled = false; }
  };
  return button;
}

export function replaceLibraryCards(root, cards) {
  const old = new Map([...root.querySelectorAll('img,.bk-ui-preview')].map(image=>[image.previewKey || image.getAttribute('src'),image]));
  for (const card of cards) for (const image of card.querySelectorAll('img,.bk-ui-preview')) {
    const key = image.previewKey || image.getAttribute('src'), existing = key && old.get(key);
    if (existing) { image.cancelPreview?.(); image.replaceWith(existing); old.delete(key); }
  }
  for (const image of old.values()) image.cancelPreview?.();
  root.replaceChildren(...cards);
}
