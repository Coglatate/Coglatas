import { CdkDrag, CdkDragDrop, CdkDragHandle, CdkDropList } from '@angular/cdk/drag-drop';
import { Component, DestroyRef, ElementRef, Injector, OnInit, WritableSignal, afterNextRender, computed, inject, input, output, signal, viewChild, viewChildren } from '@angular/core';
import { HttpErrorResponse } from '@angular/common/http';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { LucideGripVertical } from '@lucide/angular';
import { I18nService, type AppLocale } from '../../core/i18n/i18n.service';
import { createLocalOpaqueId } from '../../core/security/client-id';
import { AqBranchReviewHistory } from './aq-branch-review-history';
import { AqCommonQuestionRow } from './aq-common-question-row';
import { AqDesignPreview } from './aq-design-preview';
import { updateLabelTranslation, updateQuestionLabelTranslation } from './aq-label-translations';
import { AqApi, Page, SurveyField, SurveySection, aqSegment } from './aq-api';
import { duplicateSurveyQuestion } from './aq-question-duplication';
import { branchReferencedQuestionKeys } from './aq-question-removal';
import { AqQuestionSettingChange, applyQuestionSetting, validQuestionSettings } from './aq-question-settings';
import { reordered, restoreReorderFocus } from './aq-reorder';
import { surveyPages } from './aq-survey-pages';
import { AqDraftBranchRule, AqWorkspaceBranchPreview } from './aq-workspace-branch-preview';
import { AqWorkspaceDraftOutline } from './aq-workspace-draft-outline';

interface DraftQuestion { field: SurveyField; versionNo: number }
interface QuestionDraft {
  revision: number;
  questions: DraftQuestion[];
  archiveEnabled?: boolean;
  sections?: SurveySection[];
  branch?: { rules: AqDraftBranchRule[] };
}
interface DraftContent { fields: SurveyField[]; sections: SurveySection[] }
interface ConflictChange { key: string; position: number; saved: SurveyField | null; proposed?: SurveyField }
interface SurveyVersion { id: string; versionNo: number }
type DraftStatus = 'loading' | 'ready' | 'saving' | 'publishing' | 'archiving' | 'failed' | 'conflict' | 'unavailable';
const DRAFT_AUTOSAVE_DELAY_MS = 650;
const QUESTION_HISTORY_LIMIT = 50;
const QUESTION_LIMIT = 200;
type ChoiceOptions = NonNullable<SurveyField['options']>;

const labels = {
  en: {
    section: 'Section', chooseNewQuestion: 'Choose a question type to add', addSection: 'Add section', removeSection: 'Remove section', unsectioned: 'No section',
    sectionEmpty: 'Move its questions before removing this section.',
    sectionIncomplete: 'Name each section and assign at least one question before publishing.',
    moveUp: 'Move up', moveDown: 'Move down', undo: 'Undo question edit', redo: 'Redo question edit',
    removeQuestion: 'Remove question',
    referencedQuestion: 'Update the branching rules before removing this question.',
    sectionHasUnsavedDeletion: 'Save the removed questions before removing this section.',
    duplicateQuestion: 'Duplicate question', question: 'Question', addText: 'Add text question', addQuestion: 'Add question',
    questionType: 'Question type', option: 'Option', addOption: 'Add option', removeOption: 'Remove option',
    translations: 'Optional translations', languages: { ja: 'Japanese', en: 'English' },
    types: { text: 'Text', number: 'Number', scale: 'Scale', date: 'Date', boolean: 'Yes or no',
      singleChoice: 'Single choice', multipleChoice: 'Multiple choice' }, save: 'Save draft', saved: 'Draft saved.',
    saving: 'Saving draft…', unsaved: 'Unsaved changes.',
    close: 'Back to survey forms', discard: 'Discard edits and go back', loading: 'Loading draft…',
    conflict: 'Another editor changed this draft. Your edits are still here.',
    reload: 'Discard edits and reload', retry: 'Reload draft',
    reviewConflict: 'Review latest draft', reviewFailed: 'The latest draft could not be loaded.',
    latest: 'Latest saved draft', proposed: 'Your draft',
    missingQuestion: 'Question is absent', reapply: 'Save my question over the reviewed version',
    manualReapply: 'Review the differences, then reload the saved draft to make any structural edits again.',
    failed: 'The draft could not be loaded or saved.', unavailable: 'This survey draft is unavailable.',
    history: 'Published versions', restore: 'Create draft from version', more: 'Load more versions',
    archive: 'Archive current draft', confirmArchive: 'Confirm draft archival',
    archiveRevision: 'Draft revision to archive',
    archiveNotice: 'Archiving frees the editable draft slot and preserves published versions and responses.',
    archiving: 'Archiving draft…', cancelArchive: 'Cancel archival',
    invalid: 'Check the question limits before saving.', empty: 'Add a question to start the draft.',
    publish: 'Review first publication', confirmPublish: 'Publish saved questions',
    publishNotice: 'This creates a fixed first version of these questions.',
    cancelPublish: 'Cancel', publishConflict: 'This publication changed. Return to the survey list and reopen the form.',
  },
  ja: {
    section: 'セクション', chooseNewQuestion: '追加する設問の種類を選ぶ', addSection: 'セクションを追加', removeSection: 'セクションを削除', unsectioned: 'セクションなし',
    sectionEmpty: 'セクションを削除する前に、設問を移動してください。',
    sectionIncomplete: '公開前に各セクションに名前を付け、設問を割り当ててください。',
    moveUp: '上へ移動', moveDown: '下へ移動', undo: '設問の編集を元に戻す', redo: '設問の編集をやり直す',
    removeQuestion: '設問を削除',
    referencedQuestion: 'この設問を削除する前に、分岐ルールを更新してください。',
    sectionHasUnsavedDeletion: 'このセクションを削除する前に、設問の削除を保存してください。',
    duplicateQuestion: '設問を複製', question: '設問', addText: '自由記述の設問を追加', addQuestion: '設問を追加',
    questionType: '設問の種類', option: '選択肢', addOption: '選択肢を追加', removeOption: '選択肢を削除',
    translations: '翻訳（任意）', languages: { ja: '日本語', en: '英語' },
    types: { text: '自由記述', number: '数値', scale: '評価', date: '日付', boolean: 'はい・いいえ',
      singleChoice: '単一選択', multipleChoice: '複数選択' }, save: '下書きを保存', saved: '下書きを保存しました。',
    saving: '下書きを保存中…', unsaved: '未保存の変更があります。',
    close: 'アンケート一覧に戻る', discard: '変更を破棄して戻る', loading: '下書きを読み込み中…',
    conflict: '別の編集者が下書きを変更しました。入力内容は画面に残っています。',
    reload: '変更を破棄して再読み込み', retry: '下書きを再読み込み',
    reviewConflict: '最新の下書きを確認', reviewFailed: '最新の下書きを読み込めませんでした。',
    latest: '保存済みの最新の下書き', proposed: '編集中の下書き',
    missingQuestion: 'この設問はありません', reapply: '確認した版に自分の設問を上書き保存',
    manualReapply: '差分を確認し、保存済みの下書きを再読み込みしてから構成を編集し直してください。',
    failed: '下書きを読み込めないか、保存できませんでした。', unavailable: 'この下書きは利用できません。',
    history: '公開版', restore: 'この公開版から下書きを作成', more: '公開版をさらに表示',
    archive: '現在の下書きをアーカイブ', confirmArchive: '下書きのアーカイブを確認',
    archiveRevision: 'アーカイブする下書きの版',
    archiveNotice: '下書きを編集対象から外して保管します。公開済みの版や回答は保持されます。',
    archiving: '下書きをアーカイブしています…', cancelArchive: 'アーカイブをキャンセル',
    invalid: '保存する前に設問の制約を確認してください。', empty: '設問を追加して下書きを作成してください。',
    publish: '初回公開を確認', confirmPublish: '保存した設問を公開',
    publishNotice: '保存した設問から変更できない初回公開版を作成します。',
    cancelPublish: 'キャンセル', publishConflict: '公開状態が変更されました。一覧に戻ってアンケートを開き直してください。',
  },
} as const;

