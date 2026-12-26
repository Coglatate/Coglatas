import { Component, DestroyRef, effect, inject, input, output, signal, untracked } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { of, switchMap } from 'rxjs';

import { normalizeApiError } from '../../core/api/api-error.adapter';
import { AqApi, Page, SurveyField, aqSegment } from './aq-api';

interface PublishedForm { id: string; title: string; state: string }
interface PublishedVersion { id: string; versionNo: number }
interface VersionDetail extends PublishedVersion { fields: SurveyField[] }
export interface SurveyCopySource { form: PublishedForm; version: PublishedVersion }

interface CopyLabels {
  copyVersions: string;
  copyUnavailable: string;
  copyError: string;
  noVersions: string;
  version: string;
  more: string;
  loading: string;
  retry: string;
  required: string;
}

@Component({
  selector: 'app-aq-survey-copy-picker',
  template: `
    @let copy = labels();
    <section class="copy-panel" aria-labelledby="copy-version-heading">
      <h3 id="copy-version-heading">{{ copy.copyVersions }}</h3>
      @if (form(); as source) { <p>{{ source.title }}</p> }
      @if (loading()) { <p role="status">{{ copy.loading }}</p> }
      @if (failure(); as reason) {
        <p role="alert">{{ reason === 'unavailable' ? copy.copyUnavailable : copy.copyError }}</p>
        @if (reason === 'load') {
          <button class="coglatas-button coglatas-button--secondary" type="button" [disabled]="disabled()" (click)="retry()">{{ copy.retry }}</button>
        }
      }
      @if (versions(); as page) {
        <ul class="version-list">
          @for (version of page.items; track version.id) {
            <li>
              <button class="coglatas-button coglatas-button--secondary" type="button"
                      [attr.aria-pressed]="detail()?.id === version.id" [disabled]="disabled()"
                      (click)="preview(version)">{{ copy.version }} {{ version.versionNo }}</button>
            </li>
          } @empty {
            <li>{{ copy.noVersions }}</li>
          }
        </ul>
        @if (page.nextCursor; as cursor) {
          <button class="coglatas-button coglatas-button--secondary" type="button"
                  [disabled]="loading() || disabled()" (click)="loadVersions(cursor)">{{ copy.more }}</button>
        }
      }
      @if (detail(); as reviewed) {
        <ol class="question-list" [attr.aria-label]="copy.version + ' ' + reviewed.versionNo">
          @for (question of reviewed.fields; track question.fieldKey) {
            <li>{{ question.label }} @if (question.required) { <small>{{ copy.required }}</small> }</li>
          }
        </ol>
      }
    </section>
  `,
  styles: `
    :host, .copy-panel { display: grid; min-inline-size: 0; }
    .copy-panel { gap: .65rem; background: var(--coglatas-color-bg-surface); border: 1px solid var(--coglatas-color-border-default); border-radius: .7rem; padding: 1rem; }
    .copy-panel :is(h3,p,ul,ol) { margin: 0; }
    .version-list { display: flex; flex-wrap: wrap; gap: .5rem; list-style: none; padding: 0; }
    .version-list [aria-pressed="true"] { border-color: var(--coglatas-color-action-primary); }
    .question-list { padding-inline-start: 1.4rem; }
    .question-list li + li { margin-block-start: .25rem; }
    small { color: var(--coglatas-color-text-secondary); }
    button { justify-self: start; }
  `,
})
export class AqSurveyCopyPicker {
  readonly workspaceId = input.required<string>();
  readonly sourceId = input.required<string>();
  readonly labels = input.required<CopyLabels>();
  readonly disabled = input(false);
  readonly reviewed = output<SurveyCopySource | null>();
  protected readonly form = signal<PublishedForm | null>(null);
  protected readonly versions = signal<Page<PublishedVersion> | null>(null);
  protected readonly detail = signal<VersionDetail | null>(null);
  protected readonly loading = signal(false);
  protected readonly failure = signal<'unavailable' | 'load' | null>(null);

  private readonly api = inject(AqApi);
  private readonly destroyRef = inject(DestroyRef);
  private request = 0;
  private retryLast = () => this.loadVersions();

  constructor() {
    effect(() => {
      this.workspaceId();
      this.sourceId();
      untracked(() => this.loadVersions());
    });
  }

  protected loadVersions(cursor?: string): void {
    const workspaceId = this.workspaceId();
    const sourceId = this.sourceId();
    const request = ++this.request;
    this.retryLast = () => this.loadVersions(cursor);
    this.loading.set(true);
    this.failure.set(null);
    this.clearReviewed();
    if (!cursor) {
      this.form.set(null);
      this.versions.set(null);
    }

    const form = this.form();
    const source = form && cursor ? of(form) :
      this.api.read<PublishedForm>('workspaces/' + aqSegment(workspaceId) + '/survey-forms/' + aqSegment(sourceId));
    source.pipe(
      switchMap(form => {
        if (!this.current(request, workspaceId, sourceId) || form?.id !== sourceId || form.state !== 'published')
          return of(null);
        this.form.set(form);
        return this.api.read<Page<PublishedVersion>>('forms/' + aqSegment(form.id) + '/versions', cursor ? { cursor } : {});
      }),
      takeUntilDestroyed(this.destroyRef),
    ).subscribe({
      next: page => {
        if (!this.current(request, workspaceId, sourceId)) return;
        this.loading.set(false);
        if (!page) {
          this.failure.set('unavailable');
          return;
        }
        const previous = cursor ? this.versions()?.items ?? [] : [];
        this.versions.set({ ...page, items: [...previous, ...page.items.filter(row => !previous.some(item => item.id === row.id))] });
      },
      error: error => this.fail(error, request, workspaceId, sourceId),
    });
  }

  protected preview(version: PublishedVersion): void {
    const form = this.form();
    if (this.disabled() || !form || !this.versions()?.items.includes(version)) return;
    const workspaceId = this.workspaceId();
    const sourceId = this.sourceId();
    const request = ++this.request;
    this.retryLast = () => this.preview(version);
    this.loading.set(true);
    this.failure.set(null);
    this.clearReviewed();
    this.api.read<VersionDetail>('forms/' + aqSegment(form.id) + '/versions/' + aqSegment(version.id))
      .pipe(takeUntilDestroyed(this.destroyRef)).subscribe({
        next: detail => {
          if (!this.current(request, workspaceId, sourceId)) return;
          this.loading.set(false);
          if (detail?.id !== version.id || detail.versionNo !== version.versionNo || !Array.isArray(detail.fields)) {
            this.failure.set('load');
            return;
          }
          this.detail.set(detail);
          this.reviewed.emit({ form, version });
        },
        error: error => this.fail(error, request, workspaceId, sourceId),
      });
  }

  protected retry(): void {
    if (!this.disabled()) this.retryLast();
  }

  private clearReviewed(): void {
    this.detail.set(null);
    this.reviewed.emit(null);
  }

  private current(request: number, workspaceId: string, sourceId: string): boolean {
    return request === this.request && workspaceId === this.workspaceId() && sourceId === this.sourceId();
  }

  private fail(error: unknown, request: number, workspaceId: string, sourceId: string): void {
    if (!this.current(request, workspaceId, sourceId)) return;
    this.loading.set(false);
    const { httpStatus } = normalizeApiError(error);
    if (httpStatus === 401 || httpStatus === 403 || httpStatus === 404) {
      this.form.set(null);
      this.versions.set(null);
      this.failure.set('unavailable');
    } else {
      this.failure.set('load');
    }
  }
}
