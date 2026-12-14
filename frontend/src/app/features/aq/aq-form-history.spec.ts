import { HttpErrorResponse } from '@angular/common/http';
import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { of, Subject, throwError } from 'rxjs';
import { I18nService } from '../../core/i18n/i18n.service';
import { AqApi } from './aq-api';
import { AqFormHistory } from './aq-form-history';

describe('AQ protected form history', () => {
  const recordedAtUtc = '2026-12-10T12:00:00Z';
  const historyRoute = 'forms/form/history';
  const publicationRoute = historyRoute + '/publications/pinned';

  function render(read: ReturnType<typeof vi.fn>) {
    const locale = signal<'en' | 'ja'>('en');
    TestBed.configureTestingModule({
      providers: [
        { provide: AqApi, useValue: { read } },
        { provide: I18nService, useValue: { locale, localeTag: locale, formatDateTime: (value: string) => value } },
      ],
    });
    const fixture = TestBed.createComponent(AqFormHistory);
    fixture.componentRef.setInput('formId', 'form');
    fixture.componentRef.setInput('title', 'Feedback');
    fixture.detectChanges();
    const root = fixture.nativeElement as HTMLElement;
    const button = (name: string) => [...root.querySelectorAll('button')].find(
      item => item.textContent?.trim() === name)!;
    const click = (name: string) => {
      button(name).click();
      fixture.detectChanges();
    };
    return { fixture, root, locale, button, click };
  }

  it('loads only on demand, filters and pages, and displays the selected immutable fields', () => {
    const read = vi.fn().mockImplementation((path: string, query?: { category?: string; cursor?: string }) => {
      if (path === publicationRoute) return of({
        versionNo: 2,
        fields: [{ fieldKey: 'key', label: 'Original question', constraints: { labelTranslations: { ja: '元の質問' } } }],
      });
      if (query?.cursor) return of({ items: [{ id: 'b', recordedAtUtc, kind: 'draft-archived', draftRevision: 7 }] });
      if (query?.category === 'draft-lifecycle')
        return of({ items: [{ id: 'r', recordedAtUtc, kind: 'draft-restored', draftRevision: 8 }] });
      if (query?.category) return of({ items: [{ id: 'c', recordedAtUtc, kind: 'published', publicationId: 'pinned' }] });
      return of({
        items: [{ id: 'a', recordedAtUtc, kind: 'created', actorRef: 'operator-ref' }],
        nextCursor: 'next',
      });
    });
    const { fixture, root, locale, button, click } = render(read);
    expect(read).not.toHaveBeenCalled();
    expect(button('Form history').getAttribute('aria-label')).toBe('Form history · Feedback');
    click('Form history');
    expect(root.textContent).toContain('Operator operator-ref');
    expect(button('Form history').getAttribute('aria-expanded')).toBe('true');
    click('Next page');
    expect(read).toHaveBeenLastCalledWith(historyRoute, { cursor: 'next' });
    expect(root.textContent).toContain('Draft revision 7');
    expect(root.textContent).not.toContain('Operator operator-ref');

    const filter = root.querySelector('select')!;
    filter.value = 'draft-lifecycle';
    filter.dispatchEvent(new Event('change'));
    fixture.detectChanges();
    expect(read).toHaveBeenLastCalledWith(historyRoute, { category: 'draft-lifecycle' });
    expect(root.textContent).toContain('Draft restored');
    expect(root.textContent).toContain('Draft revision 8');

    filter.value = 'publication';
    filter.dispatchEvent(new Event('change'));
    fixture.detectChanges();
    expect(read).toHaveBeenLastCalledWith(historyRoute, { category: 'publication' });
    click('Published questions');
    expect(read).toHaveBeenLastCalledWith(publicationRoute);
    expect(root.textContent).toContain('Published version 2');
    expect(root.textContent).toContain('Original question');

    locale.set('ja');
    fixture.detectChanges();
    expect(root.textContent).toContain('公開版 第2版');
    expect(root.textContent).toContain('元の質問');
    click('フォームの履歴');
    expect(root.textContent).not.toContain('元の質問');
  });

  it('loads the archived aggregate on demand and clears it when results access is removed', () => {
    const read = vi.fn().mockImplementation((path: string) => path === historyRoute
      ? of({ items: [{ id: 'p', recordedAtUtc, kind: 'published', publicationId: 'pinned' }] })
      : of({ responses: 4, questions: [] }));
    const { fixture, root, click } = render(read);
    click('Form history');
    expect(root.textContent).not.toContain('Archived response summary');
    fixture.componentRef.setInput('canReadArchivedResults', true);
    fixture.detectChanges();
    click('Archived response summary');
    expect(read).toHaveBeenLastCalledWith('forms/form/workspace-publication/summary', {
      archivedHistory: 'true', versionId: 'pinned',
    });
    expect(root.textContent).toContain('4 submitted responses');

    fixture.componentRef.setInput('canReadArchivedResults', false);
    fixture.detectChanges();
    expect(root.textContent).not.toContain('4 submitted responses');
  });

  it('closes and cancels the displayed history when the selected form changes', () => {
    const inFlight = new Subject<unknown>();
    const read = vi.fn().mockReturnValueOnce(inFlight).mockReturnValueOnce(of({ items: [] }));
    const { fixture, root, button, click } = render(read);
    click('Form history');
    expect(inFlight.observed).toBe(true);

    fixture.componentRef.setInput('formId', 'another-form');
    fixture.detectChanges();
    expect(inFlight.observed).toBe(false);
    expect(button('Form history').getAttribute('aria-expanded')).toBe('false');
    expect(root.querySelector('select')).toBeNull();

    click('Form history');
    expect(read).toHaveBeenLastCalledWith('forms/another-form/history', {});
  });

  it('clears the existing history when publication access is revoked and cancels reads on destruction', () => {
    const inFlight = new Subject<unknown>();
    const read = vi.fn().mockImplementation((path: string) => path === publicationRoute
      ? throwError(() => new HttpErrorResponse({ status: 404 }))
      : of({ items: [{ id: 'p', recordedAtUtc, kind: 'published', actorRef: 'protected-actor', publicationId: 'pinned' }] }));
    const { fixture, root, click } = render(read);
    click('Form history');
    expect(root.textContent).toContain('protected-actor');
    click('Published questions');
    expect(root.textContent).not.toContain('protected-actor');
    expect(root.querySelector('[role="alert"]')?.textContent).toContain('Could not load the form history.');

    read.mockReturnValueOnce(inFlight);
    click('Retry');
    expect(inFlight.observed).toBe(true);
    fixture.destroy();
    expect(inFlight.observed).toBe(false);
  });
});
