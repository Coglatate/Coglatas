import { HttpErrorResponse } from '@angular/common/http';
import { TestBed } from '@angular/core/testing';
import { of, Subject, throwError } from 'rxjs';
import { I18nService } from '../../core/i18n/i18n.service';
import { RealtimeFacade } from '../../core/realtime/realtime.facade';
import { AqApi } from './aq-api';
import { AqReceptionNoticeToggle } from './aq-reception-notice-toggle';

describe('AQ reception notice preference', () => {
  const read = vi.fn();
  const command = vi.fn();
  const path = 'events/event/reception-notice-subscription';
  let clear: () => void;

  beforeEach(() => {
    read.mockReset();
    command.mockReset();
    TestBed.configureTestingModule({
      providers: [
        { provide: AqApi, useValue: { read, command } },
        { provide: I18nService, useValue: { locale: () => 'en' } },
        { provide: RealtimeFacade, useValue: {
          registerProtectedStateClearer: (_id: string, callback: () => void) => {
            clear = callback;
            return () => {};
          },
        } },
      ],
    });
  });

  function mount() {
    const fixture = TestBed.createComponent(AqReceptionNoticeToggle);
    fixture.componentRef.setInput('eventId', 'event');
    fixture.detectChanges();
    const toggle = (): HTMLButtonElement | null => fixture.nativeElement.querySelector('[role=switch]');
    return { fixture, toggle };
  }

  it('requires the server to advertise availability for this Event and actor', () => {
    read.mockReturnValueOnce(of({ available: false, enabled: true, versionNo: 4 }));
    const { fixture, toggle } = mount();
    expect(read).toHaveBeenCalledWith(path);
    expect(toggle()).toBeNull();

    read.mockReturnValueOnce(throwError(() => new HttpErrorResponse({ status: 404 })));
    fixture.componentRef.setInput('eventId', 'other');
    fixture.detectChanges();
    expect(toggle()).toBeNull();
    expect(command).not.toHaveBeenCalled();
  });

  it('changes only the current preference at the observed revision', () => {
    const pending = new Subject();
    read.mockReturnValue(of({ available: true, enabled: false, versionNo: 0 }));
    command.mockReturnValue(pending);
    const { fixture, toggle } = mount();
    expect(toggle()!.getAttribute('aria-checked')).toBe('false');
    toggle()!.click();
    fixture.detectChanges();
    expect(command).toHaveBeenCalledExactlyOnceWith('PUT', path, { expectedVersionNo: 0, enabled: true });
    expect(toggle()!.disabled).toBe(true);
    expect(toggle()!.getAttribute('aria-checked')).toBe('false');

    pending.next({ available: true, enabled: true, versionNo: 1 });
    fixture.detectChanges();
    expect(toggle()!.getAttribute('aria-checked')).toBe('true');
    expect(toggle()!.disabled).toBe(false);
  });

  it('reloads a stale revision and clears the setting if the next write is denied', () => {
    read.mockReturnValueOnce(of({ available: true, enabled: false, versionNo: 1 }))
      .mockReturnValueOnce(of({ available: true, enabled: true, versionNo: 2 }));
    command.mockReturnValueOnce(throwError(() => new HttpErrorResponse({ status: 409 })))
      .mockReturnValueOnce(throwError(() => new HttpErrorResponse({ status: 404 })));
    const { fixture, toggle } = mount();
    toggle()!.click();
    fixture.detectChanges();
    expect(read).toHaveBeenCalledTimes(2);
    expect(toggle()!.getAttribute('aria-checked')).toBe('true');
    toggle()!.click();
    fixture.detectChanges();
    expect(command).toHaveBeenLastCalledWith('PUT', path, { expectedVersionNo: 2, enabled: false });
    expect(toggle()).toBeNull();
  });

  it('discards a write response after protected state is cleared', () => {
    const pending = new Subject();
    read.mockReturnValue(of({ available: true, enabled: false, versionNo: 0 }));
    command.mockReturnValue(pending);
    const { fixture, toggle } = mount();
    toggle()!.click();
    clear();
    pending.next({ available: true, enabled: true, versionNo: 1 });
    fixture.detectChanges();
    expect(toggle()).toBeNull();
  });
});
