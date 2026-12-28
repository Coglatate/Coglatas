import { Component, DestroyRef, computed, effect, inject, input, signal, untracked } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { normalizeApiError } from '../../core/api/api-error.adapter';
import { AuthSessionFacade } from '../../core/auth/auth-session.facade';
import { I18nService } from '../../core/i18n/i18n.service';
import { RealtimeFacade } from '../../core/realtime/realtime.facade';
import { AqApi, aqSegment } from './aq-api';
import { AqEventTemplatePicker, type AqEventTemplateChoice } from './aq-event-template-picker';

type Scope = 'workspace' | 'tenant';
type Mode = 'inherit' | 'disabled' | 'default' | 'required';
type TemplateDetails = {
  templateId: string | null;
  templateVersionId: string | null;
  templateTitle: string | null;
  templateVersionTitle: string | null;
  templateVersionNumber: number | null;
  available: boolean;
};

interface Settings extends TemplateDetails {
  mode: Mode;
  revision: number;
  effective: TemplateDetails & { mode: Exclude<Mode, 'inherit'>; scope: Scope | null };
}

const workspaceModes: readonly Mode[] = ['inherit', 'disabled', 'default', 'required'];
const tenantModes: readonly Mode[] = ['disabled', 'default', 'required'];
const workspaceLibraries = ['workspace', 'tenant'] as const;
const tenantLibraries = ['tenant'] as const;

const copy = {
  en: {
    heading: 'Default survey template', effective: 'Effective setting', configured: 'Configured version',
    source: { workspace: 'Workspace policy', tenant: 'Tenant policy' },
    modes: { inherit: 'Inherit', disabled: 'Disabled', default: 'Default', required: 'Required' },
    mode: 'Application mode', version: 'Version', save: 'Save default template', change: 'Change template version',
    locked: 'The tenant requires a template. This workspace inherits that requirement.',
    inaccessible: 'You no longer have access to manage this default template.',
    unavailable: 'The configured template version is unavailable. Select a published version or change the mode.',
    effectiveUnavailable: 'The effective template version is unavailable. Authors cannot use this policy until it is corrected.',
    loading: 'Loading default template settings…', retry: 'Reload settings',
    saved: 'Default template settings saved.', saveFailed: 'Could not save default template settings.',
    pinUnavailable: 'This published template version can no longer be used. Select another version.',
    loadFailed: 'Could not load default template settings.',
    conflict: 'The setting changed. Reload it before making another change.',
  },
  ja: {
    heading: '既定のアンケートテンプレート', effective: '適用中の設定', configured: '設定済みの公開版',
    source: { workspace: 'ワークスペースの設定', tenant: 'テナントの設定' },
    modes: { inherit: '継承', disabled: '無効', default: '既定', required: '必須' },
    mode: '適用モード', version: '版', save: '既定のテンプレートを保存', change: 'テンプレートの公開版を変更',
    locked: 'テナントがテンプレートの使用を必須にしているため、このワークスペースにも適用されます。',
    inaccessible: '既定のテンプレートを管理する権限がありません。',
    unavailable: '設定済みのテンプレートの版を利用できません。公開版を選ぶか、適用モードを変更してください。',
    effectiveUnavailable: '適用中のテンプレートの版を利用できません。設定を変更するまでアンケートを作成できません。',
    loading: '既定のテンプレート設定を読み込み中…', retry: '設定を再読み込み',
    saved: '既定のテンプレート設定を保存しました。', saveFailed: '既定のテンプレート設定を保存できませんでした。',
    pinUnavailable: 'このテンプレートの公開版は利用できません。別の版を選択してください。',
    loadFailed: '既定のテンプレート設定を読み込めませんでした。',
    conflict: '設定が変更されています。再読み込みしてから変更してください。',
  },
} as const;

