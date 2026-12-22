import { afterNextRender, Component, DestroyRef, ElementRef, Injector, computed, inject, signal, viewChild } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { HttpErrorResponse } from '@angular/common/http';
import { ActivatedRoute } from '@angular/router';
import { distinctUntilChanged, map } from 'rxjs';
import { AnswerValue, AqApi, aqSegment, PublicSurvey, PublicSurveyAttempt, ReceptionReason, Submission, SurveyField, SurveyLabelTranslations } from './aq-api';
import { I18nService } from '../../core/i18n/i18n.service';
import { CoglatasThemeToggleComponent } from '../../shared/theme/coglatas-theme-toggle/coglatas-theme-toggle.component';
import { AqPublicLanguage } from './aq-public-language';
import { localizedSurveyLabel, publishedSurveyInstructions, surveyLabelLanguage } from './aq-content-localization';
import { AqSurveyQuestion } from './aq-survey-question';
import { AqSurveyThemeStyle } from './aq-survey-theme';
import { AqDescriptionView } from './aq-description-view';
import { AQ_PUBLIC_COPY, RECEPTION_REASONS, localizePublicNotice } from './aq-public-copy';
import { currentSurveyOrderAlgorithmVersion, orderSurveyShuffleGroup } from './aq-attempt-order';
import { publicBranchPath } from './aq-public-branch-path';
import { hasSurveyAnswer, surveyPages, validSurveyAnswer } from './aq-survey-pages';
import { FrontendFeatureFlagsService } from '../../core/feature-flags/frontend-feature-flags.service';
import { createCryptographicUuid } from '../../core/security/client-id';

type SubmissionState = 'ready' | 'review' | 'checking' | 'closed' | 'sending' | 'pending' | 'expired' | 'accepted' | 'rejected' | 'replacementMismatch' | 'publicationChanged';
interface Attempt {
  key: string;
  body: Submission;
  startedAt: number;
  localMarkerKey: string;
  code: string;
  outcomeUnknown: boolean;
}
const SYNTHETIC_ATTEMPT_STORAGE_KEY = 'coglatas.aq.synthetic-attempt.v1';
const REPLAY_DURATION_MS = 24 * 60 * 60 * 1000;

@Component({
  imports: [AqDescriptionView, AqPublicLanguage, AqSurveyQuestion, AqSurveyThemeStyle, CoglatasThemeToggleComponent],
  templateUrl: './aq-public-survey.html',
  styleUrls: ['./aq-page.css', './aq-public-survey.css'],
})
export class AqPublicSurvey {
  protected readonly i18n = inject(I18nService);
  protected get copy() { return AQ_PUBLIC_COPY[this.i18n.locale()]; }
  protected readonly survey = signal<PublicSurvey | null>(null);
  protected readonly contentDefaultLanguage = computed(() => this.survey()?.contentLocalization?.defaultLanguage);
  protected readonly surveyInstructions = computed(() => {
    const form = this.survey();
    return form ? publishedSurveyInstructions(form.contentLocalization, this.i18n.locale(), form.descriptionMarkdown) : null;
  });
  protected readonly unavailableHeader = signal('');
  protected readonly headerImageUrl = computed(() => {
    const image = this.survey()?.headerImage;
    return image?.id ? '/api/v1/public/surveys/' + aqSegment(this.code) + '/header/' + aqSegment(image.id) : '';
  });
  protected readonly headerUnavailableCopy = computed(() =>
    this.i18n.locale() === 'ja' ? 'ヘッダー画像を表示できません。' : 'The header image is unavailable.');
  protected readonly loading = signal(false);
  protected readonly loadFailed = signal(false);
  protected readonly answers = signal<ReadonlyMap<string, AnswerValue>>(new Map());
  protected readonly displayName = signal('');
  protected readonly consent = signal(false);
  protected readonly invalidName = signal(false);
  protected readonly state = signal<SubmissionState>('ready');
  protected readonly confirmationMessage = signal<string | null>(null);
  protected readonly marked = signal(false);
  protected readonly invalidFields = signal<ReadonlySet<string>>(new Set());
  protected readonly reviewBody = signal<Submission | null>(null);
  protected readonly confirmationUnavailable = signal(false);
  protected readonly formChanged = signal(false);
  protected readonly checkingReplacement = signal(false);
  protected readonly replacementUnavailable = signal(false);
  protected readonly submissionClosedReason = signal<ReceptionReason | undefined>(undefined);
  protected readonly reviewAnswers = computed(() => {
    const selected = new Map(this.reviewBody()?.answers.map(answer => [answer.fieldKey, answer.value] as const));
    return (this.survey()?.fields ?? []).flatMap(field => {
      const value = selected.get(field.fieldKey);
      return hasSurveyAnswer(value) ? [{ key: field.fieldKey, label: this.displayLabel(field.label, field.constraints?.labelTranslations), value: this.reviewValue(field, value) }] : [];
    });
  });
  protected readonly answeredQuestions = computed(() => {
    const values = this.answers();
    return (this.survey()?.fields ?? []).filter(field => hasSurveyAnswer(values.get(field.fieldKey))).length;
  });
  protected readonly pageIndex = signal(0);
  protected readonly branching = computed(() => this.survey()?.branchSnapshot);
  protected readonly pages = computed(() => {
    const fields = this.survey()?.fields ?? [];
    return this.branching()
      ? fields.map((field, start) => ({ section: field.constraints?.section, fields: [field], start }))
      : surveyPages(fields);
  });
  protected readonly branchPath = computed(() => {
    const snapshot = this.branching();
    return snapshot ? publicBranchPath(snapshot, this.answers()) : undefined;
  });
  protected readonly pathPosition = computed(() => this.branchPath()?.indexOf(this.pageIndex()) ?? this.pageIndex());
  protected readonly nextPage = computed(() => this.branching()
    ? this.branchPath()?.[this.pathPosition() + 1]
    : this.pageIndex() + 1 < this.pages().length ? this.pageIndex() + 1 : undefined);
  protected readonly previousPage = computed(() => this.branching()
    ? this.branchPath()?.[this.pathPosition() - 1]
    : this.pageIndex() > 0 ? this.pageIndex() - 1 : undefined);
  protected readonly responsePage = computed(() => this.pages()[this.pageIndex()]);
  private readonly outcome = viewChild<ElementRef<HTMLElement>>('outcome');
  private readonly responseForm = viewChild<ElementRef<HTMLFormElement>>('responseForm');
  private readonly injector = inject(Injector);
  private readonly api = inject(AqApi);
  private readonly destroyRef = inject(DestroyRef);
  private code = '';
  private generation = 0;
  private attempt?: Attempt;
  private choiceOrderSeed?: { storageKey: string; value: string };

