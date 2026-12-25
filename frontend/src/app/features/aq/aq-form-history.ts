import { Component, effect, inject, input, linkedSignal, signal } from '@angular/core';
import { normalizeApiError } from '../../core/api/api-error.adapter';
import { I18nService } from '../../core/i18n/i18n.service';
import { AqApi, Page, SurveyField, type WorkspaceSurveyLocalizedContent, aqSegment } from './aq-api';
import { AqDescriptionView } from './aq-description-view';
import { AqQuestionSummaryCard, QuestionSummary } from './aq-summary-card';
import { localizedSurveyLabel, publishedSurveyInstructions } from './aq-content-localization';

type HistoryKind = 'created' | 'duplicated' | 'template-instantiated' | 'draft-saved' | 'draft-archived'
  | 'draft-restored' | 'form-archived' | 'form-restored' | 'published';

interface HistoryEntry {
  id: string;
  recordedAtUtc: string;
  kind: HistoryKind;
  actorRef?: string | null;
  draftRevision?: number | null;
  publicationId?: string | null;
}

interface Publication {
  versionNo: number;
  fields: readonly SurveyField[];
  contentLocalization?: WorkspaceSurveyLocalizedContent;
}

interface ArchivedResults {
  responses: number;
  questions: readonly QuestionSummary[];
}

const historyCopy = {
  en: {
    historicalResults: 'Archived response summary', resultsUnavailable: 'The archived response summary is unavailable.',
    responseTotal: (count: string) => count + ' submitted responses',
    history: 'Form history', category: 'History filter', all: 'All', draft: 'Drafts', provenance: 'Creation',
    draftLifecycle: 'Archived and restored drafts',
    publication: 'Publications', loading: 'Loading history…', failed: 'Could not load the form history.',
    publicationFailed: 'Could not load the published questions.', retry: 'Retry',
    empty: 'No entries in this history.', first: 'First page', next: 'Next page', questions: 'Published questions',
    version: (number: number) => `Published version ${number}`,
    revision: (number: number) => `Draft revision ${number}`,
    actor: (ref: string) => `Operator ${ref}`,
    kinds: {
      created: 'Form created', duplicated: 'Form duplicated', 'template-instantiated': 'Form created from a template',
      'draft-saved': 'Draft saved', 'draft-archived': 'Draft archived', 'draft-restored': 'Draft restored', 'form-archived': 'Form archived', 'form-restored': 'Form restored',
      published: 'Version published',
    },
  },
  ja: {
    historicalResults: 'アーカイブ済みの回答集計', resultsUnavailable: 'アーカイブ済みの回答集計を取得できませんでした。',
    responseTotal: (count: string) => '送信済みの回答 ' + count + ' 件',
    history: 'フォームの履歴', category: '履歴の絞り込み', all: 'すべて', draft: '下書き', provenance: '作成経緯',
    draftLifecycle: '下書きのアーカイブと復元',
    publication: '公開版', loading: '履歴を読み込み中…', failed: 'フォームの履歴を取得できませんでした。',
    publicationFailed: '公開された設問を取得できませんでした。', retry: '再読み込み',
    empty: '履歴がありません。', first: '最初のページ', next: '次のページ', questions: '公開された設問',
    version: (number: number) => `公開版 第${number}版`,
    revision: (number: number) => `下書きのリビジョン ${number}`,
    actor: (ref: string) => `操作者 ${ref}`,
    kinds: {
      created: 'フォームを作成', duplicated: 'フォームを複製', 'template-instantiated': 'テンプレートからフォームを作成',
      'draft-saved': '下書きを保存', 'draft-archived': '下書きをアーカイブ', 'draft-restored': '下書きを復元', 'form-archived': 'フォームをアーカイブ', 'form-restored': 'フォームを復元',
      published: '版を公開',
    },
  },
};

