import { TestBed } from '@angular/core/testing';
import { I18nService } from '../../core/i18n/i18n.service';
import { AqEventOverview } from './aq-event-overview';

describe(AqEventOverview.name, () => {
  it('shows event, reception and program state only when returned by their respective reads', () => {
    TestBed.configureTestingModule({ imports: [AqEventOverview] });
    const i18n = TestBed.inject(I18nService);
    const originalLocale = i18n.locale();
    i18n.setLocale('en');
    try {
      const fixture = TestBed.createComponent(AqEventOverview);
      const root = fixture.nativeElement as HTMLElement;
      fixture.componentRef.setInput('event', {
        status: 1, location: 'Main Hall', startsAt: '2026-12-13T08:00:00Z', endsAt: '2026-12-13T10:00:00Z',
      });
      fixture.detectChanges();
      expect(root.querySelector('.event-overview-state dd')?.textContent).toBe('Published');
      expect(root.querySelector('time')?.dateTime).toBe('2026-12-13T08:00:00Z');
      expect(root.textContent).toContain('Main Hall');
      expect(root.textContent).not.toContain('Response reception');
      expect(root.textContent).not.toContain('Public presentation program');

      fixture.componentRef.setInput('receptionStopped', true);
      fixture.componentRef.setInput('programPublished', false);
      fixture.detectChanges();
      expect(root.textContent).toContain('Paused');
      expect(root.textContent).toContain('Unpublished');
    } finally {
      i18n.setLocale(originalLocale);
    }
  });
});