  constructor() {
    inject(ActivatedRoute).paramMap.pipe(
      map(params => params.get('code') ?? ''),
      distinctUntilChanged(),
      takeUntilDestroyed(),
    ).subscribe(code => {
      this.code = code;
      this.attempt = undefined;
      this.checkingReplacement.set(false);
      this.replacementUnavailable.set(false);
      this.reviewBody.set(null);
      this.confirmationUnavailable.set(false);
      this.formChanged.set(false);
      this.submissionClosedReason.set(undefined);
      this.answers.set(new Map());
      this.setDisplayName('');
      this.consent.set(false);
      this.invalidFields.set(new Set());
      this.state.set('ready');
      this.confirmationMessage.set(null);
      this.load();
    });
  }

  private readonly flags = inject(FrontendFeatureFlagsService);

  private readCurrentForm() {
    return this.flags.aqSyntheticAttemptReferencesEnabled()
      ? this.api.form(this.code, true) : this.api.form(this.code);
  }

  private withAttempt(survey: PublicSurvey, code: string, generation: number, ready: (bound: PublicSurvey) => void): void {
    if (generation !== this.generation) return;
    if (!this.flags.aqSyntheticAttemptReferencesEnabled()) {
      if (!survey.attempt) return ready(survey);
      const { attempt: _, ...legacy } = survey;
      return ready(legacy);
    }
    void this.bindAttempt(survey, code, generation).then(ready);
  }