@Component({
  selector: 'app-aq-form-history',
  imports: [AqDescriptionView, AqQuestionSummaryCard],
  host: { '[attr.lang]': 'i18n.localeTag()' },
  styles: [`
    :host { min-inline-size: 0; max-inline-size: 100%; }
    button, select { min-block-size: 2.75rem; max-inline-size: 100%; }
    .actor-ref { overflow-wrap: anywhere; }
  `],
  template: `
    <button class="coglatas-button coglatas-button--quiet" type="button" [attr.aria-expanded]="open()" [attr.aria-label]="copy.history + ' · ' + title()"
      (click)="toggle()">{{ copy.history }}</button>
    @if (open()) {
      <div>
        <label>{{ copy.category }}
          <select [value]="category()" (change)="filter($event)">
            <option value="">{{ copy.all }}</option>
            <option value="provenance">{{ copy.provenance }}</option>
            <option value="draft">{{ copy.draft }}</option>
            <option value="draft-lifecycle">{{ copy.draftLifecycle }}</option>
            <option value="publication">{{ copy.publication }}</option>
          </select>
        </label>
        @if (loading()) { <p role="status">{{ copy.loading }}</p> }
        @if (failed()) {
          <p role="alert">{{ copy.failed }}</p>
          <button type="button" (click)="retry()">{{ copy.retry }}</button>
        }
        @if (page(); as history) {
          <ul>
            @for (entry of history.items; track entry.id) {
              <li>
                <time [attr.datetime]="entry.recordedAtUtc">{{ i18n.formatDateTime(entry.recordedAtUtc, dateOptions) }}</time>
                · {{ copy.kinds[entry.kind] }}
                @if (entry.draftRevision; as revision) { <span> · {{ copy.revision(revision) }}</span> }
                @if (entry.actorRef; as actor) { <span class="actor-ref"> · {{ copy.actor(actor) }}</span> }
                @if (entry.publicationId; as id) {
                  @if (canReadArchivedResults()) {
                    <button type="button" [attr.aria-expanded]="resultsVersion() === id"
                      (click)="toggleResults(id)">{{ copy.historicalResults }}</button>
                    @if (resultsVersion() === id) {
                      @if (resultsLoading()) { <p role="status">{{ copy.loading }}</p> }
                      @if (resultsFailed()) { <p role="alert">{{ copy.resultsUnavailable }}</p> }
                      @if (archivedResults(); as summary) {
                        <p role="status">{{ copy.responseTotal(formatResponses(summary.responses)) }}</p>
                        <ul>
                          @for (question of summary.questions; track question.fieldKey) {
                            <li><app-aq-question-summary-card [question]="question" /></li>
                          }
                        </ul>
                      }
                    }
                  }
                  <button type="button" [attr.aria-expanded]="selection() === id"
                    (click)="selectPublication(id)">{{ copy.questions }}</button>
                  @if (selection() === id) {
                    @if (publicationLoading()) { <p role="status">{{ copy.loading }}</p> }
                    @if (publicationFailed()) { <p role="alert">{{ copy.publicationFailed }}</p> }
                    @if (publication(); as version) {
                      <p>{{ copy.version(version.versionNo) }}</p>
                      @if (publishedInstructions(version.contentLocalization); as instructions) {
                        <app-aq-description [source]="instructions.text" [attr.lang]="instructions.language" />
                      }
                      <ul>
                        @for (field of version.fields; track field.fieldKey) {
                          <li>{{ questionLabel(field, version.contentLocalization) }}</li>
                        }
                      </ul>
                    }
                  }
                }
              </li>
            } @empty { <li>{{ copy.empty }}</li> }
          </ul>
          @if (cursor()) { <button type="button" (click)="cursor.set(null)">{{ copy.first }}</button> }
          @if (history.nextCursor; as next) { <button type="button" (click)="cursor.set(next)">{{ copy.next }}</button> }
        }
      </div>
    }
  `,
})
export class AqFormHistory {
  readonly formId = input.required<string>();
  readonly title = input.required<string>();
  readonly canReadArchivedResults = input(false);
  protected readonly i18n = inject(I18nService);
  protected get copy() { return historyCopy[this.i18n.locale()]; }
  protected publishedInstructions(content?: WorkspaceSurveyLocalizedContent) {
    return publishedSurveyInstructions(content, this.i18n.locale());
  }
  protected questionLabel(field: SurveyField, content?: WorkspaceSurveyLocalizedContent): string {
    return localizedSurveyLabel(field.label, field.constraints?.labelTranslations, this.i18n.locale(), content?.defaultLanguage);
  }
  protected readonly dateOptions = { dateStyle: 'medium', timeStyle: 'short' } as const;
  protected readonly open = linkedSignal({ source: this.formId, computation: (): boolean => false });
  protected readonly loading = signal(false);
  protected readonly failed = signal(false);
  protected readonly page = signal<Page<HistoryEntry> | null>(null);
  protected readonly cursor = linkedSignal({ source: this.formId, computation: (): string | null => null });
  protected readonly category = signal('');
  protected readonly selection = signal<string | null>(null);
  protected readonly publication = signal<Publication | null>(null);
  protected readonly publicationLoading = signal(false);
  protected readonly publicationFailed = signal(false);
  protected readonly resultsVersion = signal<string | null>(null);
  protected readonly archivedResults = signal<ArchivedResults | null>(null);
  protected readonly resultsLoading = signal(false);
  protected readonly resultsFailed = signal(false);
  private readonly api = inject(AqApi);
  private readonly refreshVersion = signal(0);

