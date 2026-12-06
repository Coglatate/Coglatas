import { Component, DestroyRef, inject, input, signal } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { map, switchMap, type Observable } from 'rxjs';
import { I18nService } from '../../core/i18n/i18n.service';
import { AqApi, aqSegment } from './aq-api';
import { aqThemeFonts, aqThemeRadii, aqThemeSpacing, AqSurveyThemeStyle, type AqSurveyTheme } from './aq-survey-theme';

const settings = ['background', 'text', 'actionBackground', 'actionText', 'mode', 'font', 'radius', 'spacing'] as const;
type Setting = typeof settings[number];
type Overrides = Partial<Record<Setting, string>>;

interface EventAppearance {
  revision: number;
  overrides: Overrides;
}

interface InheritedAppearance {
  targetVersionNo: number;
  eventAppearanceRevision: number;
  tokens: AqSurveyTheme & { mode: string };
  sources: Record<Setting, 'event' | 'default'>;
  contrastIssues: string[];
}

const options: Partial<Record<Setting, string[]>> = {
  mode: ['light', 'dark'], font: Object.keys(aqThemeFonts), radius: Object.keys(aqThemeRadii), spacing: Object.keys(aqThemeSpacing),
};

const copy = {
  en: {
    title: 'Inherited theme', description: 'Event settings for this preview. Saving them does not change published surveys.',
    load: 'Load Event theme', save: 'Save Event theme', reload: 'Reload Event theme', loading: 'Loading Event theme.',
    error: 'Could not verify or save the current Event theme. Reload and check your access.',
    invalid: 'Enter a color as #RRGGBB, or leave it blank to inherit.',
    event: 'Event', default: 'Default', inherit: 'Inherit', sample: 'Submit',
    contrast: 'This combination has insufficient text contrast.',
    fields: ['Background', 'Text', 'Button background', 'Button text', 'Mode', 'Font', 'Corner radius', 'Spacing'],
  },
  ja: {
    title: '継承されるテーマ', description: 'このプレビューのイベント設定です。保存しても公開中のアンケートは変わりません。',
    load: 'イベントテーマを読み込む', save: 'イベントテーマを保存', reload: 'イベントテーマを再読み込み', loading: 'イベントテーマを読み込んでいます。',
    error: 'イベントテーマを確認または保存できません。再読み込みして権限を確認してください。',
    invalid: '色は #RRGGBB の形式で入力してください。空欄にすると継承します。',
    event: 'イベント', default: '標準', inherit: '継承する', sample: '送信',
    contrast: 'この組み合わせでは、文字のコントラストが不足しています。',
    fields: ['背景', '文字', 'ボタンの背景', 'ボタンの文字', '表示モード', 'フォント', '角の丸み', '余白'],
  },
} as const;

@Component({
  selector: 'app-aq-event-appearance',
  imports: [AqSurveyThemeStyle],
  styles: [`
    .appearance-sample { padding: .75rem; }
    .appearance-sample button {
      background: var(--coglatas-color-action-primary-fill);
      border-radius: var(--aq-theme-radius);
      color: var(--coglatas-color-action-primary-text);
      font: inherit;
      padding: var(--aq-theme-spacing);
    }
  `],
  template: `
    <details>
      <summary>{{ labels.title }}</summary>
      <p>{{ labels.description }}</p>
      <button type="button" [disabled]="busy()" (click)="load()">{{ appearance() ? labels.reload : labels.load }}</button>
      @if (busy()) { <p role="status">{{ labels.loading }}</p> }
      @if (failed()) { <p role="alert">{{ labels.error }}</p> }
      @if (appearance(); as current) {
        <div class="appearance-sample" [aqSurveyTheme]="current.tokens">
          <button type="button" disabled>{{ labels.sample }}</button>
        </div>
        @if (current.contrastIssues.length) { <p role="status">{{ labels.contrast }}</p> }
        <dl>
          @for (setting of settings; track setting; let index = $index) {
            <dt>{{ labels.fields[index] }}</dt>
            <dd>{{ current.tokens[setting] }} · {{ labels[current.sources[setting]] }}</dd>
          }
        </dl>
        @for (setting of settings; track setting; let index = $index) {
          <label>{{ labels.fields[index] }}
            @if (options[setting]; as values) {
              <select [disabled]="busy() || failed()" [value]="draft()[setting] ?? ''"
                #selection (change)="edit(setting, selection.value)">
                <option value="">{{ labels.inherit }}</option>
                @for (value of values; track value) { <option [value]="value">{{ value }}</option> }
              </select>
            } @else {
              <input [disabled]="busy() || failed()" [value]="draft()[setting] ?? ''"
                [placeholder]="labels.inherit" maxlength="7" #color
                (input)="edit(setting, color.value)">
            }
          </label>
        }
        @if (!valid()) { <p role="status">{{ labels.invalid }}</p> }
        <button type="button" [disabled]="busy() || failed() || !valid()" (click)="save()">{{ labels.save }}</button>
      }
    </details>
  `,
})
export class AqEventAppearancePanel {
  readonly eventId = input.required<string>();
  readonly targetId = input.required<string>();
  readonly targetVersionNo = input.required<number>();
  protected readonly settings = settings;
  protected readonly options = options;
  protected readonly busy = signal(false);
  protected readonly failed = signal(false);
  protected readonly appearance = signal<InheritedAppearance | null>(null);
  protected readonly draft = signal<Overrides>({});
  private readonly api = inject(AqApi);
  private readonly destroy = inject(DestroyRef);
  private readonly i18n = inject(I18nService);
  private revision = 0;
  protected get labels() { return copy[this.i18n.locale()]; }

  protected edit(setting: Setting, value: string): void {
    const next = { ...this.draft() };
    if (value) next[setting] = value;
    else delete next[setting];
    this.draft.set(next);
  }

  protected valid(): boolean {
    return Object.entries(this.draft()).every(([key, value]) =>
      options[key as Setting]?.includes(value) ?? /^#[\da-f]{6}$/i.test(value));
  }

  protected load(): void {
    if (this.busy()) return;
    this.readTogether(this.api.read<EventAppearance>(this.eventPath()));
  }

  protected save(): void {
    if (this.busy() || this.failed() || !this.valid() || !this.appearance()) return;
    this.readTogether(this.api.command<EventAppearance>('PUT', this.eventPath(), {
      expectedRevision: this.revision, overrides: this.draft(),
    }));
  }

  private eventPath(): string {
    return 'events/' + aqSegment(this.eventId()) + '/survey-appearance';
  }

  private readTogether(eventSource: Observable<EventAppearance>): void {
    this.busy.set(true);
    this.failed.set(false);
    eventSource.pipe(
      switchMap(event => this.api.read<InheritedAppearance>(
        'survey-targets/' + aqSegment(this.targetId()) + '/inherited-appearance',
        { expectedVersionNo: String(this.targetVersionNo()) },
      ).pipe(map(appearance => {
        if (event.revision !== appearance.eventAppearanceRevision || appearance.targetVersionNo !== this.targetVersionNo())
          throw new Error('Stale Event appearance');
        this.revision = event.revision;
        this.draft.set(event.overrides);
        this.appearance.set(appearance);
      }))),
      takeUntilDestroyed(this.destroy),
    ).subscribe({
      complete: () => this.busy.set(false),
      error: () => {
        this.appearance.set(null);
        this.failed.set(true);
        this.busy.set(false);
      },
    });
  }
}
