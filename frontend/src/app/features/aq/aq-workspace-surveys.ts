import { DOCUMENT, NgTemplateOutlet } from '@angular/common';
import { afterNextRender, Component, DestroyRef, ElementRef, Injector, computed, effect, inject, signal, untracked, viewChild } from '@angular/core';
import { takeUntilDestroyed, toSignal } from '@angular/core/rxjs-interop';
import { ActivatedRoute, Router, RouterLink } from '@angular/router';
import type { Observable } from 'rxjs';
import { normalizeApiError } from '../../core/api/api-error.adapter';
import { AuthSessionFacade } from '../../core/auth/auth-session.facade';
import { I18nService, type AppLocale } from '../../core/i18n/i18n.service';
import { RealtimeFacade } from '../../core/realtime/realtime.facade';
import { createCryptographicUuid } from '../../core/security/client-id';
import { WorkspaceSelectionFacade } from '../../core/workspace/workspace-selection.facade';
import { AQ_PRESENTATION_FEEDBACK_TEMPLATE, AqApi, Page, SurveyField, type WorkspaceSurveyContentSettings, aqSegment, surveyFormCreateBody } from './aq-api';
import { AqAppearanceSettings } from './aq-appearance-settings';
import { AqDesignPreview } from './aq-design-preview';
import { maximumAqDescriptionLength } from './aq-description';
import { confirmAqDraftDiscard } from './aq-draft-exit.guard';
import { AqFormHistory } from './aq-form-history';
import { AqWorkspaceDraftEditor, type AqDraftRecovery } from './aq-workspace-draft-editor';
import { AqWorkspaceResults } from './aq-workspace-results';
import { AqWorkspaceSurveySharingSettings } from './aq-workspace-survey-sharing-settings';
import { AqPublicationReviewRecovery, AqWorkspacePublication } from './aq-workspace-publication';

interface CatalogueScope {
  readonly workspaceId: string;
  readonly tenantId: string;
  readonly actorId: string;
  readonly authorizationRevision: number;
}

interface CatalogueCreationAccess {
  canOpenCatalogue: boolean;
  onlyOwnAuthoring?: boolean;
  defaultTemplateMode?: 'disabled' | 'default' | 'required';
}

interface SurveySummary {
  id: string;
  title: string;
  versionNo?: number;
  description?: string | null;
  confirmationMessage?: string | null;
  contentSettings?: WorkspaceSurveyContentSettings | null;
  canPublishFirstVersion?: boolean;
  canReadHistory?: boolean;
  canManageOwnPublication?: boolean;
  canChangeWorkspaceSharing?: boolean;
  canEditPublishedMetadata?: boolean;
}
type SurveyStateFilter = '' | 'draft' | 'published';
type TemplateScope = 'personal' | 'workspace' | 'tenant';
interface TemplateSummary {
  id: string;
  title: string;
  versionId: string;
  versionNo?: number;
  scope?: TemplateScope;
  revision?: number;
}
type PersonalTemplate = TemplateSummary & { scope: 'personal'; revision: number };
interface TemplateVersionSummary { id: string; title: string; versionNo: number }
interface TemplateVersionPreview extends TemplateVersionSummary { fields: SurveyField[] }
interface TemplatePreviewState { template: TemplateSummary; versionId: string; preview?: TemplateVersionPreview; failed?: boolean }
interface TemplateHistory { template: TemplateSummary; page: Page<TemplateVersionSummary> | null }
interface TemplateSelection { templateId: string; templateVersionId: string; intentId: string }

function isTemplateAccessLost(error: unknown): boolean {
  const { httpStatus } = normalizeApiError(error);
  return httpStatus === 401 || httpStatus === 403 || httpStatus === 404;
}

const copy = {
  en: { back: 'Forms home', heading: 'Workspace survey forms', title: 'Survey title', description: 'Description (optional)',
    newHeading: 'New survey', editorHeading: 'Survey editor', catalogue: 'Workspace surveys', unavailable: 'This survey workspace or draft is unavailable.',
    uncertain: 'Creation could not be confirmed. Check Workspace surveys before starting another draft.',
    create: 'Create survey draft', template: 'Form template', blank: 'Blank form',
    standard: 'Standard templates', presentationFeedback: 'Presentation feedback', loading: 'Loading…', error: 'The survey drafts could not be loaded or changed.',
    browseTemplates: 'Browse template library', selectTemplate: 'Select template', templateEmpty: 'No templates in this scope.',
    templateError: 'Templates could not be loaded.',
    previewTemplate: 'Preview template', closePreview: 'Close preview', usePreview: 'Use this version',
    templateVersions: 'Versions', templateHistory: (title: string) => `Versions of ${title}`,
    templateVersion: (title: string, version: number) => `${title} (version ${version})`,
    templateVersionsEmpty: 'No template versions are available.',
    retire: 'Retire', retireTitle: (title: string) => `Retire ${title}`,
    retireRevision: (revision: number) => `Reviewed revision ${revision}`,
    retireHint: 'Retiring removes this template from the library. Existing survey drafts keep their questions.',
    confirmRetire: 'Confirm retirement', cancelRetire: 'Cancel retirement', retired: 'Template retired.',
    retireFailed: 'Could not confirm retirement. Check the current template list before trying again.',
    retireConflict: 'The template changed. Review the current revision before retiring it.',
    scopes: { personal: 'Personal', workspace: 'Workspace', tenant: 'Tenant' },
    search: 'Search surveys', state: 'Publication status', allStates: 'All statuses', draft: 'Draft', publishedState: 'Published',
    apply: 'Apply filters', clear: 'Clear filters', noMatches: 'No survey forms match the filters.',
    editDetails: 'Edit draft details', saveDetails: 'Save draft details', savePublishedDetails: 'Save published details', editPublishedDetails: 'Edit published details', cancelDetails: 'Cancel',
    generalSettings: 'General', respondentContent: 'Respondent content', historySettings: 'Version history', formRevision: 'Form revision',
    respondentInstructionsHelp: 'Used on response pages that show live instructions. Published versions with a content language use their saved copy.',
    defaultContentLanguage: 'Default content language', noDefaultContentLanguage: 'Use live instructions',
    contentLanguages: { ja: 'Japanese', en: 'English' },
    instructionsJa: 'Japanese instructions (optional)', instructionsEn: 'English instructions (optional)',
    publishedInstructionsHelp: 'New versions pin these translations and a copy of the base instructions. Older versions keep their existing instructions behavior.',
    confirmationMessage: 'Confirmation message (optional)',
    confirmationHelp: 'Shown after a successful submission. Publish a new question version and update the public survey to apply changes.',
    metadataSaved: 'Form details saved.', metadataUnsaved: 'Form details have unsaved changes.',
    detailsConflict: 'The survey changed. Reload the catalogue to review its current details.',
    edit: 'Edit draft', empty: 'No survey forms in this workspace.', more: 'Load more', retry: 'Reload', created: 'Survey draft created.', published: 'Survey version published.' },
  ja: { back: 'フォームのホーム', heading: 'ワークスペースのアンケート', title: 'アンケート名', description: '説明（任意）',
    newHeading: '新しいアンケート', editorHeading: 'アンケート編集', catalogue: 'ワークスペースのアンケート', unavailable: 'このワークスペースまたは下書きは利用できません。',
    uncertain: '作成を確認できませんでした。新しく作成する前にワークスペースのアンケートを確認してください。',
    create: '下書きを作成', template: 'フォームのテンプレート', blank: '空のフォーム',
    standard: '標準テンプレート', presentationFeedback: '発表へのフィードバック', loading: '読み込み中…', error: 'アンケートを読み込めないか、変更できませんでした。',
    browseTemplates: 'テンプレートライブラリを開く', selectTemplate: 'テンプレートを選択', templateEmpty: 'この範囲にはテンプレートがありません。',
    templateError: 'テンプレートを読み込めませんでした。',
    previewTemplate: 'テンプレートをプレビュー', closePreview: 'プレビューを閉じる', usePreview: 'この版を使用',
    templateVersions: '公開版', templateHistory: (title: string) => `${title}の公開版`,
    templateVersion: (title: string, version: number) => `${title}（第${version}版）`,
    templateVersionsEmpty: '利用できるテンプレートの公開版がありません。',
    retire: '利用を終了', retireTitle: (title: string) => `${title}の利用を終了`,
    retireRevision: (revision: number) => `確認したリビジョン ${revision}`,
    retireHint: 'テンプレートをライブラリから除外します。作成済みの下書きの設問は保持されます。',
    confirmRetire: '利用終了を確認', cancelRetire: 'キャンセル', retired: 'テンプレートの利用を終了しました。',
    retireFailed: '利用終了を確認できませんでした。最新の一覧を確認してから操作してください。',
    retireConflict: 'テンプレートが更新されました。現在のリビジョンを確認してください。',
    scopes: { personal: '個人', workspace: 'ワークスペース', tenant: 'テナント' },
    search: 'アンケートを検索', state: '公開状態', allStates: 'すべての状態', draft: '下書き', publishedState: '公開済み',
    apply: '絞り込む', clear: '絞り込みを解除', noMatches: '条件に一致するアンケートがありません。',
    editDetails: '下書きの詳細を編集', saveDetails: '下書きの詳細を保存', savePublishedDetails: '公開済みアンケートの詳細を保存', editPublishedDetails: '公開済みアンケートの詳細を編集', cancelDetails: 'キャンセル',
    generalSettings: '全般', respondentContent: '回答者向けの内容', historySettings: '版の履歴', formRevision: 'フォームのリビジョン',
    respondentInstructionsHelp: '最新の説明を使用する回答ページに表示されます。コンテンツの言語を設定して公開した版では、公開時の説明が表示されます。',
    defaultContentLanguage: 'コンテンツの既定言語', noDefaultContentLanguage: '最新の説明を使用',
    contentLanguages: { ja: '日本語', en: '英語' },
    instructionsJa: '回答者向けの日本語の説明（任意）', instructionsEn: '回答者向けの英語の説明（任意）',
    publishedInstructionsHelp: '新しい公開版には翻訳と元の説明が保存されます。過去の公開版の説明の表示方法は変わりません。',
    confirmationMessage: '送信完了メッセージ（任意）',
    confirmationHelp: '回答の送信後に表示されます。変更を反映するには、新しい質問版を公開して公開中のアンケートを更新してください。',
    metadataSaved: 'フォームの詳細を保存しました。', metadataUnsaved: 'フォームの詳細に未保存の変更があります。',
    detailsConflict: 'アンケートが変更されました。カタログを再読み込みして、現在の詳細を確認してください。',
    edit: '下書きを編集', empty: 'このワークスペースにはアンケートがありません。', more: 'さらに表示', retry: '再読み込み', created: '下書きを作成しました。', published: 'アンケートの版を公開しました。' },
} as const;