@Component({
  selector: 'app-aq-workspace-draft-editor',
  host: { '(window:beforeunload)': 'warnBeforeUnload($event)' },
  imports: [AqBranchReviewHistory, AqCommonQuestionRow, AqDesignPreview, AqWorkspaceBranchPreview, AqWorkspaceDraftOutline, CdkDrag, CdkDragHandle, CdkDropList, LucideGripVertical],
  styleUrls: ['./aq-page.css', './aq-workspace-draft-editor.css'],
  template: `
    <section class="aq-page aq-draft-editor" [attr.lang]="i18n.localeTag()">
      <button type="button" [disabled]="busy()" (click)="closed.emit()">{{ changed() ? copy().discard : copy().close }}</button>
      @if (status() !== 'unavailable') { <h2>{{ title() }}</h2> }
      @if (status() === 'loading') { <p role="status">{{ copy().loading }}</p> }
      @if (status() === 'conflict') {
        <p role="alert">{{ publishConflict() ? copy().publishConflict : copy().conflict }}</p>
        @if (!publishConflict()) {
          <div class="aq-actions">
            <button type="button" [disabled]="reviewLoading()" (click)="reviewConflict()">{{ copy().reviewConflict }}</button>
            <button type="button" [disabled]="reviewLoading()" (click)="load()">{{ copy().reload }}</button>
          </div>
          @if (reviewLoading()) { <p role="status">{{ copy().loading }}</p> }
          @if (reviewFailed()) { <p role="status">{{ copy().reviewFailed }}</p> }
          @if (conflictDraft(); as latest) {
            <section class="aq-panel">
              <h3>{{ copy().latest }} ({{ latest.revision }})</h3>
              @if (latest.sections?.length) {
                <h4>{{ copy().section }}</h4>
                <ol>
                  @for (section of latest.sections; track section.sectionKey) {
                    <li>{{ section.label }}</li>
                  }
                </ol>
              }
              @for (change of conflictChanges(); track change.key) {
                <div class="aq-management-section">
                  @if (change.saved; as field) {
                    <app-aq-common-question-row
                      [label]="copy().question + ' ' + change.position" [field]="field" [busy]="true"
                      [settingsLanguage]="i18n.locale()" />
                    <p>{{ copy().types[field.type] }}</p>
                    @if (field.constraints?.section; as section) {
                      <p>{{ copy().section }} · {{ section.label }}</p>
                    }
                    @for (language of translationLanguages; track language) {
                      @if (field.constraints?.labelTranslations?.[language]; as label) {
                        <p [attr.lang]="language">{{ label }}</p>
                      }
                    }
                    @if (field.options?.length) {
                      <ol>
                        @for (option of field.options; track option.optionKey) {
                          <li>{{ option.label }}
                            @for (language of translationLanguages; track language) {
                              @if (option.labelTranslations?.[language]; as label) {
                                <span [attr.lang]="language"> · {{ label }}</span>
                              }
                            }
                          </li>
                        }
                      </ol>
                    }
                  } @else {
                    <p>{{ copy().missingQuestion }}</p>
                  }
                  <p>{{ copy().proposed }} · {{ change.proposed?.label ?? copy().missingQuestion }}</p>
                </div>
              }
              @if (retryQuestion()) {
                <button type="button" (click)="reapplyQuestion()">{{ copy().reapply }}</button>
              } @else {
                <p>{{ copy().manualReapply }}</p>
              }
            </section>
          }
        }
      }
      @if (status() === 'failed') {
        <p role="alert">{{ copy().failed }}</p>
        @if (!readyToEdit() && !versions().items.length) { <button type="button" (click)="load()">{{ copy().retry }}</button> }
      }
      @if (status() === 'unavailable') { <p role="alert">{{ copy().unavailable }}</p> }
      @if (status() === 'saving') { <p role="status">{{ copy().saving }}</p> }
      @else if (changed() && status() !== 'conflict') { <p role="status">{{ copy().unsaved }}</p> }
      @if (status() === 'archiving') { <p role="status">{{ copy().archiving }}</p> }
      @if (saved()) { <p role="status">{{ copy().saved }}</p> }
      @if (canArchive()) {
        @if (archiveRevision(); as reviewedRevision) {
          <p>{{ copy().archiveRevision }} {{ reviewedRevision }}</p>
          <p>{{ copy().archiveNotice }}</p>
          <button type="button" (click)="archive()">{{ copy().confirmArchive }}</button>
          <button type="button" (click)="archiveRevision.set(null)">{{ copy().cancelArchive }}</button>
        } @else {
          <button type="button" (click)="reviewArchive()">{{ copy().archive }}</button>
        }
      }
      @if (revision() === 0 && versions().items.length) {
        <h3>{{ copy().history }}</h3>
        <ul class="aq-list">
          @for (version of versions().items; track version.id) {
            <li>
              <button type="button" [disabled]="busy() || status() === 'conflict'" (click)="restore(version.id)">
                {{ copy().restore }} {{ version.versionNo }}
              </button>
            </li>
          }
        </ul>
        @if (versions().nextCursor; as cursor) {
          <button type="button" [disabled]="busy() || status() === 'conflict'" (click)="loadVersions(cursor)">{{ copy().more }}</button>
        }
      } @else if (readyToEdit()) {
        <div class="aq-authoring-layout">
          @if (fields().length || sections().length) {
            <app-aq-workspace-draft-outline
              [fields]="fields()" [sections]="sections()"
              (questionSelected)="focusQuestion($event)" (sectionSelected)="focusSection($event)" />
          }
          <form (submit)="save($event)">
            <fieldset [disabled]="editingBlocked()">
              <div class="aq-actions">
                <button type="button" [disabled]="!undoStack().length" (click)="undo()">{{ copy().undo }}</button>
                <button type="button" [disabled]="!redoStack().length" (click)="redo()">{{ copy().redo }}</button>
              </div>
              <div class="aq-actions aq-authoring-tools">
                <label>{{ copy().questionType }}
                  <select #questionTypePicker [value]="questionType()" (change)="questionType.set($any($event.target).value)">
                    @for (type of questionTypes; track type) { <option [value]="type">{{ copy().types[type] }}</option> }
                  </select>
                </label>
                <button type="button" [disabled]="questionLimitReached()" (click)="addQuestion()">
                  {{ questionType() === 'text' ? copy().addText : copy().addQuestion }}
                </button>
                <button type="button" [disabled]="sections().length >= 200" (click)="addSection()">{{ copy().addSection }}</button>
                <button type="submit" [disabled]="busy() || !changed() || invalid()">{{ copy().save }}</button>
              </div>
              @if (invalid()) { <p role="status">{{ copy().invalid }}</p> }
              @for (section of sections(); track section.sectionKey; let sectionIndex = $index) {
                <section class="aq-management-section aq-section-card">
                  <h3 #sectionHeading tabindex="-1">{{ copy().section }} {{ sectionIndex + 1 }}</h3>
                  <label>{{ copy().section }} {{ sectionIndex + 1 }}
                    <input #sectionLabel maxlength="1000" [value]="section.label" (input)="renameSection(section, $any($event.target).value)">
                  </label>
                  <div class="aq-actions">
                    <button #sectionUp type="button" [disabled]="$first"
                      [attr.aria-label]="copy().section + ' ' + (sectionIndex + 1) + ' ' + copy().moveUp"
                      (click)="moveSection(sectionIndex, -1, sectionUp, sectionDown)">{{ copy().moveUp }}</button>
                    <button #sectionDown type="button" [disabled]="$last"
                      [attr.aria-label]="copy().section + ' ' + (sectionIndex + 1) + ' ' + copy().moveDown"
                      (click)="moveSection(sectionIndex, 1, sectionDown, sectionUp)">{{ copy().moveDown }}</button>
                    <button type="button" [disabled]="sectionUsed(section.sectionKey) || sectionHasUnsavedDeletion(section.sectionKey)"
                      [attr.aria-label]="copy().removeSection + ' ' + (sectionIndex + 1)"
                      (click)="removeSection(section.sectionKey)">{{ copy().removeSection }}</button>
                  </div>
                  @if (sectionUsed(section.sectionKey)) { <p class="aq-meta">{{ copy().sectionEmpty }}</p> }
                  @else if (sectionHasUnsavedDeletion(section.sectionKey)) { <p class="aq-meta">{{ copy().sectionHasUnsavedDeletion }}</p> }
                  <details>
                    <summary>{{ copy().translations }}</summary>
                    @for (language of translationLanguages; track language) {
                      <label>{{ copy().section }} {{ sectionIndex + 1 }} ({{ copy().languages[language] }})
                        <input maxlength="1000" [attr.lang]="language" [value]="section.labelTranslations?.[language] ?? ''"
                          (input)="translateSection(section, language, $any($event.target).value)">
                      </label>
                    }
                  </details>
                </section>
              }
              @if (incompleteSections()) { <p role="status">{{ copy().sectionIncomplete }}</p> }
              <div cdkDropList [cdkDropListData]="fields()" [cdkDropListDisabled]="editingBlocked()"
                (cdkDropListDropped)="dropQuestion($event)">
                @for (field of fields(); track field.fieldKey; let index = $index) {
                  <section class="aq-management-section aq-question-card" cdkDrag [cdkDragData]="field.fieldKey">
                    <h3 #questionHeading tabindex="-1">{{ copy().question }} {{ index + 1 }}</h3>
                    <span cdkDragHandle class="aq-drag-handle" aria-hidden="true">
                      <svg lucideGripVertical width="20" height="20" aria-hidden="true"></svg>
                    </span>
                    <div class="aq-actions">
                      <button #up type="button" [disabled]="!canMoveQuestion(index, index - 1)"
                        [attr.aria-label]="copy().question + ' ' + (index + 1) + ' ' + copy().moveUp"
                        (click)="moveQuestion(field.fieldKey, -1, up, down)">{{ copy().moveUp }}</button>
                      <button #down type="button" [disabled]="!canMoveQuestion(index, index + 1)"
                        [attr.aria-label]="copy().question + ' ' + (index + 1) + ' ' + copy().moveDown"
                        (click)="moveQuestion(field.fieldKey, 1, down, up)">{{ copy().moveDown }}</button>
                      <button type="button" [disabled]="questionLimitReached()"
                        [attr.aria-label]="copy().duplicateQuestion + ' ' + (index + 1)"
                        (click)="duplicateQuestion(field.fieldKey)">{{ copy().duplicateQuestion }}</button>
                      <button type="button" [disabled]="branchReferencedQuestions().has(field.fieldKey)"
                        [attr.aria-label]="copy().removeQuestion + ' ' + (index + 1)"
                        (click)="removeQuestion(field.fieldKey)">{{ copy().removeQuestion }}</button>
                    </div>
                    @if (branchReferencedQuestions().has(field.fieldKey)) { <p class="aq-meta">{{ copy().referencedQuestion }}</p> }
                    <app-aq-common-question-row [label]="copy().question + ' ' + (index + 1)"
                      [field]="field" [busy]="editingBlocked()" [settingsLanguage]="i18n.locale()"
                      (labelChanged)="rename(field.fieldKey, $event)" (settingChanged)="setQuestionSetting(field.fieldKey, $event)" />
                    <p class="aq-meta">{{ copy().types[field.type] }}</p>
                    @if (sections().length) {
                      <label>{{ copy().question }} {{ index + 1 }} · {{ copy().section }}
                        <select (change)="assignSection(field, $any($event.target).value)">
                          <option value="" [selected]="!field.constraints?.section">{{ copy().unsectioned }}</option>
                          @for (section of sections(); track section.sectionKey; let sectionIndex = $index) {
                            <option [value]="section.sectionKey" [selected]="field.constraints?.section?.sectionKey === section.sectionKey">
                              {{ section.label || copy().section + ' ' + (sectionIndex + 1) }}
                            </option>
                          }
                        </select>
                      </label>
                    }
                    @if (field.type === 'singleChoice' || field.type === 'multipleChoice') {
                      <div cdkDropList [cdkDropListData]="field.options ?? []" [cdkDropListDisabled]="editingBlocked()"
                        (cdkDropListDropped)="dropOption(field.fieldKey, $event)">
                        @for (option of field.options; track option.optionKey; let optionIndex = $index) {
                          <div cdkDrag [cdkDragData]="option.optionKey">
                            <span cdkDragHandle class="aq-drag-handle" aria-hidden="true">
                              <svg lucideGripVertical width="20" height="20" aria-hidden="true"></svg>
                            </span>
                            <label>{{ copy().option }} {{ optionIndex + 1 }}
                              <input type="text" maxlength="1000" [value]="option.label"
                                (input)="renameOption(field.fieldKey, option.optionKey, $any($event.target).value)">
                            </label>
                            <button type="button" [disabled]="!canRemoveOption(field)"
                              [attr.aria-label]="copy().removeOption + ' ' + (optionIndex + 1)"
                              (click)="removeOption(field.fieldKey, option.optionKey)">{{ copy().removeOption }}</button>
                            <button #optionUp type="button" [disabled]="$first"
                              [attr.aria-label]="copy().question + ' ' + (index + 1) + ' ' + copy().option + ' ' + (optionIndex + 1) + ' ' + copy().moveUp"
                              (click)="moveOption(field.fieldKey, option.optionKey, -1, optionUp, optionDown)">{{ copy().moveUp }}</button>
                            <button #optionDown type="button" [disabled]="$last"
                              [attr.aria-label]="copy().question + ' ' + (index + 1) + ' ' + copy().option + ' ' + (optionIndex + 1) + ' ' + copy().moveDown"
                              (click)="moveOption(field.fieldKey, option.optionKey, 1, optionDown, optionUp)">{{ copy().moveDown }}</button>
                          </div>
                        }
                      </div>
                      <button type="button" [disabled]="(field.options?.length ?? 0) >= 100"
                        (click)="addOption(field.fieldKey)">{{ copy().addOption }}</button>
                    }
                    <details>
                      <summary>{{ copy().translations }}</summary>
                      @for (language of translationLanguages; track language) {
                        <label>{{ copy().question }} {{ index + 1 }} ({{ copy().languages[language] }})
                          <input type="text" [attr.lang]="language" maxlength="1000"
                            [attr.data-question-translation]="language" [value]="field.constraints?.labelTranslations?.[language] ?? ''"
                            (input)="translateQuestion(field.fieldKey, language, $any($event.target).value)">
                        </label>
                      }
                      @for (option of field.options; track option.optionKey; let optionIndex = $index) {
                        @for (language of translationLanguages; track language) {
                          <label>{{ copy().option }} {{ optionIndex + 1 }} ({{ copy().languages[language] }})
                            <input type="text" [attr.lang]="language" maxlength="1000"
                              [attr.data-option-translation]="language" [value]="option.labelTranslations?.[language] ?? ''"
                              (input)="translateOption(field.fieldKey, option.optionKey, language, $any($event.target).value)">
                          </label>
                        }
                      }
                    </details>
                  </section>
                } @empty { <p>{{ copy().empty }}</p> }
              </div>
              @if (fields().length && !questionLimitReached()) {
                <button type="button" (click)="questionTypePicker.focus()">{{ copy().chooseNewQuestion }}</button>
              }
            </fieldset>
          </form>
        </div>
        @if (fields().length) {
          <app-aq-design-preview [formId]="formId()" [title]="title()" [persistedDescription]="description()"
            [fields]="fields()" [interactive]="true" />
        }
        @if (revision(); as savedRevision) {
          <app-aq-workspace-branch-preview [designer]="true" [formId]="formId()" [revision]="savedRevision" [fields]="fields()"
            [rules]="branchRules()" [disabled]="status() !== 'ready' || changed()"
            (save)="saveBranchRules($event)" (accessLost)="fail($event)" />
        }
        @if (canPublish()) {
          @if (confirmingPublish()) {
            <p>{{ copy().publishNotice }}</p>
            @for (page of publicationPages(); track page.start) {
              @if (page.section; as section) {
                <h3>{{ section.labelTranslations?.[i18n.locale()] ?? section.label }}</h3>
              }
              <ol [start]="page.start + 1">
                @for (field of page.fields; track field.fieldKey) {
                  <li>{{ field.constraints?.labelTranslations?.[i18n.locale()] ?? field.label }}</li>
                }
              </ol>
            }
            <div class="aq-actions">
              <button type="button" [disabled]="busy()" (click)="publish()">{{ copy().confirmPublish }}</button>
              <button type="button" [disabled]="busy()" (click)="confirmingPublish.set(false)">{{ copy().cancelPublish }}</button>
            </div>
          } @else {
            <button type="button" [disabled]="busy()" (click)="confirmingPublish.set(true)">{{ copy().publish }}</button>
          }
        }
      }
      @for (form of branchReviewForms(); track form.id) {
        <app-aq-branch-review-history [formId]="form.id"
          [freezeRevision]="status() === 'ready' && !changed() && branchRules().length ? revision() : null" />
      }
    </section>
  `,
})
export class AqWorkspaceDraftEditor implements OnInit {
  readonly formId = input.required<string>();
  readonly title = input.required<string>();
  readonly description = input<string | null>(null);
  readonly formVersionNo = input<number>();
  readonly canPublishFirstVersion = input(false);
  readonly closed = output();
  readonly published = output<number>();
  protected readonly i18n = inject(I18nService);
  protected readonly copy = computed(() => labels[this.i18n.locale()]);
  private readonly api = inject(AqApi);
  private readonly destroy = inject(DestroyRef);
  private readonly injector = inject(Injector);
  private readonly path = computed(() => 'forms/' + aqSegment(this.formId()));
  protected readonly status = signal<DraftStatus>('loading');
  protected readonly busy = computed(() => ['loading', 'saving', 'publishing', 'archiving'].includes(this.status()));
  protected readonly editingBlocked = computed(() => ['loading', 'publishing', 'archiving', 'conflict', 'unavailable'].includes(this.status()));
  private autosaveTimer: ReturnType<typeof setTimeout> | undefined;
  private readonly draftContent = signal<DraftContent>({ fields: [], sections: [] });
  protected readonly fields = computed(() => this.draftContent().fields);
  private readonly questionTypePicker = viewChild<ElementRef<HTMLSelectElement>>('questionTypePicker');
  private readonly questionHeadings = viewChildren<ElementRef<HTMLHeadingElement>>('questionHeading');
  private readonly sectionHeadings = viewChildren<ElementRef<HTMLHeadingElement>>('sectionHeading');
  private readonly sectionLabels = viewChildren<ElementRef<HTMLInputElement>>('sectionLabel');
  protected readonly publicationPages = computed(() => surveyPages(this.fields()));
  protected readonly sections = computed(() => this.draftContent().sections);
  protected readonly undoStack = signal<DraftContent[]>([]);
  protected readonly redoStack = signal<DraftContent[]>([]);
  private hasSavedSections = false;
  private savedContent: DraftContent = { fields: [], sections: [] };
  private savedQuestions: DraftQuestion[] = [];
  protected readonly incompleteSections = computed(() => this.sections().some(section =>
    !section.label.trim() || !this.sectionUsed(section.sectionKey)));
  protected readonly questionLimitReached = computed(() => this.fields().length >= QUESTION_LIMIT);
  protected readonly questionType = signal<SurveyField['type']>('text');
  protected readonly questionTypes = Object.keys(labels.en.types) as SurveyField['type'][];
  protected readonly translationLanguages = ['ja', 'en'] as const;
  protected readonly revision = signal<number | null>(null);
  private readonly archiveEnabled = signal(false);
  protected readonly archiveRevision = signal<number | null>(null);
  protected readonly canArchive = computed(() =>
    this.archiveEnabled() && (this.revision() ?? 0) > 0 && this.status() === 'ready' && !this.changed());
  protected readonly branchRules = signal<readonly AqDraftBranchRule[]>([]);
  protected readonly branchReferencedQuestions = computed(() => branchReferencedQuestionKeys(this.fields(), this.branchRules()));
  protected readonly versions = signal<Page<SurveyVersion>>({ items: [] });
  private readonly historyLoaded = signal(false);
  protected readonly readyToEdit = computed(() =>
    (this.revision() ?? 0) > 0 || (this.revision() === 0 && this.historyLoaded() && !this.versions().items.length));
  protected readonly changed = signal(false);
  protected readonly saved = signal(false);
  protected readonly invalid = computed(() => this.fields().some(field => !validQuestionSettings(field)));
  protected readonly confirmingPublish = signal(false);
  protected readonly publishConflict = signal(false);
  protected readonly reviewLoading = signal(false);
  protected readonly reviewFailed = signal(false);
  protected readonly conflictDraft = signal<QuestionDraft | null>(null);
  protected readonly conflictChanges = computed(() => {
    const draft = this.conflictDraft();
    if (!draft) return [];
    const proposal = new Map(this.fields().map((field, index) => [field.fieldKey, { field, index }]));
    const changes = draft.questions.flatMap<ConflictChange>(({ field }, index) => {
      const local = proposal.get(field.fieldKey);
      proposal.delete(field.fieldKey);
      return local && local.index === index && JSON.stringify(local.field) === JSON.stringify(field)
        ? [] : [{ key: field.fieldKey, position: index + 1, saved: field, proposed: local?.field }];
    });
    for (const { field, index } of proposal.values()) {
      changes.push({ key: field.fieldKey, position: index + 1, saved: null, proposed: field });
    }
    return changes;
  });
  protected readonly retryQuestion = computed(() => {
    const draft = this.conflictDraft();
    if (!draft || this.invalid()) return undefined;
    const proposal = this.singleQuestionChange(this.fields(), this.sections());
    const latest = draft.questions.find(({ field }) => field.fieldKey === proposal?.field.fieldKey);
    if (!proposal || !latest || !(latest.versionNo > 0)) return undefined;
    const { field } = proposal;
    const latestOptions = latest.field.options ?? [];
    const proposedOptions = field.options ?? [];
    if (latest.field.type !== field.type || latestOptions.length !== proposedOptions.length ||
        latestOptions.some((option, index) => option.optionKey !== proposedOptions[index].optionKey) ||
        JSON.stringify(latest.field.constraints?.section) !== JSON.stringify(field.constraints?.section)) {
      return undefined;
    }
    return { field, expectedVersionNo: latest.versionNo };
  });
  protected readonly branchReviewForms = computed(() => this.status() === 'unavailable' ? [] : [{ id: this.formId() }]);
  protected readonly canPublish = computed(() => this.canPublishFirstVersion() && this.formVersionNo() === 1 &&
    (this.revision() ?? 0) > 0 && !this.changed() && this.archiveRevision() === null &&
    !this.branchRules().length && !this.incompleteSections() && this.status() !== 'conflict' && !this.invalid() &&
    this.fields().length > 0 && this.fields().every(field => field.label.trim() &&
      !field.options?.some(option => !option.label.trim())));

