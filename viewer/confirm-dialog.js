export function confirmDialog(message, action = 'Continue') {
  return new Promise(resolve => {
    const dialog = document.createElement('dialog'); dialog.className = 'bk-confirm-dialog'; dialog.setAttribute('aria-label','Confirm scene change');
    const text = document.createElement('p'), cancel = document.createElement('button'), accept = document.createElement('button');
    text.textContent = message; cancel.textContent = 'Cancel'; accept.textContent = action;
    const close = value => { dialog.close(); dialog.remove(); resolve(value); };
    cancel.onclick = () => close(false); accept.onclick = () => close(true);
    dialog.oncancel = event => {event.preventDefault();close(false);};
    dialog.append(text,cancel,accept); document.body.append(dialog); dialog.showModal(); cancel.focus();
  });
}