@Component({
  imports: [NgTemplateOutlet, RouterLink, AqWorkspaceDraftEditor, AqWorkspacePublication, AqWorkspaceResults, AqAppearanceSettings, AqFormHistory, AqDesignPreview, AqWorkspaceSurveySharingSettings],
  styleUrl: './aq-page.css',
  styles: [`
    .aq-form-settings { display: grid; gap: var(--coglatas-space-4); max-inline-size: 52rem; }
    .aq-form-settings h3, .aq-form-settings h4 { margin-block-start: 0; }
    .aq-form-settings dt { font-weight: 650; }
    .aq-form-settings dd { margin-inline: 0; margin-block-end: .75rem; white-space: pre-wrap; overflow-wrap: anywhere; }
    .aq-metadata-form label, .aq-metadata-content { display: grid; gap: var(--coglatas-space-2); }
    .aq-metadata-content p { margin: 0; color: var(--coglatas-color-text-secondary); }
    .aq-locale-fields {
      display: grid;
      grid-template-columns: repeat(auto-fit, minmax(min(100%, 16rem), 1fr));
      gap: var(--coglatas-space-3);
    }
    .aq-metadata-actions { display: flex; flex-wrap: wrap; gap: var(--coglatas-space-2); }
    .aq-catalogue-create { max-inline-size: 52rem; }
    .aq-page .aq-catalogue-filters { display: flex; flex-wrap: wrap; align-items: end; }
    .aq-catalogue-filters label { flex: 0 1 16rem; }
    .aq-catalogue-filters {
      padding: var(--coglatas-space-3);
      border-block: 1px solid var(--coglatas-color-border-default);
      background: var(--coglatas-color-bg-surface-subtle);
      margin-block-start: var(--coglatas-space-4);
    }
    .aq-catalogue-filters :is(input, select, .coglatas-button--secondary),
    .aq-catalogue-actions .coglatas-button--secondary {
      border-color: var(--coglatas-color-text-muted);
    }
    .aq-catalogue-row {
      display: flex;
      flex-wrap: wrap;
      align-items: start;
      gap: var(--coglatas-space-3);
    }
    .aq-catalogue-details { flex: 1 1 20rem; min-inline-size: 0; }
    .aq-catalogue-details p { margin: 0; color: var(--coglatas-color-text-secondary); }
    .aq-catalogue-actions { min-inline-size: 0; }
    .aq-catalogue-actions:has(.aq-metadata-form, app-aq-form-history button[aria-expanded="true"]) {
      flex: 1 0 100%;
    }
    .aq-page .aq-metadata-actions button:not(.aq-primary) {
      border: 1px solid var(--coglatas-color-border-strong);
      background: var(--coglatas-color-bg-control);
      color: var(--coglatas-color-text-primary);
    }
    .aq-page .aq-metadata-actions button:not(.aq-primary, :disabled):hover {
      background: var(--coglatas-color-bg-hover);
    }
  `],
  host: { '(window:beforeunload)': 'warnBeforeMetadataUnload($event)' },
  template: `
    <section class="aq-page" [attr.lang]="i18n.localeTag()">
      @if (view === 'catalogue') {
        <a routerLink="/aq/forms">{{ labels().back }}</a>
      } @else {
        <a [routerLink]="catalogueLink()">{{ labels().catalogue }}</a>
      }
      <h1>{{ view === 'create' ? labels().newHeading : view === 'edit' ? labels().editorHeading : labels().heading }}</h1>
      @if (unavailable()) { <p role="alert">{{ labels().unavailable }}</p> }
      @if (uncertainCreation()) { <p role="alert">{{ labels().uncertain }}</p> }
      @if (busy() && !editorStarting()) { <p role="status">{{ labels().loading }}</p> }
      @if (failed()) {
        <p role="alert">{{ metadataConflict() ? labels().detailsConflict : labels().error }}</p>
        <button type="button" [disabled]="busy()" (click)="reload()">{{ labels().retry }}</button>
      }
      @if (view === 'edit' && metadataDirty() && !metadataSaving()) { <p role="status">{{ labels().metadataUnsaved }}</p> }
      @if (created()) { <p role="status">{{ labels().created }}</p> }
      @if (publishedVersion()) { <p role="status">{{ labels().published }}</p> }
      @for (workspace of view === 'catalogue' ? appearanceContexts() : []; track workspace.key) {
        <app-aq-appearance-settings [workspaceId]="workspace.id" />
      }
      @if (editorStarting()) {
        <p role="status">{{ labels().loading }}</p>
      } @else if (editing(); as form) {
        <ng-template #formSettings>
          <div class="aq-form-settings">
            <section class="aq-panel" aria-labelledby="aq-form-settings-general">
              <h3 id="aq-form-settings-general">{{ labels().generalSettings }}</h3>
              @if (metadataSaved()) { <p role="status">{{ labels().metadataSaved }}</p> }
              @if (editingMetadata() !== form) {
                <dl>
                  <dt>{{ labels().title }}</dt>
                  <dd>{{ form.title }}</dd>
                  @if (form.description) {
                    <dt>{{ labels().description }}</dt>
                    <dd>{{ form.description }}</dd>
                  }
                  @if (form.contentSettings; as content) {
                    <dt>{{ labels().defaultContentLanguage }}</dt>
                    <dd>{{ labels().contentLanguages[content.defaultLanguage] }}</dd>
                    @if (content.instructionsJa) { <dt>{{ labels().instructionsJa }}</dt><dd lang="ja">{{ content.instructionsJa }}</dd> }
                    @if (content.instructionsEn) { <dt>{{ labels().instructionsEn }}</dt><dd lang="en">{{ content.instructionsEn }}</dd> }
                  }
                  @if (form.confirmationMessage) {
                    <dt>{{ labels().confirmationMessage }}</dt>
                    <dd>{{ form.confirmationMessage }}</dd>
                  }
                  @if (form.versionNo; as version) {
                    <dt>{{ labels().formRevision }}</dt>
                    <dd>{{ version }}</dd>
                  }
                </dl>
              }
              <ng-container [ngTemplateOutlet]="metadataEditor" [ngTemplateOutletContext]="{ $implicit: form }" />
            </section>
            @if (form.canChangeWorkspaceSharing === true) {
              <app-aq-workspace-survey-sharing-settings [formId]="form.id" [authorityScope]="scope()" />
            }
            @if (form.canReadHistory === true) {
              <section class="aq-panel" aria-labelledby="aq-form-settings-history">
                <h3 id="aq-form-settings-history">{{ labels().historySettings }}</h3>
                <app-aq-form-history [formId]="form.id" [title]="form.title" />
              </section>
            }
          </div>
        </ng-template>
        <ng-template #formPublication>
          <app-aq-workspace-publication [formId]="form.id" [reviewRecovery]="publicationReviewRecovery()"
            [managerControls]="form.canReadHistory === true"
            (reviewRecoveryConsumed)="publicationReviewRecovery.set(undefined)" />
        </ng-template>
        <ng-template #formResponses>
          <app-aq-workspace-results [formId]="form.id" mode="responses" />
        </ng-template>
        <ng-template #formAnalytics>
          <app-aq-workspace-results [formId]="form.id" mode="analytics" />
        </ng-template>
        <app-aq-workspace-draft-editor [formId]="form.id" [title]="form.title"
          [workspaceId]="scope()?.workspaceId"
          [description]="form.description ?? null" [formVersionNo]="form.versionNo" [settings]="formSettings"
          [metadataPending]="metadataDirty() || metadataSaving()"
          [canPublishFirstVersion]="form.canPublishFirstVersion === true && !busy() && !metadataDirty() && !metadataSaving()"
          [canPublishNextVersion]="form.canManageOwnPublication === true && !busy() && !metadataDirty() && !metadataSaving()"
          [publication]="mayOpenPublication(form) ? formPublication : undefined"
          [responses]="mayOpenPublication(form) ? formResponses : undefined"
          [analytics]="mayOpenPublication(form) ? formAnalytics : undefined"
          [routeView]="editorView()" (viewChanged)="setEditorView($event)"
          [recovery]="draftRecovery()" (recoveryConsumed)="draftRecovery.set(undefined)"
          (closed)="closeEditor()" (published)="publicationCompleted($event)" />
      } @else {
        @if ((view === 'catalogue' && page()) || (createAllowed() && useDedicatedCreation())) {
          <a class="coglatas-button coglatas-button--primary" [routerLink]="[...catalogueLink(), 'new']">{{ labels().newHeading }}</a>
        }
        @if ((page() || createAllowed()) && !useDedicatedCreation()) {
        <form class="aq-catalogue-create" (submit)="create($event)">
          <fieldset class="aq-form-fields aq-grid" [disabled]="busy() || uncertainCreation()">
          <label>{{ labels().title }}
            <input type="text" required maxlength="200" [value]="title()" (input)="title.set($any($event.target).value)">
          </label>
          <label>{{ labels().description }}
            <textarea [maxLength]="descriptionLimit" [value]="description()" (input)="description.set($any($event.target).value)"></textarea>
          </label>
          <label>{{ labels().template }}
            <select #templateControl [value]="templateVersion()" [disabled]="busy()" (change)="selectStandardTemplate($any($event.target).value)">
              <option value="">{{ labels().blank }}</option>
              <optgroup [label]="labels().standard">
                <option [value]="presentationFeedbackTemplate">
                  {{ labels().presentationFeedback }}
                </option>
              </optgroup>
              @if (selectedTemplate(); as selected) {
                <option [value]="selected.versionId" selected>
                  {{ selected.versionNo ? labels().templateVersion(selected.title, selected.versionNo) : selected.title }}
                </option>
              }
            </select>
          </label>
          <button #libraryToggle type="button" [disabled]="busy()" [attr.aria-expanded]="templateLibraryOpen()"
            (click)="toggleTemplateLibrary()">{{ labels().browseTemplates }}</button>
          @if (templateRetirementMessage(); as message) {
            <p [attr.role]="message === 'retired' ? 'status' : 'alert'">{{ labels()[message] }}</p>
          }
          @if (templateLibraryOpen()) {
            <div class="aq-actions">
              @for (kind of templateScopes; track kind) {
                <button type="button" [disabled]="busy()" [attr.aria-pressed]="templateScope() === kind"
                  (click)="loadTemplates(kind)">{{ labels().scopes[kind] }}</button>
              }
            </div>
            @if (templateLoading()) { <p role="status">{{ labels().loading }}</p> }
            @if (templateFailed()) { <p role="alert">{{ labels().templateError }}</p> }
            @if (templatePage(); as templates) {
              <ul class="aq-list">
                @for (template of templates.items; track template.id) {
                  <li class="aq-actions">
                    <button type="button" [disabled]="busy()" [attr.aria-label]="labels().selectTemplate + ' · ' + template.title"
                      (click)="selectLibraryTemplate(template)">{{ template.title }}</button>
                    <button type="button" [disabled]="busy()" [attr.aria-label]="labels().templateHistory(template.title)"
                      [attr.aria-expanded]="templateHistory()?.template.id === template.id"
                      (click)="loadTemplateVersions(template)">{{ labels().templateVersions }}</button>
                    <button type="button" [disabled]="busy()" [attr.aria-label]="labels().previewTemplate + ' · ' + template.title"
                      (click)="showTemplatePreview(template, template.versionId)">{{ labels().previewTemplate }}</button>
                    @if (canRetirePersonalTemplate(template)) {
                      <button type="button" [disabled]="busy() || templateLoading()" [attr.aria-label]="labels().retireTitle(template.title)"
                        (click)="reviewTemplateRetirement(template)">{{ labels().retire }}</button>
                    }
                  </li>
                } @empty { <li>{{ labels().templateEmpty }}</li> }
              </ul>
              @if (templates.nextCursor; as cursor) {
                <button type="button" [disabled]="busy()" (click)="loadTemplates(templateScope(), cursor)">{{ labels().more }}</button>
              }
            }
            @if (templateRetirement(); as review) {
              <fieldset>
                <legend>{{ labels().retireTitle(review.title) }}</legend>
                <p>{{ labels().retireRevision(review.revision) }}</p>
                <p>{{ labels().retireHint }}</p>
                <button #cancelRetirementControl type="button" [disabled]="busy()" (click)="cancelTemplateRetirement()">{{ labels().cancelRetire }}</button>
                <button type="button" [disabled]="busy()" (click)="confirmTemplateRetirement()">{{ labels().confirmRetire }}</button>
              </fieldset>
            }
            @if (templateHistory(); as history) {
              <fieldset>
                <legend>{{ labels().templateHistory(history.template.title) }}</legend>
                @if (history.page; as versions) {
                  <ul class="aq-list">
                    @for (version of versions.items; track version.id) {
                      <li><button type="button" [disabled]="busy()" (click)="selectLibraryVersion(history.template, version)">
                        {{ labels().templateVersion(version.title, version.versionNo) }}
                      </button>
                      <button type="button" [disabled]="busy()"
                        [attr.aria-label]="labels().previewTemplate + ' · ' + labels().templateVersion(version.title, version.versionNo)"
                        (click)="showTemplatePreview(history.template, version.id)">{{ labels().previewTemplate }}</button></li>
                    } @empty { <li>{{ labels().templateVersionsEmpty }}</li> }
                  </ul>
                  @if (versions.nextCursor; as cursor) {
                    <button type="button" [disabled]="busy() || templateLoading()" (click)="loadTemplateVersions(history.template, cursor)">
                      {{ labels().more }}
                    </button>
                  }
                }
              </fieldset>
            }
            @if (templatePreview(); as state) {
              <section class="aq-panel" [attr.aria-label]="labels().previewTemplate">
                <h3 #templatePreviewHeading tabindex="-1">{{ labels().previewTemplate }}</h3>
                @if (state.preview; as preview) {
                  <app-aq-design-preview [formId]="preview.id" [title]="labels().templateVersion(preview.title, preview.versionNo)"
                    [fields]="preview.fields" [persistedDescription]="null" />
                  <button type="button" [disabled]="busy()" (click)="useTemplatePreview(state, preview)">{{ labels().usePreview }}</button>
                } @else if (state.failed) {
                  <p role="alert">{{ labels().templateError }}</p>
                } @else { <p role="status">{{ labels().loading }}</p> }
                <button type="button" (click)="closeTemplatePreview()">{{ labels().closePreview }}</button>
              </section>
            }
          }
          <button class="coglatas-button coglatas-button--primary" type="submit">{{ labels().create }}</button>
          </fieldset>
        </form>
        }
        @if (page(); as available) {
        <form class="aq-actions aq-catalogue-filters" (submit)="applyCatalogueFilters($event)">
          <label>{{ labels().search }}
            <input type="search" maxlength="100" [value]="searchText()" (input)="searchText.set($any($event.target).value)">
          </label>
          <label>{{ labels().state }}
            <select [value]="selectedState()" (change)="selectedState.set($any($event.target).value)">
              <option value="">{{ labels().allStates }}</option>
              <option value="draft">{{ labels().draft }}</option>
              <option value="published">{{ labels().publishedState }}</option>
            </select>
          </label>
          <button class="coglatas-button coglatas-button--secondary" type="submit" [disabled]="busy()">{{ labels().apply }}</button>
          @if (catalogueFiltered()) {
            <button class="coglatas-button coglatas-button--quiet" type="button" [disabled]="busy()" (click)="clearCatalogueFilters()">{{ labels().clear }}</button>
          }
        </form>
        <ul class="aq-list">
          @for (form of available.items; track form.id) {
            <li class="aq-catalogue-row">
              <div class="aq-catalogue-details">
                <strong>{{ form.title }}</strong>
                @if (form.description) { <p>{{ form.description }}</p> }
              </div>
              <div class="aq-actions aq-catalogue-actions">
                <button class="coglatas-button coglatas-button--secondary" type="button" [disabled]="busy()"
                  [attr.aria-label]="labels().edit + ' · ' + form.title" (click)="openEditor(form)">{{ labels().edit }}</button>
                <ng-container [ngTemplateOutlet]="metadataEditor" [ngTemplateOutletContext]="{ $implicit: form }" />
                @if (form.canReadHistory) {
                  <app-aq-form-history [formId]="form.id" [title]="form.title" />
                }
              </div>
            </li>
          } @empty { <li>{{ catalogueFiltered() ? labels().noMatches : labels().empty }}</li> }
        </ul>
        @if (available.nextCursor) {
          <button class="coglatas-button coglatas-button--secondary" type="button" [disabled]="busy()" (click)="loadMore(available.nextCursor)">{{ labels().more }}</button>
        }
        }
      }
    </section>
    <ng-template #metadataEditor let-form>
    @if (editingMetadata() === form) {
      <form class="aq-metadata-form" (submit)="saveMetadata($event, form, draftTitle.value, draftDescription.value, draftConfirmation.value)">
        <label>{{ labels().title }}
          <input #draftTitle required maxlength="200" [value]="metadataTitle()" [disabled]="busy()" (input)="metadataTitle.set(draftTitle.value)">
        </label>
        <fieldset class="aq-metadata-content">
          <legend>{{ labels().respondentContent }}</legend>
          <label>{{ labels().description }}
            <textarea #draftDescription [maxLength]="descriptionLimit"
                      [value]="metadataDescription()" [disabled]="busy()" aria-describedby="aq-survey-instructions-help"
                      (input)="metadataDescription.set(draftDescription.value)"></textarea>
          </label>
          <p id="aq-survey-instructions-help">{{ labels().respondentInstructionsHelp }}</p>
          <label>{{ labels().defaultContentLanguage }}
            <select [value]="metadataContentLanguage()" [disabled]="busy()" aria-describedby="aq-survey-localization-help"
                    (change)="metadataContentLanguage.set($any($event.target).value)">
              <option value="">{{ labels().noDefaultContentLanguage }}</option>
              <option value="ja" lang="ja">{{ labels().contentLanguages.ja }}</option>
              <option value="en" lang="en">{{ labels().contentLanguages.en }}</option>
            </select>
          </label>
          <p id="aq-survey-localization-help">{{ labels().publishedInstructionsHelp }}</p>
          @if (metadataContentLanguage()) {
            <div class="aq-locale-fields">
              <label>{{ labels().instructionsJa }}
                <textarea [maxLength]="descriptionLimit" lang="ja" [value]="metadataInstructionsJa()" [disabled]="busy()"
                          (input)="metadataInstructionsJa.set($any($event.target).value)"></textarea>
              </label>
              <label>{{ labels().instructionsEn }}
                <textarea [maxLength]="descriptionLimit" lang="en" [value]="metadataInstructionsEn()" [disabled]="busy()"
                          (input)="metadataInstructionsEn.set($any($event.target).value)"></textarea>
              </label>
            </div>
          }
          <label>{{ labels().confirmationMessage }}
            <textarea #draftConfirmation [maxLength]="confirmationLimit" [value]="metadataConfirmation()"
                      [disabled]="busy()" aria-describedby="aq-survey-confirmation-help"
                      (input)="metadataConfirmation.set(draftConfirmation.value)"></textarea>
          </label>
          <p id="aq-survey-confirmation-help">{{ labels().confirmationHelp }}</p>
        </fieldset>
        <div class="aq-metadata-actions">
          <button type="submit" class="aq-primary" [disabled]="busy()">{{ form.versionNo === 1 ? labels().saveDetails : labels().savePublishedDetails }}</button>
          <button type="button" [disabled]="busy()" (click)="cancelMetadata()">{{ labels().cancelDetails }}</button>
        </div>
      </form>
    } @else if (form.versionNo === 1 || form.canEditPublishedMetadata === true) {
      @let label = form.versionNo === 1 ? labels().editDetails : labels().editPublishedDetails;
      <button #metadataEditButton class="coglatas-button coglatas-button--quiet" type="button" [disabled]="busy()" [attr.aria-label]="label + ' · ' + form.title"
        (click)="beginMetadata(form)">{{ label }}</button>
    }
    </ng-template>
  `,
})
export class AqWorkspaceSurveys {
  protected readonly i18n = inject(I18nService);
  protected readonly labels = computed(() => copy[this.i18n.locale()]);
  private readonly api = inject(AqApi);
  private readonly document = inject(DOCUMENT);
  private readonly auth = inject(AuthSessionFacade);
  private readonly destroy = inject(DestroyRef);
  private readonly injector = inject(Injector);
  private readonly editor = viewChild(AqWorkspaceDraftEditor);
  private readonly publicationEditor = viewChild(AqWorkspacePublication);
  private readonly metadataTitleControl = viewChild<ElementRef<HTMLInputElement>>('draftTitle');
  private readonly metadataEditControl = viewChild<ElementRef<HTMLButtonElement>>('metadataEditButton');
  private readonly templateControl = viewChild<ElementRef<HTMLSelectElement>>('templateControl');
  private readonly libraryToggle = viewChild<ElementRef<HTMLButtonElement>>('libraryToggle');
  private readonly cancelRetirementControl = viewChild<ElementRef<HTMLButtonElement>>('cancelRetirementControl');
  private readonly selection = inject(WorkspaceSelectionFacade).selection;
  private readonly route = inject(ActivatedRoute);
  private readonly router = inject(Router);
  protected readonly view: 'catalogue' | 'create' | 'edit' = this.route.snapshot?.data['surveyWorkspaceView'] ?? 'catalogue';
  private readonly queryParams = toSignal(this.route.queryParamMap, { initialValue: null });
  protected readonly editorView = computed(() => {
    const view = this.queryParams()?.get('view');
    switch (view) {
      case 'design': case 'preview': case 'branching': case 'settings': case 'publication': case 'responses': case 'analytics':
        return view;
      default:
        return 'questions';
    }
  });

