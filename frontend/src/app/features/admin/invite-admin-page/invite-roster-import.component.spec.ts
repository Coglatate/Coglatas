import { ComponentFixture, TestBed } from '@angular/core/testing';

import { MAX_INVITE_ROSTER_BYTES } from './invite-roster-csv';
import { InviteRosterImportComponent } from './invite-roster-import.component';

describe('InviteRosterImportComponent', () => {
  let fixture: ComponentFixture<InviteRosterImportComponent>;
  let component: InviteRosterImportComponent;
  let confirmed: (readonly string[])[];

  beforeEach(() => {
    TestBed.configureTestingModule({ imports: [InviteRosterImportComponent] });
    fixture = TestBed.createComponent(InviteRosterImportComponent);
    component = fixture.componentInstance;
    confirmed = [];
    component.recipientsConfirmed.subscribe((emails) => confirmed.push(emails));
    fixture.detectChanges();
  });

  function csv(text: string): Pick<File, 'size' | 'arrayBuffer'> {
    const bytes = new TextEncoder().encode(text);
    return { size: bytes.byteLength, arrayBuffer: async () => bytes.buffer };
  }

  it('shows only extracted recipient addresses and emits only after explicit confirmation', async () => {
    await component.selectFile(csv('name,email\nSynthetic note,first@example.invalid\nIgnore,first@EXAMPLE.invalid'));
    fixture.detectChanges();

    const root = fixture.nativeElement as HTMLElement;
    expect(root.querySelector('[data-testid="invite-roster-summary"]')?.textContent).toContain('1 unique recipients');
    expect(root.querySelector('[data-testid="invite-roster-preview"]')?.textContent).toContain('first@example.invalid');
    expect(root.textContent).not.toContain('Synthetic note');
    expect(root.textContent).not.toContain('Ignore,');
    expect(confirmed).toEqual([]);

    (root.querySelector('[data-testid="invite-roster-apply"]') as HTMLButtonElement).click();
    fixture.detectChanges();
    expect(confirmed).toEqual([['first@example.invalid']]);
    expect(root.querySelector('[data-testid="invite-roster-preview"]')).toBeNull();
    component.apply();
    expect(confirmed.length).toBe(1);
  });

  it('clears previous recipients and reports a record number without echoing a malformed value', async () => {
    await component.selectFile(csv('email\nfirst@example.invalid'));
    await component.selectFile(csv('email\nprivate-invalid-value'));
    fixture.detectChanges();
    const root = fixture.nativeElement as HTMLElement;
    expect(root.querySelector('[role="alert"]')?.textContent).toContain('CSV record 2.');
    expect(root.textContent).not.toContain('private-invalid-value');
    expect(root.textContent).not.toContain('first@example.invalid');
    component.apply();
    expect(confirmed).toEqual([]);
  });

  it('rejects oversized input before reading its contents', async () => {
    let read = false;
    await component.selectFile({
      size: MAX_INVITE_ROSTER_BYTES + 1,
      arrayBuffer: async () => {
        read = true;
        return new ArrayBuffer(0);
      }
    });
    expect(read).toBe(false);
    expect(component.error()).toContain('1 MiB');
    expect(component.preview()).toBeNull();
  });

  it('does not publish stale results after selecting a different file', async () => {
    let finish: (bytes: ArrayBuffer) => void;
    const stale = component.selectFile({
      size: 32,
      arrayBuffer: () => new Promise<ArrayBuffer>((resolve) => { finish = resolve; })
    });
    await component.selectFile(csv('email\ncurrent@example.invalid'));
    finish(new TextEncoder().encode('email\nstale@example.invalid').buffer);
    await stale;
    expect(component.preview()?.emails).toEqual(['current@example.invalid']);
    component.apply();
    expect(confirmed).toEqual([['current@example.invalid']]);
  });

  it('invalidates pending reads and preview on disable, cancel and destruction', async () => {
    for (const cancel of [
      () => { component.disabled = true; component.disabled = false; },
      () => component.clear(),
      () => component.ngOnDestroy()
    ]) {
      let finish: (bytes: ArrayBuffer) => void;
      const pending = component.selectFile({
        size: 32,
        arrayBuffer: () => new Promise<ArrayBuffer>((resolve) => { finish = resolve; })
      });
      cancel();
      finish(new TextEncoder().encode('email\nstale@example.invalid').buffer);
      await pending;
      expect(component.pending()).toBe(false);
      expect(component.preview()).toBeNull();
      component.apply();
    }
    expect(confirmed).toEqual([]);
  });

  it('reports read failures without exposing underlying exception text', async () => {
    await component.selectFile({
      size: 5,
      arrayBuffer: async () => { throw new Error('private file name'); }
    });
    expect(component.error()).toBe('The CSV could not be read.');
    expect(component.pending()).toBe(false);
  });
});