  hasUnsavedChanges(): boolean {
    return this.changed();
  }

  protected warnBeforeUnload(event: BeforeUnloadEvent): void {
    if (!this.hasUnsavedChanges()) return;
    event.preventDefault();
    event.returnValue = '';
  }

  ngOnInit(): void {
    this.destroy.onDestroy(() => this.cancelAutosave());
    this.load();
  }

  protected load(): void {
    this.cancelAutosave();
    this.conflictDraft.set(null);
    this.reviewFailed.set(false);
    this.resetEditHistory();
    this.status.set('loading');
    this.revision.set(null);
    this.archiveEnabled.set(false);
    this.archiveRevision.set(null);
    this.branchRules.set([]);
    this.versions.set({ items: [] });
    this.historyLoaded.set(false);
    this.draftContent.set({ fields: [], sections: [] });
    this.changed.set(false);
    this.saved.set(false);
    this.confirmingPublish.set(false);
    this.api.read<QuestionDraft>(this.path() + '/question-draft').pipe(takeUntilDestroyed(this.destroy)).subscribe({
      next: draft => {
        this.receive(draft);
        if (draft.revision === 0) this.loadVersions();
      },
      error: error => this.fail(error),
    });
  }

  protected reviewConflict(): void {
    if (this.status() !== 'conflict' || this.publishConflict() || this.reviewLoading()) return;
    this.reviewLoading.set(true);
    this.reviewFailed.set(false);
    this.conflictDraft.set(null);
    this.api.read<QuestionDraft>(this.path() + '/question-draft')
      .pipe(takeUntilDestroyed(this.destroy)).subscribe({
        next: draft => {
          this.reviewLoading.set(false);
          this.conflictDraft.set(draft);
        },
        error: error => {
          this.reviewLoading.set(false);
          if (error instanceof HttpErrorResponse && [401, 403, 404].includes(error.status)) {
            this.fail(error);
          } else {
            this.reviewFailed.set(true);
          }
        },
      });
  }