  protected setEditorView(view: string): void {
    if (this.view !== 'edit' || this.editorView() === view) return;
    if (view !== 'publication') this.publicationReviewRecovery.set(undefined);
    void this.router.navigate([], {
      relativeTo: this.route, queryParamsHandling: 'merge', queryParams: { view: view === 'questions' ? null : view },
      replaceUrl: true,
    });
  }

  private readonly routeParams = toSignal(this.route.paramMap, { initialValue: null });
  private readonly routeWorkspace = computed(() => this.routeParams()?.get('workspaceId') ?? null);
  private readonly routeForm = computed(() => this.routeParams()?.get('formId') ?? null);
  protected readonly catalogueLink = computed(() => ['/workspaces', this.routeWorkspace() ?? '', 'survey-forms']);
  private readonly realtime = inject(RealtimeFacade);
  protected readonly editorStarting = computed(() =>
    this.view === 'edit' && !!this.scope() && !this.realtime.initialSynchronizationSettled());
  private readonly routeIdentity = computed(() => {
    const workspaceId = this.routeWorkspace();
    const actorId = this.auth.currentUser()?.userId;
    const tenant = this.auth.currentTenant();
    if (!workspaceId || !actorId || !tenant?.isAvailable || tenant.isPlatformScope) return null;
    return { workspaceId, actorId, tenantId: tenant.tenantId };
  });
  private readonly pendingIdentity = computed(() =>
    this.selection().status === 'loading' ? this.routeIdentity() : null);
  protected readonly scope = computed<CatalogueScope | null>(() => {
    const identity = this.routeIdentity();
    if (!identity || this.selection().workspaceId !== identity.workspaceId) return null;
    return { ...identity, authorizationRevision: this.realtime.authorizationRevision() };
  }, { equal: (a, b) => a?.workspaceId === b?.workspaceId && a?.tenantId === b?.tenantId &&
    a?.actorId === b?.actorId && a?.authorizationRevision === b?.authorizationRevision });
  protected readonly appearanceContexts = computed(() => {
    const scope = this.scope();
    return scope ? [{ id: scope.workspaceId,
      key: JSON.stringify([scope.workspaceId, scope.tenantId, scope.actorId, scope.authorizationRevision]) }] : [];
  });
  private revision = 0;
  private creationAccessRevision = 0;
  private previousEditorScope?: { workspaceId: string; tenantId: string; actorId: string; formId: string };
  protected readonly draftRecovery = signal<AqDraftRecovery | undefined>(undefined);
  protected readonly publicationReviewRecovery = signal<AqPublicationReviewRecovery | undefined>(undefined);
  protected readonly page = signal<Page<SurveySummary> | null>(null);
  protected readonly createAllowed = signal(false);
  protected readonly useDedicatedCreation = signal(true);
  protected readonly searchText = signal('');
  protected readonly selectedState = signal<SurveyStateFilter>('');
  private readonly catalogueFilters = signal<{ search: string; state: SurveyStateFilter }>({ search: '', state: '' });
  protected readonly catalogueFiltered = computed(() => {
    const { search, state } = this.catalogueFilters();
    return !!(search || state);
  });
  protected readonly title = signal('');
  protected readonly description = signal('');
  protected readonly descriptionLimit = maximumAqDescriptionLength;
  protected readonly presentationFeedbackTemplate = AQ_PRESENTATION_FEEDBACK_TEMPLATE;
  protected readonly templateVersion = signal('');
  protected readonly selectedTemplate = signal<TemplateSummary | null>(null);
  protected readonly templateLibraryOpen = signal(false);
  protected readonly templateScopes: readonly TemplateScope[] = ['personal', 'workspace', 'tenant'];
  protected readonly templateScope = signal<TemplateScope>('workspace');
  protected readonly templatePage = signal<Page<TemplateSummary> | null>(null);
  protected readonly templateHistory = signal<TemplateHistory | null>(null);
  protected readonly templatePreview = signal<TemplatePreviewState | null>(null);
  private readonly templatePreviewHeading = viewChild<ElementRef<HTMLHeadingElement>>('templatePreviewHeading');
  private templatePreviewTrigger?: HTMLElement;
  protected readonly templateRetirement = signal<PersonalTemplate | null>(null);
  protected readonly templateRetirementMessage = signal<'retired' | 'retireConflict' | 'retireFailed' | null>(null);
  protected readonly templateLoading = signal(false);
  protected readonly templateFailed = signal(false);
  private templateGeneration = 0;
  private templateIntent?: { title: string; description: string; versionId: string; id: string };
  protected readonly editing = signal<SurveySummary | null>(null);
  protected readonly editingMetadata = signal<SurveySummary | null>(null);
  protected readonly metadataTitle = signal('');
  protected readonly metadataDescription = signal('');
  protected readonly metadataConfirmation = signal('');
  protected readonly metadataContentLanguage = signal<AppLocale | ''>('');
  protected readonly metadataInstructionsJa = signal('');
  protected readonly metadataInstructionsEn = signal('');
  private readonly metadataContentSettings = computed<WorkspaceSurveyContentSettings | null>(() => {
    const defaultLanguage = this.metadataContentLanguage();
    return defaultLanguage ? { defaultLanguage, instructionsJa: this.metadataInstructionsJa().trim() || null,
      instructionsEn: this.metadataInstructionsEn().trim() || null } : null;
  });
  protected readonly confirmationLimit = 1000;
  protected readonly metadataSaving = signal(false);
  protected readonly metadataDirty = computed(() => {
    const baseline = this.editingMetadata();
    return baseline !== null &&
      (this.metadataTitle() !== baseline.title || this.metadataDescription() !== (baseline.description ?? '') ||
        this.metadataConfirmation() !== (baseline.confirmationMessage ?? '') ||
        !this.sameContentSettings(this.metadataContentSettings(), baseline.contentSettings ?? null));
  });
  protected readonly metadataSaved = signal(false);
  protected readonly metadataConflict = signal(false);
  protected readonly busy = signal(false);
  protected readonly failed = signal(false);
  protected readonly created = signal(false);
  protected readonly unavailable = signal(false);
  protected readonly uncertainCreation = signal(false);
  protected readonly publishedVersion = signal<number | null>(null);
  private creationPending = false;

