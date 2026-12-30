import { Component, computed, effect, inject, input, signal } from '@angular/core';
import type { Subscription } from 'rxjs';
import { I18nService } from '../../core/i18n/i18n.service';
import { AqApi, aqSegment } from './aq-api';

interface SharingReceipt {
  readonly formId: string;
  readonly shareWithTeachers: boolean;
  readonly shareWithAdministrators: boolean;
  readonly revision: number;
}

const copy = {
  en: {
    heading: 'Privacy and sharing', teachers: 'Share with teachers or advisers', administrators: 'Share with administrators',
    description: 'Applies to routine access to this survey in the application, subject to existing permissions. An administrator who is also a teacher is treated as an administrator. Published response links remain accessible to their intended respondents. Infrastructure and database operators are outside this protection.',
    loading: 'Loading privacy settings…', save: 'Save privacy settings', saved: 'Privacy settings saved.',
    failed: 'Privacy settings could not be confirmed. Reload before trying again.', reload: 'Reload',
  },
  ja: {
    heading: 'プライバシーと共有', teachers: '教師・アドバイザーに共有する', administrators: '管理者に共有する',
    description: 'このアンケートへのアプリ内の通常のアクセスに適用されます。既存の閲覧権限が必要です。教師と管理者を兼ねるアカウントは管理者として扱います。公開済みの回答用リンクは引き続き対象の回答者が利用できます。インフラやデータベースの管理者への保護は対象外です。',
    loading: 'プライバシー設定を読み込み中…', save: 'プライバシー設定を保存', saved: 'プライバシー設定を保存しました。',
    failed: 'プライバシー設定を確認できませんでした。再読み込みしてから操作してください。', reload: '再読み込み',
  },
} as const;

function isReceipt(value: SharingReceipt | null | undefined, formId: string): value is SharingReceipt {
  return value?.formId === formId && typeof value.shareWithTeachers === 'boolean' &&
    typeof value.shareWithAdministrators === 'boolean' &&
    Number.isSafeInteger(value.revision) && value.revision >= 1;
}

@Component({
  selector: 'app-aq-workspace-survey-sharing-settings',
  styleUrl: './aq-page.css',
  styles: [`
    h3 { margin-block-start: 0; }
    fieldset { display: grid; gap: .75rem; min-inline-size: 0; margin: .75rem 0 0; padding: 0; border: 0; }
    label { display: flex; align-items: baseline; gap: .5rem; }
    button { justify-self: start; }
  `],
  template: `
    <section class="aq-panel" aria-labelledby="aq-workspace-sharing-heading" [attr.aria-busy]="saving()">
      <h3 id="aq-workspace-sharing-heading">{{ labels().heading }}</h3>
      @if (failed()) {
        <p role="alert">{{ labels().failed }}</p>
        <button type="button" (click)="reload()">{{ labels().reload }}</button>
      } @else if (receipt(); as current) {
        <p id="aq-workspace-sharing-description">{{ labels().description }}</p>
        <fieldset [disabled]="saving()" aria-labelledby="aq-workspace-sharing-heading"
                  aria-describedby="aq-workspace-sharing-description">
          <label>
            <input type="checkbox" [checked]="shareWithTeachers()"
              (change)="shareWithTeachers.set($any($event.target).checked); saved.set(false)" />
            {{ labels().teachers }}
          </label>
          <label>
            <input type="checkbox" [checked]="shareWithAdministrators()"
              (change)="shareWithAdministrators.set($any($event.target).checked); saved.set(false)" />
            {{ labels().administrators }}
          </label>
          <button type="button" class="coglatas-button coglatas-button--primary"
                  [disabled]="shareWithTeachers() === current.shareWithTeachers && shareWithAdministrators() === current.shareWithAdministrators"
                  (click)="save()">
            {{ labels().save }}
          </button>
        </fieldset>
        @if (saved()) { <p role="status">{{ labels().saved }}</p> }
      } @else {
        <p role="status">{{ labels().loading }}</p>
      }
    </section>
  `,
})
export class AqWorkspaceSurveySharingSettings {
  readonly formId = input.required<string>();
  readonly authorityScope = input.required<unknown>();
  private readonly api = inject(AqApi);
  private readonly i18n = inject(I18nService);
  protected readonly labels = computed(() => copy[this.i18n.locale()]);
  private readonly confirmed = signal<{ authority: unknown; value: SharingReceipt } | null>(null);
  protected readonly receipt = computed(() => {
    const current = this.confirmed();
    return current && current.authority === this.authorityScope() && current.value.formId === this.formId()
      ? current.value : null;
  });
  protected readonly shareWithTeachers = signal(false);
  protected readonly shareWithAdministrators = signal(false);
  protected readonly failed = signal(false);
  protected readonly saving = signal(false);
  protected readonly saved = signal(false);
  private readonly reloadRevision = signal(0);
  private write?: Subscription;
  private generation = 0;

  constructor() {
    effect(onCleanup => {
      const id = this.formId();
      const authority = this.authorityScope();
      this.reloadRevision();
      const generation = ++this.generation;
      this.confirmed.set(null);
      this.shareWithTeachers.set(false);
      this.shareWithAdministrators.set(false);
      this.failed.set(false);
      this.saved.set(false);
      this.saving.set(false);
      if (!authority) return;
      const read = this.api.read<SharingReceipt>(this.path(id)).subscribe({
        next: value => {
          if (generation !== this.generation || this.formId() !== id || this.authorityScope() !== authority) return;
          if (!isReceipt(value, id)) { this.failed.set(true); return; }
          this.confirmed.set({ authority, value });
          this.shareWithTeachers.set(value.shareWithTeachers);
          this.shareWithAdministrators.set(value.shareWithAdministrators);
        },
        error: () => {
          if (generation === this.generation && this.formId() === id && this.authorityScope() === authority)
            this.failed.set(true);
        },
      });
      onCleanup(() => {
        ++this.generation;
        read.unsubscribe();
        this.write?.unsubscribe();
        this.write = undefined;
      });
    });
  }

  protected reload(): void {
    this.reloadRevision.update(value => value + 1);
  }

  protected save(): void {
    const current = this.receipt();
    const id = this.formId();
    const authority = this.authorityScope();
    const teachers = this.shareWithTeachers();
    const administrators = this.shareWithAdministrators();
    if (!authority || !isReceipt(current, id) || this.saving() || this.failed() ||
        (current.shareWithTeachers === teachers && current.shareWithAdministrators === administrators)) return;
    const generation = this.generation;
    const isCurrent = () => generation === this.generation && this.formId() === id && this.authorityScope() === authority;
    this.saved.set(false);
    this.saving.set(true);
    this.write = this.api.command<SharingReceipt>('PUT', this.path(id),
      { shareWithTeachers: teachers, shareWithAdministrators: administrators, expectedRevision: current.revision }).subscribe({
      next: value => {
        if (!isCurrent()) return;
        this.saving.set(false);
        if (!isReceipt(value, id) || value.shareWithTeachers !== teachers ||
            value.shareWithAdministrators !== administrators || value.revision !== current.revision + 1) {
          this.confirmed.set(null);
          this.failed.set(true);
          return;
        }
        this.confirmed.set({ authority, value });
        this.saved.set(true);
      },
      error: () => {
        if (!isCurrent()) return;
        this.saving.set(false);
        this.confirmed.set(null);
        this.failed.set(true);
      },
    });
  }

  private path(id: string): string { return 'forms/' + aqSegment(id) + '/workspace-sharing'; }
}