  protected reapplyQuestion(): void {
    const draft = this.conflictDraft();
    const proposal = this.retryQuestion();
    if (!draft || !proposal || this.status() !== 'conflict') return;
    this.conflictDraft.set(null);
    this.resetEditHistory();
    this.receive(draft);
    const { field } = proposal;
    this.applyEdit({ sections: this.sections(), fields: this.fields().map(item => item.fieldKey === field.fieldKey ? field : item) });
    this.write(proposal, field.fieldKey);
  }

  protected loadVersions(cursor?: string): void {
    this.status.set('loading');
    this.api.read<Page<SurveyVersion>>(this.path() + '/versions', cursor ? { cursor } : {})
      .pipe(takeUntilDestroyed(this.destroy)).subscribe({
        next: page => {
          this.versions.set(cursor ? { ...page, items: [...this.versions().items, ...page.items] } : page);
          this.historyLoaded.set(true);
          this.status.set('ready');
        },
        error: error => this.fail(error),
      });
  }

  protected restore(versionId: string): void {
    if (this.revision() !== 0 || !this.versions().items.some(version => version.id === versionId)) return;
    this.write({ expectedVersionNo: 0, restoreFromVersionId: versionId });
  }

  protected reviewArchive(): void {
    if (!this.canArchive()) return;
    this.confirmingPublish.set(false);
    this.archiveRevision.set(this.revision());
  }