  constructor() {
    let previousScope: CatalogueScope | null = null;
    effect(() => {
      const scope = this.scope();
      const formId = this.routeForm();
      this.retainDraftOnRecheck(scope, this.pendingIdentity(), formId);
      const route = scope ?? this.pendingIdentity();
      const sameScope = route !== null && previousScope !== null && route.workspaceId === previousScope.workspaceId &&
        route.tenantId === previousScope.tenantId && route.actorId === previousScope.actorId;
      const creationNeedsReconciliation = sameScope &&
        (this.creationPending || untracked(() => this.uncertainCreation()));
      previousScope = scope ?? (sameScope ? previousScope : null);
      this.revision++;
      this.page.set(null);
      this.createAllowed.set(false);
      this.useDedicatedCreation.set(true);
      this.editing.set(null);
      this.searchText.set('');
      this.selectedState.set('');
      this.catalogueFilters.set({ search: '', state: '' });
      this.resetMetadata();
      // Locally authored details can survive a same-scope recheck before submission.
      if (!sameScope || this.creationPending) {
        this.title.set('');
        this.description.set('');
      }
      this.creationPending = false;
      this.templateVersion.set('');
      this.selectedTemplate.set(null);
      this.templateLibraryOpen.set(false);
      this.templatePage.set(null);
      this.templateHistory.set(null);
      this.templatePreview.set(null);
      this.templatePreviewTrigger = undefined;
      this.templateRetirement.set(null);
      this.templateRetirementMessage.set(null);
      this.templateLoading.set(false);
      this.templateFailed.set(false);
      this.templateIntent = undefined;
      this.templateGeneration++;
      this.failed.set(false);
      this.unavailable.set(!scope);
      this.uncertainCreation.set(creationNeedsReconciliation);
      this.created.set(false);
      this.publishedVersion.set(null);
      this.busy.set(false);
      if (scope) untracked(() => this.load());
    });
  }

