import { A11yModule, InteractivityChecker } from '@angular/cdk/a11y';
import { Component, signal } from '@angular/core';
import { ComponentFixture, TestBed } from '@angular/core/testing';

import { AppConfirmDialogComponent } from '../../dialog/app-confirm-dialog/app-confirm-dialog.component';
import { CoglatasDialogComponent } from './coglatas-dialog.component';

type NestedDialog = 'shared' | 'confirmation';

@Component({
  standalone: true,
  imports: [A11yModule, CoglatasDialogComponent, AppConfirmDialogComponent],
  template: `
    @if (showTrigger()) {
      <button data-testid="dialog-trigger" type="button" [disabled]="triggerDisabled()" (click)="open.set(true)">Open dialog</button>
    }
    <main id="dialog-fallback" tabindex="-1">Dialog destination</main>
    <app-coglatas-dialog
      [open]="open()"
      title="Create workspace"
      [description]="description()"
      confirmLabel="Create workspace"
      [confirmForm]="confirmForm()"
      [confirmDisabled]="confirmDisabled()"
      [busy]="busy()"
      focusReturnFallbackId="dialog-fallback"
      (confirm)="handleConfirm()"
      (cancel)="handleCancel()"
      (closed)="closedCount += 1"
    >
      <form id="workspace-form" (submit)="handleSubmit($event)">
        <label for="workspace-name">Workspace name</label>
        <input id="workspace-name" cdkFocusInitial [disabled]="initialTargetDisabled()" required />
      </form>
      <button data-testid="nested-dialog-trigger" type="button" (click)="nestedOpen.set(true)">Review changes</button>
      @if (nestedDialog() === 'shared') {
        <app-coglatas-dialog [open]="nestedOpen()" [busy]="nestedBusy()" title="Review changes"
          (cancel)="cancelNested()" />
      } @else {
        <app-confirm-dialog [open]="nestedOpen()" [closeOnEscape]="nestedCloseOnEscape()"
          title="Review changes" (cancel)="cancelNested()" />
      }
    </app-coglatas-dialog>
    @if (replacementOpen()) {
      <app-coglatas-dialog [open]="true" title="Review workspace" (cancel)="replacementOpen.set(false)">
        <input id="review-input" cdkFocusInitial />
      </app-coglatas-dialog>
    }
  `
})
class DialogHostComponent {
  readonly open = signal(false);
  readonly description = signal<string | null>('Give the workspace a recognizable name.');
  readonly confirmForm = signal<string | null>(null);
  readonly confirmDisabled = signal(false);
  readonly initialTargetDisabled = signal(false);
  readonly busy = signal(false);
  readonly showTrigger = signal(true);
  readonly triggerDisabled = signal(false);
  readonly nestedDialog = signal<NestedDialog>('shared');
  readonly nestedOpen = signal(false);
  readonly nestedBusy = signal(false);
  readonly nestedCloseOnEscape = signal(true);
  readonly replaceOnConfirm = signal(false);
  readonly replacementOpen = signal(false);
  confirmCount = 0;
  cancelCount = 0;
  closedCount = 0;
  submitCount = 0;
  nestedCancelCount = 0;

  handleConfirm(): void {
    this.confirmCount += 1;
    if (this.replaceOnConfirm()) {
      this.open.set(false);
      this.replacementOpen.set(true);
    }
  }

  handleCancel(): void {
    this.cancelCount += 1;
    this.open.set(false);
  }

  handleSubmit(event: Event): void {
    event.preventDefault();
    this.submitCount += 1;
  }

  cancelNested(): void {
    this.nestedCancelCount += 1;
    this.nestedOpen.set(false);
  }
}