@Component({
  selector: 'app-aq-default-template-settings',
  imports: [AqEventTemplatePicker],
  styleUrl: './aq-default-template-settings.css',
  template: `
    @if (accessGranted()) {
    <section class="default-settings" aria-labelledby="survey-template-default-heading">
      @let text = labels();
      <h2 id="survey-template-default-heading">{{ text.heading }}</h2>
      @if (loading()) { <p role="status">{{ text.loading }}</p> }
      @if (notice(); as message) {
        <p [attr.role]="message === 'saved' ? 'status' : 'alert'">{{ text[message] }}</p>
        @if (message === 'loadFailed' || message === 'conflict' || message === 'saveFailed') {
          <button type="button" class="coglatas-button coglatas-button--secondary" (click)="load()">{{ text.retry }}</button>
        }
      }
      @if (displayedSettings(); as current) {
        <dl class="policy-summary">
          <div>
            <dt>{{ text.effective }}</dt>
            <dd>
              {{ text.modes[current.effective.mode] }}
              @if (current.effective.scope; as scope) { · {{ text.source[scope] }} }
              @if (current.effective.templateTitle; as title) { · {{ title }} }
              @if (current.effective.templateVersionNumber !== null) {
                · {{ text.version }} {{ current.effective.templateVersionNumber }}
              }
              @if (current.effective.templateVersionTitle && current.effective.templateVersionTitle !== current.effective.templateTitle) {
                · {{ current.effective.templateVersionTitle }}
              }
            </dd>
          </div>
          @if (current.templateId) {
            <div>
              <dt>{{ text.configured }}</dt>
              <dd>
                {{ current.templateTitle }}
                @if (current.templateVersionNumber !== null) { · {{ text.version }} {{ current.templateVersionNumber }} }
                @if (current.templateVersionTitle && current.templateVersionTitle !== current.templateTitle) {
                  · {{ current.templateVersionTitle }}
                }
              </dd>
            </div>
          }
        </dl>
        @if (isOverridden()) { <p>{{ text.locked }}</p> }
        @if (!current.effective.available && current.effective.mode !== 'disabled') {
          <p role="alert">{{ text.effectiveUnavailable }}</p>
        }
        @if (!current.available && current.templateId) { <p role="alert">{{ text.unavailable }}</p> }
        <form (submit)="save($event)" [attr.aria-busy]="saving()">
          <label>
            {{ text.mode }}
            <select #modeControl [disabled]="isOverridden() || saving() || needsReload()"
                    (change)="chooseMode(modeControl.value)">
              @for (option of modes(); track option) {
                <option [value]="option" [selected]="mode() === option">{{ text.modes[option] }}</option>
              }
            </select>
          </label>
          @if (needsPin() && !isOverridden()) {
            @if (showPicker()) {
              <app-aq-event-template-picker [workspaceId]="workspaceId()" [libraries]="libraries()"
                                            [disabled]="saving() || needsReload()" (selection)="selectPin($event)" />
            } @else {
              <button type="button" class="coglatas-button coglatas-button--secondary"
                      [disabled]="saving() || needsReload()" (click)="replacePin.set(true)">{{ text.change }}</button>
            }
          }
          @if (!isOverridden()) {
            <button type="submit" class="coglatas-button coglatas-button--primary" [disabled]="!canSave()">
              {{ text.save }}
            </button>
          }
        </form>
      }
    </section>
    }
  `,
})
export class AqDefaultTemplateSettings {
  readonly workspaceId = input.required<string>();
  readonly scope = input.required<Scope>();
  readonly accessGranted = input(true);

  private readonly api = inject(AqApi);
  private readonly auth = inject(AuthSessionFacade);
  private readonly realtime = inject(RealtimeFacade);
  private readonly i18n = inject(I18nService);
  private readonly destroy = inject(DestroyRef);
  private readonly identity = computed(() => {
    const tenant = this.auth.currentTenant();
    const actorId = this.auth.currentUser()?.userId;
    const scope = this.scope();
    if (!actorId || !tenant?.isAvailable || tenant.isPlatformScope || !this.workspaceId()) return null;
    const id = scope === 'tenant' ? tenant.tenantId : this.workspaceId();
    return {
      path: 'forms/survey-template-defaults/' + scope + '/' + aqSegment(id),
      actorId, revision: this.realtime.authorizationRevision(),
    };
  });
  private readonly settings = signal<{ identity: NonNullable<ReturnType<typeof this.identity>>; data: Settings } | null>(null);
  private readonly chosen = signal<AqEventTemplateChoice | null>(null);
  protected readonly replacePin = signal(false);
  protected readonly mode = signal<Mode>('disabled');
  protected readonly loading = signal(false);
  protected readonly saving = signal(false);
  protected readonly needsReload = signal(false);
  protected readonly notice = signal<'saved' | 'saveFailed' | 'loadFailed' | 'inaccessible' | 'pinUnavailable' | 'conflict' | null>(null);
  protected readonly labels = computed(() => copy[this.i18n.locale()]);
  protected readonly modes = computed(() => this.scope() === 'tenant' ? tenantModes : workspaceModes);
  protected readonly libraries = computed(() => this.scope() === 'tenant' ? tenantLibraries : workspaceLibraries);
  protected readonly displayedSettings = computed(() => {
    const settings = this.settings();
    return settings?.identity === this.identity() ? settings?.data ?? null : null;
  });
  protected readonly isOverridden = computed(() => {
    const effective = this.displayedSettings()?.effective;
    return this.scope() === 'workspace' && effective?.scope === 'tenant' && effective.mode === 'required';
  });
  protected readonly needsPin = computed(() => this.mode() === 'default' || this.mode() === 'required');
  private readonly configuredPin = computed(() => {
    const current = this.displayedSettings();
    return current?.available && current.templateId && current.templateVersionId
      ? { templateId: current.templateId, templateVersionId: current.templateVersionId } : null;
  });
  protected readonly showPicker = computed(() => this.replacePin() || !this.configuredPin());
  private readonly selectedPin = computed(() => this.showPicker() ? this.chosen() : this.configuredPin());
  protected readonly canSave = computed(() => this.accessGranted() && Boolean(this.displayedSettings()) && !this.isOverridden() &&
    !this.saving() && !this.needsReload() && (!this.needsPin() || this.selectedPin() !== null));
  private generation = 0;