  private retainDraftOnRecheck(
    scope: CatalogueScope | null, pending: Omit<CatalogueScope, 'authorizationRevision'> | null, formId: string | null,
  ): void {
    const previous = this.previousEditorScope;
    const identity = scope ?? pending;
    if (this.view !== 'edit' || !identity || !formId || previous?.formId !== formId ||
        previous.actorId !== identity.actorId || previous.tenantId !== identity.tenantId ||
        previous.workspaceId !== identity.workspaceId) {
      this.previousEditorScope = this.view === 'edit' && scope && formId
        ? { ...scope, formId }
        : undefined;
      this.draftRecovery.set(undefined);
      this.publicationReviewRecovery.set(undefined);
      return;
    }

    // Keep edits during the same identity's temporary Workspace loading state, without restoring access.
    const recovery = untracked(() => this.editor()?.captureRecovery());
    if (recovery) this.draftRecovery.set(recovery);
    const publicationReview = untracked(() => this.publicationEditor()?.captureReview());
    if (publicationReview) this.publicationReviewRecovery.set(publicationReview);
  }

  hasUnsavedChanges(): boolean {
    return this.metadataDirty() || this.metadataSaving() || !!this.draftRecovery() ||
      (this.editor()?.hasUnsavedChanges() ?? false) || (this.publicationEditor()?.hasUnsavedChanges() ?? false);
  }

