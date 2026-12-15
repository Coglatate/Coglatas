import { HttpErrorResponse } from '@angular/common/http';
import { TestBed } from '@angular/core/testing';
import { provideRouter, Router } from '@angular/router';
import { RouterTestingHarness } from '@angular/router/testing';
import { EMPTY, of, Subject, throwError, type Observable } from 'rxjs';
import { I18nService } from '../../core/i18n/i18n.service';
import { RealtimeFacade } from '../../core/realtime/realtime.facade';
import { AqApi } from './aq-api';
import { AqFeedbackDetail, AqFeedbackInbox } from './aq-feedback';

describe('AQ historical answer labels', () => {
  let feedbackClearer: (() => void) | undefined;
  let feedbackCatchUp: (() => void) | undefined;
  let exportCapabilities: { exportAggregate: boolean; exportDetail: boolean; report?: boolean };
  let workspaceDenied: boolean;
  let summaryMode: 'empty' | 'available' | 'withdrawn' | 'revoked';
  let exportState: 'ready' | 'queued' | 'expired' | 'cancelled';
  let exportStatusOverride: Observable<unknown> | undefined;
  let durableExport: boolean;
  const invalidStatusReceipts = [
    { label: 'empty completion', response: EMPTY },
    { label: 'null status', response: of(null) },
    { label: 'missing export identity', response: of({ state: 'ready' }) },
    { label: 'different export identity', response: of({ exportRequestId: 'other', state: 'ready' }) },
    { label: 'missing state', response: of({ exportRequestId: 'export' }) },
    { label: 'unknown state', response: of({ exportRequestId: 'export', state: 'unknown' }) },
    { label: 'negative attempt count', response: of({ exportRequestId: 'export', state: 'ready', attemptCount: -1 }) },
    { label: 'fractional attempt count', response: of({ exportRequestId: 'export', state: 'ready', attemptCount: 1.5 }) },
    { label: 'non-numeric attempt count', response: of({ exportRequestId: 'export', state: 'ready', attemptCount: '2' }) },
  ];
  const answerRow = {
    id: 'synthetic-response',
    presentationId: 'presentation',
    submittedAt: '2026-11-28T09:00:00Z',
    answers: [
      {
        id: 'synthetic-answer-one',
        fieldKey: 'internal-question-key',
        label: 'Published question label',
        visibility: 'visible',
        value: 'internal-option-key',
        choiceLabels: ['Published option label'],
      },
      {
        id: 'synthetic-answer-two',
        fieldKey: 'internal-old-key',
        visibility: 'visible',
        value: ['internal-unavailable-key'],
        choiceLabels: [null],
      },
      { id: 'answer-legacy-list', fieldKey: 'internal-legacy', visibility: 'visible', value: ['internal-legacy-option'] },
      { id: 'answer-text', fieldKey: 'internal-text', label: 'Note', visibility: 'visible', value: 'Keep the examples' },
      { id: 'answer-number', fieldKey: 'internal-number', label: 'Rating', visibility: 'visible', value: 0 },
      { id: 'answer-true', fieldKey: 'internal-true', label: 'Readable', visibility: 'visible', value: true },
      { id: 'answer-false', fieldKey: 'internal-false', label: 'Too long', visibility: 'visible', value: false },
      { id: 'answer-empty', fieldKey: 'internal-empty', label: 'Optional', visibility: 'visible' },
      {
        id: 'answer-hidden',
        fieldKey: 'internal-hidden',
        label: 'Moderated question',
        visibility: 'hidden',
        visibilityVersionNo: 2,
      },
    ],
  };

  const command = vi.fn((_method: string, path: string): Observable<unknown> => {
    if (path.endsWith('/download-grants')) return of({ grantId: 'grant' });
    if (path.endsWith('/cancel')) return of({ exportRequestId: 'export', state: 'cancelled', attemptCount: 3 });
    return of({ exportRequestId: 'export', ...(durableExport ? { execution: 'durable' } : {}) });
  });
  const download = vi.fn(() => of(new Blob(['{}'], { type: 'application/json' })));
  const queriedFeedback = vi.fn();
  const queriedActions = vi.fn();

  beforeEach(() => {
    command.mockClear();
    download.mockClear();
    queriedFeedback.mockClear();
    queriedActions.mockClear();
    feedbackClearer = undefined;
    feedbackCatchUp = undefined;
    exportCapabilities = { exportAggregate: true, exportDetail: false };
    workspaceDenied = false;
    durableExport = false;
    summaryMode = 'empty';
    exportState = 'ready';
    exportStatusOverride = undefined;
    TestBed.configureTestingModule({
      providers: [
        provideRouter([
          { path: 'feedback/:presentationId', component: AqFeedbackDetail },
          { path: 'inbox', component: AqFeedbackInbox },
        ]),
        {
          provide: RealtimeFacade, useValue: {
            registerProtectedStateClearer: (_key: string, clearer: () => void) => {
              feedbackClearer = clearer;
              return () => undefined;
            },
            registerCatchUp: (_key: string, refresh: () => void) => {
              feedbackCatchUp = refresh;
              return () => undefined;
            },
            durableEvents$: EMPTY,
            initialSynchronizationSettled: () => summaryMode === 'empty',
          },
        },
        {
          provide: AqApi, useValue: {
            read: (path: string, query?: Record<string, string>) => {
              switch (path) {
                case 'presentations/presentation/feedback':
                  queriedFeedback(path, query);
                  if (query?.['fieldKey'] === 'internal-number') {
                    return of({
                      items: [{
                        ...answerRow,
                        id: query['cursor'] ? 'older-number' : 'recent-number',
                        answers: [{ ...answerRow.answers[4], value: query['cursor'] ? 12 : 17 }],
                      }],
                      nextCursor: query['cursor'] ? undefined : 'number-cursor',
                    });
                  }
                  return of({ items: [answerRow] });
                case 'feedback/answers/answer-hidden/moderation-detail':
                  return of({ body: 'Synthetic hidden original' });
                case 'presentations/presentation/feedback-summary':
                  queriedFeedback(path, query);
                  if (summaryMode === 'revoked') {
                    return throwError(() => new HttpErrorResponse({ status: 403 }));
                  }
                  if (summaryMode === 'available') {
                    return of({
                      responses: 1,
                      questions: [{
                        fieldKey: 'internal-number', labels: ['Withdrawn rating'], denominator: 1, mean: 17,
                        statistics: {
                          mean: '17', median: '17', lowerQuartile: '17', upperQuartile: '17',
                          populationStandardDeviation: 0, modes: ['17'], frequencies: [{ value: '17', responses: 1 }],
                        },
                      }],
                    });
                  }
                  return of({ responses: 1, questions: [] });
                case 'me/presentation-feedback':
                  queriedActions(path, query);
                  if (workspaceDenied) return throwError(() => new HttpErrorResponse({ status: 403 }));
                  return of({ items: [{ presentation: { id: 'presentation' }, capabilities: { ...exportCapabilities } }] });
                case 'presentation-feedback-exports/export':
                  return exportStatusOverride ?? of({ exportRequestId: 'export', state: exportState, ...(durableExport ? { attemptCount: 2 } : {}) });
                case 'feedback/inbox':
                  return of({
                    unreadCount: 1,
                    unresolvedReportCount: 0,
                    items: [{ submission: answerRow, readerState: { observedRevision: 1, isRead: false } }],
                  });
                default:
                  return of({ items: [] });
              }
            },
            command,
            download,
          },
        },
      ],
    });
    // Every case starts in the same locale, independent of a preceding language switch.
    TestBed.inject(I18nService).setLocale('ja');
    TestBed.tick();
  });

  it('reauthorizes the selected export page before focusing the linked export section', async () => {
    const harness = await RouterTestingHarness.create('/inbox');
    const router = TestBed.inject(Router);
    await router.navigateByUrl('/feedback/presentation#aq-feedback-export', {
      state: { presentationFeedback: { presentationId: 'presentation', cursor: 'authorized-page' } },
    });
    harness.detectChanges();
    await harness.fixture.whenStable();
    expect(queriedActions).toHaveBeenCalledWith('me/presentation-feedback', { pageSize: '100', cursor: 'authorized-page' });
    const heading = harness.routeNativeElement!.querySelector('#aq-feedback-export');
    expect(heading).not.toBeNull();
    await vi.waitFor(() => expect(document.activeElement).toBe(heading));
  });


  it('focuses the linked individual response section after the authorized presentation loads', async () => {
    const harness = await RouterTestingHarness.create('/feedback/presentation#aq-feedback-individual');
    await harness.fixture.whenStable();
    const heading = harness.routeNativeElement!.querySelector('#aq-feedback-individual');
    expect(heading).not.toBeNull();
    await vi.waitFor(() => expect(document.activeElement).toBe(heading));
  });

  it.each(['/feedback/presentation', '/inbox'])('shows published choice labels and omits internal keys on %s', async path => {
    const harness = await RouterTestingHarness.create(path);
    const text = harness.routeNativeElement?.textContent;
    expect(text).toContain('Published option label');
    expect(text).toContain('選択肢名を確認できません');
    expect(text).not.toContain('internal-');
  });

  it.each([
    ['/feedback/presentation',
      ['Note Keep the examples', 'Rating 0', 'Readable はい', 'Too long いいえ', 'Optional', 'Moderated question · 非表示']],
    ['/inbox', ['Keep the examples', '0', 'はい', 'いいえ', '']],
  ])('preserves ordinary answer rendering and visibility on %s', async (path, expected) => {
    const harness = await RouterTestingHarness.create(path);
    const paragraphs = Array.from(harness.routeNativeElement!.querySelectorAll('p'), row => row.textContent!.trim());
    expect(paragraphs).toEqual(expect.arrayContaining(expected));
    expect(paragraphs.filter(text => text.includes('選択肢名を確認できません'))).toHaveLength(2);
    if (path === '/inbox') {
      expect(harness.routeNativeElement!.textContent).not.toContain('Moderated question');
    }
  });

  it('localizes presentation feedback without changing historical content or reloading protected reads', async () => {
    const i18n = TestBed.inject(I18nService);
    const original = i18n.locale();
    try {
      i18n.setLocale('en');
      const harness = await RouterTestingHarness.create('/feedback/presentation');
      const section = harness.routeNativeElement!.querySelector('section')!;
      const requestCount = queriedFeedback.mock.calls.length;
      expect(section.lang).toBe('en');
      expect(section.querySelector('h1')?.textContent).toBe('Presentation feedback');
      expect(section.textContent).toContain('Readable Yes');
      expect(section.textContent).toContain('Published option label');

      i18n.setLocale('ja');
      harness.detectChanges();
      expect(section.lang).toBe('ja');
      expect(section.querySelector('h1')?.textContent).toBe('発表のフィードバック');
      expect(section.textContent).toContain('Readable はい');
      expect(section.textContent).toContain('Published option label');
      expect(queriedFeedback).toHaveBeenCalledTimes(requestCount);
    } finally {
      i18n.setLocale(original);
    }
  });

  it('jumps to permitted workflow headings without issuing additional protected requests', async () => {
    const harness = await RouterTestingHarness.create('/feedback/presentation');
    const root = harness.routeNativeElement!;
    const nav = root.querySelector('nav.aq-feedback-jump')!;
    const reads = queriedFeedback.mock.calls.length;
    for (const key of ['analysis', 'individual', 'export']) {
      const link = nav.querySelector<HTMLAnchorElement>('a[href="#aq-feedback-' + key + '"]')!;
      expect(link).not.toBeNull();
      link.click();
      expect(root.ownerDocument.activeElement).toBe(root.querySelector('#aq-feedback-' + key));
    }
    expect(queriedFeedback).toHaveBeenCalledTimes(reads);
    expect(command).not.toHaveBeenCalled();

    exportCapabilities = { exportAggregate: false, exportDetail: false };
    feedbackClearer?.();
    harness.detectChanges();
    expect(root.querySelector('nav a[href="#aq-feedback-export"]')).toBeNull();
    expect(root.querySelector('#aq-feedback-export')).toBeNull();
    expect(root.querySelector('#aq-feedback-analysis')).not.toBeNull();
    expect(root.querySelector('#aq-feedback-individual')).not.toBeNull();
  });

  it('keeps the report editor and its draft reason attached to the selected answer', async () => {
    exportCapabilities.report = true;
    const harness = await RouterTestingHarness.create('/feedback/presentation');
    const root = harness.routeNativeElement!;
    const answers = root.querySelectorAll<HTMLElement>('.aq-feedback-answer');
    const report = (answer: HTMLElement) => [...answer.querySelectorAll('button')]
      .find(button => button.textContent?.trim() === 'この回答を通報')!;

    report(answers[0]).click();
    harness.detectChanges();
    const first = answers[0].querySelector('textarea')!;
    first.value = 'Reason for the first answer';
    first.dispatchEvent(new Event('input'));
    report(answers[1]).click();
    harness.detectChanges();
    expect(answers[0].querySelector('textarea')).toBeNull();
    expect(answers[1].querySelector('textarea')?.value).toBe('');
    expect(command).not.toHaveBeenCalled();
  });

  it('switches the review inbox locale without changing the response or read-state command', async () => {
    const i18n = TestBed.inject(I18nService);
    const original = i18n.locale();
    try {
      i18n.setLocale('en');
      const harness = await RouterTestingHarness.create('/inbox');
      const root = harness.routeNativeElement!;
      const section = root.querySelector('section')!;
      const text = () => section.textContent ?? '';
      const readButton = () => section.querySelector<HTMLButtonElement>('li button')!;
      expect(section.lang).toBe('en');
      expect(text()).toContain('Review inbox');
      expect(text()).toContain('Unread responses: 1');
      expect(text()).toContain('Unresolved reports: 0');
      expect(text()).toContain('Choice label unavailable');
      expect(text()).toContain('Published option label');
      expect([...section.querySelectorAll('li p')].map(row => row.textContent?.trim()))
        .toEqual(expect.arrayContaining(['Yes', 'No']));
      const time = section.querySelector('time')!;
      expect(time.textContent).toBe(i18n.formatDateTime(answerRow.submittedAt, {
        dateStyle: 'medium', timeStyle: 'medium',
      }));
      expect(readButton().textContent).toBe('Mark as read');

      i18n.setLocale('ja');
      harness.detectChanges();
      expect(section.lang).toBe('ja');
      expect(text()).toContain('レビュー受信箱');
      expect(text()).toContain('Published option label');
      expect(time.dateTime).toBe(answerRow.submittedAt);
      expect(time.textContent).toBe(i18n.formatDateTime(answerRow.submittedAt, {
        dateStyle: 'medium', timeStyle: 'medium',
      }));
      expect(readButton().textContent).toBe('既読にする');
      expect(command).not.toHaveBeenCalled();
      readButton().click();
      expect(command).toHaveBeenCalledOnce();
      expect(command).toHaveBeenCalledWith('PATCH', `feedback/submissions/${answerRow.id}/read-state`, {
        isRead: true, observedRevision: 1,
      });
    } finally {
      i18n.setLocale(original);
    }
  });

  it('localizes answer moderation without changing the selected answer or draft reason', async () => {
    const i18n = TestBed.inject(I18nService);
    const original = i18n.locale();
    try {
      i18n.setLocale('en');
      const harness = await RouterTestingHarness.create('/feedback/presentation');
      const root = harness.routeNativeElement!;
      const button = (text: string) => [...root.querySelectorAll<HTMLButtonElement>('button')]
        .find(candidate => candidate.textContent?.trim() === text)!;

      expect(root.textContent).not.toContain('Synthetic hidden original');
      expect(button('View original with audit logging').lang).toBe('en');
      button('View original with audit logging').click();
      harness.detectChanges();
      expect(root.textContent).toContain('Synthetic hidden original');
      expect(root.textContent).toContain('Showing the hidden original.');
      button('Close original').click();

      button('Restore answer').click();
      harness.detectChanges();
      const confirm = button('Confirm change');
      const form = confirm.form!;
      const reason = form.querySelector('textarea')!;
      expect(form.lang).toBe('en');
      expect(form.textContent).toContain('Reason for changing visibility');
      reason.value = 'Reviewed synthetic answer';
      reason.dispatchEvent(new Event('input'));

      i18n.setLocale('ja');
      harness.detectChanges();
      expect(form.lang).toBe('ja');
      expect(form.textContent).toContain('表示設定の変更理由');
      expect(reason.value).toBe('Reviewed synthetic answer');
      expect(command).not.toHaveBeenCalled();
      form.dispatchEvent(new Event('submit', { cancelable: true }));
      harness.detectChanges();

      expect(command).toHaveBeenCalledExactlyOnceWith('PATCH', 'feedback/answers/answer-hidden/visibility', {
        expectedVersionNo: 2, action: 'restore', reason: 'Reviewed synthetic answer',
      });
      expect(root.textContent).toContain('回答の表示設定を更新しました。');

      i18n.setLocale('en');
      harness.detectChanges();
      expect(root.textContent).toContain('Answer visibility updated.');
    } finally {
      i18n.setLocale(original);
    }
  });

  it('pins export creation to the publication received from analytics', async () => {
    const harness = await RouterTestingHarness.create('/feedback/presentation?versionRef=historic#aq-feedback-export');
    const button = [...harness.routeNativeElement!.querySelectorAll('button')]
      .find(item => item.textContent?.trim() === '集計を準備')!;
    expect(harness.routeNativeElement!.textContent).toContain('集計と出力の対象となる公開版 · historic');
    button.click();
    expect(command).toHaveBeenCalledWith('POST', 'presentations/presentation/feedback-export',
      { mode: 'aggregate', columns: ['questionLabel', 'choiceCount'], versionRef: 'historic' }, expect.any(String));
  });

  it.each(['csv', 'json', 'xlsx', 'pdf'])('prepares an authorized aggregate and obtains a keyed grant before saving %s', async format => {
    const i18n = TestBed.inject(I18nService);
    const original = i18n.locale();
    const createUrl = vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:synthetic-aq-export');
    let filename = '';
    const linkClick = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (this: HTMLAnchorElement) {
      filename = this.download;
    });
    try {
      i18n.setLocale('ja');
      const harness = await RouterTestingHarness.create('/feedback/presentation');
      const root = harness.routeNativeElement!;
      const button = (label: string) => [...root.querySelectorAll('button')]
        .find(item => item.textContent?.trim() === label);
      expect(button('詳細を準備')).toBeUndefined();
      expect(button(format.toUpperCase() + 'を確認・保存')).toBeUndefined();
      button('集計を準備')!.click();
      harness.detectChanges();
      button(format.toUpperCase() + 'を確認・保存')!.click();
      expect(command).toHaveBeenNthCalledWith(1, 'POST', 'presentations/presentation/feedback-export',
        { mode: 'aggregate', columns: ['questionLabel', 'choiceCount'] }, expect.any(String));
      expect(command).toHaveBeenNthCalledWith(2, 'POST', 'presentation-feedback-exports/export/download-grants',
        {}, expect.any(String));
      expect(download).toHaveBeenCalledWith('presentation-feedback-exports/export/download-grants/grant/content', { format });
      expect(filename).toBe('presentation-feedback.' + format);
    } finally {
      linkClick.mockRestore();
      createUrl.mockRestore();
      i18n.setLocale(original);
    }
  });

  it.each([
    { label: 'empty completion', response: EMPTY },
    { label: 'empty blob', response: of(new Blob([], { type: 'text/csv' })) },
  ])('allows an explicit download retry after $label', async ({ response }) => {
    const createUrl = vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:synthetic-aq-export');
    const linkClick = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => undefined);
    try {
      const harness = await RouterTestingHarness.create('/feedback/presentation');
      const root = harness.routeNativeElement!;
      const button = (label: string) => [...root.querySelectorAll('button')]
        .find(item => item.textContent?.trim() === label);
      download.mockReturnValueOnce(response);
      button('集計を準備')!.click();
      harness.detectChanges();
      button('CSVを確認・保存')!.click();
      harness.detectChanges();

      expect(root.querySelector('[role="alert"]')).not.toBeNull();
      expect(button('CSVを確認・保存')?.disabled).toBe(false);
      expect(download).toHaveBeenCalledTimes(1);
      expect(createUrl).not.toHaveBeenCalled();
      expect(linkClick).not.toHaveBeenCalled();

      button('CSVを確認・保存')!.click();
      harness.detectChanges();
      expect(root.querySelector('[role="alert"]')).toBeNull();
      expect(download).toHaveBeenCalledTimes(2);
      expect(command.mock.calls.filter(([, path]) => path.endsWith('/feedback-export'))).toHaveLength(1);
      expect(linkClick).toHaveBeenCalledTimes(1);
    } finally {
      linkClick.mockRestore();
      createUrl.mockRestore();
    }
  });

  it.each(['object URL creation', 'anchor click'])('reports failed browser handoff during %s and permits explicit retry', async stage => {
    durableExport = true;
    const harness = await RouterTestingHarness.create('/feedback/presentation');
    const root = harness.routeNativeElement!;
    const button = (label: string) => [...root.querySelectorAll('button')].find(item => item.textContent?.trim() === label);
    const url = 'blob:synthetic-aq-handoff';
    const createUrl = vi.spyOn(URL, 'createObjectURL').mockReturnValue(url);
    const revokeUrl = vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {});
    const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});
    try {
      if (stage === 'object URL creation') {
        createUrl.mockImplementationOnce(() => { throw new Error('Synthetic object URL failure'); });
      } else {
        click.mockImplementationOnce(() => { throw new Error('Synthetic anchor click failure'); });
      }
      button('集計を準備')!.click();
      harness.detectChanges();
      button('CSVを確認・保存')!.click();
      harness.detectChanges();

      expect(root.textContent).toContain('操作を完了できませんでした。');
      expect(root.textContent).not.toContain('出力を保存しました。');
      expect(button('CSVを確認・保存')?.disabled).toBe(false);
      expect(command).toHaveBeenCalledTimes(2);
      expect(download).toHaveBeenCalledTimes(1);
      if (stage === 'object URL creation') {
        expect(click).not.toHaveBeenCalled();
        expect(revokeUrl).not.toHaveBeenCalled();
      } else {
        expect(click).toHaveBeenCalledTimes(1);
        expect(revokeUrl).toHaveBeenCalledExactlyOnceWith(url);
      }

      button('CSVを確認・保存')!.click();
      harness.detectChanges();

      expect(root.textContent).toContain('出力を保存しました。');
      expect(root.textContent).not.toContain('操作を完了できませんでした。');
      expect(command).toHaveBeenCalledTimes(3);
      expect(command.mock.calls[1]).not.toEqual(command.mock.calls[2]);
      expect(download).toHaveBeenCalledTimes(2);
      expect(click).toHaveBeenCalledTimes(stage === 'object URL creation' ? 1 : 2);
      expect(command.mock.calls.filter(([, path]) => path.endsWith('/feedback-export'))).toHaveLength(1);
    } finally {
      click.mockRestore();
      revokeUrl.mockRestore();
      createUrl.mockRestore();
    }
  });

  it.each([0, 408, 429, 503])('retries an unconfirmed export creation with its original key and columns after HTTP %s', async status => {
    summaryMode = 'empty';
    exportCapabilities = { exportAggregate: true, exportDetail: true };
    const harness = await RouterTestingHarness.create('/feedback/presentation');
    const root = harness.routeNativeElement!;
    const button = (label: string) => [...root.querySelectorAll('button')].find(item => item.textContent?.trim() === label);
    command.mockImplementationOnce(() => throwError(() => new HttpErrorResponse({ status })));
    button('集計を準備')!.click();
    harness.detectChanges();

    expect(root.textContent).toContain('受付結果を確認できていません');
    expect(button('集計を準備')).toBeUndefined();
    expect(button('詳細を準備')).toBeUndefined();
    expect(button('JSONを確認・保存')).toBeUndefined();
    expect(command).toHaveBeenCalledTimes(1);

    // A routine refresh can change the summary and therefore the default
    // columns for a new export. An unresolved request must not change intent.
    summaryMode = 'available';
    feedbackCatchUp!();
    harness.detectChanges();
    expect(command).toHaveBeenCalledTimes(1);
    button('同じ要求を再確認')!.click();
    harness.detectChanges();

    expect(command).toHaveBeenCalledTimes(2);
    expect(command.mock.calls[0]).toEqual(command.mock.calls[1]);
    expect(command).toHaveBeenNthCalledWith(2, 'POST', 'presentations/presentation/feedback-export',
      { mode: 'aggregate', columns: ['questionLabel', 'choiceCount'] }, expect.any(String));
    expect(button('同じ要求を再確認')).toBeUndefined();
    expect(button('JSONを確認・保存')).toBeDefined();
    expect(download).not.toHaveBeenCalled();
  });


  it.each([
    { label: 'empty completion', response: EMPTY },
    { label: 'missing request identity', response: of({ grantId: 'grant' }) },
    { label: 'blank request identity', response: of({ exportRequestId: ' ' }) },
    { label: 'unknown execution mode', response: of({ exportRequestId: 'export', execution: 'unknown' }) },
  ])('retains an unconfirmed creation after $label without automatic retry', async ({ response }) => {
    const harness = await RouterTestingHarness.create('/feedback/presentation');
    const root = harness.routeNativeElement!;
    const button = (label: string) => [...root.querySelectorAll('button')].find(item => item.textContent?.trim() === label);
    command.mockReturnValueOnce(response);
    button('集計を準備')!.click();
    harness.detectChanges();

    expect(root.textContent).toContain('受付結果を確認できていません');
    expect(button('集計を準備')).toBeUndefined();
    expect(button('JSONを確認・保存')).toBeUndefined();
    expect(button('同じ要求を再確認')?.disabled).toBe(false);
    expect(command).toHaveBeenCalledTimes(1);
    expect(download).not.toHaveBeenCalled();

    button('同じ要求を再確認')!.click();
    harness.detectChanges();
    expect(command).toHaveBeenCalledTimes(2);
    expect(command.mock.calls[0]).toEqual(command.mock.calls[1]);
    expect(button('同じ要求を再確認')).toBeUndefined();
    expect(button('JSONを確認・保存')).toBeDefined();
    expect(download).not.toHaveBeenCalled();
  });

  it.each([
    { code: 'ConcurrentModification', retryable: true },
    { code: 'IdempotencyConflict', retryable: false },
  ])('distinguishes export creation conflict $code', async ({ code, retryable }) => {
    const harness = await RouterTestingHarness.create('/feedback/presentation');
    const root = harness.routeNativeElement!;
    const button = (label: string) => [...root.querySelectorAll('button')].find(item => item.textContent?.trim() === label);
    command.mockImplementationOnce(() => throwError(() => new HttpErrorResponse({
      status: 409, error: { error: { code } },
    })));
    button('集計を準備')!.click();
    harness.detectChanges();

    expect(command).toHaveBeenCalledTimes(1);
    expect(button('JSONを確認・保存')).toBeUndefined();
    expect(download).not.toHaveBeenCalled();
    if (retryable) {
      expect(button('集計を準備')).toBeUndefined();
      expect(button('同じ要求を再確認')?.disabled).toBe(false);
      button('同じ要求を再確認')!.click();
      expect(command.mock.calls[0]).toEqual(command.mock.calls[1]);
    } else {
      expect(button('同じ要求を再確認')).toBeUndefined();
      expect(button('集計を準備')).toBeDefined();
      button('集計を準備')!.click();
      expect(command.mock.calls[0]).not.toEqual(command.mock.calls[1]);
    }
    harness.detectChanges();
    expect(command).toHaveBeenCalledTimes(2);
    expect(button('JSONを確認・保存')).toBeDefined();
    expect(download).not.toHaveBeenCalled();
  });

  it('keeps an interrupted in-flight creation pending across ordinary catch-up but ignores the late receipt', async () => {
    const harness = await RouterTestingHarness.create('/feedback/presentation');
    const root = harness.routeNativeElement!;
    const button = (label: string) => [...root.querySelectorAll('button')].find(item => item.textContent?.trim() === label);
    const pending = new Subject<{ exportRequestId: string }>();
    command.mockReturnValueOnce(pending);
    button('集計を準備')!.click();
    feedbackCatchUp!();
    pending.next({ exportRequestId: 'stale-export' });
    pending.complete();
    harness.detectChanges();
    expect(button('JSONを確認・保存')).toBeUndefined();
    expect(button('同じ要求を再確認')).toBeDefined();
    expect(command).toHaveBeenCalledTimes(1);

    button('同じ要求を再確認')!.click();
    harness.detectChanges();
    expect(command.mock.calls[0]).toEqual(command.mock.calls[1]);
    expect(button('JSONを確認・保存')).toBeDefined();
  });

  it('does not retain an export creation key after the protected boundary is cleared', async () => {
    const harness = await RouterTestingHarness.create('/feedback/presentation');
    const root = harness.routeNativeElement!;
    const button = (label: string) => [...root.querySelectorAll('button')].find(item => item.textContent?.trim() === label);
    command.mockImplementationOnce(() => throwError(() => new HttpErrorResponse({ status: 0 })));
    button('集計を準備')!.click();
    harness.detectChanges();
    expect(button('同じ要求を再確認')).toBeDefined();

    feedbackClearer!();
    harness.detectChanges();
    expect(button('同じ要求を再確認')).toBeUndefined();
    expect(button('JSONを確認・保存')).toBeUndefined();
    button('集計を準備')!.click();
    harness.detectChanges();
    expect(command).toHaveBeenCalledTimes(2);
    expect(command.mock.calls[0]).not.toEqual(command.mock.calls[1]);
  });

  it('drops an unresolved detail intent when detail export authority is withdrawn', async () => {
    exportCapabilities = { exportAggregate: true, exportDetail: true };
    const harness = await RouterTestingHarness.create('/feedback/presentation');
    const root = harness.routeNativeElement!;
    const button = (label: string) => [...root.querySelectorAll('button')].find(item => item.textContent?.trim() === label);
    command.mockImplementationOnce(() => throwError(() => new HttpErrorResponse({ status: 0 })));
    button('詳細を準備')!.click();
    harness.detectChanges();
    exportCapabilities = { exportAggregate: true, exportDetail: false };
    feedbackCatchUp!();
    harness.detectChanges();
    expect(button('同じ要求を再確認')).toBeUndefined();
    expect(button('詳細を準備')).toBeUndefined();
    expect(button('集計を準備')).toBeDefined();
    exportCapabilities = { exportAggregate: true, exportDetail: true };
    feedbackCatchUp!();
    harness.detectChanges();
    expect(button('同じ要求を再確認')).toBeUndefined();
    expect(command).toHaveBeenCalledTimes(1);
  });

  it.each([400, 401, 403, 404, 409, 410])('does not offer an unconfirmed creation retry after definitive HTTP %s', async status => {
    const harness = await RouterTestingHarness.create('/feedback/presentation');
    const root = harness.routeNativeElement!;
    const button = (label: string) => [...root.querySelectorAll('button')].find(item => item.textContent?.trim() === label);
    command.mockImplementationOnce(() => throwError(() => new HttpErrorResponse({ status })));
    button('集計を準備')!.click();
    harness.detectChanges();
    expect(button('同じ要求を再確認')).toBeUndefined();
    expect(button('JSONを確認・保存')).toBeUndefined();
    expect(command).toHaveBeenCalledTimes(1);
    expect(download).not.toHaveBeenCalled();
  });

  it('allows an explicit end to the receipt check without claiming server cancellation', async () => {
    const i18n = TestBed.inject(I18nService);
    const original = i18n.locale();
    try {
      i18n.setLocale('en');
      const harness = await RouterTestingHarness.create('/feedback/presentation');
      const root = harness.routeNativeElement!;
      const button = (label: string) => [...root.querySelectorAll('button')].find(item => item.textContent?.trim() === label);
      command.mockImplementationOnce(() => throwError(() => new HttpErrorResponse({ status: 0 })));
      button('Prepare summary export')!.click();
      harness.detectChanges();
      expect(root.textContent).toContain('does not cancel an export already accepted by the server');
      button('Stop checking this request')!.click();
      harness.detectChanges();
      expect(button('Retry the same request')).toBeUndefined();
      expect(button('Prepare summary export')).toBeDefined();
      expect(command).toHaveBeenCalledTimes(1);
      expect(download).not.toHaveBeenCalled();
    } finally {
      i18n.setLocale(original);
      // Flush the root persistence effect before TestBed destroys the service.
      TestBed.tick();
    }
  });

  it('presents durable status and confirms cancellation without issuing a grant', async () => {
    durableExport = true;
    exportState = 'queued';
    const harness = await RouterTestingHarness.create('/feedback/presentation');
    const root = harness.routeNativeElement!;
    const button = (label: string) => [...root.querySelectorAll('button')].find(item => item.textContent?.trim() === label);
    button('集計を準備')!.click();
    harness.detectChanges();
    expect(root.textContent).toContain('試行回数 2');
    expect(button('CSVを確認・保存')).toBeUndefined();

    button('出力を取り消す')!.click();
    harness.detectChanges();
    expect(command).toHaveBeenCalledTimes(1);
    button('取り消す')!.click();
    harness.detectChanges();
    expect(command).toHaveBeenNthCalledWith(2, 'POST', 'presentation-feedback-exports/export/cancel', {});
    expect(root.textContent).toContain('取り消し済み');
    expect(root.textContent).toContain('試行回数 3');
    expect(download).not.toHaveBeenCalled();
  });

  it.each([
    { label: 'empty completion', response: EMPTY },
    { label: 'null receipt', response: of(null) },
    { label: 'missing identity', response: of({ state: 'cancelled' }) },
    { label: 'different identity', response: of({ exportRequestId: 'other', state: 'cancelled' }) },
    { label: 'missing state', response: of({ exportRequestId: 'export' }) },
    { label: 'non-cancelled state', response: of({ exportRequestId: 'export', state: 'ready' }) },
    { label: 'invalid attempt count', response: of({ exportRequestId: 'export', state: 'cancelled', attemptCount: -1 }) },
  ])('does not claim cancellation after $label and permits an explicit retry', async ({ response }) => {
    durableExport = true;
    exportState = 'queued';
    const harness = await RouterTestingHarness.create('/feedback/presentation');
    const root = harness.routeNativeElement!;
    const button = (label: string) => [...root.querySelectorAll('button')].find(item => item.textContent?.trim() === label);
    button('集計を準備')!.click();
    harness.detectChanges();
    button('出力を取り消す')!.click();
    harness.detectChanges();
    command.mockReturnValueOnce(response);
    button('取り消す')!.click();
    harness.detectChanges();

    expect(command).toHaveBeenCalledTimes(2);
    expect(root.textContent).toContain('待機中');
    expect(root.textContent).toContain('試行回数 2');
    expect(root.textContent).toContain('操作を完了できませんでした。');
    expect(root.textContent).not.toContain('取り消し済み');
    expect(root.textContent).not.toContain('出力を取り消しました。');
    expect(button('状態を確認')?.disabled).toBe(false);
    expect(button('取り消す')?.disabled).toBe(false);
    expect(button('CSVを確認・保存')).toBeUndefined();
    expect(download).not.toHaveBeenCalled();

    button('取り消す')!.click();
    harness.detectChanges();

    expect(command).toHaveBeenCalledTimes(3);
    expect(command).toHaveBeenNthCalledWith(3, 'POST', 'presentation-feedback-exports/export/cancel', {});
    expect(root.textContent).toContain('取り消し済み');
    expect(root.textContent).toContain('試行回数 3');
    expect(root.textContent).not.toContain('操作を完了できませんでした。');
    expect(download).not.toHaveBeenCalled();
  });

  it('can reconcile an unconfirmed cancellation by reading the current status without another command', async () => {
    durableExport = true;
    exportState = 'queued';
    const harness = await RouterTestingHarness.create('/feedback/presentation');
    const root = harness.routeNativeElement!;
    const button = (label: string) => [...root.querySelectorAll('button')].find(item => item.textContent?.trim() === label);
    button('集計を準備')!.click();
    harness.detectChanges();
    button('出力を取り消す')!.click();
    harness.detectChanges();
    command.mockReturnValueOnce(EMPTY);
    button('取り消す')!.click();
    harness.detectChanges();

    exportState = 'cancelled';
    button('状態を確認')!.click();
    harness.detectChanges();

    expect(root.textContent).toContain('取り消し済み');
    expect(root.textContent).not.toContain('操作を完了できませんでした。');
    expect(root.textContent).not.toContain('出力を取り消しました。');
    expect(button('取り消す')).toBeUndefined();
    expect(command).toHaveBeenCalledTimes(2);
    expect(download).not.toHaveBeenCalled();
  });

  it('reuses the durable grant key after a response is interrupted', async () => {
    durableExport = true;
    const harness = await RouterTestingHarness.create('/feedback/presentation');
    const root = harness.routeNativeElement!;
    const button = (label: string) => [...root.querySelectorAll('button')].find(item => item.textContent?.trim() === label);
    button('集計を準備')!.click();
    harness.detectChanges();
    command.mockImplementationOnce(() => throwError(() => new HttpErrorResponse({ status: 0 })));
    button('CSVを確認・保存')!.click();
    harness.detectChanges();
    command.mockImplementationOnce(() => of({ grantId: 'expired' }));
    const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});
    const objectUrl = vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:synthetic-aq-grant-retry');
    try {
      button('CSVを確認・保存')!.click();
      expect(command.mock.calls[1]).toEqual(command.mock.calls[2]);
      expect(download).toHaveBeenCalledTimes(1);
    } finally {
      click.mockRestore();
      objectUrl.mockRestore();
    }
  });

  it.each([
    { label: 'empty completion', response: EMPTY },
    { label: 'missing grant identity', response: of({ exportRequestId: 'export' }) },
    { label: 'blank grant identity', response: of({ grantId: ' ' }) },
    { label: 'invalid expiry', response: of({ grantId: 'grant', expiresAt: 'invalid' }) },
  ])('reuses the durable grant key after $label without requesting content', async ({ response }) => {
    durableExport = true;
    const harness = await RouterTestingHarness.create('/feedback/presentation');
    const root = harness.routeNativeElement!;
    const button = (label: string) => [...root.querySelectorAll('button')].find(item => item.textContent?.trim() === label);
    const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});
    const objectUrl = vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:synthetic-aq-grant-receipt');
    try {
      button('集計を準備')!.click();
      harness.detectChanges();
      command.mockReturnValueOnce(response);
      button('CSVを確認・保存')!.click();
      harness.detectChanges();

      expect(command).toHaveBeenCalledTimes(2);
      expect(download).not.toHaveBeenCalled();
      expect(click).not.toHaveBeenCalled();
      expect(objectUrl).not.toHaveBeenCalled();
      expect(button('CSVを確認・保存')?.disabled).toBe(false);

      button('CSVを確認・保存')!.click();
      harness.detectChanges();

      expect(command).toHaveBeenCalledTimes(3);
      expect(command.mock.calls[1]).toEqual(command.mock.calls[2]);
      expect(download).toHaveBeenCalledTimes(1);
      expect(download).toHaveBeenCalledWith('presentation-feedback-exports/export/download-grants/grant/content', { format: 'csv' });
      expect(click).toHaveBeenCalledTimes(1);
    } finally {
      click.mockRestore();
      objectUrl.mockRestore();
    }
  });

  it('does not request content with an expired valid grant and uses a new key on the next save', async () => {
    durableExport = true;
    const harness = await RouterTestingHarness.create('/feedback/presentation');
    const root = harness.routeNativeElement!;
    const button = (label: string) => [...root.querySelectorAll('button')].find(item => item.textContent?.trim() === label);
    const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});
    const objectUrl = vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:synthetic-aq-expired-grant');
    try {
      button('集計を準備')!.click();
      harness.detectChanges();
      command.mockReturnValueOnce(of({ grantId: 'expired', expiresAt: '2000-01-01T00:00:00Z' }));
      button('CSVを確認・保存')!.click();
      harness.detectChanges();

      expect(command).toHaveBeenCalledTimes(2);
      expect(download).not.toHaveBeenCalled();
      expect(click).not.toHaveBeenCalled();
      expect(button('CSVを確認・保存')?.disabled).toBe(false);

      button('CSVを確認・保存')!.click();
      harness.detectChanges();

      expect(command).toHaveBeenCalledTimes(3);
      expect(command).toHaveBeenNthCalledWith(2, 'POST', 'presentation-feedback-exports/export/download-grants',
        {}, expect.any(String));
      expect(command).toHaveBeenNthCalledWith(3, 'POST', 'presentation-feedback-exports/export/download-grants',
        {}, expect.any(String));
      expect(command.mock.calls[1]).not.toEqual(command.mock.calls[2]);
      expect(download).toHaveBeenCalledWith('presentation-feedback-exports/export/download-grants/grant/content', { format: 'csv' });
      expect(click).toHaveBeenCalledTimes(1);
    } finally {
      click.mockRestore();
      objectUrl.mockRestore();
    }
  });

  it('retains an authorized prepared export through routine catch-up but clears it on a protected boundary', async () => {
    summaryMode = 'available';
    const harness = await RouterTestingHarness.create('/feedback/presentation');
    const root = harness.routeNativeElement!;
    const button = (label: string) => [...root.querySelectorAll('button')].find(item => item.textContent?.trim() === label);
    button('集計を準備')!.click();
    harness.detectChanges();
    expect(button('JSONを確認・保存')).toBeDefined();

    feedbackCatchUp!();
    harness.detectChanges();
    expect(button('JSONを確認・保存')).toBeDefined();
    expect(command).toHaveBeenCalledTimes(1);

    feedbackClearer!();
    harness.detectChanges();
    expect(button('集計を準備')).toBeDefined();
    expect(button('JSONを確認・保存')).toBeUndefined();
    expect(root.textContent).not.toContain('出力を要求しました。');
    expect(download).not.toHaveBeenCalled();
  });

  it.each(['status', 'grant', 'content'] as const)('reports an interrupted %s save after routine catch-up and permits an explicit retry', async stage => {
    durableExport = true;
    summaryMode = 'available';
    const harness = await RouterTestingHarness.create('/feedback/presentation');
    const root = harness.routeNativeElement!;
    const button = (label: string) => [...root.querySelectorAll('button')].find(item => item.textContent?.trim() === label);
    const pendingStatus = new Subject<{ exportRequestId: string; state: string }>();
    const pendingGrant = new Subject<{ grantId: string }>();
    const pendingBytes = new Subject<Blob>();
    const createUrl = vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:synthetic-aq-interrupted-save');
    const linkClick = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});
    try {
      button('集計を準備')!.click();
      harness.detectChanges();
      if (stage === 'status') exportStatusOverride = pendingStatus;
      if (stage === 'grant') command.mockReturnValueOnce(pendingGrant);
      if (stage === 'content') download.mockReturnValueOnce(pendingBytes);
      button('CSVを確認・保存')!.click();
      harness.detectChanges();
      expect(button('CSVを確認・保存')?.disabled).toBe(true);
      const commandsBefore = command.mock.calls.length;
      const downloadsBefore = download.mock.calls.length;
      expect(commandsBefore).toBe(stage === 'status' ? 1 : 2);
      expect(downloadsBefore).toBe(stage === 'content' ? 1 : 0);

      feedbackCatchUp!();
      exportStatusOverride = undefined;
      harness.detectChanges();
      expect(root.textContent).toContain('表示の更新により保存処理が中断されました。');
      expect(button('CSVを確認・保存')?.disabled).toBe(false);

      pendingStatus.next({ exportRequestId: 'export', state: 'ready' });
      pendingStatus.complete();
      pendingGrant.next({ grantId: 'stale-grant' });
      pendingGrant.complete();
      pendingBytes.next(new Blob(['synthetic'], { type: 'text/csv' }));
      pendingBytes.complete();
      harness.detectChanges();
      expect(command).toHaveBeenCalledTimes(commandsBefore);
      expect(download).toHaveBeenCalledTimes(downloadsBefore);
      expect(createUrl).not.toHaveBeenCalled();
      expect(linkClick).not.toHaveBeenCalled();
      expect(root.textContent).not.toContain('出力を保存しました。');
      expect(root.textContent).toContain('表示の更新により保存処理が中断されました。');

      button('CSVを確認・保存')!.click();
      harness.detectChanges();
      expect(command).toHaveBeenCalledTimes(commandsBefore + 1);
      if (stage === 'grant') expect(command.mock.calls[1]).toEqual(command.mock.calls[2]);
      if (stage === 'content') expect(command.mock.calls[1]).not.toEqual(command.mock.calls[2]);
      expect(download).toHaveBeenCalledTimes(downloadsBefore + 1);
      expect(download).toHaveBeenLastCalledWith('presentation-feedback-exports/export/download-grants/grant/content', { format: 'csv' });
      expect(linkClick).toHaveBeenCalledTimes(1);
      expect(root.textContent).toContain('出力を保存しました。');
      expect(root.textContent).not.toContain('表示の更新により保存処理が中断されました。');
    } finally {
      linkClick.mockRestore();
      createUrl.mockRestore();
    }
  });

  it('removes the interrupted save notice and intent when detail authority is withdrawn during catch-up', async () => {
    durableExport = true;
    summaryMode = 'available';
    exportCapabilities = { exportAggregate: true, exportDetail: true };
    const harness = await RouterTestingHarness.create('/feedback/presentation');
    const root = harness.routeNativeElement!;
    const button = (label: string) => [...root.querySelectorAll('button')].find(item => item.textContent?.trim() === label);
    button('詳細を準備')!.click();
    harness.detectChanges();
    const pendingGrant = new Subject<{ grantId: string }>();
    command.mockReturnValueOnce(pendingGrant);
    button('CSVを確認・保存')!.click();
    exportCapabilities = { exportAggregate: true, exportDetail: false };
    feedbackCatchUp!();
    pendingGrant.next({ grantId: 'stale-grant' });
    pendingGrant.complete();
    harness.detectChanges();

    expect(button('CSVを確認・保存')).toBeUndefined();
    expect(root.textContent).not.toContain('表示の更新により保存処理が中断されました。');
    expect(download).not.toHaveBeenCalled();
    exportCapabilities = { exportAggregate: true, exportDetail: true };
    feedbackCatchUp!();
    harness.detectChanges();
    expect(button('詳細を準備')).toBeDefined();
    expect(button('CSVを確認・保存')).toBeUndefined();
    expect(command).toHaveBeenCalledTimes(2);
    expect(download).not.toHaveBeenCalled();
  });

  it('discards a prepared detail export when only aggregate authority remains', async () => {
    summaryMode = 'available';
    exportCapabilities = { exportAggregate: true, exportDetail: true };
    const harness = await RouterTestingHarness.create('/feedback/presentation');
    const root = harness.routeNativeElement!;
    const button = (label: string) => [...root.querySelectorAll('button')].find(item => item.textContent?.trim() === label);
    button('詳細を準備')!.click();
    harness.detectChanges();
    expect(button('JSONを確認・保存')).toBeDefined();

    exportCapabilities = { exportAggregate: true, exportDetail: false };
    feedbackCatchUp!();
    harness.detectChanges();
    expect(button('集計を準備')).toBeDefined();
    expect(button('詳細を準備')).toBeUndefined();
    expect(button('JSONを確認・保存')).toBeUndefined();

    exportCapabilities = { exportAggregate: true, exportDetail: true };
    feedbackCatchUp!();
    harness.detectChanges();
    expect(button('JSONを確認・保存')).toBeUndefined();
    expect(command).toHaveBeenCalledTimes(1);
    expect(download).not.toHaveBeenCalled();
  });

  it('discards a prepared export when current capability retrieval fails', async () => {
    summaryMode = 'available';
    const harness = await RouterTestingHarness.create('/feedback/presentation');
    const root = harness.routeNativeElement!;
    const button = (label: string) => [...root.querySelectorAll('button')].find(item => item.textContent?.trim() === label);
    button('集計を準備')!.click();
    harness.detectChanges();
    workspaceDenied = true;
    feedbackCatchUp!();
    harness.detectChanges();
    expect(button('JSONを確認・保存')).toBeUndefined();

    workspaceDenied = false;
    durableExport = false;
    feedbackCatchUp!();
    harness.detectChanges();
    expect(button('集計を準備')).toBeDefined();
    expect(button('JSONを確認・保存')).toBeUndefined();
    expect(download).not.toHaveBeenCalled();
  });

  it('ignores a late grant response after protected state is cleared', async () => {
    summaryMode = 'available';
    const harness = await RouterTestingHarness.create('/feedback/presentation');
    const root = harness.routeNativeElement!;
    const button = (label: string) => [...root.querySelectorAll('button')].find(item => item.textContent?.trim() === label);
    button('集計を準備')!.click();
    harness.detectChanges();
    const pendingGrant = new Subject<{ grantId: string }>();
    command.mockReturnValueOnce(pendingGrant);
    button('JSONを確認・保存')!.click();
    feedbackClearer!();
    pendingGrant.next({ grantId: 'stale-grant' });
    pendingGrant.complete();
    harness.detectChanges();

    expect(button('JSONを確認・保存')).toBeUndefined();
    expect(download).not.toHaveBeenCalled();
    expect(root.textContent).not.toContain('保存の準備ができました。');
  });

  it('ignores late attachment bytes after protected state is cleared', async () => {
    summaryMode = 'available';
    const createUrl = vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:synthetic-stale-export');
    const linkClick = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => undefined);
    try {
      const harness = await RouterTestingHarness.create('/feedback/presentation');
      const root = harness.routeNativeElement!;
      const button = (label: string) => [...root.querySelectorAll('button')].find(item => item.textContent?.trim() === label);
      button('集計を準備')!.click();
      harness.detectChanges();
      const pendingBytes = new Subject<Blob>();
      download.mockReturnValueOnce(pendingBytes);
      button('JSONを確認・保存')!.click();
      expect(download).toHaveBeenCalledTimes(1);
      feedbackClearer!();
      pendingBytes.next(new Blob(['{}'], { type: 'application/json' }));
      pendingBytes.complete();
      harness.detectChanges();

      expect(button('JSONを確認・保存')).toBeUndefined();
      expect(createUrl).not.toHaveBeenCalled();
      expect(linkClick).not.toHaveBeenCalled();
      expect(root.textContent).not.toContain('出力を保存しました。');
    } finally {
      linkClick.mockRestore();
      createUrl.mockRestore();
    }
  });

  it.each(invalidStatusReceipts)('retains an explicitly retryable save after $label', async ({ response }) => {
    durableExport = true;
    const harness = await RouterTestingHarness.create('/feedback/presentation');
    const root = harness.routeNativeElement!;
    const button = (label: string) => [...root.querySelectorAll('button')].find(item => item.textContent?.trim() === label);
    const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});
    const objectUrl = vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:synthetic-aq-status-retry');
    try {
      button('集計を準備')!.click();
      harness.detectChanges();
      exportStatusOverride = response;
      button('CSVを確認・保存')!.click();
      harness.detectChanges();

      expect(command).toHaveBeenCalledTimes(1);
      expect(download).not.toHaveBeenCalled();
      expect(click).not.toHaveBeenCalled();
      expect(objectUrl).not.toHaveBeenCalled();
      expect(root.textContent).toContain('操作を完了できませんでした。');
      expect(button('CSVを確認・保存')?.disabled).toBe(false);

      exportStatusOverride = undefined;
      button('CSVを確認・保存')!.click();
      harness.detectChanges();

      expect(command).toHaveBeenCalledTimes(2);
      expect(command).toHaveBeenNthCalledWith(2, 'POST', 'presentation-feedback-exports/export/download-grants',
        {}, expect.any(String));
      expect(download).toHaveBeenCalledExactlyOnceWith(
        'presentation-feedback-exports/export/download-grants/grant/content', { format: 'csv' });
      expect(click).toHaveBeenCalledTimes(1);
      expect(root.textContent).not.toContain('操作を完了できませんでした。');
    } finally {
      click.mockRestore();
      objectUrl.mockRestore();
    }
  });

  it('clears an earlier save confirmation when the next status receipt is invalid', async () => {
    durableExport = true;
    const harness = await RouterTestingHarness.create('/feedback/presentation');
    const root = harness.routeNativeElement!;
    const button = (label: string) => [...root.querySelectorAll('button')].find(item => item.textContent?.trim() === label);
    const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});
    const objectUrl = vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:synthetic-aq-save');
    try {
      button('集計を準備')!.click();
      harness.detectChanges();
      button('CSVを確認・保存')!.click();
      harness.detectChanges();
      expect(root.textContent).toContain('出力を保存しました。');

      exportStatusOverride = invalidStatusReceipts[0].response;
      button('JSONを確認・保存')!.click();
      harness.detectChanges();
      expect(root.textContent).toContain('操作を完了できませんでした。');
      expect(root.textContent).not.toContain('出力を保存しました。');
      expect(button('JSONを確認・保存')?.disabled).toBe(false);
      expect(download).toHaveBeenCalledTimes(1);
    } finally {
      click.mockRestore();
      objectUrl.mockRestore();
    }
  });

  it.each(invalidStatusReceipts)('keeps the last valid durable status and permits checking again after $label', async ({ response }) => {
    durableExport = true;
    exportStatusOverride = response;
    const harness = await RouterTestingHarness.create('/feedback/presentation');
    const root = harness.routeNativeElement!;
    const button = (label: string) => [...root.querySelectorAll('button')].find(item => item.textContent?.trim() === label);
    button('集計を準備')!.click();
    harness.detectChanges();

    expect(root.textContent).toContain('待機中');
    expect(root.textContent).toContain('操作を完了できませんでした。');
    expect(button('状態を確認')?.disabled).toBe(false);
    expect(button('CSVを確認・保存')).toBeUndefined();
    expect(command).toHaveBeenCalledTimes(1);
    expect(download).not.toHaveBeenCalled();

    exportStatusOverride = undefined;
    button('状態を確認')!.click();
    harness.detectChanges();

    expect(root.textContent).toContain('保存可能');
    expect(root.textContent).not.toContain('操作を完了できませんでした。');
    expect(button('状態を確認')).toBeUndefined();
    expect(button('CSVを確認・保存')?.disabled).toBe(false);
    expect(command).toHaveBeenCalledTimes(1);
    expect(download).not.toHaveBeenCalled();
  });

  it('discards a terminal export and requires a new preparation', async () => {
    summaryMode = 'available';
    exportState = 'expired';
    const harness = await RouterTestingHarness.create('/feedback/presentation');
    const root = harness.routeNativeElement!;
    const button = (label: string) => [...root.querySelectorAll('button')].find(item => item.textContent?.trim() === label);
    button('集計を準備')!.click();
    harness.detectChanges();
    button('JSONを確認・保存')!.click();
    harness.detectChanges();

    expect(button('JSONを確認・保存')).toBeUndefined();
    expect(button('集計を準備')).toBeDefined();
    expect(root.textContent).toContain('この出力を保存できません。');
    expect(command).toHaveBeenCalledTimes(1);
    expect(download).not.toHaveBeenCalled();
  });

  it('requests the displayed numeric summary through the authorized aggregate export', async () => {
    summaryMode = 'available';
    const harness = await RouterTestingHarness.create('/feedback/presentation');
    const root = harness.routeNativeElement!;
    expect(root.querySelector('.aq-box-values')?.textContent).toContain('17');
    [...root.querySelectorAll('button')].find(button => button.textContent?.trim() === '集計を準備')!.click();
    expect(command).toHaveBeenCalledExactlyOnceWith(
      'POST', 'presentations/presentation/feedback-export', {
        mode: 'aggregate', columns: ['questionLabel', 'choiceCount', 'eligibleDenominator', 'numericMean', 'numericMedian',
          'numericModes', 'numericLowerQuartile', 'numericUpperQuartile', 'populationStdDev', 'numericFrequencies'],
      }, expect.any(String));
  });

  it('switches the protected export controls and current status between English and Japanese', async () => {
    const i18n = TestBed.inject(I18nService);
    const original = i18n.locale();
    exportState = 'queued';
    try {
      i18n.setLocale('en');
      const harness = await RouterTestingHarness.create('/feedback/presentation');
      const root = harness.routeNativeElement!;
      const button = (label: string) => [...root.querySelectorAll('button')]
        .find(item => item.textContent?.trim() === label);
      const prepare = button('Prepare summary export')!;
      expect(prepare.closest('[lang]')?.getAttribute('lang')).toBe('en');
      expect(button('Prepare detailed export')).toBeUndefined();
      expect(button('Check and save JSON')).toBeUndefined();
      prepare.click();
      harness.detectChanges();
      button('Check and save JSON')!.click();
      harness.detectChanges();
      expect(root.querySelector('[role="status"][lang="en"]')?.textContent).toBe('Preparing the export.');
      expect(command).toHaveBeenCalledTimes(1);
      expect(download).not.toHaveBeenCalled();

      i18n.setLocale('ja');
      harness.detectChanges();
      expect(button('JSONを確認・保存')?.closest('[lang]')?.getAttribute('lang')).toBe('ja');
      expect(root.querySelector('[role="status"][lang="ja"]')?.textContent).toBe('出力を準備中です。');
      expect(command).toHaveBeenCalledTimes(1);
    } finally {
      i18n.setLocale(original);
    }
  });

  it('clears the rendered chart and table when the protected summary refresh is denied', async () => {
    summaryMode = 'available';
    const harness = await RouterTestingHarness.create('/feedback/presentation');
    const root = harness.routeNativeElement!;
    expect(root.querySelector('.aq-box-plot')).not.toBeNull();
    expect(root.querySelector('.aq-box-values')?.textContent).toContain('17');

    summaryMode = 'revoked';
    feedbackClearer!();
    harness.detectChanges();

    expect(root.querySelector('.aq-box-plot')).toBeNull();
    expect(root.querySelector('.aq-box-values')).toBeNull();
    expect(root.textContent).not.toContain('Withdrawn rating');
    expect(root.querySelector('[role="alert"]')?.textContent).toContain('フィードバックを表示できません');
  });

  it('requests question-scoped pages and leaves the presentation totals intact', async () => {
    summaryMode = 'available';
    const harness = await RouterTestingHarness.create('/feedback/presentation');
    const root = harness.routeNativeElement!;
    expect(root.textContent).toContain('Keep the examples');
    const select = root.querySelector<HTMLSelectElement>('select[aria-describedby="aq-feedback-question-scope"]')!;
    expect([...select.options].map(option => option.textContent?.trim())).toEqual(['すべての設問', 'Withdrawn rating']);
    select.value = 'internal-number';
    select.dispatchEvent(new Event('change'));
    harness.detectChanges();

    expect(queriedFeedback).toHaveBeenCalledWith('presentations/presentation/feedback', { fieldKey: 'internal-number' });
    expect(queriedFeedback).toHaveBeenLastCalledWith('presentations/presentation/feedback-summary', undefined);
    expect(root.querySelector('.aq-response-total')?.textContent).toContain('回答数 1');
    expect(root.textContent).toContain('Rating 17');
    expect(root.textContent).not.toContain('Keep the examples');

    const more = [...root.querySelectorAll('button')].find(button => button.textContent?.trim() === 'さらに表示')!;
    more.click();
    harness.detectChanges();
    expect(queriedFeedback).toHaveBeenCalledWith('presentations/presentation/feedback', {
      fieldKey: 'internal-number', cursor: 'number-cursor',
    });
    expect(root.textContent).toContain('Rating 17');
    expect(root.textContent).toContain('Rating 12');

    select.value = '';
    select.dispatchEvent(new Event('change'));
    harness.detectChanges();
    expect(queriedFeedback.mock.calls.slice(-2)).toEqual([
      ['presentations/presentation/feedback', {}], ['presentations/presentation/feedback-summary', undefined],
    ]);
    expect(root.textContent).toContain('Keep the examples');
    expect(root.textContent).not.toContain('Rating 12');
  });

  it('discards the filtered response when its eligible question disappears on refresh', async () => {
    summaryMode = 'available';
    const harness = await RouterTestingHarness.create('/feedback/presentation');
    const root = harness.routeNativeElement!;
    const select = root.querySelector<HTMLSelectElement>('select[aria-describedby="aq-feedback-question-scope"]')!;
    select.value = 'internal-number';
    select.dispatchEvent(new Event('change'));
    harness.detectChanges();
    expect(root.textContent).toContain('Rating 17');

    summaryMode = 'withdrawn';
    feedbackClearer!();
    harness.detectChanges();

    expect(root.querySelector('select[aria-describedby="aq-feedback-question-scope"]')).toBeNull();
    expect(root.textContent).not.toContain('Rating 17');
    expect(root.textContent).not.toContain('Withdrawn rating');
    expect(root.textContent).toContain('Keep the examples');
    expect(queriedFeedback.mock.calls.slice(-2)).toEqual([
      ['presentations/presentation/feedback', {}], ['presentations/presentation/feedback-summary', undefined],
    ]);
  });
});

