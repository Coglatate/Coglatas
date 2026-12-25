import { ChangeDetectionStrategy, Component, EventEmitter, Input, OnDestroy, Output, signal } from '@angular/core';

import {
  InviteRosterCsvResult,
  MAX_INVITE_ROSTER_BYTES,
  parseInviteRosterCsv
} from './invite-roster-csv';

type RosterPreview = Extract<InviteRosterCsvResult, { readonly ok: true }>;
type RosterFailure = Extract<InviteRosterCsvResult, { readonly ok: false }>;

const errorMessages: Record<RosterFailure['code'], string> = {
  empty: 'The CSV contains no recipients.',
  tooLarge: 'The CSV exceeds the 1 MiB limit.',
  invalidEncoding: 'Save the CSV using UTF-8 encoding and try again.',
  malformedCsv: 'The CSV contains malformed quoting or characters.',
  missingEmailColumn: 'The CSV must have an email column.',
  duplicateEmailColumn: 'The CSV must have exactly one email column.',
  columnCount: 'A CSV record has an unsupported number of columns.',
  invalidEmail: 'A CSV record does not contain a single supported email address.',
  tooManyRecords: 'The CSV exceeds the 5,000-record limit.',
  tooManyRecipients: 'The CSV exceeds the 500-recipient limit.'
};

@Component({
  selector: 'app-invite-roster-import',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <section class="roster-import" aria-label="Import recipient CSV">
      <label>
        Import recipient CSV
        <input #picker type="file" accept=".csv,text/csv" [disabled]="isDisabled()" (change)="onFileSelected(picker)" data-testid="invite-roster-file" />
      </label>
      <p class="roster-help">Use a UTF-8 CSV with one email column. Other columns are ignored. The file is read on this device, not uploaded.</p>
      @if (pending()) {
        <p role="status">Reading CSV…</p>
        <button type="button" (click)="clear()">Cancel import</button>
      }
      @if (error(); as message) {
        <p class="roster-error" role="alert">{{ message }}</p>
        <p class="roster-help">The existing bulk draft has not changed.</p>
        <button type="button" (click)="clear()">Dismiss import error</button>
      }
      @if (preview(); as roster) {
        <p role="status" data-testid="invite-roster-summary">{{ roster.emails.length }} unique recipients; {{ roster.duplicateCount }} duplicates ignored.</p>
        <ul class="roster-recipients" aria-label="CSV recipient preview" tabindex="0" data-testid="invite-roster-preview">
          @for (address of roster.emails; track address) {
            <li>{{ address }}</li>
          }
        </ul>
        <p class="roster-help">Applying replaces the current bulk recipient text. Review the workspace, role and addresses before creating invitations.</p>
        <div class="roster-actions">
          <button type="button" [disabled]="isDisabled()" (click)="apply()" data-testid="invite-roster-apply">Apply addresses</button>
          <button type="button" (click)="clear()">Discard preview</button>
        </div>
      }
    </section>
  `,
  styles: [`
    :host { display: block; min-width: 0; }
    .roster-import { display: grid; gap: .65rem; min-width: 0; padding: .9rem; border: 1px solid var(--coglatas-color-border-default); border-radius: .5rem; background: var(--coglatas-color-bg-surface); }
    label { display: grid; gap: .4rem; font-weight: 700; }
    input { max-width: 100%; min-width: 0; font: inherit; }
    p { margin: 0; overflow-wrap: anywhere; }
    .roster-help { color: var(--coglatas-color-text-secondary); font-size: .85rem; }
    .roster-error { color: var(--coglatas-color-danger); }
    .roster-recipients { max-height: 12rem; overflow: auto; margin: 0; padding: .5rem 1.75rem; border: 1px solid var(--coglatas-color-border-default); border-radius: .375rem; overflow-wrap: anywhere; }
    .roster-actions { display: flex; flex-wrap: wrap; gap: .5rem; }
    button { min-height: 2.75rem; padding: .45rem .8rem; border: 1px solid var(--coglatas-color-border-strong); border-radius: .375rem; background: var(--coglatas-color-bg-control); color: var(--coglatas-color-text-primary); font: inherit; cursor: pointer; }
    button:disabled { opacity: .55; cursor: not-allowed; }
    button:focus-visible, input:focus-visible, .roster-recipients:focus-visible { outline: var(--coglatas-focus-outline); outline-offset: var(--coglatas-focus-offset); }
  `]
})
export class InviteRosterImportComponent implements OnDestroy {
  readonly isDisabled = signal(false);
  readonly pending = signal(false);
  readonly preview = signal<RosterPreview | null>(null);
  readonly error = signal<string | null>(null);
  @Output() readonly recipientsConfirmed = new EventEmitter<readonly string[]>();

  private generation = 0;

  @Input() set disabled(value: boolean) {
    this.isDisabled.set(value);
    if (value) {
      this.clear();
    }
  }

  onFileSelected(picker: HTMLInputElement): void {
    const file = picker.files?.[0];
    picker.value = '';
    if (file) {
      void this.selectFile(file);
    }
  }

  async selectFile(file: Pick<File, 'size' | 'arrayBuffer'>): Promise<void> {
    if (this.isDisabled()) {
      return;
    }
    this.clear();
    const generation = this.generation;
    if (file.size > MAX_INVITE_ROSTER_BYTES) {
      this.error.set(errorMessages.tooLarge);
      return;
    }

    this.pending.set(true);
    try {
      const bytes = new Uint8Array(await file.arrayBuffer());
      if (generation !== this.generation) {
        return;
      }
      const result = parseInviteRosterCsv(bytes);
      if (result.ok === true) {
        this.preview.set(result);
      } else {
        const location = result.record === undefined ? '' : ' CSV record ' + result.record + '.';
        this.error.set(errorMessages[result.code] + location);
      }
    } catch {
      if (generation === this.generation) {
        this.error.set('The CSV could not be read.');
      }
    } finally {
      if (generation === this.generation) {
        this.pending.set(false);
      }
    }
  }

  apply(): void {
    const roster = this.preview();
    if (!roster || this.pending() || this.isDisabled()) {
      return;
    }
    this.clear();
    this.recipientsConfirmed.emit(roster.emails);
  }

  clear(): void {
    this.generation += 1;
    this.pending.set(false);
    this.preview.set(null);
    this.error.set(null);
  }

  ngOnDestroy(): void {
    this.clear();
  }
}