  protected warnBeforeMetadataUnload(event: BeforeUnloadEvent): void {
    if (!this.metadataDirty() && !this.metadataSaving() && !this.draftRecovery() && !this.publicationEditor()?.hasUnsavedChanges()) return;
    event.preventDefault();
    event.returnValue = true;
  }

  protected beginMetadata(form: SurveySummary): void {
    if (!this.confirmMetadataDiscard()) return;
    this.metadataSaved.set(false);
    this.editingMetadata.set(form);
    this.metadataTitle.set(form.title);
    this.metadataDescription.set(form.description ?? '');
    this.metadataConfirmation.set(form.confirmationMessage ?? '');
    this.metadataContentLanguage.set(form.contentSettings?.defaultLanguage ?? '');
    this.metadataInstructionsJa.set(form.contentSettings?.instructionsJa ?? '');
    this.metadataInstructionsEn.set(form.contentSettings?.instructionsEn ?? '');
    this.metadataConflict.set(false);
    this.focusMetadataControl(this.metadataTitleControl);
  }

  protected cancelMetadata(): void {
    if (!this.confirmMetadataDiscard()) return;
    this.resetMetadata();
    this.focusMetadataControl(this.metadataEditControl);
  }

  private focusMetadataControl(control: () => ElementRef<HTMLElement> | undefined, previousFocus?: Element | null): void {
    if (this.view !== 'edit') return;
    afterNextRender(() => {
      const active = this.document.activeElement;
      if (previousFocus && active !== previousFocus && active !== this.document.body) return;
      const element = control()?.nativeElement;
      if (element && !element.closest('[hidden]')) element.focus();
    }, { injector: this.injector });
  }

  protected reload(): void {
    if (this.confirmMetadataDiscard()) this.load();
  }

  protected loadMore(cursor: string): void {
    if (this.confirmMetadataDiscard()) this.load(cursor);
  }

  private confirmMetadataDiscard(): boolean {
    return !this.metadataSaving() && (!this.metadataDirty() ||
      confirmAqDraftDiscard(this.document, this.i18n.locale()));
  }

  private resetMetadata(): void {
    this.metadataSaved.set(false);
    this.editingMetadata.set(null);
    this.metadataTitle.set('');
    this.metadataDescription.set('');
    this.metadataConfirmation.set('');
    this.metadataContentLanguage.set('');
    this.metadataInstructionsJa.set('');
    this.metadataInstructionsEn.set('');
    this.metadataSaving.set(false);
    this.metadataConflict.set(false);
  }

  protected publicationCompleted(versionNo: number): void {
    this.publishedVersion.set(versionNo);
    this.load();
  }

  protected mayOpenPublication(form: SurveySummary): boolean {
    return (form.versionNo ?? 0) > 1 && (form.canReadHistory === true || form.canManageOwnPublication === true);
  }

  protected openEditor(form: SurveySummary): void {
    void this.router.navigate([...this.catalogueLink(), form.id, 'edit']);
  }

  protected closeEditor(): void {
    if (this.view === 'edit') {
      void this.router.navigate(this.catalogueLink());
      return;
    }
    this.editing.set(null);
    this.draftRecovery.set(undefined);
    this.load();
  }

  protected applyCatalogueFilters(event: Event): void {
    event.preventDefault();
    const search = this.searchText().trim();
    if (this.busy() || search.length > 100 || !this.confirmMetadataDiscard()) return;
    this.catalogueFilters.set({ search, state: this.selectedState() });
    this.load();
  }

  protected clearCatalogueFilters(): void {
    if (this.busy() || !this.confirmMetadataDiscard()) return;
    this.searchText.set('');
    this.selectedState.set('');
    this.catalogueFilters.set({ search: '', state: '' });
    this.load();
  }

  protected load(cursor?: string): void {
    const scope = this.scope();
    if (!scope || this.busy()) return;
    this.resetMetadata();
    const revision = ++this.revision;
    this.busy.set(true);
    this.failed.set(false);
    this.unavailable.set(false);
    if (this.view !== 'catalogue') {
      this.loadRouteView(scope, revision);
      return;
    }
    const { search, state } = this.catalogueFilters();
    const query = { ...(cursor ? { cursor } : {}), ...(search ? { search } : {}), ...(state ? { state } : {}) };
    if (!cursor) this.loadCatalogueCreationAccess(scope);
    this.api.read<Page<SurveySummary>>('workspaces/' + aqSegment(scope.workspaceId) + '/survey-forms', query)
      .pipe(takeUntilDestroyed(this.destroy)).subscribe({
        next: value => {
          if (!this.current(scope, revision)) return;
          this.page.set(cursor ? { ...value, items: [...(this.page()?.items ?? []), ...value.items] } : value);
          this.busy.set(false);
        },
        error: () => this.fail(scope, revision),
      });
  }

  private loadCatalogueCreationAccess(scope: CatalogueScope): void {
    const request = ++this.creationAccessRevision;
    this.api.read<CatalogueCreationAccess>('forms/workspace-access', { workspaceId: scope.workspaceId })
      .pipe(takeUntilDestroyed(this.destroy)).subscribe({
        next: access => {
          if (scope === this.scope() && request === this.creationAccessRevision) this.applyCreationAccess(access);
        },
        error: () => {
          if (scope === this.scope() && request === this.creationAccessRevision) this.useDedicatedCreation.set(true);
        },
      });
  }

  private applyCreationAccess(access: CatalogueCreationAccess): void {
    this.useDedicatedCreation.set(!access?.canOpenCatalogue || access.onlyOwnAuthoring === true ||
      access.defaultTemplateMode === 'default' || access.defaultTemplateMode === 'required');
  }