  protected archive(): void {
    const expectedVersionNo = this.archiveRevision();
    if (!this.canArchive() || expectedVersionNo === null || expectedVersionNo !== this.revision()) return;

    this.cancelAutosave();
    this.archiveRevision.set(null);
    this.status.set('archiving');
    this.saved.set(false);
    this.api.command<QuestionDraft>('PUT', this.path() + '/question-draft', { expectedVersionNo, archive: true })
      .pipe(takeUntilDestroyed(this.destroy)).subscribe({
        next: draft => {
          if (draft.revision !== 0 || draft.questions.length) {
            this.fail(null);
            return;
          }
          this.resetEditHistory();
          this.receive(draft);
          this.loadVersions();
        },
        error: error => this.fail(error),
      });
  }

  protected addQuestion(): void {
    if (this.questionLimitReached()) return;
    const type = this.questionType();
    const field: SurveyField = { fieldKey: createLocalOpaqueId('question'), label: '', type, required: false };
    if (type === 'scale') field.constraints = { minimum: 1, maximum: 5, step: 1 };
    if (type === 'singleChoice' || type === 'multipleChoice') {
      field.options = [{ optionKey: createLocalOpaqueId('option'), label: '' }];
    }
    if (this.update(fields => this.orderBySection([...fields, field], this.sections()))) {
      afterNextRender(() => this.focusQuestion(field.fieldKey), { injector: this.injector });
    }
  }