  constructor() {
    effect(() => {
      this.identity();
      untracked(() => this.load());
    });
  }

  protected load(): void {
    const identity = this.identity();
    const generation = ++this.generation;
    this.settings.set(null);
    this.notice.set(null);
    this.needsReload.set(false);
    this.saving.set(false);
    this.loading.set(Boolean(identity));
    if (!identity) return;
    this.api.read<Settings>(identity.path).pipe(takeUntilDestroyed(this.destroy)).subscribe({
      next: data => {
        if (generation !== this.generation || identity !== this.identity()) return;
        this.loading.set(false);
        this.apply(identity, data);
      },
      error: error => {
        if (generation !== this.generation || identity !== this.identity()) return;
        this.loading.set(false);
        this.notice.set(this.isDenied(error) ? 'inaccessible' : 'loadFailed');
      },
    });
  }

  protected chooseMode(value: string): void {
    if (this.modes().some(mode => mode === value)) this.mode.set(value as Mode);
  }

  protected selectPin(pin: AqEventTemplateChoice | null): void {
    this.chosen.set(pin);
  }

  protected save(event: Event): void {
    event.preventDefault();
    const identity = this.identity();
    const current = this.displayedSettings();
    if (!identity || !current || !this.canSave()) return;
    const selection = this.needsPin() ? this.selectedPin() : null;
    const generation = ++this.generation;
    this.saving.set(true);
    this.notice.set(null);
    this.api.command<Settings>('PUT', identity.path, {
      expectedRevision: current.revision,
      mode: this.mode(),
      templateId: selection?.templateId ?? null,
      templateVersionId: selection?.templateVersionId ?? null,
    }).pipe(takeUntilDestroyed(this.destroy)).subscribe({
      next: data => {
        if (generation !== this.generation || identity !== this.identity()) return;
        this.saving.set(false);
        this.apply(identity, data);
        this.notice.set('saved');
      },
      error: error => {
        if (generation !== this.generation || identity !== this.identity()) return;
        this.saving.set(false);
        if (this.isDenied(error)) {
          this.settings.set(null);
          this.notice.set('inaccessible');
          return;
        }
        const normalized = normalizeApiError(error);
        if (normalized.code === 'DefaultTemplateUnavailable') {
          this.chosen.set(null);
          this.replacePin.set(true);
          this.notice.set('pinUnavailable');
          return;
        }
        this.needsReload.set(true);
        this.notice.set(normalized.code === 'RowVersionConflict' || normalized.httpStatus === 409 ? 'conflict' : 'saveFailed');
      },
    });
  }

  private apply(identity: NonNullable<ReturnType<typeof this.identity>>, data: Settings): void {
    this.mode.set(data.mode);
    this.chosen.set(null);
    this.replacePin.set(false);
    this.settings.set({ identity, data });
  }

  private isDenied(error: unknown): boolean {
    const { httpStatus } = normalizeApiError(error);
    return httpStatus === 401 || httpStatus === 403 || httpStatus === 404;
  }
}
