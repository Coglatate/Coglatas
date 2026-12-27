import { DestroyRef, Directive, ElementRef, inject } from '@angular/core';

@Directive({
  selector: 'details[aqFormsActionDisclosure]',
  host: {
    '(toggle)': 'updateOpenState()',
    '(keydown.escape)': 'closeOnEscape($event)',
  },
})
export class AqFormsActionDisclosure {
  private readonly details = inject<ElementRef<HTMLDetailsElement>>(ElementRef).nativeElement;
  private stopObserving?: () => void;

  constructor() {
    inject(DestroyRef).onDestroy(() => this.stopObserving?.());
  }

  protected closeOnEscape(event: KeyboardEvent): void {
    if (!this.details.open || event.isComposing || event.keyCode === 229) {
      return;
    }
    event.preventDefault();
    event.stopPropagation();
    this.close();
    this.details.querySelector('summary')?.focus();
  }

  protected updateOpenState(): void {
    this.stopObserving?.();
    const { ownerDocument: doc } = this.details;
    const view = doc.defaultView;
    const trigger = this.details.querySelector('summary');
    const panel = this.details.querySelector('ul');
    if (!this.details.open || !view || !trigger || !panel) {
      return;
    }

    const scrollport = this.details.closest('main');
    const listeners = new AbortController();
    const { signal } = listeners;
    let frame = 0;
    const position = (): void => {
      frame = 0;
      const boundary = scrollport?.getBoundingClientRect();
      const anchor = trigger.getBoundingClientRect();
      const visibleStart = Math.max(0, boundary?.top ?? 0);
      const visibleEnd = Math.min(doc.documentElement.clientHeight, boundary?.bottom ?? view.innerHeight);
      const style = view.getComputedStyle(panel);
      const gap = (parseFloat(style.marginBlockStart) || 0) + (parseFloat(style.marginBlockEnd) || 0);
      const above = anchor.top - visibleStart - gap;
      const below = visibleEnd - anchor.bottom - gap;
      const desiredSize = panel.scrollHeight + panel.offsetHeight - panel.clientHeight;
      const openAbove = desiredSize > below && above > below;
      this.details.dataset['placement'] = openAbove ? 'above' : 'below';
      this.details.style.setProperty('--forms-actions-available-block', `${Math.max(0, Math.floor(openAbove ? above : below))}px`);
    };
    const requestPosition = (): void => {
      if (!frame) {
        frame = view.requestAnimationFrame(position);
      }
    };
    doc.addEventListener('pointerdown', (event) => {
      if (event.target instanceof Node && !this.details.contains(event.target)) {
        this.close();
      }
    }, { signal, capture: true });
    doc.addEventListener('scroll', requestPosition, { signal, capture: true, passive: true });
    view.addEventListener('resize', requestPosition, { signal });
    this.stopObserving = () => {
      listeners.abort();
      view.cancelAnimationFrame(frame);
      this.details.removeAttribute('data-placement');
      this.details.style.removeProperty('--forms-actions-available-block');
      this.stopObserving = undefined;
    };
    position();
  }

  private close(): void {
    this.details.open = false;
    this.stopObserving?.();
  }
}
