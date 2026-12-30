import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { Subject, of, throwError } from 'rxjs';
import { I18nService } from '../../core/i18n/i18n.service';
import { WorkspaceSelectionFacade } from '../../core/workspace/workspace-selection.facade';
import { AqApi } from './aq-api';
import { AqWorkspaceSurveyLink } from './aq-workspace-survey-link';

describe('Workspace survey navigation', () => {
  function render(read: ReturnType<typeof vi.fn>) {
    const selection = signal({ workspaceId: 'workspace' });
    TestBed.configureTestingModule({
      providers: [
        provideRouter([]),
        { provide: AqApi, useValue: { read } },
        { provide: WorkspaceSelectionFacade, useValue: { selection } },
        { provide: I18nService, useValue: { locale: () => 'en' } },
      ],
    });
    const fixture = TestBed.createComponent(AqWorkspaceSurveyLink);
    fixture.componentRef.setInput('workspaceId', 'workspace');
    fixture.detectChanges();
    return { fixture, selection, link: () => fixture.nativeElement.querySelector('a') };
  }

  it.each([true, false])('shows the link only on explicit permission (%s)', access => {
    const read = vi.fn().mockReturnValue(of({ canOpenCatalogue: access }));
    const { link } = render(read);
    expect(read).toHaveBeenCalledExactlyOnceWith('forms/workspace-access', { workspaceId: 'workspace' });
    if (access) {expect(link().getAttribute('href')).toBe('/workspaces/workspace/survey-forms');}
    else {expect(link()).toBeNull();}
  });

  it('keeps the link hidden on errors and malformed access responses', () => {
    const read = vi.fn().mockReturnValueOnce(throwError(() => new Error('Unavailable')))
      .mockReturnValueOnce(of({ canOpenCatalogue: 'false' }));
    const { fixture, selection, link } = render(read);
    expect(link()).toBeNull();
    selection.set({ workspaceId: 'next' });
    fixture.componentRef.setInput('workspaceId', 'next');
    fixture.detectChanges();
    expect(read).toHaveBeenCalledTimes(2);
    expect(link()).toBeNull();
  });

  it('discards a late grant after the selected workspace changes', () => {
    const first = new Subject<{ canOpenCatalogue: boolean }>();
    const read = vi.fn().mockReturnValueOnce(first).mockReturnValueOnce(of({ canOpenCatalogue: false }));
    const { fixture, selection, link } = render(read);
    selection.set({ workspaceId: 'next' });
    fixture.detectChanges();
    expect(read).toHaveBeenCalledTimes(1);
    fixture.componentRef.setInput('workspaceId', 'next');
    fixture.detectChanges();
    first.next({ canOpenCatalogue: true });
    fixture.detectChanges();
    expect(read).toHaveBeenLastCalledWith('forms/workspace-access', { workspaceId: 'next' });
    expect(link()).toBeNull();
  });
});
