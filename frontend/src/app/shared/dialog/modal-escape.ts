export const activeModal = '[role="dialog"][aria-modal="true"]:not([hidden], [inert], [aria-hidden="true"])';

export function consumeModalEscape(event: KeyboardEvent, panel: HTMLElement | undefined, enabled = true): boolean {
  if (!panel || panel.querySelector(activeModal)) {
    return false;
  }

  const target = event.target instanceof Element ? event.target : panel.ownerDocument.activeElement;
  const targetModal = target?.closest(activeModal);
  if (targetModal && targetModal !== panel) {
    return false;
  }

  // Consume bubbling in the owning panel, even if Escape belongs to the input or is disabled.
  if (event.currentTarget === panel) {
    event.stopPropagation();
  }
  if (!enabled || event.defaultPrevented || event.isComposing || event.keyCode === 229) {
    return false;
  }

  event.preventDefault();
  return true;
}
