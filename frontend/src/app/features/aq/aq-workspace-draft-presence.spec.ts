import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { Subject, of, throwError } from 'rxjs';

import { I18nService } from '../../core/i18n/i18n.service';
import { RealtimeFacade } from '../../core/realtime/realtime.facade';
import { AqApi } from './aq-api';
import { AqWorkspaceDraftPresence } from './aq-workspace-draft-presence';

describe('Workspace editor presence', () => {
  afterEach(() => vi.useRealTimers());

  function render(items: unknown[], connected = signal(true)) {
    vi.useFakeTimers();
    let sequence = 0;
    const leaveSubscription = vi.fn();
    const command = vi.fn().mockReturnValue(of(items));
    TestBed.configureTestingModule({
      providers: [
        { provide: AqApi, useValue: { command } },
        { provide: RealtimeFacade, useValue: {
          isSynchronized: connected,
          authorizationRevision: signal(0),
          registerSubscription: () => leaveSubscription,
          workspaceEditorPresenceBinding: () => connected() ? { connectionId: 'session-connection', sequence: ++sequence } : null,
        } },
        { provide: I18nService, useValue: { locale: signal('en') } },
      ],
    });
    const fixture = TestBed.createComponent(AqWorkspaceDraftPresence);
    fixture.componentRef.setInput('workspaceId', 'workspace');
    fixture.componentRef.setInput('formId', 'form');
    fixture.componentRef.setInput('questions', [{ fieldKey: 'first', label: 'Private question', type: 'text', required: false }]);
    fixture.componentRef.setInput('questionKey', 'first');
    fixture.componentRef.setInput('saveState', 'editing');
    fixture.detectChanges();
    return { fixture, command, leaveSubscription };
  }

  it('shows a bounded list and maps owned question keys to positions', () => {
    const views = Array.from({ length: 8 }, (_, index) => ({
      userId: String(index), displayName: 'Collaborator ' + index, questionKey: index ? 'unknown' : 'first', saveState: 'editing',
    }));
    const { fixture, command, leaveSubscription } = render(views);
    vi.advanceTimersByTime(1);
    fixture.detectChanges();
    const root: HTMLElement = fixture.nativeElement;
    expect(root.querySelectorAll('li')).toHaveLength(6);
    expect(root.querySelector('li')?.textContent).toContain('Question 1');
    expect(root.textContent).toContain('More collaborators are editing');
    expect(root.textContent).not.toContain('Private question');
    expect(root.textContent).not.toContain('unknown');
    expect(command).toHaveBeenCalledExactlyOnceWith('PUT', 'workspaces/workspace/survey-forms/form/editor-presence', {
      connectionId: 'session-connection', sequence: 1, questionKey: 'first', saveState: 'editing',
    });

    fixture.destroy();
    expect(command).toHaveBeenLastCalledWith('PUT', 'workspaces/workspace/survey-forms/form/editor-presence', {
      connectionId: 'session-connection', sequence: 2, saveState: 'left',
    });
    expect(leaveSubscription).toHaveBeenCalledOnce();
  });

  it('renews on distinct editor activity before the heartbeat and ignores superseded roster responses', () => {
    const { fixture, command } = render([]);
    const pending = new Subject<unknown[]>();
    vi.advanceTimersByTime(1);
    fixture.detectChanges();
    const path = 'workspaces/workspace/survey-forms/form/editor-presence';
    expect(command).toHaveBeenCalledTimes(1);

    command.mockReturnValueOnce(pending);
    fixture.componentRef.setInput('saveState', 'saving');
    fixture.detectChanges();
    expect(command).toHaveBeenLastCalledWith('PUT', path, {
      connectionId: 'session-connection', sequence: 2, questionKey: 'first', saveState: 'saving',
    });

    fixture.componentRef.setInput('saveState', 'idle');
    fixture.componentRef.setInput('questionKey', 'second');
    fixture.detectChanges();
    expect(command).toHaveBeenLastCalledWith('PUT', path, {
      connectionId: 'session-connection', sequence: 3, questionKey: 'second', saveState: 'idle',
    });

    pending.next([{ userId: 'departed', displayName: 'Departed editor', questionKey: null, saveState: 'idle' }]);
    fixture.componentRef.setInput('questions', [{ fieldKey: 'second', label: 'New draft text', type: 'text', required: false }]);
    fixture.componentRef.setInput('questionKey', 'second');
    fixture.detectChanges();
    expect(fixture.nativeElement.textContent).not.toContain('Departed editor');
    expect(command).toHaveBeenCalledTimes(3);
  });

  it('clears collaborators when the current presence request is denied or transport disconnects', () => {
    const connected = signal(true);
    const { fixture, command } = render([
      { userId: 'colleague', displayName: 'Colleague', questionKey: null, saveState: 'idle' },
    ], connected);
    vi.advanceTimersByTime(1);
    fixture.detectChanges();
    expect(fixture.nativeElement.querySelector('li')).toBeTruthy();

    command.mockReturnValueOnce(throwError(() => new Error('Permission denied')));
    vi.advanceTimersByTime(15_000);
    fixture.detectChanges();
    expect(fixture.nativeElement.querySelector('li')).toBeNull();
    expect(fixture.nativeElement.querySelector('[role=status]')?.textContent).toContain('Collaborator activity is unavailable.');

    vi.advanceTimersByTime(15_000);
    fixture.detectChanges();
    expect(fixture.nativeElement.querySelector('li')).toBeTruthy();
    expect(fixture.nativeElement.querySelector('[role=status]')?.textContent).toBe('');
    connected.set(false);
    fixture.detectChanges();
    expect(fixture.nativeElement.querySelector('li')).toBeNull();
    expect(fixture.nativeElement.querySelector('[role=status]')?.textContent).toContain('Collaborator activity is unavailable.');

    vi.advanceTimersByTime(15_000);
    expect(command).toHaveBeenCalledTimes(3);
    command.mockReturnValue(of([]));
    connected.set(true);
    fixture.detectChanges();
    expect(command).toHaveBeenCalledTimes(4);
    expect(fixture.nativeElement.querySelector('[role=status]')?.textContent).toBe('');
    expect(fixture.nativeElement.querySelector('li')).toBeNull();
  });
});
