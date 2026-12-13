import { HttpErrorResponse } from '@angular/common/http';
import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { RouterTestingHarness } from '@angular/router/testing';
import { of, Subject, throwError } from 'rxjs';
import { I18nService } from '../../core/i18n/i18n.service';
import { RealtimeFacade } from '../../core/realtime/realtime.facade';
import { AqApi } from './aq-api';
import { AqEventReception } from './aq-event-reception';

const path = 'events/event/feedback-settings';
const event = { id: 'event', title: 'Workshop' };
const current = {
  versionNo: 7,
  settings: { timeZone: 'Asia/Tokyo', startAt: '2026-12-13T09:00:00Z', endAt: '2026-12-13T12:00:00Z', receptionStopped: false },
};

async function open(command = vi.fn(), read = vi.fn().mockReturnValue(of(current))) {
  let invalidate = () => {};
  TestBed.configureTestingModule({ providers: [
    provideRouter([{ path: 'manage/:eventId/reception', component: AqEventReception }]),
    { provide: AqApi, useValue: { command, read, eventScope: () => of(event) } },
    { provide: I18nService, useValue: { locale: () => 'en', localeTag: () => 'en-US' } },
    { provide: RealtimeFacade, useValue: {
      registerProtectedStateClearer: (_id: string, clear: () => void) => { invalidate = clear; return () => {}; },
      registerCatchUp: () => () => {},
    } },
  ] });
  const harness = await RouterTestingHarness.create();
  const component = await harness.navigateByUrl('/manage/event/reception', AqEventReception);
  const root = harness.routeNativeElement!;
  const detect = () => harness.detectChanges();
  await harness.fixture.whenStable();
  detect();
  return {
    component, root, detect, invalidate,
    click(label: string) {
      const button = [...root.querySelectorAll('button')].find(candidate => candidate.textContent?.trim() === label);
      expect(button).toBeDefined();
      button!.click();
      detect();
    },
    enterEnd(value: string) {
      const end = root.querySelectorAll('input')[1];
      end.value = value;
      end.dispatchEvent(new Event('input'));
      detect();
    },
  };
}

it('requires review and uses the exact observed revision to pause reception', async () => {
  const command = vi.fn().mockReturnValue(of({
    ...current, versionNo: 8, settings: { ...current.settings, receptionStopped: true },
  }));
  const read = vi.fn().mockReturnValue(of(current));
  const page = await open(command, read);
  expect(read).toHaveBeenCalledExactlyOnceWith(path);
  page.click('Pause event reception');
  expect(command).not.toHaveBeenCalled();
  expect(page.root.textContent).toContain('This pauses new submissions to all surveys for this event.');
  page.click('Confirm pause');
  expect(command).toHaveBeenCalledExactlyOnceWith('PATCH', path, { expectedVersionNo: 7, receptionStopped: true });
  expect(page.root.textContent).toContain('Response collection is paused for the event.');
});

it('protects a dirty schedule and stops further writes after a revision conflict', async () => {
  const command = vi.fn().mockReturnValue(throwError(() => new HttpErrorResponse({ status: 409 })));
  const page = await open(command);
  page.enterEnd('2026-12-13T17:00:00+09:00');
  expect(page.component.hasUnsavedChanges()).toBe(true);
  page.click('Save response window');
  expect(page.root.textContent).toContain('an end time after the start time');
  expect(command).not.toHaveBeenCalled();
  page.enterEnd('2026-12-13T22:00:00+09:00');
  page.click('Save response window');
  expect(command).toHaveBeenCalledExactlyOnceWith('PATCH', path, {
    expectedVersionNo: 7, startAt: '2026-12-13T18:00:00+09:00', endAt: '2026-12-13T22:00:00+09:00',
  });
  expect(page.root.textContent).toContain('Reception settings changed.');
  expect(page.component.hasUnsavedChanges()).toBe(true);
});

it('clears a pending review and rejects a late receipt after protected access is lost', async () => {
  const receipt = new Subject<typeof current>();
  const page = await open(vi.fn().mockReturnValue(receipt));
  page.click('Pause event reception');
  page.click('Confirm pause');
  page.invalidate();
  receipt.next({ ...current, versionNo: 8 });
  page.detect();
  expect(page.root.textContent).toContain('Reception settings are unavailable.');
  expect(page.root.textContent).not.toContain('Workshop');
  expect(page.root.querySelector('form')).toBeNull();
});
