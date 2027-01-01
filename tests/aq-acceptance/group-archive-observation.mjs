// Passed directly to page.evaluateHandle; this callback has no external dependencies.
export function observeGroupLifecycleDialog(action, root = document) {
  const hostSelector = 'app-aq-project-form-lifecycle';
  const focused = action === 'restore' ? root.activeElement : null;
  const hosts = action === 'restore' ? [] : root.querySelectorAll(hostSelector);
  if (action === 'restore' && !focused?.matches('details[open] li > button[aria-haspopup="dialog"]')) return null;
  const host = action === 'restore' ? focused.closest(hostSelector) : hosts.length === 1 ? hosts[0] : null;
  if (!host) return null;
  const button = focused ?? host.querySelector(':scope > button[aria-haspopup="dialog"]');
  const dialog = host.querySelector(':scope > dialog[aria-labelledby]');
  if (!button || !dialog || dialog.open) return null;

  let clickReceived = false;
  let dialogAppeared = false;
  let dialogClosed = false;
  let dialogDetached = false;
  const hasHeading = nodes => Array.from(nodes).some(node => node.nodeName === 'H3');
  const record = changes => {
    if (!clickReceived) return;
    let open = dialog.open;
    let titled = dialog.querySelector(':scope > h3') !== null;
    dialogAppeared ||= open && titled;
    // Reconstruct prior states to retain an open/close within a single observer turn.
    for (let index = changes.length - 1; index >= 0; index--) {
      const change = changes[index];
      if (change.type === 'attributes') open = change.oldValue !== null;
      else if (hasHeading(change.removedNodes)) titled = true;
      else if (hasHeading(change.addedNodes)) titled = false;
      dialogAppeared ||= open && titled;
    }
    dialogClosed ||= dialogAppeared && !dialog.open;
    dialogDetached ||= dialogAppeared && !dialog.isConnected;
  };
  const observer = new root.defaultView.MutationObserver(record);
  const click = event => {
    if (!event.isTrusted || clickReceived || dialog.open) return;
    observer.takeRecords();
    clickReceived = true;
  };
  observer.observe(dialog, { attributes: true, attributeFilter: ['open'], attributeOldValue: true, childList: true });
  button.addEventListener('click', click, { capture: true, passive: true });
  return {
    finish() {
      record(observer.takeRecords());
      observer.disconnect();
      button.removeEventListener('click', click, true);
      return { clickReceived, dialogAppeared, dialogClosed, dialogDetached };
    },
  };
}