describe('AQ moderation queue continuation', () => {
  const openedAtUtc = '2026-11-29T01:00:00Z';
  const report = (index: number) => ({
    openedAtUtc, report: { reportId: `report-${index}`, state: 'open', versionNo: 1 },
  });
  const read = vi.fn();
  const command = vi.fn();
  let invalidations: Subject<{ eventType: string; aggregateId: string }>;
  let clearProtectedState: () => void;

  beforeEach(() => {
    read.mockReset();
    command.mockReset();
    invalidations = new Subject();
    TestBed.configureTestingModule({
      providers: [
        provideRouter([{ path: 'feedback/:presentationId', component: AqFeedbackDetail }]),
        {
          provide: RealtimeFacade, useValue: {
            registerProtectedStateClearer: (_: string, clear: () => void) => {
              clearProtectedState = clear;
              return () => undefined;
            },
            registerCatchUp: () => () => undefined,
            durableEvents$: invalidations,
            initialSynchronizationSettled: () => true,
          },
        },
        { provide: AqApi, useValue: { read, command } },
      ],
    });
  });

  function reviewButtons(root: HTMLElement): HTMLButtonElement[] {
    return Array.from(root.querySelectorAll<HTMLButtonElement>('button'))
      .filter(button => button.textContent?.includes('通報を確認する'));
  }

  it('creates a follow-up Task only on an explicit click and keeps report resolution available', async () => {
    const entry = report(1);
    const task = { projectId: 'project-id', taskId: 'task-id' };
    let created = false;
    let canReview = true;
    read.mockImplementation((path: string) => {
      if (path.endsWith('/feedback-reports')) return of({ items: [entry] });
      if (path.endsWith('/feedback-summary')) return of({ responses: 0, questions: [] });
      if (path === 'feedback/reports/report-1') {
        if (!canReview) return throwError(() => new HttpErrorResponse({ status: 404 }));
        return of({
          report: { ...entry.report, versionNo: created ? 2 : 1 },
          reason: 'Synthetic reason',
          ...(created ? { followUpTask: task } : { canCreateFollowUpTask: true }),
        });
      }
      return of({ items: [] });
    });
    command.mockImplementation(() => {
      created = true;
      return of({ report: { ...entry.report, versionNo: 2 }, followUpTask: task });
    });
    const harness = await RouterTestingHarness.create('/feedback/presentation');
    const root = harness.routeNativeElement!;
    reviewButtons(root)[0].click();
    harness.detectChanges();
    expect(command).not.toHaveBeenCalled();

    const create = Array.from(root.querySelectorAll<HTMLButtonElement>('button')).find(button =>
      /タスクを作成|Create follow-up Task/.test(button.textContent ?? ''));
    expect(create).toBeDefined();
    create!.click();
    harness.detectChanges();

    expect(command).toHaveBeenCalledExactlyOnceWith('POST', 'feedback/reports/report-1/follow-up-task',
      { expectedVersionNo: 1 });
    const taskLink = () => root.querySelector('a[href="/projects/project-id/tasks/task-id"]');
    expect(taskLink()).not.toBeNull();
    expect(root.querySelector('button[type="submit"]')?.textContent).toContain('処理結果を保存');

    const invalidate = () => {
      invalidations.next({ eventType: 'Feedback.PresentationInvalidated.v1', aggregateId: 'presentation' });
      harness.detectChanges();
    };
    invalidate();
    expect(taskLink()).not.toBeNull();

    canReview = false;
    invalidate();
    expect(taskLink()).toBeNull();
    expect(root.textContent).not.toContain('Synthetic reason');

    canReview = true;
    invalidate();
    reviewButtons(root)[0].click();
    harness.detectChanges();
    expect(taskLink()).not.toBeNull();
    clearProtectedState();
    harness.detectChanges();
    expect(taskLink()).toBeNull();
  });

  it('continues authorized reports even when the current feedback page has no visible answers', async () => {
    const next = new Subject<{ items: ReturnType<typeof report>[] }>();
    read.mockImplementation((path: string, params?: Record<string, string>) => {
      if (path.endsWith('/feedback-reports')) {
        return params?.['cursor'] ? next : of({ items: Array.from({ length: 25 }, (_, index) => report(index)), nextCursor: 'next' });
      }
      if (path.endsWith('/feedback-summary')) return of({ responses: 0, questions: [] });
      return of({ items: [] });
    });
    const harness = await RouterTestingHarness.create('/feedback/presentation');
    const root = harness.routeNativeElement!;
    expect(reviewButtons(root)).toHaveLength(25);
    const more = root.querySelector<HTMLButtonElement>('[data-testid="aq-more-reports"]')!;
    more.click();
    more.click();
    harness.detectChanges();
    expect(more.disabled).toBe(true);
    const continuation = read.mock.calls.filter(([, params]) => params?.['cursor'] === 'next');
    expect(continuation).toEqual([['presentations/presentation/feedback-reports', { state: 'open', cursor: 'next' }]]);

    next.next({ items: [report(24), report(25)] });
    next.complete();
    harness.detectChanges();
    expect(reviewButtons(root)).toHaveLength(26);
    expect(root.querySelector('[data-testid="aq-more-reports"]')).toBeNull();
  });

  it('clears the protected queue after a denied continuation and ignores an earlier report detail response', async () => {
    const pendingReason = new Subject<{ report: ReturnType<typeof report>['report']; reason: string }>();
    read.mockImplementation((path: string, params?: Record<string, string>) => {
      if (path.endsWith('/feedback-reports')) {
        return params?.['cursor']
          ? throwError(() => new HttpErrorResponse({ status: 404 }))
          : of({ items: [report(1)], nextCursor: 'next' });
      }
      if (path === 'feedback/reports/report-1') return pendingReason;
      if (path.endsWith('/feedback-summary')) return of({ responses: 0, questions: [] });
      return of({ items: [] });
    });

    const harness = await RouterTestingHarness.create('/feedback/presentation');
    const root = harness.routeNativeElement!;
    reviewButtons(root)[0].click();
    root.querySelector<HTMLButtonElement>('[data-testid="aq-more-reports"]')!.click();
    pendingReason.next({ report: report(1).report, reason: 'Synthetic sensitive detail' });
    pendingReason.complete();
    harness.detectChanges();

    expect(reviewButtons(root)).toHaveLength(0);
    expect(root.querySelector('[data-testid="aq-more-reports"]')).toBeNull();
    expect(root.textContent).not.toContain('Synthetic sensitive detail');
    expect(root.textContent).not.toContain('未解決の通報');
  });

  it('refreshes the open queue when an authorized detail is already resolved', async () => {
    let resolved = false;
    const queue = vi.fn(() => of({ items: resolved ? [] : [report(1)] }));
    read.mockImplementation((path: string) => {
      if (path.endsWith('/feedback-reports')) return queue();
      if (path === 'feedback/reports/report-1') {
        resolved = true;
        return of({ report: { ...report(1).report, state: 'resolved', versionNo: 2 }, reason: 'Closed case' });
      }
      if (path.endsWith('/feedback-summary')) return of({ responses: 0, questions: [] });
      return of({ items: [] });
    });
    const harness = await RouterTestingHarness.create('/feedback/presentation');
    const root = harness.routeNativeElement!;
    const initialReads = queue.mock.calls.length;
    reviewButtons(root)[0].click();
    harness.detectChanges();

    expect(queue).toHaveBeenCalledTimes(initialReads + 1);
    expect(reviewButtons(root)).toHaveLength(0);
    expect(root.textContent).toContain('未解決の通報はありません');
    expect(root.textContent).not.toContain('Closed case');
  });

  it('clears earlier report details when another moderation read loses access', async () => {
    read.mockImplementation((path: string) => {
      if (path.endsWith('/feedback-reports')) return of({ items: [report(1), report(2)] });
      if (path === 'feedback/reports/report-1') return of({ report: report(1).report, reason: 'Earlier detail' });
      if (path === 'feedback/reports/report-2') return throwError(() => new HttpErrorResponse({ status: 404 }));
      if (path.endsWith('/feedback-summary')) return of({ responses: 0, questions: [] });
      return of({ items: [] });
    });
    const harness = await RouterTestingHarness.create('/feedback/presentation');
    const root = harness.routeNativeElement!;
    reviewButtons(root)[0].click();
    harness.detectChanges();
    expect(root.textContent).toContain('Earlier detail');

    reviewButtons(root)[1].click();
    harness.detectChanges();
    expect(root.textContent).not.toContain('Earlier detail');
    expect(reviewButtons(root)).toHaveLength(0);
  });


  it('resets the resolution draft when another report is selected', async () => {
    read.mockImplementation((path: string) => {
      if (path.endsWith('/feedback-reports')) return of({ items: [report(1), report(2)] });
      if (path === 'feedback/reports/report-1') return of({ report: report(1).report, reason: 'First report' });
      if (path === 'feedback/reports/report-2') return of({ report: report(2).report, reason: 'Second report' });
      if (path.endsWith('/feedback-summary')) return of({ responses: 0, questions: [] });
      return of({ items: [] });
    });
    const harness = await RouterTestingHarness.create('/feedback/presentation');
    const root = harness.routeNativeElement!;
    reviewButtons(root)[0].click();
    harness.detectChanges();
    const form = root.querySelector<HTMLFormElement>('form')!;
    const reason = form.querySelector('textarea')!;
    const resolution = form.querySelector('select')!;
    reason.value = 'Draft for the first report';
    reason.dispatchEvent(new Event('input'));
    resolution.value = 'dismiss';
    resolution.dispatchEvent(new Event('change'));
    harness.detectChanges();

    reviewButtons(root)[1].click();
    harness.detectChanges();
    expect(root.textContent).toContain('Second report');
    expect(reason.value).toBe('');
    expect(resolution.value).toBe('resolve');
  });

});
