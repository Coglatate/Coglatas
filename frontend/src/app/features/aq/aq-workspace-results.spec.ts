import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { HttpErrorResponse } from '@angular/common/http';
import { of, Subject, throwError } from 'rxjs';
import { I18nService } from '../../core/i18n/i18n.service';
import { AQ_FEEDBACK_DETAIL_COPY } from './aq-feedback-detail-copy';
import { AQ_FEEDBACK_INBOX_COPY } from './aq-feedback-inbox-copy';
import { AqApi } from './aq-api';
import { AqWorkspaceResults } from './aq-workspace-results';

describe('Workspace Survey results workspaces', () => {
  function render(mode: 'responses' | 'analytics', read: ReturnType<typeof vi.fn>, command = vi.fn()) {
    const locale = signal<'en' | 'ja'>('en');
    TestBed.configureTestingModule({
      providers: [
        { provide: AqApi, useValue: { read, command } },
        { provide: I18nService, useValue: {
          locale, localeTag: locale, formatNumber: (n: number) => String(n), formatDateTime: (s: string) => s,
        } },
      ],
    });
    const fixture = TestBed.createComponent(AqWorkspaceResults);
    fixture.componentRef.setInput('formId', 'survey');
    fixture.componentRef.setInput('mode', mode);
    fixture.detectChanges();
    const root: HTMLElement = fixture.nativeElement;
    return { fixture, root, locale, button: (name: string) =>
      [...root.querySelectorAll('button')].find(button => button.textContent?.trim() === name)! };
  }

  const rootPath = 'forms/survey/workspace-publication/';
  const entry = { id: 'first', submittedAt: '2026-12-13T10:00:00Z', status: 'submitted', versionId: 'old', versionNo: 1 };

  it('pages through server results and uses the immutable detail projection', async () => {
    const read = vi.fn((path: string, params?: { cursor?: string }) => {
      if (path.endsWith('/versions')) return of({ items: [{ id: 'old', versionNo: 1 }] });
      if (path.endsWith('/responses/first')) return of({
        ...entry, answers: [
          { id: '1', label: 'Original question', visibility: 'visible', choiceLabels: ['Original option', null] },
          { id: '2', label: 'Hidden question', visibility: 'hidden', value: 'hidden content' },
          { id: '3', fieldKey: 'private-key', visibility: 'visible', value: false },
        ],
      });
      return of({ items: params?.cursor ? [{ ...entry, id: 'second' }] : [entry], total: 2, matchingTotal: 2,
        nextCursor: params?.cursor ? undefined : 'cursor' });
    });
    const { fixture, root, locale, button } = render('responses', read);
    expect(read).toHaveBeenCalledWith(rootPath + 'response-catalogue', { pageSize: '25' });
    const trigger = button('View response');
    trigger.focus();
    trigger.click();
    fixture.detectChanges();
    await fixture.whenStable();
    expect(root.ownerDocument.activeElement).toBe(root.querySelector('.detail h4'));
    expect(read).toHaveBeenCalledWith(rootPath + 'responses/first');
    const metadata = root.querySelector('.response-metadata')!;
    expect(Array.from(metadata.querySelectorAll('dt'), term => term.textContent?.trim()))
      .toEqual(['Response ID', 'Submitted at', 'Question version', 'Status']);
    expect(Array.from(metadata.querySelectorAll('dd'), detail => detail.textContent?.trim()))
      .toEqual(['first', entry.submittedAt, 'Version 1', 'Submitted']);
    expect(metadata.querySelector('time')?.dateTime).toBe(entry.submittedAt);
    locale.set('ja');
    fixture.detectChanges();
    expect(Array.from(metadata.querySelectorAll('dt'), term => term.textContent?.trim()))
      .toEqual(['回答 ID', '回答日時', '設問の版', '状態']);
    locale.set('en');
    fixture.detectChanges();
    expect(root.textContent).toContain('Original question');
    expect(root.textContent).toContain('Original option');
    expect(root.textContent).toContain(AQ_FEEDBACK_DETAIL_COPY.en.unavailableQuestionLabel);
    expect(root.textContent).toContain(AQ_FEEDBACK_INBOX_COPY.en.unavailableChoiceLabel);
    expect(root.textContent).toContain(AQ_FEEDBACK_INBOX_COPY.en.no);
    expect(root.textContent).not.toContain('private-key');
    expect(root.textContent).not.toContain('Hidden question');
    expect(root.textContent).not.toContain('hidden content');
    button('Close details').click();
    fixture.detectChanges();
    expect(root.ownerDocument.activeElement).toBe(trigger);
    const next = button('Next');
    next.focus();
    next.click();
    fixture.detectChanges();
    expect(root.ownerDocument.activeElement).toBe(root.querySelector('h3'));
    expect(read).toHaveBeenLastCalledWith(rootPath + 'response-catalogue', { pageSize: '25', cursor: 'cursor' });
    expect(root.textContent).not.toContain('Original option');
  });

  it('identifies an inverted date range and preserves the applied question and version once corrected', () => {
    const read = vi.fn((path: string) => {
      if (path.endsWith('/versions')) return of({ items: [{ id: 'old', versionNo: 1 }] });
      if (path.endsWith('/versions/old')) return of({ fields: [{ fieldKey: 'comment', label: 'Comment', type: 'text' }] });
      return of({ items: [entry], total: 1, matchingTotal: 1 });
    });
    const { fixture, root } = render('responses', read);
    const version = root.querySelector('select')!;
    version.value = 'old';
    version.dispatchEvent(new Event('change'));
    fixture.detectChanges();
    const question = Array.from(root.querySelectorAll('select')).find(select => select.options[1]?.value === 'comment')!;
    question.value = 'comment';
    question.dispatchEvent(new Event('change'));

    const form = root.querySelector('form')!;
    const [from, through] = form.querySelectorAll<HTMLInputElement>('input[type=date]');
    from.value = '2026-12-14';
    through.value = '2026-12-12';
    const previousCalls = read.mock.calls.length;
    form.dispatchEvent(new Event('submit', { cancelable: true }));
    fixture.detectChanges();
    expect(read).toHaveBeenCalledTimes(previousCalls);
    expect(root.ownerDocument.activeElement).toBe(through);
    expect(through.getAttribute('aria-invalid')).toBe('true');
    expect(root.querySelector('#' + through.getAttribute('aria-describedby'))?.textContent)
      .toContain('The end date must be on or after the start date.');

    through.value = '2026-12-14';
    form.dispatchEvent(new Event('submit', { cancelable: true }));
    fixture.detectChanges();
    expect(read).toHaveBeenLastCalledWith(rootPath + 'response-catalogue', {
      versionId: 'old', questionKey: 'comment', submittedFrom: new Date(2026, 11, 14).toISOString(),
      submittedBefore: new Date(2026, 11, 15).toISOString(), order: 'newest', pageSize: '25',
    });
    expect(through.hasAttribute('aria-invalid')).toBe(false);
    expect(through.hasAttribute('aria-describedby')).toBe(false);
  });

  it('retries an older version page without losing the selected version or keyboard focus', () => {
    const pending = new Subject();
    const initial = { id: 'old', versionNo: 1 };
    const versions = vi.fn().mockReturnValueOnce(of({ items: [initial], nextCursor: 'version-page' }))
      .mockReturnValueOnce(pending)
      .mockReturnValueOnce(of({ items: [initial, { id: 'older', versionNo: 0 }], nextCursor: 'version-page' }));
    const read = vi.fn((path: string, params?: { cursor?: string }) => {
      if (path.endsWith('/versions')) return versions(params);
      if (path.endsWith('/versions/old')) return of({ fields: [] });
      return of({ items: [entry], total: 1, matchingTotal: 1 });
    });
    const { fixture, root, button } = render('responses', read);
    const picker = root.querySelector('select')!;
    picker.value = 'old';
    picker.dispatchEvent(new Event('change'));
    fixture.detectChanges();
    const more = button('Load more versions');
    more.focus();
    more.click();
    fixture.detectChanges();
    expect(more.getAttribute('aria-disabled')).toBe('true');
    more.click();
    expect(versions).toHaveBeenCalledTimes(2);
    pending.error(new HttpErrorResponse({ status: 503 }));
    fixture.detectChanges();
    expect(root.ownerDocument.activeElement).toBe(more);
    expect(picker.value).toBe('old');
    expect(more.textContent?.trim()).toBe('Try again');
    more.click();
    fixture.detectChanges();
    expect(versions).toHaveBeenLastCalledWith({ cursor: 'version-page' });
    expect(Array.from(picker.options, option => option.value)).toEqual(['', 'old', 'older']);
    expect(picker.value).toBe('old');
    expect(root.querySelector('[role=alert]')).toBeNull();
  });

  it('clears selected Workspace results when paging versions is denied', () => {
    const initial = { id: 'old', versionNo: 1 };
    const read = vi.fn((path: string, params?: { cursor?: string }) => {
      if (path.endsWith('/versions')) return params?.cursor
        ? throwError(() => new HttpErrorResponse({ status: 403 }))
        : of({ items: [initial], nextCursor: 'version-page' });
      return of({ items: [entry], total: 1, matchingTotal: 1 });
    });
    const { fixture, root, button } = render('responses', read);
    expect(root.querySelector('.entries')).not.toBeNull();
    button('Load more versions').click();
    fixture.detectChanges();
    expect(root.querySelectorAll('select')[0].options).toHaveLength(1);
    expect(root.querySelector('.entries')).toBeNull();
    expect(root.querySelector('[role=alert]')?.textContent).toContain('Results are unavailable.');
    button('Try again').click();
    fixture.detectChanges();
    expect(read).toHaveBeenLastCalledWith(rootPath + 'response-catalogue', { pageSize: '25' });
    expect(root.querySelector('.entries')).not.toBeNull();
  });

  it('keeps focus on the results heading when a failed page is retried', () => {
    const retryPage = new Subject();
    const pages = vi.fn().mockReturnValueOnce(of({
      items: [entry], total: 2, matchingTotal: 2, nextCursor: 'cursor',
    })).mockReturnValueOnce(throwError(() => new HttpErrorResponse({ status: 503 })))
      .mockReturnValueOnce(retryPage);
    const read = vi.fn((path: string, params?: { cursor?: string }) =>
      path.endsWith('/versions') ? of({ items: [] }) : pages(params));
    const { fixture, root, button } = render('responses', read);

    button('Next').click();
    fixture.detectChanges();
    const heading = root.querySelector('h3');
    expect(root.ownerDocument.activeElement).toBe(heading);
    expect(root.querySelector('[role=alert]')?.textContent).toContain('Results could not be loaded.');
    const retry = button('Try again');
    retry.focus();
    retry.click();
    fixture.detectChanges();
    expect(pages.mock.calls).toEqual([
      [{ pageSize: '25' }], [{ pageSize: '25', cursor: 'cursor' }], [{ pageSize: '25', cursor: 'cursor' }],
    ]);
    expect(root.ownerDocument.activeElement).toBe(heading);
    expect(root.querySelector('[role=status]')?.textContent).toContain('Loading');
    retryPage.next({ items: [{ ...entry, id: 'second' }], total: 2, matchingTotal: 2 });
    fixture.detectChanges();
    expect(root.querySelector('[role=alert]')).toBeNull();
    expect(button('Previous').disabled).toBe(false);
  });

  it('retries the same response detail with stable keyboard focus and no stale answers', async () => {
    const pending = new Subject();
    const detailRead = vi.fn().mockReturnValueOnce(throwError(() => new HttpErrorResponse({ status: 503 })))
      .mockReturnValueOnce(pending);
    const read = vi.fn((path: string) => {
      if (path.endsWith('/versions')) return of({ items: [{ id: 'old', versionNo: 1 }] });
      if (path.endsWith('/responses/first')) return detailRead();
      return of({ items: [entry], total: 1, matchingTotal: 1 });
    });
    const { fixture, root, button } = render('responses', read);
    const trigger = button('View response');
    trigger.focus();
    trigger.click();
    fixture.detectChanges();
    await fixture.whenStable();
    expect(root.querySelector('.detail [role=alert]')?.textContent).toContain('Results could not be loaded.');
    expect(root.querySelector('.response-metadata')).toBeNull();
    const retry = button('Try again');
    retry.focus();
    retry.click();
    fixture.detectChanges();
    expect(read).toHaveBeenLastCalledWith(rootPath + 'responses/first');
    expect(detailRead).toHaveBeenCalledTimes(2);
    expect(root.ownerDocument.activeElement).toBe(root.querySelector('.detail h4'));
    expect(root.querySelector('.detail [role=status]')?.textContent).toContain('Loading');
    expect(root.querySelector('.response-metadata')).toBeNull();
    pending.next({ ...entry, answers: [] });
    fixture.detectChanges();
    expect(root.querySelector('.response-metadata code')?.textContent).toBe('first');
    button('Close details').click();
    fixture.detectChanges();
    expect(root.ownerDocument.activeElement).toBe(trigger);
  });

  it('explains the date filter and requests the full selected version when exporting the summary', () => {
    const command = vi.fn().mockReturnValue(of({
      exportRequestId: '00000000-0000-4000-8000-000000000001', state: 'queued', execution: 'durable',
    }));
    const read = vi.fn((path: string) => {
      if (path.endsWith('/versions')) return of({ items: [{ id: 'old', versionNo: 1 }] });
      if (path.endsWith('/versions/old')) return of({ fields: [] });
      return of({ responses: 1, questions: [], canExportAggregate: true });
    });
    const { fixture, root, locale, button } = render('analytics', read, command);
    expect(root.textContent).not.toContain('The date filter applies only to the summary.');
    const form = root.querySelector('form')!;
    form.querySelector<HTMLInputElement>('input[type=date]')!.value = '2026-12-14';
    form.dispatchEvent(new Event('submit', { cancelable: true }));
    fixture.detectChanges();
    expect(read).toHaveBeenLastCalledWith(rootPath + 'summary', {
      versionId: 'old', submittedFrom: new Date(2026, 11, 14).toISOString(),
    });
    expect(root.textContent).toContain('The date filter applies only to the summary.');
    locale.set('ja');
    fixture.detectChanges();
    expect(root.textContent).toContain('日付の絞り込みは集計にのみ適用されます。');
    button('CSVを準備').click();
    expect(command).toHaveBeenCalledWith('POST', rootPath + 'exports?versionId=old',
      expect.objectContaining({ mode: 'aggregate' }), expect.any(String));
  });

  it('groups a populated timeline and question chart while keeping the numeric counts available', () => {
    const read = vi.fn((path: string) => {
      if (path.endsWith('/versions')) return of({ items: [{ id: 'old', versionNo: 1 }] });
      if (path.endsWith('/versions/old')) return of({ fields: [] });
      return of({
        responses: 3,
        trend: [{ dateUtc: '2026-12-12', responses: 3 }],
        questions: [{ fieldKey: 'session', labels: ['Session'], denominator: 3 }],
      });
    });
    const { root } = render('analytics', read);
    const overview = root.querySelector('.analytics-overview')!;
    expect(overview.querySelector('time')?.dateTime).toBe('2026-12-12');
    expect(overview.querySelector('meter')?.getAttribute('aria-hidden')).toBe('true');
    expect(overview.querySelector('.trend li span')?.textContent).toContain('3');
    expect(overview.querySelector('app-aq-question-summary-card')?.textContent).toContain('Session');
  });
  it('ignores an earlier summary when the question version changes', () => {
    const earlierSummary = new Subject<unknown>();
    const read = vi.fn((path: string, params?: { versionId?: string }) => {
      if (path.endsWith('/versions')) return of({ items: [{ id: 'current', versionNo: 2 }, { id: 'old', versionNo: 1 }] });
      if (path.includes('/versions/')) return of({ fields: [] });
      return params?.versionId === 'current' ? earlierSummary : of({ responses: 0, questions: [], canExportAggregate: false });
    });
    const { fixture, root } = render('analytics', read);
    const select = root.querySelector('select')!;
    select.value = 'old';
    select.dispatchEvent(new Event('change'));
    earlierSummary.next({ responses: 20, questions: [], canExportAggregate: false });
    fixture.detectChanges();
    expect(read).toHaveBeenLastCalledWith(rootPath + 'summary', { versionId: 'old' });
    expect(root.textContent).toContain('0 responses');
    expect(root.querySelector('app-aq-workspace-survey-export')).toBeNull();
    expect(root.textContent).not.toContain('20 responses');
    expect(read.mock.calls.map(([path]) => path)).not.toContain(rootPath + 'response-catalogue');
  });

  it('explores visible written answers under the selected version and date filter', () => {
    const read = vi.fn((path: string) => {
      if (path.endsWith('/versions')) return of({ items: [{ id: 'old', versionNo: 1 }] });
      if (path.endsWith('/versions/old')) return of({ fields: [
        { fieldKey: 'comment', label: 'Comment', type: 'text' },
        { fieldKey: 'rating', label: 'Rating', type: 'scale' },
      ] });
      if (path.endsWith('/responses/first')) return of({ ...entry, answers: [
        { id: '1', fieldKey: 'comment', label: 'Comment', visibility: 'visible', value: 'Visible comment' },
        { id: '2', fieldKey: 'comment', label: 'Comment', visibility: 'hidden', value: 'Hidden comment' },
        { id: '3', fieldKey: 'rating', label: 'Rating', visibility: 'visible', value: 'Another question' },
      ] });
      if (path.endsWith('/response-catalogue')) return of({ items: [entry], total: 2, matchingTotal: 1 });
      return of({ responses: 2, questions: [], canExportAggregate: false });
    });
    const { fixture, root, button } = render('analytics', read);
    root.querySelector<HTMLInputElement>('input[type=date]')!.value = '2026-12-01';
    root.querySelector('form')!.dispatchEvent(new Event('submit', { cancelable: true }));
    const picker = [...root.querySelectorAll('select')].find(select => select.options[1]?.value === 'comment')!;
    expect([...picker.options].map(option => option.value)).toEqual(['', 'comment']);
    picker.value = 'comment';
    picker.dispatchEvent(new Event('change'));
    fixture.detectChanges();
    expect(read).toHaveBeenLastCalledWith(rootPath + 'response-catalogue', {
      versionId: 'old', questionKey: 'comment', pageSize: '25', submittedFrom: new Date(2026, 11, 1).toISOString(),
    });
    button('View response').click();
    fixture.detectChanges();
    expect(root.textContent).toContain('Visible comment');
    expect(root.textContent).not.toContain('Hidden comment');
    expect(root.textContent).not.toContain('Another question');
    picker.value = '';
    picker.dispatchEvent(new Event('change'));
    fixture.detectChanges();
    expect(read).toHaveBeenLastCalledWith(rootPath + 'summary', {
      versionId: 'old', submittedFrom: new Date(2026, 11, 1).toISOString(),
    });
    expect(root.textContent).not.toContain('Visible comment');
  });
});
