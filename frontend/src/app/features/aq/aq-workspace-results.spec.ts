import { TestBed } from '@angular/core/testing';
import { of, Subject } from 'rxjs';
import { I18nService } from '../../core/i18n/i18n.service';
import { AQ_FEEDBACK_DETAIL_COPY } from './aq-feedback-detail-copy';
import { AQ_FEEDBACK_INBOX_COPY } from './aq-feedback-inbox-copy';
import { AqApi } from './aq-api';
import { AqWorkspaceResults } from './aq-workspace-results';

describe('Workspace Survey results workspaces', () => {
  function render(mode: 'responses' | 'analytics', read: ReturnType<typeof vi.fn>) {
    TestBed.configureTestingModule({
      providers: [
        { provide: AqApi, useValue: { read } },
        { provide: I18nService, useValue: {
          locale: () => 'en', formatNumber: (n: number) => String(n), formatDateTime: (s: string) => s,
        } },
      ],
    });
    const fixture = TestBed.createComponent(AqWorkspaceResults);
    fixture.componentRef.setInput('formId', 'survey');
    fixture.componentRef.setInput('mode', mode);
    fixture.detectChanges();
    const root: HTMLElement = fixture.nativeElement;
    return { fixture, root, button: (name: string) =>
      [...root.querySelectorAll('button')].find(button => button.textContent?.trim() === name)! };
  }

  const rootPath = 'forms/survey/workspace-publication/';
  const entry = { id: 'first', submittedAt: '2026-12-13T10:00:00Z', status: 'submitted', versionId: 'old', versionNo: 1 };

  it('pages through server results and uses the immutable detail projection', () => {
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
    const { fixture, root, button } = render('responses', read);
    expect(read).toHaveBeenCalledWith(rootPath + 'response-catalogue', { pageSize: '25' });
    button('View response').click();
    fixture.detectChanges();
    expect(read).toHaveBeenCalledWith(rootPath + 'responses/first');
    expect(root.textContent).toContain('Original question');
    expect(root.textContent).toContain('Original option');
    expect(root.textContent).toContain(AQ_FEEDBACK_DETAIL_COPY.en.unavailableQuestionLabel);
    expect(root.textContent).toContain(AQ_FEEDBACK_INBOX_COPY.en.unavailableChoiceLabel);
    expect(root.textContent).toContain(AQ_FEEDBACK_INBOX_COPY.en.no);
    expect(root.textContent).not.toContain('private-key');
    expect(root.textContent).not.toContain('Hidden question');
    expect(root.textContent).not.toContain('hidden content');
    button('Next').click();
    fixture.detectChanges();
    expect(read).toHaveBeenLastCalledWith(rootPath + 'response-catalogue', { pageSize: '25', cursor: 'cursor' });
    expect(root.textContent).not.toContain('Original option');
  });

  it('ignores an earlier summary when the question version changes', () => {
    const earlierSummary = new Subject<unknown>();
    const read = vi.fn((path: string, params?: { versionId?: string }) => {
      if (path.endsWith('/versions')) return of({ items: [{ id: 'current', versionNo: 2 }, { id: 'old', versionNo: 1 }] });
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
});