  constructor() {
    effect(onCleanup => {
      const id = this.formId();
      const open = this.open();
      const category = this.category();
      const cursor = this.cursor();
      this.refreshVersion();
      this.page.set(null);
      this.selection.set(null);
      this.resultsVersion.set(null);
      this.failed.set(false);
      this.loading.set(open);
      if (!open) return;

      const subscription = this.api.read<Page<HistoryEntry>>('forms/' + aqSegment(id) + '/history', {
        ...(category ? { category } : {}),
        ...(cursor ? { cursor } : {}),
      }).subscribe({
        next: page => { this.page.set(page); this.loading.set(false); },
        error: () => { this.failed.set(true); this.loading.set(false); },
      });
      onCleanup(() => subscription.unsubscribe());
    });

    effect(onCleanup => {
      const id = this.formId();
      const publicationId = this.selection();
      this.publication.set(null);
      this.publicationFailed.set(false);
      this.publicationLoading.set(!!publicationId);
      if (!publicationId) return;

      const subscription = this.api.read<Publication>('forms/' + aqSegment(id) + '/history/publications/' + aqSegment(publicationId))
        .subscribe({
          next: publication => { this.publication.set(publication); this.publicationLoading.set(false); },
          error: error => {
            this.publicationLoading.set(false);
            const { httpStatus } = normalizeApiError(error);
            if (httpStatus === 401 || httpStatus === 403 || httpStatus === 404) {
              this.page.set(null);
              this.selection.set(null);
              this.failed.set(true);
            } else {
              this.publicationFailed.set(true);
            }
          },
        });
      onCleanup(() => subscription.unsubscribe());
    });

    effect(onCleanup => {
      const id = this.formId();
      const versionId = this.open() && this.canReadArchivedResults() ? this.resultsVersion() : null;
      this.archivedResults.set(null);
      this.resultsFailed.set(false);
      this.resultsLoading.set(!!versionId);
      if (!versionId) return;

      const subscription = this.api.read<ArchivedResults>('forms/' + aqSegment(id) + '/workspace-publication/summary', {
        versionId, archivedHistory: 'true',
      }).subscribe({
        next: results => { this.archivedResults.set(results); this.resultsLoading.set(false); },
        error: () => { this.resultsFailed.set(true); this.resultsLoading.set(false); },
      });
      onCleanup(() => subscription.unsubscribe());
    });
  }

  protected toggleResults(id: string): void {
    this.resultsVersion.update(current => current === id ? null : id);
  }

  protected formatResponses(count: number): string {
    return new Intl.NumberFormat(this.i18n.localeTag()).format(count);
  }

  protected toggle(): void {
    this.cursor.set(null);
    this.open.update(value => !value);
  }

  protected filter(event: Event): void {
    this.cursor.set(null);
    this.category.set((event.target as HTMLSelectElement).value);
  }

  protected selectPublication(id: string): void {
    this.selection.update(current => current === id ? null : id);
  }

  protected retry(): void {
    this.refreshVersion.update(value => value + 1);
  }
}