describe('CoglatasDialogComponent', () => {
  beforeEach(() => window.localStorage.setItem('coglatas.locale', 'en'));
  afterEach(() => window.localStorage.removeItem('coglatas.locale'));

  async function createFixture(): Promise<ComponentFixture<DialogHostComponent>> {
    await TestBed.configureTestingModule({
      imports: [DialogHostComponent],
      providers: [
        {
          provide: InteractivityChecker,
          useValue: {
            isFocusable: (element: HTMLElement) => !element.hasAttribute('disabled'),
            isTabbable: (element: HTMLElement) => !element.hasAttribute('disabled') && element.tabIndex >= 0
          }
        }
      ]
    }).compileComponents();

    const fixture = TestBed.createComponent(DialogHostComponent);
    document.body.appendChild(fixture.nativeElement);
    fixture.detectChanges();
    return fixture;
  }

  async function openDialog(fixture: ComponentFixture<DialogHostComponent>): Promise<HTMLElement> {
    const trigger = fixture.nativeElement.querySelector('[data-testid="dialog-trigger"]') as HTMLButtonElement;
    trigger.focus();
    trigger.click();
    fixture.detectChanges();
    await fixture.whenStable();

    return fixture.nativeElement.querySelector('[role="dialog"]') as HTMLElement;
  }

  async function openNestedDialog(fixture: ComponentFixture<DialogHostComponent>, kind: NestedDialog): Promise<HTMLButtonElement> {
    fixture.componentInstance.nestedDialog.set(kind);
    const parent = await openDialog(fixture);
    const trigger = parent.querySelector<HTMLButtonElement>('[data-testid="nested-dialog-trigger"]')!;
    trigger.focus();
    trigger.click();
    fixture.detectChanges();
    await fixture.whenStable();

    const dialogs = parent.querySelectorAll('[role="dialog"]');
    expect(dialogs).toHaveLength(1);
    expect(dialogs[0].contains(document.activeElement)).toBe(true);
    return trigger;
  }

  function pressEscape(options: KeyboardEventInit = {}): KeyboardEvent {
    const event = new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true, ...options });
    document.activeElement!.dispatchEvent(event);
    return event;
  }

  it('labels the dialog and auto-focuses projected cdkFocusInitial content', async () => {
    const fixture = await createFixture();
    const dialog = await openDialog(fixture);

    const titleId = dialog.getAttribute('aria-labelledby');
    const descriptionId = dialog.getAttribute('aria-describedby');
    const title = titleId ? document.getElementById(titleId) : null;
    const description = descriptionId ? document.getElementById(descriptionId) : null;
    const nameInput = dialog.querySelector('#workspace-name');

    expect(title?.textContent).toContain('Create workspace');
    expect(description?.textContent).toContain('Give the workspace a recognizable name.');
    expect(nameInput).toBe(document.activeElement);
    expect(dialog.contains(document.activeElement)).toBe(true);
    expect(dialog.parentElement?.querySelectorAll('.cdk-focus-trap-anchor').length).toBe(2);

    fixture.destroy();
  });

  it('returns focus to the invoking control when open changes back to false', async () => {
    const fixture = await createFixture();
    const trigger = fixture.nativeElement.querySelector('[data-testid="dialog-trigger"]') as HTMLButtonElement;
    await openDialog(fixture);

    fixture.componentInstance.open.set(false);
    fixture.detectChanges();
    await Promise.resolve();

    expect(document.activeElement).toBe(trigger);
    fixture.destroy();
  });

  it('focuses the panel when the projected initial target is disabled and restores the opener', async () => {
    const fixture = await createFixture();
    const trigger = fixture.nativeElement.querySelector('[data-testid="dialog-trigger"]') as HTMLButtonElement;
    fixture.componentInstance.initialTargetDisabled.set(true);
    const dialog = await openDialog(fixture);

    expect(dialog.querySelector<HTMLInputElement>('#workspace-name')?.disabled).toBe(true);
    expect(document.activeElement).toBe(dialog);

    dialog.querySelector<HTMLButtonElement>('.coglatas-dialog__close')!.click();
    fixture.detectChanges();
    await fixture.whenStable();
    expect(document.activeElement).toBe(trigger);

    fixture.componentInstance.initialTargetDisabled.set(false);
    const reopened = await openDialog(fixture);
    expect(document.activeElement).toBe(reopened.querySelector('#workspace-name'));
    fixture.destroy();
  });

  it('keeps focus in a replacement dialog opened by the closing dialog', async () => {
    const fixture = await createFixture();
    fixture.componentInstance.replaceOnConfirm.set(true);
    const dialog = await openDialog(fixture);
    const confirm = dialog.querySelector<HTMLButtonElement>('.coglatas-dialog__confirm')!;
    confirm.focus();
    const focused: EventTarget[] = [];
    (fixture.nativeElement as HTMLElement).addEventListener('focusin', (event) => {
      if (event.target) {
        focused.push(event.target);
      }
    });
    confirm.click();
    fixture.detectChanges();
    await fixture.whenStable();

    const reviewInput = fixture.nativeElement.querySelector('#review-input');
    expect(dialog.isConnected).toBe(false);
    expect(fixture.componentInstance.confirmCount).toBe(1);
    expect(document.activeElement).toBe(reviewInput);
    expect(focused).toEqual([reviewInput]);
    fixture.destroy();
  });

  it('captures the opener when mounted open and restores it when destroyed open', async () => {
    const fixture = await createFixture();
    const trigger = fixture.nativeElement.querySelector('[data-testid="dialog-trigger"]') as HTMLButtonElement;
    trigger.focus();
    fixture.componentInstance.replacementOpen.set(true);
    fixture.detectChanges();
    await fixture.whenStable();

    const dialog = fixture.nativeElement.querySelector('[role="dialog"]') as HTMLElement;
    expect(document.activeElement).toBe(dialog.querySelector('#review-input'));
    dialog.querySelector<HTMLButtonElement>('.coglatas-dialog__close')!.click();
    fixture.detectChanges();
    await fixture.whenStable();

    expect(dialog.isConnected).toBe(false);
    expect(document.activeElement).toBe(trigger);
    fixture.destroy();
  });

  it('preserves the opener through a reopen before the previous close restores focus', async () => {
    const fixture = await createFixture();
    const trigger = fixture.nativeElement.querySelector('[data-testid="dialog-trigger"]') as HTMLButtonElement;
    await openDialog(fixture);

    fixture.componentInstance.open.set(false);
    fixture.detectChanges();
    fixture.componentInstance.open.set(true);
    fixture.detectChanges();
    await fixture.whenStable();
    expect(document.activeElement).toBe(fixture.nativeElement.querySelector('#workspace-name'));

    fixture.componentInstance.open.set(false);
    fixture.detectChanges();
    await fixture.whenStable();
    expect(document.activeElement).toBe(trigger);
    fixture.destroy();
  });

  it('does not restore focus when it first receives a closed binding', async () => {
    const fixture = await createFixture();
    const trigger = fixture.nativeElement.querySelector('[data-testid="dialog-trigger"]') as HTMLButtonElement;

    trigger.focus();
    await Promise.resolve();

    expect(document.activeElement).toBe(trigger);
    fixture.destroy();
  });

  it.each(['shared', 'confirmation'] as const)('closes only the nested %s dialog and restores its trigger focus', async (kind) => {
    const fixture = await createFixture();
    const trigger = await openNestedDialog(fixture, kind);

    const escape = pressEscape();
    fixture.detectChanges();
    await fixture.whenStable();

    expect(escape.defaultPrevented).toBe(true);
    expect(fixture.componentInstance.open()).toBe(true);
    expect(fixture.componentInstance.cancelCount).toBe(0);
    expect(fixture.componentInstance.nestedCancelCount).toBe(1);
    expect(document.activeElement).toBe(trigger);
    expect(fixture.nativeElement.querySelectorAll('[role="dialog"]')).toHaveLength(1);

    pressEscape();
    fixture.detectChanges();
    await fixture.whenStable();
    expect(fixture.componentInstance.cancelCount).toBe(1);
    expect(document.activeElement).toBe(fixture.nativeElement.querySelector('[data-testid="dialog-trigger"]'));
    fixture.destroy();
  });

  it.each([{ isComposing: true, keyCode: 27 }, { isComposing: false, keyCode: 229 }])(
    'keeps both dialogs open during nested confirmation IME Escape (%o)', async (composition) => {
      const fixture = await createFixture();
      await openNestedDialog(fixture, 'confirmation');
      const focus = document.activeElement;

      const escape = pressEscape(composition);
      fixture.detectChanges();
      await fixture.whenStable();

      expect(escape.defaultPrevented).toBe(false);
      expect(fixture.componentInstance.open()).toBe(true);
      expect(fixture.componentInstance.nestedOpen()).toBe(true);
      expect(fixture.componentInstance.cancelCount).toBe(0);
      expect(fixture.componentInstance.nestedCancelCount).toBe(0);
      expect(document.activeElement).toBe(focus);
      fixture.destroy();
    }
  );

  it.each(['shared', 'confirmation'] as const)('does not dismiss the parent when a nested %s dialog declines Escape', async (kind) => {
    const fixture = await createFixture();
    await openNestedDialog(fixture, kind);
    fixture.componentInstance.nestedBusy.set(true);
    fixture.componentInstance.nestedCloseOnEscape.set(false);
    fixture.detectChanges();

    pressEscape();
    fixture.detectChanges();
    expect(fixture.componentInstance.open()).toBe(true);
    expect(fixture.componentInstance.nestedOpen()).toBe(true);
    expect(fixture.componentInstance.cancelCount).toBe(0);
    expect(fixture.componentInstance.nestedCancelCount).toBe(0);
    fixture.destroy();
  });

  it('returns focus to a stable fallback when the invoking control was removed', async () => {
    const fixture = await createFixture();
    await openDialog(fixture);

    fixture.componentInstance.showTrigger.set(false);
    fixture.componentInstance.open.set(false);
    fixture.detectChanges();
    await Promise.resolve();

    expect(document.activeElement).toBe(document.getElementById('dialog-fallback'));
    fixture.destroy();
  });

  it('returns focus to a stable fallback when the invoking control became disabled', async () => {
    const fixture = await createFixture();
    await openDialog(fixture);

    fixture.componentInstance.triggerDisabled.set(true);
    fixture.componentInstance.open.set(false);
    fixture.detectChanges();
    await fixture.whenStable();

    const trigger = fixture.nativeElement.querySelector('[data-testid="dialog-trigger"]') as HTMLButtonElement;
    expect(trigger.disabled).toBe(true);
    expect(document.activeElement).toBe(document.getElementById('dialog-fallback'));
    fixture.destroy();
  });

  it.each([{ isComposing: true, keyCode: 27 }, { isComposing: false, keyCode: 229 }])('does not close during IME Escape (%o)', async (composition) => {
    const fixture = await createFixture();
    await openDialog(fixture);
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true, ...composition }));
    fixture.detectChanges();
    expect(fixture.componentInstance.open()).toBe(true);
    expect(fixture.componentInstance.cancelCount).toBe(0);
    fixture.destroy();
  });

  it('suppresses Escape, backdrop, cancel, and confirm while busy', async () => {
    const fixture = await createFixture();
    const dialog = await openDialog(fixture);
    fixture.componentInstance.busy.set(true);
    fixture.detectChanges();

    const escape = new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true });
    document.dispatchEvent(escape);

    const backdrop = dialog.parentElement as HTMLElement;
    backdrop.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }));

    const buttons = Array.from(dialog.querySelectorAll('button'));
    const closeButton = buttons.find((button) => button.getAttribute('aria-label') === 'Close');
    const cancelButton = buttons.find((button) => button.textContent?.trim() === 'Cancel');
    const confirmButton = buttons.find((button) => button.textContent?.trim() === 'Working…');
    closeButton?.click();
    cancelButton?.click();
    confirmButton?.click();
    fixture.detectChanges();

    expect(escape.defaultPrevented).toBe(true);
    expect(dialog.getAttribute('aria-busy')).toBe('true');
    expect(closeButton?.disabled).toBe(true);
    expect(cancelButton?.disabled).toBe(true);
    expect(confirmButton?.disabled).toBe(true);
    expect(fixture.componentInstance.open()).toBe(true);
    expect(fixture.componentInstance.cancelCount).toBe(0);
    expect(fixture.componentInstance.closedCount).toBe(0);
    expect(fixture.componentInstance.confirmCount).toBe(0);

    fixture.destroy();
  });

  it('keeps cancel available while confirm is disabled by form validity', async () => {
    const fixture = await createFixture();
    fixture.componentInstance.confirmDisabled.set(true);
    const dialog = await openDialog(fixture);

    const buttons = Array.from(dialog.querySelectorAll('button'));
    const cancelButton = buttons.find((button) => button.textContent?.trim() === 'Cancel') as HTMLButtonElement;
    const confirmButton = buttons.find((button) => button.textContent?.trim() === 'Create workspace') as HTMLButtonElement;

    expect(cancelButton.disabled).toBe(false);
    expect(confirmButton.disabled).toBe(true);
    confirmButton.click();
    expect(fixture.componentInstance.confirmCount).toBe(0);

    cancelButton.click();
    fixture.detectChanges();
    await Promise.resolve();

    expect(fixture.componentInstance.cancelCount).toBe(1);
    expect(fixture.componentInstance.closedCount).toBe(1);
    expect(fixture.componentInstance.open()).toBe(false);

    fixture.destroy();
  });

  it('preserves the existing confirm output in button mode', async () => {
    const fixture = await createFixture();
    const dialog = await openDialog(fixture);
    const confirmButton = Array.from(dialog.querySelectorAll('button')).find(
      (button) => button.textContent?.trim() === 'Create workspace'
    ) as HTMLButtonElement;

    expect(confirmButton.type).toBe('button');
    expect(confirmButton.hasAttribute('form')).toBe(false);

    confirmButton.click();

    expect(fixture.componentInstance.confirmCount).toBe(1);
    expect(fixture.componentInstance.submitCount).toBe(0);
    expect(fixture.componentInstance.open()).toBe(true);

    fixture.destroy();
  });

  it('can associate the footer confirmation button with a projected native form', async () => {
    const fixture = await createFixture();
    fixture.componentInstance.confirmForm.set('workspace-form');
    const dialog = await openDialog(fixture);
    const confirmButton = Array.from(dialog.querySelectorAll('button')).find(
      (button) => button.textContent?.trim() === 'Create workspace'
    ) as HTMLButtonElement;

    expect(confirmButton.type).toBe('submit');
    expect(confirmButton.getAttribute('form')).toBe('workspace-form');

    confirmButton.click();

    expect(fixture.componentInstance.confirmCount).toBe(0);
    expect(fixture.componentInstance.submitCount).toBe(0);

    const nameInput = dialog.querySelector('#workspace-name') as HTMLInputElement;
    nameInput.value = 'Research workspace';
    confirmButton.click();

    expect(fixture.componentInstance.submitCount).toBe(1);

    fixture.destroy();
  });
});
