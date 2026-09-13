// Per-tab IndexedDB drafts avoid localStorage's small quota for geometry snapshots.
let database;
function open() {
  return database ??= new Promise((resolve, reject) => {
    // Legacy storage identity is intentional: existing unsaved drafts must survive the rename.
    const request = indexedDB.open('buildkit-photobooth-drafts', 1);
    request.onupgradeneeded = () => request.result.createObjectStore('drafts');
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}
function key() {
  let id = sessionStorage.getItem('buildkit-forge-tab') || sessionStorage.getItem('buildkit-photobooth-tab');
  if (!id) { id = crypto.randomUUID(); sessionStorage.setItem('buildkit-forge-tab', id); }
  return id;
}
export async function readPhotoDraft() {
  const db = await open();
  return new Promise((resolve, reject) => {
    const request = db.transaction('drafts').objectStore('drafts').get(key());
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}
export async function writePhotoDraft(draft) {
  const db = await open();
  return new Promise((resolve, reject) => {
    const transaction = db.transaction('drafts', 'readwrite');
    transaction.objectStore('drafts').put(draft, key());
    transaction.oncomplete = () => resolve();
    transaction.onerror = () => reject(transaction.error);
    transaction.onabort = () => reject(transaction.error || Error('Draft save aborted'));
  });
}
