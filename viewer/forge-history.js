import { createDirectorHistory } from './director-history.js';

export function mountPhotoHistory({ snapshot, restore, list, position, undo, redo, isBusy = () => false }) {
  const history = createDirectorHistory(snapshot());
  let timer, restoring = false;
  function render() {
    const state = history.state(); undo.disabled = !state.canUndo; redo.disabled = !state.canRedo;
    position.textContent = `${state.index + 1} / ${state.entries.length} · This session`;
    list.replaceChildren(...state.entries.map(entry => {
      const button = document.createElement('button'); button.textContent = `${entry.index + 1}. ${entry.label}`;
      if (entry.index === state.index) button.setAttribute('aria-current', 'step');
      button.onclick = () => { flush(); select(entry.index); }; return button;
    }));
  }
  function flush() {
    clearTimeout(timer); if (restoring) return;
    const next = snapshot(), before = history.current();
    const label = JSON.stringify(next.models) !== JSON.stringify(before.models) ? 'Models / appearance' : JSON.stringify([next.controls,next.styles]) !== JSON.stringify([before.controls,before.styles]) ? 'Settings / effects' : 'Camera / selection';
    if (history.record(next, label)) render();
  }
  function select(index) {
    if (isBusy()) return;
    const next = history.select(index); if (!next) return;
    restoring = true;
    try { restore(next); } finally { restoring = false; render(); }
  }
  function step(delta) { flush(); select(history.state().index + delta); }
  undo.onclick = () => step(-1); redo.onclick = () => step(1);
  document.addEventListener('keydown', event => {
    if (isBusy()) return;
    if (!(event.ctrlKey || event.metaKey) || event.altKey || event.target.closest?.('input,textarea,select,[contenteditable=true]')) return;
    const key = event.key.toLowerCase(); if (!['z','y'].includes(key)) return;
    event.preventDefault(); if (!event.repeat) step(key === 'y' || event.shiftKey ? 1 : -1);
  });
  render();
  return { queue() { if (restoring) return; clearTimeout(timer); undo.disabled = false; timer = setTimeout(flush, 350); }, flush };
}
