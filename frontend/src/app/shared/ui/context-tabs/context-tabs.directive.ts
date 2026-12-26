import { Directive, ElementRef, inject } from '@angular/core';

@Directive({
  selector: '[appContextTabs]',
  host: {
    role: 'tablist',
    '(keydown)': 'navigate($event)',
  },
})
export class ContextTabsDirective {
  private readonly host = inject<ElementRef<HTMLElement>>(ElementRef).nativeElement;

  protected navigate(event: KeyboardEvent): void {
    if (event.defaultPrevented || event.isComposing || event.keyCode === 229 ||
      event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) {
      return;
    }

    const tabs = Array.from(this.host.querySelectorAll<HTMLButtonElement>(
      ':scope > button[role="tab"]:not(:disabled):not([hidden])',
    ));
    const current = tabs.findIndex((tab) => tab === event.target);
    if (current < 0) {
      return;
    }

    let target: HTMLButtonElement;
    switch (event.key) {
      case 'Home':
        target = tabs[0];
        break;
      case 'End':
        target = tabs[tabs.length - 1];
        break;
      case 'ArrowLeft':
        target = tabs[(current + tabs.length - 1) % tabs.length];
        break;
      case 'ArrowRight':
        target = tabs[(current + 1) % tabs.length];
        break;
      default:
        return;
    }

    event.preventDefault();
    if (target !== event.target) {
      target.focus();
      target.click();
    }
  }
}