  protected focusQuestion(fieldKey: string): void {
    const index = this.fields().findIndex(field => field.fieldKey === fieldKey);
    this.questionHeadings()[index]?.nativeElement.focus();
  }

  protected focusSection(sectionKey: string): void {
    const index = this.sections().findIndex(section => section.sectionKey === sectionKey);
    this.sectionHeadings()[index]?.nativeElement.focus();
  }

  protected removeQuestion(fieldKey: string): void {
    if (this.branchReferencedQuestions().has(fieldKey)) return;
    const fields = this.fields();
    const position = fields.findIndex(field => field.fieldKey === fieldKey);
    if (position === -1 || !this.update(current => current.filter(field => field.fieldKey !== fieldKey))) return;

    const neighbor = fields[position + 1] ?? fields[position - 1];
    afterNextRender(() => {
      if (neighbor) this.focusQuestion(neighbor.fieldKey);
      else this.questionTypePicker()?.nativeElement.focus();
    }, { injector: this.injector });
  }

  protected duplicateQuestion(fieldKey: string): void {
    if (this.questionLimitReached()) return;
    this.update(fields => duplicateSurveyQuestion(fields, fieldKey));
  }

  protected addOption(fieldKey: string): void {
    this.updateOptions(fieldKey, options => options.length < 100
      ? [...options, { optionKey: createLocalOpaqueId('option'), label: '' }] : options);
  }

  protected renameOption(fieldKey: string, optionKey: string, label: string): void {
    this.updateOptions(fieldKey, options => options.map(option => option.optionKey === optionKey ? { ...option, label } : option));
  }

  protected canRemoveOption(field: SurveyField): boolean {
    return (field.options?.length ?? 0) > Math.max(1, field.constraints?.minChoices ?? 0, field.constraints?.maxChoices ?? 0);
  }

  protected removeOption(fieldKey: string, optionKey: string): void {
    this.updateOptions(fieldKey, (options, field) => this.canRemoveOption(field)
      ? options.filter(option => option.optionKey !== optionKey) : options);
  }

  protected moveOption(fieldKey: string, optionKey: string, offset: -1 | 1,
                       trigger: HTMLButtonElement, opposite: HTMLButtonElement): void {
    const moved = this.updateOptions(fieldKey, options => {
      const index = options.findIndex(option => option.optionKey === optionKey);
      return reordered(options, index, index + offset);
    });
    if (moved) restoreReorderFocus(trigger, opposite, this.injector);
  }

  protected dropOption(fieldKey: string, event: CdkDragDrop<ChoiceOptions, ChoiceOptions, string>): void {
    if (!event.isPointerOverContainer || event.previousContainer !== event.container) return;
    this.updateOptions(fieldKey, options => reordered(
      options, options.findIndex(option => option.optionKey === event.item.data), event.currentIndex));
  }

  private updateOptions(fieldKey: string, update: (options: ChoiceOptions, field: SurveyField) => ChoiceOptions): boolean {
    return this.update(fields => fields.map(field => {
      if (field.fieldKey !== fieldKey || (field.type !== 'singleChoice' && field.type !== 'multipleChoice')) return field;
      const current = field.options ?? [];
      const next = update(current, field);
      return next.length === current.length && next.every((option, index) => option === current[index])
        ? field : { ...field, options: next };
    }));
  }

