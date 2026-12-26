/** Give a rendered action button its activation keys before Community handles cell shortcuts. */
export function bindGridActionKeyboard(button: HTMLButtonElement, activate: () => void): void {
  button.addEventListener('keydown', (event) => {
    if (event.key !== 'Enter' && event.key !== ' ') { return; }
    event.preventDefault();
    event.stopPropagation();
    if (!event.repeat && !event.isComposing && event.keyCode !== 229 && button.getAttribute('aria-disabled') !== 'true') {
      activate();
    }
  });
}