  private async bindAttempt(survey: PublicSurvey, code: string, generation: number): Promise<PublicSurvey> {
    const valid = (value: unknown): value is PublicSurveyAttempt => {
      if (!value || typeof value !== 'object') return false;
      const attempt = value as PublicSurveyAttempt;
      return typeof attempt.reference === 'string' && /^[A-Za-z0-9_-]{1,2048}$/u.test(attempt.reference) &&
        attempt.orderAlgorithmVersion === currentSurveyOrderAlgorithmVersion &&
        typeof attempt.orderSeed === 'string' && /^[0-9a-f]{32}$/u.test(attempt.orderSeed) &&
        typeof attempt.expiresAtUtc === 'string' && Date.parse(attempt.expiresAtUtc) > Date.now();
    };
    if (!valid(survey.attempt)) {
      const { attempt: _, ...legacy } = survey;
      return legacy;
    }
    const current = survey.attempt;
    try {
      const digest = await globalThis.crypto.subtle.digest('SHA-256', new TextEncoder().encode(code));
      if (generation !== this.generation) return survey;
      const binding = JSON.stringify([
        Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, '0')).join(''), survey.versionRef, survey.schemaDigest,
      ]);
      const saved = JSON.parse(sessionStorage.getItem(SYNTHETIC_ATTEMPT_STORAGE_KEY) ?? 'null') as
        { binding?: unknown; attempt?: unknown } | null;
      if (saved?.binding === binding && valid(saved.attempt)) return { ...survey, attempt: saved.attempt };
      sessionStorage.setItem(SYNTHETIC_ATTEMPT_STORAGE_KEY, JSON.stringify({ binding, attempt: current }));
    } catch {
      // Without tab storage the current response can still be rendered and submitted.
    }
    return survey;
  }

  private forgetRejectedReference(attempt: Attempt): void {
    const reference = attempt.body.attemptReference;
    if (!reference || attempt.code !== this.code || this.survey()?.attempt?.reference !== reference) return;
    try {
      const saved = JSON.parse(sessionStorage.getItem(SYNTHETIC_ATTEMPT_STORAGE_KEY) ?? 'null') as
        { attempt?: { reference?: unknown } } | null;
      // Only this exact opaque reference can identify the rejected entry and schema.
      if (saved?.attempt?.reference === reference) sessionStorage.removeItem(SYNTHETIC_ATTEMPT_STORAGE_KEY);
    } catch {
      // Unusable tab storage does not prevent refreshing the publication.
    }
  }

  protected load(): void {
    const generation = ++this.generation;
    this.loading.set(true);
    this.loadFailed.set(false);
    this.survey.set(null);
    this.pageIndex.set(0);
    const code = this.code;
    this.readCurrentForm().pipe(takeUntilDestroyed(this.destroyRef)).subscribe({
      next: survey => this.withAttempt(survey, code, generation, bound => this.applyChoiceOrder(bound, generation,
        ordered => this.finishLoad(ordered, generation), () => this.failLoad(generation))),
      error: () => this.failLoad(generation),
    });
  }

  protected reloadPublication(): void {
    if (this.state() !== 'publicationChanged') return;
    this.answers.set(new Map());
    this.setDisplayName('');
    this.consent.set(false);
    this.invalidFields.set(new Set());
    this.formChanged.set(true);
    this.state.set('ready');
    this.load();
  }

  private applyChoiceOrder(survey: PublicSurvey, generation: number, ready: (survey: PublicSurvey) => void, failed: () => void): void {
    if (generation !== this.generation) return;
    if (survey.receptionState === 'closed' || !survey.fields.some(field => field.constraints?.choiceOrderVersion != null)) {
      ready(survey);
      return;
    }
    void this.orderChoices(survey).then(
      ordered => { if (generation === this.generation) ready(ordered); },
      () => { if (generation === this.generation) failed(); },
    );
  }

  private finishLoad(survey: PublicSurvey, generation: number): void {
    if (generation !== this.generation) return;
    const snapshot = survey.branchSnapshot;
    if (snapshot && (snapshot.version !== 1 || snapshot.questions.length !== survey.fields.length ||
        snapshot.questions.some((question, index) => question.fieldKey !== survey.fields[index].fieldKey))) {
      this.failLoad(generation);
      return;
    }
    this.survey.set(survey);
    this.marked.set(this.readMarker(survey.localMarkerKey));
    this.loading.set(false);
  }

  private failLoad(generation: number): void {
    if (generation !== this.generation) return;
    this.loading.set(false);
    this.loadFailed.set(true);
  }

  private async orderChoices(survey: PublicSurvey): Promise<PublicSurvey> {
    const seed = survey.attempt?.orderSeed ?? this.seedForChoices(survey);
    const fields = await Promise.all(survey.fields.map(async field => {
      const version = field.constraints?.choiceOrderVersion;
      if (version == null) return field;
      if (!field.options?.length || (field.type !== 'singleChoice' && field.type !== 'multipleChoice')) {
        throw new Error('A choice order version requires a published choice question.');
      }

      if (survey.attempt && version !== survey.attempt.orderAlgorithmVersion)
        throw new Error('The issued attempt does not match the published order algorithm.');
      const slots = field.options.map(option => ({ key: option.optionKey, option }));
      const ordered = await orderSurveyShuffleGroup(version, seed, 'choices', field.fieldKey, slots);
      return { ...field, options: ordered.map(slot => slot.option) };
    }));
    return { ...survey, fields };
  }

  private seedForChoices(survey: PublicSurvey): string {
    const storageKey = 'coglatas.aq.order.' + JSON.stringify([survey.localMarkerKey, survey.versionRef]);
    if (this.choiceOrderSeed?.storageKey === storageKey) return this.choiceOrderSeed.value;

    let value: string | null = null;
    try {
      value = sessionStorage.getItem(storageKey);
    } catch {
      // Sessions without usable storage can still keep a stable order in memory.
    }
    if (!value || !/^[0-9a-f-]{36}$/u.test(value)) {
      value = createCryptographicUuid();
      try {
        sessionStorage.setItem(storageKey, value);
      } catch {
        // This reference affects display only. Answers remain in memory.
      }
    }

    this.choiceOrderSeed = { storageKey, value };
    return value;
  }

  protected displayNotice(notice: string): string {
    return localizePublicNotice(notice, this.i18n.locale());
  }

  protected displayLabel(label: string, translations?: SurveyLabelTranslations): string {
    return localizedSurveyLabel(label, translations, this.i18n.locale(), this.contentDefaultLanguage());
  }

  protected labelLanguage(translations?: SurveyLabelTranslations): string | undefined {
    return surveyLabelLanguage(translations, this.i18n.locale(), this.contentDefaultLanguage());
  }

  protected setAnswer(key: string, value: AnswerValue): void {
    const updated = new Map(this.answers()).set(key, value);
    const snapshot = this.branching();
    if (snapshot) {
      const path = publicBranchPath(snapshot, updated);
      if (path) {
        const reached = new Set(path.map(index => snapshot.questions[index].fieldKey));
        for (const fieldKey of updated.keys()) {
          if (!reached.has(fieldKey)) updated.delete(fieldKey);
        }
      }
    }
    this.answers.set(updated);
    this.invalidFields.update(previous => {
      const updated = new Set(previous);
      updated.delete(key);
      return updated;
    });
  }

  protected setDisplayName(value: string): void {
    this.displayName.set(value);
    this.invalidName.set(false);
  }

  protected openResponsePage(index: number): void {
    if (index < 0 || index >= this.pages().length) return;
    this.pageIndex.set(index);
    this.focusResponse('#aq-response-section');
  }

  private focusResponse(selector: string): void {
    const generation = this.generation;
    afterNextRender(() => {
      if (generation !== this.generation) return;
      const form = this.responseForm()?.nativeElement;
      (form?.querySelector<HTMLElement>(selector) ?? form)?.focus();
    }, { injector: this.injector });
  }

  protected submit(event: Event): void {
    event.preventDefault();
    const survey = this.survey();
    if (!survey || survey.receptionState !== 'open' || this.marked() ||
        (this.state() !== 'ready' && this.state() !== 'rejected')) return;
    if (this.readMarker(survey.localMarkerKey)) {
      this.markCurrentResponseAsDuplicate();
      return;
    }

    const values = this.answers();
    const nextPage = this.nextPage();
    const path = this.branchPath();
    if (this.branching() && (!path || this.pathPosition() < 0)) return;
    const applicableFields = path ? path.map(index => survey.fields[index]) : survey.fields;
    const fields = nextPage === undefined ? applicableFields : this.responsePage()?.fields ?? [];
    const controls = this.responseForm()?.nativeElement.querySelectorAll<HTMLElement>('[data-response-field]') ?? [];
    const invalidControlKeys = new Set(Array.from(controls)
      .filter(question => question.querySelector('input:invalid, textarea:invalid'))
      .map(question => question.dataset['responseField']));
    const invalid = fields.filter(field =>
      invalidControlKeys.has(field.fieldKey) || !validSurveyAnswer(field, values.get(field.fieldKey)));
    this.invalidFields.set(new Set(invalid.map(field => field.fieldKey)));
    const name = survey.nameMode === 'anonymous' ? '' : this.displayName().trim();
    if (survey.nameMode === 'requiredName' && !name) {
      this.invalidName.set(true);
      this.pageIndex.set(0);
      this.focusResponse('#aq-respondent-name');
      return;
    }
    if (invalid.length) {
      const invalidPage = this.pages().findIndex(page => page.fields.includes(invalid[0]));
      this.pageIndex.set(invalidPage);
      this.focusResponse('fieldset[aria-invalid="true"]');
      return;
    }
    if (nextPage !== undefined) {
      this.openResponsePage(nextPage);
      return;
    }

    const body: Submission = {
      versionRef: survey.versionRef,
      schemaDigest: survey.schemaDigest,
      ...(survey.attempt ? { attemptReference: survey.attempt.reference } : {}),
      answers: applicableFields.flatMap(field => {
        const value = values.get(field.fieldKey);
        return hasSurveyAnswer(value) ? [{ fieldKey: field.fieldKey, value }] : [];
      }),
      ...(name ? { name } : {}),
      ...(survey.nameMode !== 'anonymous' && survey.accountOptInAvailable && this.consent() ? { accountOptIn: true } : {}),
    };
    this.formChanged.set(false);
    if (survey.requiresConfirmation) {
      this.reviewBody.set(body);
      this.confirmationUnavailable.set(false);
      this.showOutcome('review');
      return;
    }
    this.startAttempt(body);
  }

  protected cancelReview(): void {
    if (this.state() !== 'review') return;
    this.reviewBody.set(null);
    this.state.set('ready');
    this.focusResponse('#aq-response-section');
  }

  protected confirm(): void {
    const body = this.reviewBody();
    const previous = this.survey();
    if (!body || !previous || this.state() !== 'review') return;
    const generation = this.generation;
    this.confirmationUnavailable.set(false);
    this.state.set('checking');
    const failed = () => {
      if (generation !== this.generation) return;
      this.confirmationUnavailable.set(true);
      this.showOutcome('review');
    };
    const code = this.code;
    this.readCurrentForm().pipe(takeUntilDestroyed(this.destroyRef)).subscribe({
      next: incoming => this.withAttempt(incoming, code, generation, current => {
        if (generation !== this.generation) return;
        const sameSchema = current.versionRef === body.versionRef && current.schemaDigest === body.schemaDigest;
        const applyCurrent = (offered: PublicSurvey) => {
          this.reviewBody.set(null);
          this.survey.set(offered);
          this.marked.set(this.readMarker(offered.localMarkerKey));
          if (offered.receptionState === 'closed') {
            this.submissionClosedReason.set(offered.receptionReason);
            this.showOutcome('closed');
            return;
          }
          if (!sameSchema || offered.title !== previous.title || offered.nameMode !== previous.nameMode ||
              offered.accountOptInAvailable !== previous.accountOptInAvailable) {
            this.answers.set(new Map());
            this.pageIndex.set(0);
            this.invalidFields.set(new Set());
            this.setDisplayName('');
            this.consent.set(false);
            this.formChanged.set(true);
            this.showOutcome('ready');
            return;
          }
          if (sameSchema && offered.attempt?.reference !== body.attemptReference) {
            this.showOutcome('ready');
            return;
          }
          if (this.marked()) {
            this.markCurrentResponseAsDuplicate();
            return;
          }
          this.startAttempt(body);
        };
        if (sameSchema && current.attempt?.reference === body.attemptReference)
          applyCurrent({ ...current, fields: previous.fields });
        else this.applyChoiceOrder(current, generation, applyCurrent, failed);
      }),
      error: failed,
    });
  }

  protected receptionMessage(reason?: ReceptionReason): string {
    return reason && Object.hasOwn(RECEPTION_REASONS, reason) ? this.copy[reason] : this.copy.closed;
  }

  private startAttempt(body: Submission): void {
    let key: string;
    try {
      key = createCryptographicUuid();
    } catch {
      this.showOutcome('rejected');
      return;
    }
    this.attempt = {
      body, key, startedAt: Date.now(), localMarkerKey: this.survey()?.localMarkerKey ?? '',
      code: this.code, outcomeUnknown: false,
    };
    this.deliver();
  }

  protected retry(): void {
    if (this.state() === 'pending' && !this.checkingReplacement()) this.deliver();
  }

  protected retryWithReplacement(event: Event, link: string): void {
    event.preventDefault();
    if (this.state() !== 'pending' || this.checkingReplacement()) return;
    const attempt = this.attempt;
    if (!attempt || this.expireAttempt(attempt)) return;
    const code = this.replacementCode(link);
    this.replacementUnavailable.set(!code);
    if (!code) return;

    const generation = this.generation;
    this.checkingReplacement.set(true);
    const current = () => generation === this.generation && this.attempt === attempt;
    this.api.form(code).pipe(takeUntilDestroyed(this.destroyRef)).subscribe({
      next: survey => {
        if (!current()) return;
        this.checkingReplacement.set(false);
        if (this.expireAttempt(attempt)) return;
        if (!attempt.localMarkerKey || survey.localMarkerKey !== attempt.localMarkerKey) {
          this.attempt = undefined;
          this.answers.set(new Map());
          this.displayName.set('');
          this.consent.set(false);
          this.showOutcome('replacementMismatch');
          return;
        }
        attempt.code = code;
        this.deliver();
      },
      error: () => {
        if (!current()) return;
        this.checkingReplacement.set(false);
        if (!this.expireAttempt(attempt)) this.replacementUnavailable.set(true);
      },
    });
  }

  private replacementCode(link: string): string | undefined {
    try {
      const url = new URL(link, window.location.origin);
      if (url.origin !== window.location.origin || url.username || url.password || url.search || url.hash) return undefined;
      return /^\/app\/aq\/surveys\/([0-9a-f]{64})$/u.exec(url.pathname)?.[1];
    } catch {
      return undefined;
    }
  }

  private expireAttempt(attempt: Attempt): boolean {
    if (Date.now() - attempt.startedAt < REPLAY_DURATION_MS) return false;
    this.attempt = undefined;
    this.answers.set(new Map());
    this.displayName.set('');
    this.consent.set(false);
    this.showOutcome('expired');
    return true;
  }

  private deliver(): void {
    const attempt = this.attempt;
    if (!attempt || this.expireAttempt(attempt)) return;
    const generation = this.generation;
    this.state.set('sending');
    this.replacementUnavailable.set(false);
    this.api.submit(attempt.code, attempt.body, attempt.key).pipe(takeUntilDestroyed(this.destroyRef)).subscribe({
      next: receipt => {
        if (generation !== this.generation) return;
        const marker = attempt.localMarkerKey;
        if (marker) this.writeMarker(marker);
        this.attempt = undefined;
        this.answers.set(new Map());
        this.displayName.set('');
        this.consent.set(false);
        this.confirmationMessage.set(typeof receipt.confirmationMessage === 'string' ? receipt.confirmationMessage : null);
        this.showOutcome('accepted');
      },
      error: (error: unknown) => {
        if (generation !== this.generation) return;
        if (!(error instanceof HttpErrorResponse) || error.status === 0 || error.status >= 500 ||
            error.error?.error?.code === 'ConcurrentModification' ||
            (attempt.outcomeUnknown && [401, 403, 404, 429].includes(error.status))) {
          attempt.outcomeUnknown = true;
          this.showOutcome('pending');
          return;
        }
        this.attempt = undefined;
        const reason: unknown = error.error?.error?.target;
        if (error.error?.error?.code === 'InvalidStateTransition' && (reason === 'publicationChanged' || reason === 'attemptUnavailable')) {
          if (reason === 'attemptUnavailable') this.forgetRejectedReference(attempt);
          this.showOutcome('publicationChanged');
        } else if (error.error?.error?.code === 'InvalidStateTransition' && typeof reason === 'string' &&
            Object.hasOwn(RECEPTION_REASONS, reason)) {
          this.submissionClosedReason.set(reason as ReceptionReason);
          this.showOutcome('closed');
        } else {
          this.showOutcome('rejected');
        }
      },
    });
  }

  private showOutcome(state: SubmissionState): void {
    this.state.set(state);
    setTimeout(() => this.outcome()?.nativeElement.focus());
  }

  private reviewValue(field: SurveyField, value: AnswerValue): string {
    if (field.type === 'singleChoice' || field.type === 'multipleChoice') {
      const selected = Array.isArray(value) ? value : [value];
      return selected.map(key => {
        const option = field.options?.find(item => item.optionKey === key);
        return option ? this.displayLabel(option.label, option.labelTranslations) : this.copy.unavailableOption;
      }).join(this.i18n.locale() === 'ja' ? '、' : ', ');
    }
    return typeof value === 'boolean' ? (value ? this.copy.yes : this.copy.no) : String(value);
  }

  private readMarker(key: string): boolean {
    try {
      return localStorage.getItem('coglatas.aq.submitted.' + key) === '1';
    } catch {
      return false;
    }
  }

  private markCurrentResponseAsDuplicate(): void {
    this.answers.set(new Map());
    this.setDisplayName('');
    this.consent.set(false);
    this.formChanged.set(false);
    this.marked.set(true);
    this.showOutcome('ready');
  }

  private writeMarker(key: string): void {
    try {
      localStorage.setItem('coglatas.aq.submitted.' + key, '1');
    } catch {
      // Confirmation remains authoritative when browser storage is unavailable.
    }
  }
}