  protected rename(fieldKey: string, label: string): void {
    this.update(fields => fields.map(field => field.fieldKey === fieldKey ? { ...field, label } : field));
  }

  protected translateQuestion(fieldKey: string, locale: AppLocale, label: string): void {
    this.update(fields => fields.map(field =>
      field.fieldKey === fieldKey ? updateQuestionLabelTranslation(field, locale, label) : field));
  }

  protected translateOption(fieldKey: string, optionKey: string, locale: AppLocale, label: string): void {
    this.updateOptions(fieldKey, options => options.map(option => option.optionKey === optionKey ? {
      ...option, labelTranslations: updateLabelTranslation(option.labelTranslations, locale, label),
    } : option));
  }

  protected setQuestionSetting(fieldKey: string, change: AqQuestionSettingChange): void {
    this.update(fields => fields.map(field => field.fieldKey === fieldKey ? applyQuestionSetting(field, change) : field));
  }

  protected save(event: Event): void {
    event.preventDefault();
    this.persistDraft();
  }

  protected saveBranchRules(rules: readonly AqDraftBranchRule[] | null): void {
    const expectedVersionNo = this.revision();
    if (!expectedVersionNo || this.status() !== 'ready' || this.changed()) return;
    const { fields, sections } = this.draftContent();
    this.write({ expectedVersionNo, fields, ...(sections.length ? { sections } : {}), branch: { rules } });
  }

  private persistDraft(): void {
    const expectedVersionNo = this.revision();
    if (expectedVersionNo === null || !this.readyToEdit() || !this.changed() || this.invalid()) return;
    const { fields, sections } = this.draftContent();
    const singleQuestion = this.singleQuestionChange(fields, sections);
    if (singleQuestion) {
      this.write({ field: singleQuestion.field, expectedVersionNo: singleQuestion.versionNo }, singleQuestion.field.fieldKey);
      return;
    }

    this.write({ expectedVersionNo, fields, ...(sections.length || this.hasSavedSections ? { sections } : {}) });
  }

  private singleQuestionChange(fields: SurveyField[], sections: SurveySection[]): DraftQuestion | undefined {
    const savedFields = this.savedContent.fields;
    if (JSON.stringify(sections) !== JSON.stringify(this.savedContent.sections) || fields.length !== savedFields.length ||
        fields.some((field, index) => field.fieldKey !== savedFields[index].fieldKey)) return undefined;

    const changed = fields.filter((field, index) => field !== savedFields[index] &&
      JSON.stringify(field) !== JSON.stringify(savedFields[index]));
    if (changed.length !== 1) return undefined;
    const [field] = changed;
    const index = fields.indexOf(field);
    const versionNo = this.savedQuestions[index]?.versionNo;
    if (!(versionNo > 0) ||
        JSON.stringify(field.constraints?.section) !== JSON.stringify(savedFields[index].constraints?.section)) return undefined;

    return { field, versionNo };
  }

  private hasOtherDraftChanges(draft: QuestionDraft, editedFieldKey: string): boolean {
    return draft.questions.length !== this.savedQuestions.length ||
      draft.questions.some(({ field, versionNo }, index) => {
        const previous = this.savedQuestions[index];
        return field.fieldKey !== previous.field.fieldKey ||
          (field.fieldKey !== editedFieldKey && versionNo !== previous.versionNo);
      }) ||
      JSON.stringify(draft.sections ?? []) !== JSON.stringify(this.savedContent.sections);
  }

  protected publish(): void {
    const expectedDraftRevision = this.revision();
    if (!this.canPublish() || !this.confirmingPublish() || this.busy() || expectedDraftRevision === null) return;
    this.status.set('publishing');
    this.confirmingPublish.set(false);
    this.saved.set(false);
    this.api.command<SurveyVersion>('POST', this.path() + '/versions', {
      action: 'publish', expectedVersionNo: this.formVersionNo(), expectedDraftRevision,
    }).pipe(takeUntilDestroyed(this.destroy)).subscribe({
      next: version => {
        this.resetEditHistory();
        this.published.emit(version.versionNo);
      },
      error: error => {
        if (error instanceof HttpErrorResponse && error.status === 409) this.publishConflict.set(true);
        this.fail(error);
      },
    });
  }

  protected moveQuestion(fieldKey: string, offset: -1 | 1, trigger: HTMLButtonElement, opposite: HTMLButtonElement): void {
    const index = this.fields().findIndex(field => field.fieldKey === fieldKey);
    if (this.reorderQuestion(index, index + offset)) {
      restoreReorderFocus(trigger, opposite, this.injector);
    }
  }

  protected dropQuestion(event: CdkDragDrop<SurveyField[], SurveyField[], string>): void {
    if (event.previousContainer !== event.container) return;
    const index = this.fields().findIndex(field => field.fieldKey === event.item.data);
    this.reorderQuestion(index, event.currentIndex);
  }

  protected canMoveQuestion(from: number, destination: number): boolean {
    const fields = this.fields();
    return !!fields[destination] &&
      fields[from]?.constraints?.section?.sectionKey === fields[destination].constraints?.section?.sectionKey;
  }

  private reorderQuestion(from: number, destination: number): boolean {
    if (this.editingBlocked() || !this.readyToEdit()) return false;
    const fields = this.fields();
    if (!this.canMoveQuestion(from, destination)) return false;
    const next = reordered(fields, from, destination);
    if (next === fields) return false;
    this.update(() => next);
    return true;
  }

  protected addSection(): void {
    if (this.sections().length >= 200) return;
    const section = { sectionKey: createLocalOpaqueId('section'), label: '' };
    if (this.updateContent({ fields: this.fields(), sections: [...this.sections(), section] })) {
      afterNextRender(() => {
        const index = this.sections().findIndex(item => item.sectionKey === section.sectionKey);
        this.sectionLabels()[index]?.nativeElement.focus();
      }, { injector: this.injector });
    }
  }

  protected sectionUsed(sectionKey: string): boolean {
    return this.fields().some(field => field.constraints?.section?.sectionKey === sectionKey);
  }

  protected sectionHasUnsavedDeletion(sectionKey: string): boolean {
    return this.savedQuestions.some(({ field }) => field.constraints?.section?.sectionKey === sectionKey
      && !this.fields().some(current => current.fieldKey === field.fieldKey));
  }

  protected removeSection(sectionKey: string): void {
    if (this.sectionUsed(sectionKey) || this.sectionHasUnsavedDeletion(sectionKey)) return;
    this.updateContent({ fields: this.fields(), sections: this.sections().filter(section => section.sectionKey !== sectionKey) });
  }