  private loadRouteView(scope: CatalogueScope, revision: number): void {
    const formId = this.routeForm();
    this.createAllowed.set(false);
    if (this.view === 'edit' && !formId) {
      this.unavailable.set(true);
      this.busy.set(false);
      return;
    }
    const request: Observable<SurveySummary | CatalogueCreationAccess> = this.view === 'create'
      ? this.api.read<CatalogueCreationAccess>('forms/workspace-access', { workspaceId: scope.workspaceId })
      : this.api.read<SurveySummary>(
        'workspaces/' + aqSegment(scope.workspaceId) + '/survey-forms/' + aqSegment(formId!));
    request.pipe(takeUntilDestroyed(this.destroy)).subscribe({
      next: result => {
        if (!this.current(scope, revision) || formId !== this.routeForm()) return;
        this.busy.set(false);
        if (result && 'canOpenCatalogue' in result && result.canOpenCatalogue) {
          this.applyCreationAccess(result);
          this.createAllowed.set(true);
        } else if (result && 'id' in result && result.id === formId) {
          if (!this.mayOpenPublication(result)) this.publicationReviewRecovery.set(undefined);
          this.editing.set(result);
        } else {
          this.draftRecovery.set(undefined);
          this.publicationReviewRecovery.set(undefined);
          this.unavailable.set(true);
        }
      },
      error: error => {
        if (!this.current(scope, revision)) return;
        if (isTemplateAccessLost(error)) {
          this.draftRecovery.set(undefined);
          this.publicationReviewRecovery.set(undefined);
          this.editing.set(null);
          this.unavailable.set(true);
          this.busy.set(false);
        } else {
          this.fail(scope, revision);
        }
      },
    });
  }

  protected saveMetadata(event: Event, form: SurveySummary, rawTitle: string, rawDescription: string,
                         rawConfirmation: string): void {
    event.preventDefault();
    const scope = this.scope();
    const title = rawTitle.trim();
    const description = rawDescription.trim() || null;
    const confirmation = rawConfirmation.trim() || null;
    const previousConfirmation = form.confirmationMessage ?? null;
    const previousContentSettings = form.contentSettings ?? null;
    const contentSettings = this.metadataContentSettings();
    if (!scope || this.busy() || this.editingMetadata() !== form ||
        (form.versionNo !== 1 && form.canEditPublishedMetadata !== true) ||
        !title || title.length > 200 || (description?.length ?? 0) > this.descriptionLimit ||
        rawConfirmation.length > this.confirmationLimit || this.metadataInstructionsJa().length > this.descriptionLimit ||
        this.metadataInstructionsEn().length > this.descriptionLimit) return;

    const revision = ++this.revision;
    this.busy.set(true);
    this.failed.set(false);
    this.metadataTitle.set(rawTitle);
    this.metadataDescription.set(rawDescription);
    this.metadataConfirmation.set(rawConfirmation);
    this.metadataSaving.set(true);
    this.metadataConflict.set(false);
    const previousFocus = this.document.activeElement;
    this.api.command<SurveySummary>('PATCH', 'forms/' + aqSegment(form.id) + '/metadata', {
      expectedTitle: form.title, expectedDescription: form.description ?? null, title, description,
      ...(form.versionNo !== 1 ? { expectedVersionNo: form.versionNo } : {}),
      ...(confirmation !== previousConfirmation ? { confirmation: { expectedMessage: previousConfirmation, message: confirmation } } : {}),
      ...(!this.sameContentSettings(contentSettings, previousContentSettings) ? {
        contentSettings: { expected: previousContentSettings, settings: contentSettings },
      } : {}),
    }).pipe(takeUntilDestroyed(this.destroy)).subscribe({
      next: response => {
        if (!this.current(scope, revision)) return;
        this.metadataSaving.set(false);
        if (response?.id !== form.id) {
          this.fail(scope, revision);
          return;
        }
        this.busy.set(false);
        if (this.view === 'edit') {
          this.editing.set({ ...form, ...response, description: response.description ?? null,
            confirmationMessage: response.confirmationMessage ?? null, contentSettings: response.contentSettings ?? null });
          this.resetMetadata();
          this.metadataSaved.set(true);
          this.focusMetadataControl(this.metadataEditControl, previousFocus);
        } else {
          this.load();
        }
      },
      error: error => {
        if (!this.current(scope, revision)) return;
        this.metadataSaving.set(false);
        if (isTemplateAccessLost(error) && this.view === 'edit') {
          this.editing.set(null);
          this.resetMetadata();
          this.unavailable.set(true);
          this.busy.set(false);
          return;
        }
        this.metadataConflict.set(normalizeApiError(error).httpStatus === 409);
        this.fail(scope, revision);
      },
    });
  }

  private sameContentSettings(left: WorkspaceSurveyContentSettings | null, right: WorkspaceSurveyContentSettings | null): boolean {
    return left?.defaultLanguage === right?.defaultLanguage &&
      (left?.instructionsJa ?? null) === (right?.instructionsJa ?? null) &&
      (left?.instructionsEn ?? null) === (right?.instructionsEn ?? null);
  }

  protected create(event: Event): void {
    event.preventDefault();
    const scope = this.scope();
    const title = this.title().trim();
    const description = this.description().trim();
    if (!scope || !title || description.length > this.descriptionLimit || !(this.page() || this.createAllowed()) ||
      this.useDedicatedCreation() || this.busy() || this.uncertainCreation()) return;
    const revision = ++this.revision;
    this.busy.set(true);
    this.failed.set(false);
    this.created.set(false);
    const selected = this.selectedTemplate();
    let body: ReturnType<typeof surveyFormCreateBody> & { template?: TemplateSelection } =
      surveyFormCreateBody('workspace', scope.workspaceId, title, selected ? '' : this.templateVersion(), description);
    if (selected) {
      if (this.templateIntent?.title !== title || this.templateIntent.description !== description ||
          this.templateIntent.versionId !== selected.versionId)
        this.templateIntent = { title, description, versionId: selected.versionId, id: createCryptographicUuid() };
      body = { ...body, template: { templateId: selected.id, templateVersionId: selected.versionId, intentId: this.templateIntent.id } };
    }
    this.creationPending = true;
    this.api.command<{ id: string; versionNo: number }>('POST', 'forms', body)
      .pipe(takeUntilDestroyed(this.destroy)).subscribe({
        next: result => {
          if (!this.current(scope, revision)) return;
          this.creationPending = false;
          if (this.view === 'create' && !result?.id) {
            this.uncertainCreation.set(true);
            this.busy.set(false);
            return;
          }
          this.title.set('');
          this.description.set('');
          this.templateVersion.set('');
          this.selectedTemplate.set(null);
          this.templateIntent = undefined;
          this.closeTemplateLibrary();
          this.created.set(true);
          this.busy.set(false);
          if (this.view === 'create') {
            void this.router.navigate([...this.catalogueLink(), result.id, 'edit'], { replaceUrl: true });
          } else {
            this.load();
          }
        },
        error: error => {
          const { code, httpStatus } = normalizeApiError(error);
          if ((code === 'DefaultTemplateRequired' || code === 'DefaultTemplateUnavailable') && this.current(scope, revision)) {
            this.creationPending = false;
            this.busy.set(false);
            this.useDedicatedCreation.set(true);
            return;
          }
          if (this.view !== 'create') {
            this.fail(scope, revision);
            return;
          }
          if (!this.current(scope, revision)) return;
          this.creationPending = false;
          this.busy.set(false);
          if (isTemplateAccessLost(error)) {
            this.createAllowed.set(false);
            this.unavailable.set(true);
          } else if (!selected && (!httpStatus || httpStatus >= 500)) {
            this.uncertainCreation.set(true);
          } else {
            this.failed.set(true);
          }
        },
      });
  }

  protected selectStandardTemplate(version: string): void {
    if (version !== this.selectedTemplate()?.versionId) this.selectedTemplate.set(null);
    this.templateVersion.set(version);
  }

  protected selectLibraryTemplate(template: TemplateSummary): void {
    this.selectedTemplate.set(template);
    this.templateVersion.set(template.versionId);
    this.closeTemplateLibrary();
    const generation = this.templateGeneration;
    afterNextRender(() => {
      if (this.templateGeneration === generation) this.templateControl()?.nativeElement.focus();
    }, { injector: this.injector });
  }

