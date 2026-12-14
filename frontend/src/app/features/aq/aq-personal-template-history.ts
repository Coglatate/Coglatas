import { Component, DestroyRef, effect, inject, input, signal, untracked } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';

import { normalizeApiError } from '../../core/api/api-error.adapter';
import { AqApi, Page, aqSegment } from './aq-api';

interface TemplateVersion { id: string; title: string; versionNo: number }
interface HistoryLabels {
  current: string;
  loading: string;
  more: string;
  noVersions: string;
  retry: string;
  version: string;
  historyFailed: string;
  historyUnavailable: string;
}

@Component({
  selector: 'app-aq-personal-template-history',
  template: `
    @let text = labels();
    @if (loading()) { <p role="status">{{ text.loading }}</p> }
    @if (failure(); as reason) {
      <p role="alert">{{ reason === 'unavailable' ? text.historyUnavailable : text.historyFailed }}</p>
      @if (reason === 'load') {
        <button class="coglatas-button coglatas-button--secondary" type="button"
                (click)="load(page()?.nextCursor)">{{ text.retry }}</button>
      }
    }
    @if (page(); as versions) {
      <ol>
        @for (version of versions.items; track version.id) {
          <li>
            <strong>{{ text.version }} {{ version.versionNo }}</strong>
            <span class="version-title">{{ version.title }}</span>
            @if (version.id === currentVersionId()) { <small>{{ text.current }}</small> }
          </li>
        } @empty {
          <li class="history-empty">{{ text.noVersions }}</li>
        }
      </ol>
      @if (!failure() && versions.nextCursor; as cursor) {
        <button class="coglatas-button coglatas-button--secondary" type="button"
                [disabled]="loading()" (click)="load(cursor)">{{ text.more }}</button>
      }
    }
  `,
  styles: `
    :host { display: grid; gap: .65rem; border-block-start: 1px solid var(--coglatas-color-border-default); padding-block-start: .75rem; }
    p, ol { margin: 0; }
    ol { display: grid; gap: .35rem; list-style: none; padding: 0; }
    li {
      display: grid;
      grid-template-columns: minmax(0, 1fr);
      align-items: baseline;
      justify-items: start;
      gap: .25rem .75rem;
      padding: .55rem .7rem;
      border-radius: var(--coglatas-radius-md);
      background: var(--coglatas-color-bg-surface-subtle);
    }
    li.history-empty { color: var(--coglatas-color-text-secondary); }
    .version-title { min-inline-size: 0; }
    small {
      border-radius: var(--coglatas-radius-pill);
      padding: .15rem .5rem;
      background: var(--coglatas-color-bg-selected);
      font-weight: 600;
    }
    button { justify-self: start; min-block-size: var(--coglatas-touch-target); }
    @container (min-width: 35rem) {
      li { grid-template-columns: minmax(7rem, auto) minmax(0, 1fr) auto; }
    }
  `,
})
export class AqPersonalTemplateHistory {
  readonly templateId = input.required<string>();
  readonly currentVersionId = input<string | undefined>();
  readonly labels = input.required<HistoryLabels>();

  private readonly api = inject(AqApi);
  private readonly destroyRef = inject(DestroyRef);
  private request = 0;
  protected readonly page = signal<Page<TemplateVersion> | null>(null);
  protected readonly loading = signal(false);
  protected readonly failure = signal<'load' | 'unavailable' | null>(null);

  constructor() {
    effect(() => {
      this.templateId();
      this.page.set(null);
      untracked(() => this.load());
    });
  }

  protected load(cursor?: string): void {
    const template = this.templateId();
    const request = ++this.request;
    this.loading.set(true);
    this.failure.set(null);
    const previous = cursor ? this.page()?.items ?? [] : [];
    this.api.read<Page<TemplateVersion>>('survey-templates/' + aqSegment(template) + '/versions', cursor ? { cursor } : {})
      .pipe(takeUntilDestroyed(this.destroyRef)).subscribe({
        next: result => {
          if (request !== this.request || template !== this.templateId()) return;
          this.loading.set(false);
          this.page.set({ ...result, items: [...previous, ...result.items.filter(row => !previous.some(item => item.id === row.id))] });
        },
        error: error => {
          if (request !== this.request || template !== this.templateId()) return;
          this.loading.set(false);
          const { httpStatus } = normalizeApiError(error);
          if (httpStatus === 401 || httpStatus === 403 || httpStatus === 404) {
            this.page.set(null);
            this.failure.set('unavailable');
          } else this.failure.set('load');
        },
      });
  }
}
