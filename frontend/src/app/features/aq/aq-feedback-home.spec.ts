import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { RouterTestingHarness } from '@angular/router/testing';
import { EMPTY, of } from 'rxjs';
import { I18nService } from '../../core/i18n/i18n.service';
import { RealtimeFacade } from '../../core/realtime/realtime.facade';
import { AqApi } from './aq-api';
import { AqFeedbackHome } from './aq-feedback';

describe('AQ presentation feedback list', () => {
  it('updates invitation actions and presentation controls when the locale changes', async () => {
    const invitation = {
      id: 'invitation',
      presentationLabel: 'Synthetic presentation',
      direction: 'received',
      status: 'pending',
      versionNo: 3,
    };
    const read = vi.fn((path: string) => of({
      items: path.endsWith('/feedback-invitations') ? [invitation] : [],
    }));
    const command = vi.fn(() => of({}));
    TestBed.configureTestingModule({
      providers: [
        provideRouter([{ path: 'feedback', component: AqFeedbackHome }]),
        {
          provide: RealtimeFacade, useValue: {
            registerProtectedStateClearer: () => () => undefined,
            registerCatchUp: () => () => undefined,
            durableEvents$: EMPTY,
            initialSynchronizationSettled: () => true,
          },
        },
        { provide: AqApi, useValue: { read, command } },
      ],
    });
    const i18n = TestBed.inject(I18nService);
    const originalLocale = i18n.locale();

    try {
      i18n.setLocale('ja');
      const harness = await RouterTestingHarness.create('/feedback');
      const section = harness.routeNativeElement!.querySelector('section')!;
      const button = (label: string) => [...section.querySelectorAll('button')]
        .find(candidate => candidate.textContent?.trim() === label);
      expect(section.lang).toBe('ja');
      expect(button('閲覧に同意する')).toBeDefined();
      expect(section.textContent).toContain('承認・同意待ち');
      const readCount = read.mock.calls.length;

      i18n.setLocale('en');
      harness.detectChanges();

      expect(section.lang).toBe('en');
      expect(section.querySelector('nav')?.getAttribute('aria-label')).toBe('Presentation actions');
      expect(section.textContent).toContain('Synthetic presentation · Received invitation · Awaiting approval or consent');
      expect(read).toHaveBeenCalledTimes(readCount);
      button('Accept invitation')!.click();
      expect(command).toHaveBeenCalledExactlyOnceWith('POST', 'feedback-invitations/invitation/accept', {
        expectedVersionNo: 3, consent: true,
      });
    } finally {
      i18n.setLocale(originalLocale);
    }
  });
});