  protected showTemplatePreview(template: TemplateSummary, versionId: string): void {
    const scope = this.scope();
    if (!scope || !this.templateLibraryOpen() || this.busy()) return;
    const state = { template, versionId };
    const activeElement = this.document.activeElement;
    this.templatePreviewTrigger = activeElement instanceof HTMLElement ? activeElement : undefined;
    this.templatePreview.set(state);
    afterNextRender(() => {
      if (this.templatePreview()?.versionId === versionId) this.templatePreviewHeading()?.nativeElement.focus();
    }, { injector: this.injector });
    const isCurrent = () => this.scope() === scope && this.templatePreview() === state;
    const path = 'survey-templates/' + aqSegment(template.id) + '/versions/' + aqSegment(versionId);
    this.api.read<TemplateVersionPreview>(path).pipe(takeUntilDestroyed(this.destroy)).subscribe({
      next: preview => {
        if (!isCurrent()) return;
        this.templatePreview.set(preview?.id === versionId && Array.isArray(preview.fields) ?
          { ...state, preview } : { ...state, failed: true });
      },
      error: () => {
        if (isCurrent()) this.templatePreview.set({ ...state, failed: true });
      },
    });
  }

  protected useTemplatePreview(state: TemplatePreviewState, preview: TemplateVersionPreview): void {
    if (this.templatePreview() !== state || state.preview !== preview || this.busy()) return;
    this.selectLibraryTemplate({ ...state.template, title: preview.title, versionId: preview.id, versionNo: preview.versionNo });
  }

  protected closeTemplatePreview(): void {
    this.templatePreview.set(null);
    this.templatePreviewTrigger?.focus();
    this.templatePreviewTrigger = undefined;
  }

  protected selectLibraryVersion(template: TemplateSummary, version: TemplateVersionSummary): void {
    const history = this.templateHistory();
    if (history?.template.id !== template.id || !history.page?.items.some(item => item.id === version.id)) return;
    this.selectLibraryTemplate({ id: template.id, title: version.title, versionId: version.id, versionNo: version.versionNo });
  }

  protected canRetirePersonalTemplate(template: TemplateSummary): template is PersonalTemplate {
    return this.templateScope() === 'personal' && template.scope === 'personal'
      && typeof template.revision === 'number' && Number.isSafeInteger(template.revision) && template.revision > 0;
  }

  protected reviewTemplateRetirement(template: TemplateSummary): void {
    if (this.busy() || this.templateLoading() || !this.canRetirePersonalTemplate(template)) return;
    this.templateRetirementMessage.set(null);
    this.templateHistory.set(null);
    this.templateRetirement.set(template);
    afterNextRender(() => {
      if (this.templateRetirement() === template) this.cancelRetirementControl()?.nativeElement.focus();
    }, { injector: this.injector });
  }

  protected cancelTemplateRetirement(): void {
    if (this.busy()) return;
    this.templateRetirement.set(null);
    this.libraryToggle()?.nativeElement.focus();
  }

  protected confirmTemplateRetirement(): void {
    const review = this.templateRetirement();
    const workspace = this.scope();
    if (!review || !workspace || this.busy()) return;
    const current = this.templatePage()?.items.find(item => item.id === review.id && item.revision === review.revision);
    if (!current || !this.canRetirePersonalTemplate(current)) return;

    const revision = ++this.revision;
    const isCurrent = () => this.current(workspace, revision);
    const complete = (message: 'retired' | 'retireConflict' | 'retireFailed', clearSelection: boolean) => {
      if (!isCurrent()) return;
      if (clearSelection) this.clearTemplateSelection(review.id);
      this.templateRetirementMessage.set(message);
      this.busy.set(false);
      this.loadTemplates('personal');
      afterNextRender(() => {
        if (isCurrent()) this.libraryToggle()?.nativeElement.focus();
      }, { injector: this.injector });
    };
    this.busy.set(true);
    this.api.command<TemplateSummary>('POST', 'survey-templates/' + aqSegment(review.id) + '/retire',
      { expectedRevision: review.revision })
      .pipe(takeUntilDestroyed(this.destroy)).subscribe({
        next: () => complete('retired', true),
        error: error => complete(normalizeApiError(error).httpStatus === 409 ? 'retireConflict' : 'retireFailed',
          isTemplateAccessLost(error)),
      });
  }

  private clearTemplateSelection(templateId: string): void {
    if (this.selectedTemplate()?.id !== templateId) return;
    this.selectedTemplate.set(null);
    this.templateVersion.set('');
    this.templateIntent = undefined;
  }

  private closeTemplateLibrary(): void {
    this.templateLibraryOpen.set(false);
    this.templatePreview.set(null);
    this.templatePreviewTrigger = undefined;
    this.templateHistory.set(null);
    this.templateRetirement.set(null);
    this.templateGeneration++;
  }

  protected toggleTemplateLibrary(): void {
    if (this.templateLibraryOpen()) this.closeTemplateLibrary();
    else {
      this.templateLibraryOpen.set(true);
      this.loadTemplates(this.templateScope());
    }
  }

  protected loadTemplateVersions(template: TemplateSummary, cursor?: string): void {
    const workspace = this.scope();
    if (this.busy() || !workspace || (cursor && this.templateLoading())
      || !this.templatePage()?.items.some(item => item.id === template.id)) return;
    const generation = ++this.templateGeneration;
    const previous = this.templateHistory();
    this.templateRetirement.set(null);
    if (!cursor && previous?.template.id === template.id) {
      this.templateHistory.set(null);
      this.templateLoading.set(false);
      return;
    }
    this.templateHistory.set({ template, page: cursor ? previous?.page ?? null : null });
    this.templateFailed.set(false);
    this.templateLoading.set(true);
    this.api.read<Page<TemplateVersionSummary>>('survey-templates/' + aqSegment(template.id) + '/versions', cursor ? { cursor } : {})
      .pipe(takeUntilDestroyed(this.destroy)).subscribe({
        next: result => {
          if (generation !== this.templateGeneration || workspace !== this.scope()) return;
          this.templateLoading.set(false);
          this.templateHistory.set({ template, page: cursor
            ? { ...result, items: [...(this.templateHistory()?.page?.items ?? []), ...result.items] } : result });
        },
        error: error => {
          if (generation !== this.templateGeneration || workspace !== this.scope()) return;
          this.templateLoading.set(false);
          this.templateHistory.set(null);
          this.templateFailed.set(true);
          if (isTemplateAccessLost(error)) {
            this.templatePage.update(page => page && ({ ...page, items: page.items.filter(item => item.id !== template.id) }));
            this.clearTemplateSelection(template.id);
          }
        },
      });
  }

  protected loadTemplates(kind: TemplateScope, cursor?: string): void {
    const workspace = this.scope();
    const scopeId = kind === 'workspace' ? workspace?.workspaceId :
      kind === 'personal' ? workspace?.actorId : workspace?.tenantId;
    const generation = ++this.templateGeneration;
    this.templateScope.set(kind);
    this.templatePreview.set(null);
    this.templatePreviewTrigger = undefined;
    this.templateHistory.set(null);
    this.templateRetirement.set(null);
    this.templateFailed.set(false);
    this.templateLoading.set(!!scopeId);
    if (!cursor) this.templatePage.set(null);
    if (!scopeId) {
      this.templateFailed.set(true);
      return;
    }
    this.api.read<Page<TemplateSummary>>('survey-templates', { scopeType: kind, scopeId, ...(cursor ? { cursor } : {}) })
      .pipe(takeUntilDestroyed(this.destroy)).subscribe({
        next: result => {
          if (generation !== this.templateGeneration || workspace !== this.scope()) return;
          this.templateLoading.set(false);
          this.templatePage.set(cursor ? { ...result, items: [...(this.templatePage()?.items ?? []), ...result.items] } : result);
        },
        error: () => {
          if (generation !== this.templateGeneration || workspace !== this.scope()) return;
          this.templateLoading.set(false);
          this.templateFailed.set(true);
        },
      });
  }

  private current(scope: CatalogueScope, revision: number): boolean {
    return this.scope() === scope && this.revision === revision;
  }

  private fail(scope: CatalogueScope, revision: number): void {
    if (!this.current(scope, revision)) return;
    this.draftRecovery.set(undefined);
    this.publicationReviewRecovery.set(undefined);
    this.creationPending = false;
    this.page.set(null);
    this.failed.set(true);
    this.busy.set(false);
  }
}