  protected renameSection(section: SurveySection, label: string): void {
    if (section.label !== label) this.updateSection({ ...section, label });
  }

  protected translateSection(section: SurveySection, locale: AppLocale, label: string): void {
    this.updateSection({ ...section, labelTranslations: updateLabelTranslation(section.labelTranslations, locale, label) });
  }

  private updateSection(section: SurveySection): void {
    const sections = this.sections().map(item => item.sectionKey === section.sectionKey ? section : item);
    const fields = this.fields().map(field => field.constraints?.section?.sectionKey === section.sectionKey
      ? { ...field, constraints: { ...field.constraints, section } } : field);
    this.updateContent({ fields, sections });
  }

  protected moveSection(index: number, offset: -1 | 1, trigger: HTMLButtonElement, opposite: HTMLButtonElement): void {
    const sections = reordered(this.sections(), index, index + offset);
    if (sections !== this.sections() && this.updateContent({ sections, fields: this.orderBySection(this.fields(), sections) })) {
      restoreReorderFocus(trigger, opposite, this.injector);
    }
  }

  protected assignSection(field: SurveyField, sectionKey: string): void {
    const section = this.sections().find(item => item.sectionKey === sectionKey);
    if (field.constraints?.section === section) return;
    const current = this.fields().filter(item => item.fieldKey !== field.fieldKey);
    const moved = { ...field, constraints: { ...field.constraints, section } };
    this.update(() => this.orderBySection([...current, moved], this.sections()));
  }

  private orderBySection(fields: SurveyField[], sections: SurveySection[]): SurveyField[] {
    const index = new Map(sections.map((section, position) => [section.sectionKey, position]));
    return [...fields].sort((a, b) =>
      (index.get(a.constraints?.section?.sectionKey ?? '') ?? -1) -
      (index.get(b.constraints?.section?.sectionKey ?? '') ?? -1));
  }

  protected undo(): void {
    this.restoreEdit(this.undoStack, this.redoStack);
  }

  protected redo(): void {
    this.restoreEdit(this.redoStack, this.undoStack);
  }

  private restoreEdit(source: WritableSignal<DraftContent[]>, destination: WritableSignal<DraftContent[]>): void {
    const history = source();
    const snapshot = history.at(-1);
    if (!snapshot || this.editingBlocked() || !this.readyToEdit()) return;
    destination.update(items => [...items, this.draftContent()]);
    source.set(history.slice(0, -1));
    this.applyEdit(snapshot);
  }

  private resetEditHistory(): void {
    this.undoStack.set([]);
    this.redoStack.set([]);
  }

  private update(change: (fields: SurveyField[]) => SurveyField[]): boolean {
    const current = this.fields();
    const next = change(current);
    if (next.length === current.length && next.every((item, index) => item === current[index])) return false;
    return this.updateContent({ fields: next, sections: this.sections() });
  }

  private updateContent(next: DraftContent): boolean {
    if (this.editingBlocked() || !this.readyToEdit()) return false;
    this.undoStack.update(items => [...items.slice(1 - QUESTION_HISTORY_LIMIT), this.draftContent()]);
    this.redoStack.set([]);
    this.applyEdit(next);
    return true;
  }

  private applyEdit(content: DraftContent): void {
    this.draftContent.set(content);
    this.confirmingPublish.set(false);
    this.archiveRevision.set(null);
    this.changed.set(true);
    this.saved.set(false);
    this.scheduleAutosave();
  }

  private scheduleAutosave(): void {
    this.cancelAutosave();
    this.autosaveTimer = setTimeout(() => {
      this.autosaveTimer = undefined;
      this.persistDraft();
    }, DRAFT_AUTOSAVE_DELAY_MS);
  }

  private cancelAutosave(): void {
    clearTimeout(this.autosaveTimer);
    this.autosaveTimer = undefined;
  }

  private write(body: unknown, editedFieldKey?: string): void {
    if (this.busy() || this.status() === 'conflict') return;
    this.cancelAutosave();
    this.archiveRevision.set(null);
    const submitted = this.draftContent();
    this.status.set('saving');
    this.saved.set(false);
    const path = this.path() + '/question-draft';
    const operation = editedFieldKey
      ? this.api.command<QuestionDraft>('PATCH', path + '/questions', body)
      : this.api.command<QuestionDraft>('PUT', path, body);
    operation
      .pipe(takeUntilDestroyed(this.destroy)).subscribe({
        next: draft => {
          const otherChanges = editedFieldKey !== undefined && this.hasOtherDraftChanges(draft, editedFieldKey);
          if (otherChanges) this.resetEditHistory();
          if (this.draftContent() !== submitted) {
            if (otherChanges) {
              this.cancelAutosave();
              this.status.set('conflict');
              return;
            }
            this.branchRules.set(draft.branch?.rules ?? []);
            this.savedContent = submitted;
            this.savedQuestions = draft.questions;
            this.hasSavedSections = !!draft.sections?.length;
            this.archiveEnabled.set(draft.archiveEnabled === true);
            this.revision.set(draft.revision);
            this.status.set('ready');
            this.scheduleAutosave();
            return;
          }
          this.receive(draft);
          this.saved.set(true);
        },
        error: error => {
          this.cancelAutosave();
          this.fail(error);
        },
      });
  }

  private receive(draft: QuestionDraft): void {
    this.archiveEnabled.set(draft.archiveEnabled === true);
    this.archiveRevision.set(null);
    this.branchRules.set(draft.branch?.rules ?? []);
    this.revision.set(draft.revision);
    this.hasSavedSections = !!draft.sections?.length;
    this.savedContent = { fields: draft.questions.map(question => question.field), sections: draft.sections ?? [] };
    this.savedQuestions = draft.questions;
    this.draftContent.set(this.savedContent);
    this.changed.set(false);
    this.status.set('ready');
  }

  protected fail(error: unknown): void {
    if (error instanceof HttpErrorResponse) {
      if ([401, 403, 404].includes(error.status)) {
        this.resetEditHistory();
        this.conflictDraft.set(null);
        this.revision.set(null);
        this.branchRules.set([]);
        this.savedContent = { fields: [], sections: [] };
        this.savedQuestions = [];
        this.draftContent.set(this.savedContent);
        this.versions.set({ items: [] });
        this.changed.set(false);
        this.status.set('unavailable');
        return;
      }
      if (error.status === 409) {
        this.status.set('conflict');
        return;
      }
    }
    this.status.set('failed');
  }
}
