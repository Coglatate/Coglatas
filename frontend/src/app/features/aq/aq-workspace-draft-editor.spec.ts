import { CdkDrag, CdkDropList } from '@angular/cdk/drag-drop';
import { HttpErrorResponse, provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { By } from '@angular/platform-browser';
import * as fc from 'fast-check';
import { Subject, of, throwError } from 'rxjs';
import { normalizeApiError } from '../../core/api/api-error.adapter';
import { I18nService } from '../../core/i18n/i18n.service';
import { RealtimeFacade, type RealtimeCatchUpCallback } from '../../core/realtime/realtime.facade';
import type { DurableRealtimeEvent } from '../../core/realtime/realtime.models';
import { AqApi, SurveyField } from './aq-api';
import { AqDesignImagePicker } from './aq-design-image-picker';
import type { AqDraftHeader } from './aq-draft-header';
import draftOrder from './aq-draft-order.vectors.json';
import { AqWorkspaceDraftEditor } from './aq-workspace-draft-editor';
import { aqBuiltInThemes } from './aq-survey-theme';
import { AqWorkspaceBranchPreview, type AqDraftBranchRule } from './aq-workspace-branch-preview';

describe('Workspace survey draft editor', () => {
  const path = 'forms/survey/question-draft';
  const field: SurveyField = { fieldKey: 'question', label: 'Published question', type: 'text', required: false };

  let catchUp: RealtimeCatchUpCallback;
  let invalidations: Subject<DurableRealtimeEvent>;

  function render(read: ReturnType<typeof vi.fn>, command: ReturnType<typeof vi.fn>, canPublish = false, locale = signal<'en' | 'ja'>('en')) {
    configureEditor(read, command, locale);
    return mountEditor(canPublish);
  }

  function configureEditor(read: ReturnType<typeof vi.fn>, command: ReturnType<typeof vi.fn>, locale = signal<'en' | 'ja'>('en')) {
    invalidations = new Subject<DurableRealtimeEvent>();
    TestBed.configureTestingModule({
      providers: [
        provideHttpClient(), provideHttpClientTesting(),
        { provide: RealtimeFacade, useValue: { durableEvents$: invalidations, registerSubscription: () => () => {}, isSynchronized: () => false, authorizationRevision: () => 0, workspaceEditorPresenceBinding: () => null, registerCatchUp: (_: string, callback: RealtimeCatchUpCallback) => {
          catchUp = callback;
          return () => {};
        } } },
        { provide: AqApi, useValue: { read, command } },
        { provide: I18nService, useValue: { locale, localeTag: locale } },
      ],
    });
  }

  function mountEditor(canPublish = false) {
    const fixture = TestBed.createComponent(AqWorkspaceDraftEditor);
    fixture.componentRef.setInput('formId', 'survey');
    fixture.componentRef.setInput('title', 'Sample survey');
    fixture.componentRef.setInput('formVersionNo', 1);
    fixture.componentRef.setInput('canPublishFirstVersion', canPublish);
    fixture.detectChanges();
    return fixture;
  }

  function draft(revision: number, ...fields: SurveyField[]) {
    return { revision, questions: fields.map(item => ({ field: item })) };
  }

  function rename(root: HTMLElement, label: string): void {
    const input = root.querySelector<HTMLInputElement>('app-aq-common-question-row input[type=text]')!;
    input.value = label;
    input.dispatchEvent(new Event('input'));
  }

  afterEach(() => {
    vi.useRealTimers();
  });

  it('matches the question identity model across generated insert, move and remove sequences', () => {
    const actions = fc.array(fc.record({
      kind: fc.constantFrom('insert', 'move', 'remove'),
      index: fc.nat(15),
    }), { minLength: 1, maxLength: 8 });

    const second = { ...field, fieldKey: 'other', label: 'Other question' };
    configureEditor(vi.fn(() => of(draft(4, { ...field }, { ...second }))), vi.fn());

    fc.assert(fc.property(actions, sequence => {
      const fixture = mountEditor();
      try {
        const root: HTMLElement = fixture.nativeElement;
        const ids = () => fixture.debugElement.queryAll(By.directive(CdkDrag))
          .map(element => element.injector.get(CdkDrag).data as string);
        const click = (label: string): void => {
          const button = root.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`);
          expect(button?.disabled).toBe(false);
          button!.click();
          fixture.detectChanges();
        };
        const model = [field.fieldKey, second.fieldKey];
        const issuedIds = new Set(model);
        expect(ids()).toEqual(model);

        for (const { kind, index } of sequence) {
          if (kind === 'insert') {
            const after = index % model.length;
            click(`Insert question after ${after + 1}`);
            const inserted = ids()[after + 1];
            expect(inserted).toEqual(expect.any(String));
            expect(issuedIds.has(inserted)).toBe(false);
            issuedIds.add(inserted);
            model.splice(after + 1, 0, inserted);
          } else if (model.length > 1 && kind === 'move') {
            const from = 1 + index % (model.length - 1);
            click(`Question ${from + 1} Move up`);
            [model[from - 1], model[from]] = [model[from], model[from - 1]];
          } else if (model.length > 1 && kind === 'remove') {
            const position = index % model.length;
            click(`Remove question ${position + 1}`);
            model.splice(position, 1);
          }
          expect(ids()).toEqual(model);
        }
      } finally {
        fixture.destroy();
      }
    }), { seed: 3240, numRuns: 24 });
  }, 15_000);

  it('matches the shared backend draft order after moving, inserting and removing questions', () => {
    const initial = draftOrder.initial.map(fieldKey => ({ ...field, fieldKey }));
    const fixture = render(vi.fn().mockReturnValue(of(draft(4, ...initial))), vi.fn());
    const root: HTMLElement = fixture.nativeElement;
    const ids = () => fixture.debugElement.queryAll(By.directive(CdkDrag))
      .map(element => element.injector.get(CdkDrag).data as string);
    expect(ids()).toEqual(draftOrder.initial);
    let inserted: string | undefined;

    for (const { action, keys } of draftOrder.states) {
      const button = root.querySelector<HTMLButtonElement>(`button[aria-label="${action}"]`);
      expect(button?.disabled).toBe(false);
      const before = ids();
      button!.click();
      fixture.detectChanges();
      const after = ids();
      if (after.length > before.length) {
        const added = after.filter(key => !before.includes(key));
        expect(added).toHaveLength(1);
        [inserted] = added;
      }
      expect(after.map(key => key === inserted ? 'inserted' : key)).toEqual(keys);
    }
  });

  it('withdraws publication confirmation when reconnect discovers a new draft revision', async () => {
    const remote = { ...field, label: 'Question revised by another editor' };
    const read = vi.fn().mockReturnValueOnce(of(draft(4, field))).mockReturnValueOnce(of(draft(5, remote)));
    const command = vi.fn().mockReturnValue(of({ id: 'version', versionNo: 2 }));
    const fixture = render(read, command, true);
    const root: HTMLElement = fixture.nativeElement;
    const button = (label: string) => [...root.querySelectorAll('button')].find(item => item.textContent?.trim() === label);
    button('Review first publication')!.click();
    fixture.detectChanges();
    const staleConfirmation = button('Publish saved questions');
    expect(staleConfirmation).toBeDefined();

    await catchUp({ deniedOwners: new Set() });
    fixture.detectChanges();
    expect(button('Publish saved questions')).toBeUndefined();
    expect(root.textContent).toContain('The draft changed. Review the latest questions before publishing.');
    staleConfirmation?.click();
    expect(command).not.toHaveBeenCalled();
    expect(root.querySelector<HTMLInputElement>('app-aq-common-question-row input[type=text]')?.value)
      .toBe(remote.label);

    button('Review first publication')!.click();
    fixture.detectChanges();
    button('Publish saved questions')!.click();
    expect(command).toHaveBeenCalledWith('POST', 'forms/survey/versions', {
      action: 'publish', expectedVersionNo: 1, expectedDraftRevision: 5,
    });
  });

  it('stops autosave and preserves both sides when reconnect finds a competing change', async () => {
    vi.useFakeTimers();
    const read = vi.fn().mockReturnValueOnce(of(draft(4, field)))
      .mockReturnValueOnce(of(draft(5, { ...field, label: 'Saved elsewhere' })));
    const command = vi.fn();
    const fixture = render(read, command);
    const root: HTMLElement = fixture.nativeElement;
    rename(root, 'Unsaved here');

    await catchUp({ deniedOwners: new Set() });
    fixture.detectChanges();
    vi.advanceTimersByTime(1000);
    expect(command).not.toHaveBeenCalled();
    expect(root.textContent).toContain('Unsaved here');
    expect([...root.querySelectorAll('input')].some(input => input.value === 'Saved elsewhere')).toBe(true);
  });

  it('preserves a pending per-question save when another question changes during reconnect', async () => {
    vi.useFakeTimers();
    const other = { ...field, fieldKey: 'other', label: 'Other question' };
    const latestOther = { ...other, label: 'Other editor saved here' };
    const local = { ...field, label: 'Local editor saved here' };
    const initial = { revision: 4, questions: [{ field, versionNo: 3 }, { field: other, versionNo: 4 }] };
    const remote = { revision: 5, questions: [{ field, versionNo: 3 }, { field: latestOther, versionNo: 5 }] };
    const saved = { revision: 6, questions: [{ field: local, versionNo: 6 }, { field: latestOther, versionNo: 5 }] };
    const read = vi.fn().mockReturnValueOnce(of(initial)).mockReturnValueOnce(of(remote));
    const command = vi.fn().mockReturnValue(of(saved));
    const fixture = render(read, command);
    const root: HTMLElement = fixture.nativeElement;
    rename(root, local.label);

    await catchUp({ deniedOwners: new Set() });
    vi.advanceTimersByTime(1000);
    fixture.detectChanges();
    expect(command).toHaveBeenCalledExactlyOnceWith('PATCH', path + '/questions', { field: local, expectedVersionNo: 3 });
    expect([...root.querySelectorAll<HTMLInputElement>('app-aq-common-question-row input[type=text]')]
      .map(input => input.value)).toEqual([local.label, latestOther.label]);
  });

  it('reconciles a reconnect received during an in-flight save', async () => {
    vi.useFakeTimers();
    const local = { ...field, label: 'Local save' };
    const remote = { ...field, label: 'Committed after the local save' };
    const save = new Subject<ReturnType<typeof draft>>();
    const read = vi.fn().mockReturnValueOnce(of(draft(4, field))).mockReturnValueOnce(of(draft(6, remote)));
    const command = vi.fn().mockReturnValue(save);
    const fixture = render(read, command);
    const root: HTMLElement = fixture.nativeElement;
    rename(root, local.label);
    vi.advanceTimersByTime(1000);
    expect(command).toHaveBeenCalledTimes(1);

    const reconciliation = catchUp({ deniedOwners: new Set() });
    fixture.detectChanges();
    expect(read).toHaveBeenCalledTimes(1);
    save.next(draft(5, local));
    save.complete();
    fixture.detectChanges();

    await reconciliation;
    fixture.detectChanges();
    expect(read).toHaveBeenCalledTimes(2);
    expect(root.querySelector<HTMLInputElement>('app-aq-common-question-row input[type=text]')?.value)
      .toBe(remote.label);
  });

  it('re-reads after a question PATCH supersedes an outstanding draft response', async () => {
    vi.useFakeTimers();
    const local = { ...field, label: 'Locally edited' };
    const remote = { ...field, label: 'Latest committed question' };
    const initial = { revision: 4, questions: [{ field, versionNo: 4 }] };
    const staleRead = new Subject<typeof initial>();
    const save = new Subject<typeof initial>();
    const read = vi.fn().mockReturnValueOnce(of(initial)).mockReturnValueOnce(staleRead)
      .mockReturnValueOnce(of({ revision: 6, questions: [{ field: remote, versionNo: 6 }] }));
    const command = vi.fn().mockReturnValue(save);
    const fixture = render(read, command);

    const reconciliation = catchUp({ deniedOwners: new Set() });
    rename(fixture.nativeElement, local.label);
    vi.advanceTimersByTime(1000);
    expect(command).toHaveBeenCalledExactlyOnceWith('PATCH', path + '/questions', { field: local, expectedVersionNo: 4 });
    staleRead.next(initial);
    staleRead.complete();
    await Promise.resolve();
    expect(read).toHaveBeenCalledTimes(2);
    save.next({ revision: 5, questions: [{ field: local, versionNo: 5 }] });
    save.complete();
    fixture.detectChanges();
    await reconciliation;
    fixture.detectChanges();

    expect(read).toHaveBeenCalledTimes(3);
    expect(fixture.nativeElement.querySelector('app-aq-common-question-row input[type=text]')?.value)
      .toBe(remote.label);
  });

  it('cancels a queued refresh when the editor is destroyed during a save', async () => {
    vi.useFakeTimers();
    const save = new Subject<ReturnType<typeof draft>>();
    const read = vi.fn().mockReturnValue(of(draft(4, field)));
    const command = vi.fn().mockReturnValue(save);
    const fixture = render(read, command);
    rename(fixture.nativeElement, 'Local save');
    vi.advanceTimersByTime(1000);
    expect(command).toHaveBeenCalledTimes(1);

    const reconciliation = catchUp({ deniedOwners: new Set() });
    fixture.destroy();
    await reconciliation;
    expect(read).toHaveBeenCalledTimes(1);
  });

  it('shares one authoritative read across overlapping reconnect callbacks', async () => {
    const remote = { ...field, label: 'Remote draft revision' };
    const response = new Subject<ReturnType<typeof draft>>();
    const read = vi.fn().mockReturnValueOnce(of(draft(4, field))).mockReturnValue(response);
    const fixture = render(read, vi.fn());

    const first = catchUp({ deniedOwners: new Set() });
    const second = catchUp({ deniedOwners: new Set() });
    expect(read).toHaveBeenCalledTimes(2);
    response.next(draft(5, remote));
    response.complete();
    await Promise.all([first, second]);
    fixture.detectChanges();

    expect(read).toHaveBeenCalledTimes(2);
    expect(fixture.nativeElement.querySelector('app-aq-common-question-row input[type=text]')?.value)
      .toBe(remote.label);
  });

  it('ignores hints for other forms and reconciles matching live hints during a draft read', async () => {
    const firstRead = new Subject<ReturnType<typeof draft>>();
    const latestRead = new Subject<ReturnType<typeof draft>>();
    const remote = { ...field, label: 'Latest committed question' };
    const read = vi.fn().mockReturnValueOnce(of(draft(4, field)))
      .mockReturnValueOnce(firstRead).mockReturnValueOnce(latestRead);
    const fixture = render(read, vi.fn());
    const hint = {
      eventType: 'Forms.WorkspaceDraftInvalidated.v1', aggregateType: 'Form', aggregateId: 'survey',
    } as DurableRealtimeEvent;
    invalidations.next({ ...hint, aggregateId: 'other-form' });
    expect(read).toHaveBeenCalledTimes(1);

    invalidations.next(hint);
    expect(read).toHaveBeenCalledTimes(2);
    invalidations.next(hint);
    invalidations.next(hint);
    expect(read).toHaveBeenCalledTimes(2);
    const settled = catchUp({ deniedOwners: new Set() });
    firstRead.next(draft(5, { ...field, label: 'Superseded committed question' }));
    firstRead.complete();
    await vi.waitFor(() => expect(read).toHaveBeenCalledTimes(3));
    fixture.detectChanges();
    expect(fixture.nativeElement.querySelector('app-aq-common-question-row input[type=text]')?.value)
      .toBe(field.label);
    latestRead.next(draft(6, remote));
    latestRead.complete();
    await settled;
    fixture.detectChanges();

    expect(read).toHaveBeenCalledTimes(3);
    expect(fixture.nativeElement.querySelector('app-aq-common-question-row input[type=text]')?.value)
      .toBe(remote.label);
  });

  it('clears draft content and stops autosave when the reconnect read loses access', async () => {
    vi.useFakeTimers();
    const read = vi.fn().mockReturnValueOnce(of(draft(4, field)))
      .mockReturnValueOnce(throwError(() => normalizeApiError(new HttpErrorResponse({ status: 403 }))));
    const command = vi.fn();
    const fixture = render(read, command);
    const root: HTMLElement = fixture.nativeElement;
    rename(root, 'Protected pending change');

    await catchUp({ deniedOwners: new Set() });
    fixture.detectChanges();
    vi.advanceTimersByTime(1000);
    expect(command).not.toHaveBeenCalled();
    expect(root.querySelector('app-aq-common-question-row')).toBeNull();
    expect(root.textContent).not.toContain('Sample survey');
    expect(fixture.componentInstance.hasUnsavedChanges()).toBe(false);
  });

  it('saves and removes the version-pinned header through the revision-aware draft writer', () => {
    const inheritedTheme = { ...aqBuiltInThemes.standard, mode: 'light' as const };
    const header: AqDraftHeader = {
      contentSha256: 'a'.repeat(64),
      selection: { fileObjectId: 'file', versionId: 'v1', isDecorative: false,
        alternativeText: 'Workspace crest', crop: null, placement: 'end' },
    };
    const command = vi.fn()
      .mockReturnValueOnce(of({ ...draft(4, field), header }))
      .mockReturnValueOnce(of(draft(5, field)));
    const fixture = render(vi.fn().mockReturnValue(of({ ...draft(3, field), inheritedTheme })), command);
    fixture.componentRef.setInput('workspaceId', 'workspace');
    const root: HTMLElement = fixture.nativeElement;
    const click = (label: string) => [...root.querySelectorAll('button')].find(button => button.textContent?.trim() === label)!.click();
    click('Design');
    fixture.detectChanges();
    fixture.debugElement.query(By.directive(AqDesignImagePicker)).componentInstance.headerSelected.emit(header);
    fixture.detectChanges();
    const images = TestBed.inject(HttpTestingController);
    images.expectOne('/api/v1/core/forms/survey/design-image-candidates/file/versions/v1')
      .flush(new Blob(), { status: 404, statusText: 'Not Found' });
    click('Save draft');
    fixture.detectChanges();
    expect(command).toHaveBeenNthCalledWith(1, 'PUT', path, {
      expectedVersionNo: 3, fields: [field], header: { selection: header.selection, expectedContentSha256: header.contentSha256 },
    });
    expect(root.textContent).toContain('The header image is unavailable.');

    click('Remove draft header');
    fixture.detectChanges();
    click('Save draft');
    expect(command).toHaveBeenNthCalledWith(2, 'PUT', path, {
      expectedVersionNo: 4, fields: [field], header: { selection: null, expectedContentSha256: undefined },
    });
    images.verify();
  });

  it('jumps between the grouped outline and the current draft without persisting navigation', () => {
    vi.useFakeTimers();
    const section = { sectionKey: 'experience', label: 'Experience' };
    const rating = { ...field, fieldKey: 'rating', label: 'Rate your experience', constraints: { section } };
    const read = vi.fn().mockReturnValue(of({ ...draft(4, field, rating), sections: [section] }));
    const command = vi.fn();
    const fixture = render(read, command);
    const root = fixture.nativeElement as HTMLElement;
    const navigation = root.querySelector('nav[aria-label="Form outline"]')!;
    const buttons = [...navigation.querySelectorAll('button')];

    expect(buttons.map(button => button.textContent?.trim())).toEqual([field.label, section.label, rating.label]);
    buttons[1].click();
    expect(document.activeElement).toBe(root.querySelector('.aq-section-card h3'));
    buttons[2].click();
    expect(document.activeElement).toBe(root.querySelectorAll('.aq-question-card h3')[1]);
    [...root.querySelectorAll('button')].find(button =>
      button.textContent?.trim() === 'Choose a question type to add')!.click();
    expect(document.activeElement).toBe(root.querySelector('.aq-authoring-tools select'));
    vi.advanceTimersByTime(700);
    expect(command).not.toHaveBeenCalled();
  });

  it('moves focus through the grouped outline without changing the current card or native button keys', () => {
    const section = { sectionKey: 'experience', label: 'Experience' };
    const rating = { ...field, fieldKey: 'rating', label: 'Rate your experience', constraints: { section } };
    const read = vi.fn().mockReturnValue(of({ ...draft(4, field, rating), sections: [section] }));
    const command = vi.fn();
    const fixture = render(read, command);
    const root = fixture.nativeElement as HTMLElement;
    const outline = root.querySelector('nav[aria-label="Form outline"]')!;
    const entries = [...outline.querySelectorAll<HTMLButtonElement>('button')];
    const key = (entry: HTMLButtonElement, name: string, options: KeyboardEventInit = {}) => {
      const event = new KeyboardEvent('keydown', { key: name, bubbles: true, cancelable: true, ...options });
      entry.dispatchEvent(event);
      return event;
    };

    entries[0].click();
    fixture.detectChanges();
    expect(entries[0].getAttribute('aria-current')).toBe('true');
    entries[0].focus();
    expect(key(entries[0], 'End').defaultPrevented).toBe(true);
    expect(document.activeElement).toBe(entries[2]);
    expect(key(entries[2], 'ArrowUp').defaultPrevented).toBe(true);
    expect(document.activeElement).toBe(entries[1]);
    expect(key(entries[1], 'ArrowDown').defaultPrevented).toBe(true);
    expect(document.activeElement).toBe(entries[2]);
    expect(key(entries[2], 'ArrowDown').defaultPrevented).toBe(true);
    expect(document.activeElement).toBe(entries[2]);
    expect(key(entries[2], 'Home').defaultPrevented).toBe(true);
    expect(document.activeElement).toBe(entries[0]);
    for (const name of ['Tab', 'Enter', ' ']) expect(key(entries[0], name).defaultPrevented).toBe(false);
    expect(key(entries[0], 'ArrowDown', { altKey: true }).defaultPrevented).toBe(false);
    expect(entries[0].getAttribute('aria-current')).toBe('true');
    expect(command).not.toHaveBeenCalled();
  });

  it('edits the selected question in the inspector and retains that draft across editor views', () => {
    vi.useFakeTimers();
    const section = { sectionKey: 'experience', label: 'Experience' };
    const rating = { ...field, fieldKey: 'rating', label: 'Rate your experience' };
    const read = vi.fn().mockReturnValue(of({ ...draft(4, field, rating), sections: [section] }));
    const updated = { ...rating, required: true, constraints: { section } };
    const command = vi.fn().mockReturnValue(of({ ...draft(5, field, updated), sections: [section] }));
    const fixture = render(read, command);
    const root = fixture.nativeElement as HTMLElement;
    const inspector = root.querySelector('app-aq-draft-inspector')!;
    const button = (label: string) => Array.from(root.querySelectorAll('button')).find(node =>
      node.textContent?.trim() === label)!;

    root.querySelector<HTMLButtonElement>('[aria-label="Properties for question 2"]')!.click();
    fixture.detectChanges();
    expect(document.activeElement).toBe(inspector.querySelector('h3'));
    expect(root.querySelector('.aq-properties-open')).not.toBeNull();
    const back = inspector.querySelector<HTMLButtonElement>('header button')!;
    expect(back.textContent?.trim()).toBe('Back to card');
    back.click();
    fixture.detectChanges();
    expect(root.querySelector('.aq-properties-open')).toBeNull();
    expect(document.activeElement).toBe(root.querySelectorAll('.aq-question-card h3')[1]);
    expect(root.querySelector('nav[aria-label="Form outline"] button[aria-current=true]')?.textContent)
      .toContain(rating.label);
    inspector.querySelector<HTMLInputElement>('input[type=checkbox]')!.click();
    fixture.detectChanges();
    const selector = inspector.querySelector<HTMLSelectElement>('select')!;
    selector.value = section.sectionKey;
    selector.dispatchEvent(new Event('change'));
    fixture.detectChanges();
    expect(fixture.componentInstance.hasUnsavedChanges()).toBe(true);

    button('Preview').click();
    fixture.detectChanges();
    expect(root.querySelector<HTMLElement>('.aq-authoring-layout')?.hidden).toBe(true);
    expect(root.querySelector<HTMLElement>('section[aria-label=Preview]')?.hidden).toBe(false);
    expect(fixture.componentInstance.hasUnsavedChanges()).toBe(true);
    button('Questions').click();
    fixture.detectChanges();
    expect(inspector.querySelector<HTMLInputElement>('input[type=checkbox]')?.checked).toBe(true);
    expect(inspector.querySelector<HTMLSelectElement>('select')?.value).toBe(section.sectionKey);

    vi.advanceTimersByTime(650);
    fixture.detectChanges();
    expect(command).toHaveBeenCalledExactlyOnceWith('PUT', path, {
      expectedVersionNo: 4, fields: [field, updated], sections: [section],
    });
    expect(fixture.componentInstance.hasUnsavedChanges()).toBe(false);
  });

  it('returns from the contextual properties panel to the selected section on Escape', () => {
    const section = { sectionKey: 'experience', label: 'Experience' };
    const fixture = render(vi.fn().mockReturnValue(of({ ...draft(4, field), sections: [section] })), vi.fn());
    const root = fixture.nativeElement as HTMLElement;
    root.querySelector<HTMLButtonElement>('[aria-label="Properties for section 1"]')!.click();
    fixture.detectChanges();

    const heading = root.querySelector<HTMLHeadingElement>('app-aq-draft-inspector h3')!;
    expect(document.activeElement).toBe(heading);
    const escape = new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true });
    heading.dispatchEvent(escape);
    fixture.detectChanges();

    expect(escape.defaultPrevented).toBe(true);
    expect(root.querySelector('.aq-properties-open')).toBeNull();
    expect(document.activeElement).toBe(root.querySelector('.aq-section-card h3'));
  });

  it('saves appearance with the question draft and previews the restored selection after reload', () => {
    vi.useFakeTimers();
    const inheritedTheme = { ...aqBuiltInThemes.standard, mode: 'light' };
    const read = vi.fn().mockReturnValue(of({ ...draft(4, field), inheritedTheme }));
    const savedDraft = { ...draft(5, field), publicThemePreset: 'event', inheritedTheme };
    const command = vi.fn().mockReturnValue(of(savedDraft));
    const fixture = render(read, command);
    const root = fixture.nativeElement as HTMLElement;
    const button = (label: string) => [...root.querySelectorAll('button')].find(candidate =>
      candidate.textContent?.trim() === label)!;

    button('Design').click();
    fixture.detectChanges();
    const panel = root.querySelector('section[aria-label="Design"]')!;
    expect(panel.textContent).toContain(field.label);
    expect(button('Workspace defaults').getAttribute('aria-pressed')).toBe('true');

    button('Event').click();
    fixture.detectChanges();
    expect(fixture.componentInstance.hasUnsavedChanges()).toBe(true);
    button('Undo edit').click();
    fixture.detectChanges();
    expect(button('Workspace defaults').getAttribute('aria-pressed')).toBe('true');
    button('Redo edit').click();
    fixture.detectChanges();
    vi.advanceTimersByTime(650);
    fixture.detectChanges();
    expect(command).toHaveBeenCalledExactlyOnceWith('PUT', path, {
      expectedVersionNo: 4, fields: [field], appearance: { publicThemePreset: 'event' },
    });
    expect(fixture.componentInstance.hasUnsavedChanges()).toBe(false);

    read.mockReturnValue(of(savedDraft));
    fixture.destroy();
    TestBed.resetTestingModule();
    const reopened = render(read, command);
    const reloadedRoot = reopened.nativeElement as HTMLElement;
    reopened.componentRef.setInput('routeView', 'design');
    reopened.detectChanges();
    expect(reloadedRoot.querySelector('button[data-theme="event"]')?.getAttribute('aria-pressed')).toBe('true');
    const shown = reloadedRoot.querySelector<HTMLElement>('.preview-surface.aq-themed')!;
    expect(shown.style.getPropertyValue('--coglatas-color-action-primary')).toBe('#6753BD');
    expect(reopened.componentInstance.hasUnsavedChanges()).toBe(false);
  });

  it('keeps a branch proposal through tab navigation and warns before leaving the document', () => {
    const read = vi.fn().mockReturnValue(of(draft(4, field)));
    const command = vi.fn();
    const fixture = render(read, command, true);
    const root = fixture.nativeElement as HTMLElement;
    const button = (label: string) => Array.from(root.querySelectorAll('button')).find(node =>
      node.textContent?.trim() === label)!;
    button('Branching').click();
    fixture.detectChanges();
    const source = Array.from(root.querySelectorAll<HTMLSelectElement>('app-aq-workspace-branch-preview select'))
      .find(select => select.closest('label')?.textContent?.trim().startsWith('Branch question'))!;
    source.value = field.fieldKey;
    source.dispatchEvent(new Event('change'));
    fixture.detectChanges();

    expect(fixture.componentInstance.hasUnsavedChanges()).toBe(true);
    expect(root.textContent).not.toContain('Review first publication');
    button('Questions').click();
    fixture.detectChanges();
    const unload = new Event('beforeunload', { cancelable: true });
    window.dispatchEvent(unload);
    expect(unload.defaultPrevented).toBe(true);
    button('Branching').click();
    fixture.detectChanges();
    expect(source.value).toBe(field.fieldKey);
    expect(command).not.toHaveBeenCalled();
  });

  it('inserts a new question immediately after the selected card and in its section', () => {
    vi.useFakeTimers();
    const section = { sectionKey: 'experience', label: 'Experience' };
    const first = { ...field, constraints: { section } };
    const second = { ...first, fieldKey: 'second', label: 'Another question' };
    const read = vi.fn().mockReturnValue(of({ ...draft(4, first, second), sections: [section] }));
    const command = vi.fn().mockReturnValue(new Subject());
    const fixture = render(read, command);
    const root = fixture.nativeElement as HTMLElement;
    root.querySelector<HTMLButtonElement>('[aria-label="Insert question after 1"]')!.click();
    fixture.detectChanges();

    expect(document.activeElement).toBe(root.querySelectorAll('.aq-question-card h3')[1]);
    vi.advanceTimersByTime(650);
    expect(command).toHaveBeenCalledExactlyOnceWith('PUT', path, {
      expectedVersionNo: 4,
      fields: [first, { fieldKey: expect.any(String), label: '', type: 'text', required: false, constraints: { section } }, second],
      sections: [section],
    });
    expect(command.mock.calls[0][2].fields[1].fieldKey).not.toBe(first.fieldKey);
  });

  it('places each section before its questions while keeping unassigned and empty rows reachable', () => {
    vi.useFakeTimers();
    const introduction = { sectionKey: 'intro', label: 'Introduction' };
    const empty = { sectionKey: 'empty', label: 'Follow-up' };
    const details = { sectionKey: 'details', label: 'Details' };
    const intro = { ...field, fieldKey: 'intro-question', constraints: { section: introduction } };
    const detail = { ...field, fieldKey: 'detail-question', constraints: { section: details } };
    const sections = [introduction, empty, details];
    const read = vi.fn().mockReturnValue(of({ ...draft(4, field, intro, detail), sections }));
    const command = vi.fn().mockReturnValue(new Subject());
    const fixture = render(read, command);
    const root = fixture.nativeElement as HTMLElement;
    const headings = () => Array.from(root.querySelectorAll('.aq-form-canvas h3'), heading => heading.textContent?.trim());
    const detailCard = root.querySelectorAll('app-aq-draft-question-card')[2];
    expect(headings()).toEqual(['Question 1', 'Section 1', 'Question 2', 'Section 2', 'Section 3', 'Question 3']);

    const dropList = fixture.debugElement.query(By.directive(CdkDropList)).injector.get(CdkDropList);
    const drag = fixture.debugElement.queryAll(By.directive(CdkDrag))[2].injector.get(CdkDrag);
    expect(dropList.getSortedItems().map(item => item.data)).toEqual([field.fieldKey, intro.fieldKey, detail.fieldKey]);
    expect(dropList.sortPredicate(0, drag, dropList)).toBe(false);
    expect(dropList.sortPredicate(2, drag, dropList)).toBe(true);

    const move = root.querySelector<HTMLButtonElement>('[aria-label="Section 3 Move up"]')!;
    move.focus();
    move.click();
    fixture.detectChanges();
    expect(headings()).toEqual(['Question 1', 'Section 1', 'Question 2', 'Section 2', 'Question 3', 'Section 3']);
    expect(root.querySelectorAll('app-aq-draft-question-card')[2]).toBe(detailCard);
    expect(document.activeElement?.getAttribute('aria-label')).toBe('Section 2 Move up');

    vi.advanceTimersByTime(650);
    expect(command).toHaveBeenCalledExactlyOnceWith('PUT', path, {
      expectedVersionNo: 4, fields: [field, intro, detail], sections: [introduction, details, empty],
    });
  });

  it('preserves focus moved elsewhere before question reordering renders', () => {
    const followUp = { ...field, fieldKey: 'follow-up', label: 'Follow-up question' };
    const read = vi.fn().mockReturnValue(of(draft(4, field, followUp)));
    const fixture = render(read, vi.fn());
    const root = fixture.nativeElement as HTMLElement;
    const move = root.querySelector<HTMLButtonElement>('button[aria-label="Question 2 Move up"]')!;
    const tools = root.querySelector<HTMLSelectElement>('.aq-authoring-tools select')!;

    move.focus();
    move.click();
    tools.focus();
    expect(document.activeElement).toBe(tools);
    fixture.detectChanges();

    const outline = [...root.querySelectorAll('nav[aria-label="Form outline"] button')];
    expect(outline.map(button => button.textContent?.trim())).toEqual([followUp.label, field.label]);
    expect(document.activeElement).toBe(tools);
  });

  it('keeps outline navigation aligned with reordered question cards', () => {
    const followUp = { ...field, fieldKey: 'follow-up', label: 'Follow-up question' };
    const read = vi.fn().mockReturnValue(of(draft(4, field, followUp)));
    const fixture = render(read, vi.fn());
    const root = fixture.nativeElement as HTMLElement;
    const outline = () => [...root.querySelectorAll<HTMLButtonElement>('nav[aria-label="Form outline"] button')];

    root.querySelector<HTMLButtonElement>('button[aria-label="Question 2 Move up"]')!.click();
    fixture.detectChanges();
    expect(outline().map(button => button.textContent?.trim())).toEqual([followUp.label, field.label]);
    outline()[0].click();
    expect(document.activeElement).toBe(root.querySelector('.aq-question-card h3'));
  });

  it('protects document navigation only while the editor has unconfirmed changes', () => {
    vi.useFakeTimers();
    const fixture = render(vi.fn().mockReturnValue(of(draft(4, field))),
      vi.fn().mockReturnValue(of(draft(5, { ...field, label: 'Updated question' }))));
    const checkUnload = () => {
      const event = new Event('beforeunload', { cancelable: true });
      window.dispatchEvent(event);
      return event.defaultPrevented;
    };

    expect(fixture.componentInstance.hasUnsavedChanges()).toBe(false);
    expect(checkUnload()).toBe(false);
    rename(fixture.nativeElement, 'Updated question');
    expect(fixture.componentInstance.hasUnsavedChanges()).toBe(true);
    expect(checkUnload()).toBe(true);
    vi.advanceTimersByTime(700);
    expect(fixture.componentInstance.hasUnsavedChanges()).toBe(false);
    expect(checkUnload()).toBe(false);
    rename(fixture.nativeElement, 'Another unconfirmed edit');
    fixture.destroy();
    expect(checkUnload()).toBe(false);
  });

  it('removes a question from the editable draft, supports undo, and saves the ordered keys only to the draft endpoint', () => {
    vi.useFakeTimers();
    const followUp = { ...field, fieldKey: 'follow-up', label: 'Follow-up question' };
    const read = vi.fn().mockReturnValue(of(draft(4, field, followUp)));
    const command = vi.fn().mockReturnValue(of(draft(5, followUp)));
    const fixture = render(read, command);
    const root = fixture.nativeElement as HTMLElement;
    const cardNames = () => [...root.querySelectorAll<HTMLInputElement>('.aq-question-card app-aq-common-question-row input[type=text]')]
      .map(input => input.value);
    const click = (selector: string) => {
      root.querySelector<HTMLButtonElement>(selector)!.click();
      fixture.detectChanges();
    };

    click('button[aria-label="Remove question 1"]');
    expect(cardNames()).toEqual([followUp.label]);
    expect(document.activeElement).toBe(root.querySelector('.aq-question-card h3'));
    const undo = [...root.querySelectorAll('button')].find(button => button.textContent?.trim() === 'Undo question edit')!;
    undo.click();
    fixture.detectChanges();
    expect(cardNames()).toEqual([field.label, followUp.label]);
    click('button[aria-label="Remove question 1"]');
    vi.advanceTimersByTime(700);
    expect(command).toHaveBeenCalledExactlyOnceWith('PUT', path, { expectedVersionNo: 4, fields: [followUp] });
  });

  it('waits for the last saved question deletion before allowing removal of its section', () => {
    vi.useFakeTimers();
    const section = { sectionKey: 'experience', label: 'Experience' };
    const assigned = { ...field, constraints: { section } };
    const read = vi.fn().mockReturnValue(of({ ...draft(4, assigned), sections: [section] }));
    const command = vi.fn().mockReturnValue(of({ ...draft(5), sections: [section] }));
    const fixture = render(read, command);
    const root = fixture.nativeElement as HTMLElement;
    const removeSection = () => root.querySelector<HTMLButtonElement>('button[aria-label="Remove section 1"]')!;

    root.querySelector<HTMLButtonElement>('button[aria-label="Remove question 1"]')!.click();
    fixture.detectChanges();
    expect(removeSection().disabled).toBe(true);
    expect(document.activeElement).toBe(root.querySelector('.aq-authoring-tools select'));
    expect(root.textContent).toContain('Save the removed questions before removing this section.');
    vi.advanceTimersByTime(700);
    fixture.detectChanges();
    expect(command).toHaveBeenCalledExactlyOnceWith('PUT', path, { expectedVersionNo: 4, fields: [], sections: [section] });
    expect(removeSection().disabled).toBe(false);
  });

  it('requires the editor to update saved branch references before removing a question they use', () => {
    const section = { sectionKey: 'target-section', label: 'Target section' };
    const heard = { ...field, fieldKey: 'heard' };
    const source = { ...field, fieldKey: 'source' };
    const destination = { ...field, fieldKey: 'destination' };
    const sectionEntry = { ...field, fieldKey: 'section-entry', constraints: { section } };
    const other = { ...field, fieldKey: 'other', constraints: { section } };
    const rules: AqDraftBranchRule[] = [{ fieldKey: source.fieldKey, transitions: [{
      condition: { kind: 'all', children: [{ kind: 'comparison', fieldKey: heard.fieldKey, comparison: 'present' }] },
      destination: { kind: 'question', key: destination.fieldKey },
    }], fallback: { kind: 'section', key: section.sectionKey } }];
    const read = vi.fn().mockReturnValue(of({
      ...draft(4, heard, source, destination, sectionEntry, other), sections: [section], branch: { rules },
    }));
    const root = render(read, vi.fn()).nativeElement as HTMLElement;
    const disabled = [...root.querySelectorAll<HTMLButtonElement>('button[aria-label^="Remove question"]')]
      .map(button => button.disabled);
    expect(disabled).toEqual([true, true, true, true, false]);
    expect(root.textContent).toContain('Update the branching rules before removing this question.');
  });

  it('requires explicit revisioned archival before restoring an immutable version', () => {
    const archived = new Subject<ReturnType<typeof draft>>();
    const read = vi.fn()
      .mockReturnValueOnce(of({ ...draft(4, field), archiveEnabled: true }))
      .mockReturnValueOnce(of({ items: [{ id: 'published', versionNo: 2 }] }));
    const restored = { ...field, label: 'Historical question' };
    const command = vi.fn()
      .mockReturnValueOnce(archived)
      .mockReturnValueOnce(of({ ...draft(5, restored), archiveEnabled: true }));
    const fixture = render(read, command);
    const root = fixture.nativeElement as HTMLElement;
    const button = (label: string) => [...root.querySelectorAll('button')].find(item => item.textContent?.trim() === label);
    const click = (label: string) => { button(label)!.click(); fixture.detectChanges(); };

    expect(button('Create draft from version 2')).toBeUndefined();
    click('Archive current draft');
    expect(root.textContent).toContain('Draft revision to archive 4');
    expect(command).not.toHaveBeenCalled();
    click('Cancel archival');
    expect(button('Confirm draft archival')).toBeUndefined();
    click('Archive current draft');
    click('Confirm draft archival');
    expect(command).toHaveBeenCalledExactlyOnceWith('PUT', path, { expectedVersionNo: 4, archive: true });
    expect(root.querySelector('fieldset')?.disabled).toBe(true);
    expect(button('Create draft from version 2')).toBeUndefined();

    archived.next(draft(0));
    archived.complete();
    fixture.detectChanges();
    expect(read).toHaveBeenLastCalledWith('forms/survey/versions', {});
    expect(root.querySelector('app-aq-common-question-row')).toBeNull();
    click('Create draft from version 2');
    expect(command).toHaveBeenLastCalledWith('PUT', path, { expectedVersionNo: 0, restoreFromVersionId: 'published' });
    expect(root.querySelector('app-aq-common-question-row input[type=text]')).toHaveProperty('value', restored.label);
  });

  it('preserves the draft after a stale archival confirmation', () => {
    const read = vi.fn().mockReturnValue(of({ ...draft(4, field), archiveEnabled: true }));
    const command = vi.fn().mockReturnValue(throwError(() => new HttpErrorResponse({ status: 409 })));
    const fixture = render(read, command);
    const root = fixture.nativeElement as HTMLElement;
    const button = (label: string) => [...root.querySelectorAll('button')].find(item => item.textContent?.trim() === label);
    button('Archive current draft')!.click();
    fixture.detectChanges();
    button('Confirm draft archival')!.click();
    fixture.detectChanges();
    expect(command).toHaveBeenCalledExactlyOnceWith('PUT', path, { expectedVersionNo: 4, archive: true });
    expect(root.querySelector('[role=alert]')?.textContent).toContain('Another editor changed this draft');
    expect(root.querySelector('app-aq-common-question-row input[type=text]')).toHaveProperty('value', field.label);
    expect(button('Archive current draft')).toBeUndefined();
    expect(button('Confirm draft archival')).toBeUndefined();
    expect(read).toHaveBeenCalledExactlyOnceWith(path);
  });

  it.each([false, undefined])('withholds archival unless the server advertises it: %s', archiveEnabled => {
    const read = vi.fn().mockReturnValue(of({ ...draft(4, field), archiveEnabled }));
    const command = vi.fn();
    const fixture = render(read, command);
    expect(fixture.nativeElement.textContent).not.toContain('Archive current draft');
    expect(command).not.toHaveBeenCalled();
  });

  it('explicitly saves a boolean rule and previews the saved revision with a typed false answer', () => {
    const source: SurveyField = { fieldKey: 'continue', label: 'Continue?', type: 'boolean', required: true };
    const rules = [{ fieldKey: source.fieldKey, transitions: [{
      condition: { kind: 'comparison', fieldKey: source.fieldKey, comparison: 'equal', operand: false },
      destination: { kind: 'complete' },
    }] }];
    const command = vi.fn()
      .mockReturnValueOnce(of({ ...draft(5, source, field), branch: { rules } }))
      .mockReturnValueOnce(of({ draftRevision: 5, reachedFields: [source.fieldKey] }))
      .mockReturnValueOnce(of(draft(6, source, field)));
    const fixture = render(vi.fn().mockReturnValue(of(draft(4, source, field))), command, true);
    const panel = () => fixture.nativeElement.querySelector('app-aq-workspace-branch-preview') as HTMLElement;
    const click = (name: string) => {
      Array.from(panel().querySelectorAll('button')).find(button => button.textContent?.trim() === name)!.click();
      fixture.detectChanges();
    };

    const choose = (name: string, value: string) => {
      const label = [...panel().querySelectorAll('label')].find(element => element.firstChild?.textContent?.trim() === name);
      const select = label!.querySelector('select')!;
      select.value = value;
      select.dispatchEvent(new Event('change'));
      fixture.detectChanges();
    };
    choose('Branch question', source.fieldKey);
    choose('When the answer is', 'false');
    expect(command).not.toHaveBeenCalled();
    click('Save rule');
    expect(command).toHaveBeenLastCalledWith('PUT', path, { expectedVersionNo: 4, fields: [source, field], branch: { rules } });
    expect(panel().querySelector('.aq-branch-nodes')?.textContent).toContain('Continue? · Equals · No');
    expect(fixture.nativeElement.textContent).not.toContain('Review first publication');

    panel().querySelectorAll<HTMLInputElement>('app-aq-survey-question input[type=radio]')[1].click();
    fixture.detectChanges();
    click('Preview saved rules');
    expect(command).toHaveBeenLastCalledWith('POST', path + '/branch-preview', {
      expectedDraftRevision: 5, answers: [{ fieldKey: source.fieldKey, value: false }],
    });
    expect(panel().querySelector('.aq-branch-preview-path')?.textContent).toContain('Continue?');

    click('Clear saved rules');
    expect(command).toHaveBeenCalledTimes(2);
    click('Confirm clearing rules');
    expect(command).toHaveBeenLastCalledWith('PUT', path, {
      expectedVersionNo: 5, fields: [source, field], branch: { rules: null },
    });
    expect(fixture.nativeElement.textContent).toContain('Review first publication');
  });

  it('replaces a saved Boolean rule against the reviewed revision without clearing or enabling publication', () => {
    const source: SurveyField = { fieldKey: 'continue', label: 'Continue?', type: 'boolean', required: true };
    const rules: AqDraftBranchRule[] = [{ fieldKey: source.fieldKey, transitions: [{
      condition: { kind: 'comparison', fieldKey: source.fieldKey, comparison: 'equal', operand: false },
      destination: { kind: 'question', key: field.fieldKey },
    }] }];
    const replacement: AqDraftBranchRule[] = [{ ...rules[0], transitions: [{
      condition: { kind: 'comparison', fieldKey: source.fieldKey, comparison: 'equal', operand: true },
      destination: { kind: 'complete' },
    }] }];
    const saved = { ...draft(4, source, field), branch: { rules } };
    const command = vi.fn().mockReturnValue(of({ ...saved, revision: 5, branch: { rules: replacement } }));
    const fixture = render(vi.fn().mockReturnValue(of(saved)), command, true);
    const panel = fixture.nativeElement.querySelector('app-aq-workspace-branch-preview') as HTMLElement;
    const button = (name: string) => Array.from(panel.querySelectorAll('button')).find(
      item => item.textContent?.trim() === name)!;
    const click = (name: string) => { button(name).click(); fixture.detectChanges(); };
    click('Edit saved rule');
    expect(panel.querySelector<HTMLSelectElement>('[data-testid=aq-saved-rule-editor] select')?.value).toBe('false');
    expect(panel.querySelectorAll<HTMLSelectElement>('[data-testid=aq-saved-rule-editor] select')[1].value)
      .toBe('question:' + field.fieldKey);
    expect(button('Save rule changes').disabled).toBe(true);
    click('Cancel');
    expect(command).not.toHaveBeenCalled();

    click('Edit saved rule');
    const [operand, destination] = panel.querySelectorAll<HTMLSelectElement>('[data-testid=aq-saved-rule-editor] select');
    operand.value = 'true';
    operand.dispatchEvent(new Event('change'));
    destination.value = 'complete';
    destination.dispatchEvent(new Event('change'));
    fixture.detectChanges();
    click('Save rule changes');
    expect(command).toHaveBeenCalledExactlyOnceWith('PUT', path, {
      expectedVersionNo: 4, fields: [source, field], branch: { rules: replacement },
    });
    expect(panel.querySelector('[data-testid=aq-saved-rule-editor]')).toBeNull();
    expect(fixture.nativeElement.textContent).not.toContain('Review first publication');
  });

  it.each([
    [409, 'Another editor changed this draft'],
    [403, 'This survey draft is unavailable'],
  ])('handles a rejected saved-rule preview (%i) through the draft editor state', (status, message) => {
    const saved = { ...draft(4, field), branch: { rules: [{ fieldKey: field.fieldKey, transitions: [] }] } };
    const command = vi.fn().mockReturnValue(throwError(() => new HttpErrorResponse({ status })));
    const fixture = render(vi.fn().mockReturnValue(of(saved)), command);
    const root: HTMLElement = fixture.nativeElement;
    Array.from(root.querySelectorAll('button')).find(button => button.textContent?.trim() === 'Preview saved rules')!.click();
    fixture.detectChanges();

    expect(command).toHaveBeenCalledExactlyOnceWith('POST', path + '/branch-preview', { expectedDraftRevision: 4 });
    expect(root.querySelector('[role=alert]')?.textContent ?? root.textContent).toContain(message);
    if (status === 403) expect(root.querySelector('app-aq-workspace-branch-preview')).toBeNull();
  });

  it('saves one question against its version and adopts another editor’s independent change', () => {
    vi.useFakeTimers();
    const other = { ...field, fieldKey: 'other-question', label: 'Other question' };
    const local = { ...field, label: 'Local edit' };
    const remote = { ...other, label: 'Remote edit' };
    const read = vi.fn().mockReturnValue(of({
      revision: 4, questions: [{ field, versionNo: 2 }, { field: other, versionNo: 4 }],
    }));
    const command = vi.fn().mockReturnValue(of({
      revision: 6, questions: [{ field: local, versionNo: 6 }, { field: remote, versionNo: 5 }],
    }));
    const fixture = render(read, command);
    const root: HTMLElement = fixture.nativeElement;
    rename(root, local.label);

    vi.advanceTimersByTime(650);
    fixture.detectChanges();

    expect(command).toHaveBeenCalledExactlyOnceWith(
      'PATCH', path + '/questions', { expectedVersionNo: 2, field: local });
    const inputs = root.querySelectorAll<HTMLInputElement>('app-aq-common-question-row input[type=text]');
    expect(Array.from(inputs, input => input.value)).toEqual([local.label, remote.label]);
    const undo = Array.from(root.querySelectorAll('button')).find(button => button.textContent?.trim() === 'Undo question edit');
    expect(undo?.disabled).toBe(true);
  });

  it('keeps the proposed edit after a stale question write is rejected', () => {
    vi.useFakeTimers();
    const local = { ...field, label: 'Proposed label' };
    const read = vi.fn().mockReturnValue(of({ revision: 5, questions: [{ field, versionNo: 3 }] }));
    const command = vi.fn().mockReturnValue(throwError(() => new HttpErrorResponse({ status: 409 })));
    const fixture = render(read, command);
    const root: HTMLElement = fixture.nativeElement;
    rename(root, local.label);

    vi.advanceTimersByTime(650);
    fixture.detectChanges();

    expect(command).toHaveBeenCalledExactlyOnceWith(
      'PATCH', path + '/questions', { expectedVersionNo: 3, field: local });
    expect(root.querySelector<HTMLInputElement>('app-aq-common-question-row input[type=text]')?.value).toBe(local.label);
    expect(root.querySelector('[role=alert]')?.textContent).toContain('Another editor changed this draft');
  });

  it('reviews the saved question and retries only the explicit proposal at the reviewed version', () => {
    vi.useFakeTimers();
    const local = { ...field, label: 'Proposed question' };
    const remote = { ...field, label: 'Latest question' };
    const independent = { ...field, fieldKey: 'other-question', label: 'Independent question' };
    const stale = normalizeApiError(new HttpErrorResponse({ status: 409 }));
    const read = vi.fn()
      .mockReturnValueOnce(of({ revision: 5, questions: [{ field, versionNo: 3 }] }))
      .mockReturnValueOnce(of({ revision: 7, questions: [
        { field: remote, versionNo: 6 }, { field: independent, versionNo: 7 },
      ] }))
      .mockReturnValueOnce(of({ revision: 8, questions: [
        { field: { ...remote, label: 'Newer question' }, versionNo: 8 }, { field: independent, versionNo: 7 },
      ] }));
    const command = vi.fn()
      .mockReturnValueOnce(throwError(() => stale))
      .mockReturnValueOnce(throwError(() => stale))
      .mockReturnValueOnce(of({ revision: 9, questions: [
        { field: local, versionNo: 9 }, { field: independent, versionNo: 7 },
      ] }));
    const fixture = render(read, command);
    const root: HTMLElement = fixture.nativeElement;
    const click = (label: string) => {
      Array.from(root.querySelectorAll('button')).find(button => button.textContent?.trim() === label)!.click();
      fixture.detectChanges();
    };
    const labels = () => Array.from(
      root.querySelectorAll<HTMLInputElement>('form app-aq-common-question-row input[type=text]'), input => input.value);
    rename(root, local.label);
    vi.advanceTimersByTime(650);
    fixture.detectChanges();

    click('Review latest draft');
    expect(read).toHaveBeenLastCalledWith(path);
    expect(root.textContent).toContain('Latest saved draft (7)');
    expect(root.querySelector<HTMLInputElement>('.aq-panel app-aq-common-question-row input[type=text]')?.value)
      .toBe(remote.label);
    expect(labels()).toEqual([local.label]);
    expect(command).toHaveBeenCalledTimes(1);

    click('Save my question over the reviewed version');
    expect(command).toHaveBeenLastCalledWith('PATCH', path + '/questions', { field: local, expectedVersionNo: 6 });
    expect(labels()).toEqual([local.label, independent.label]);
    expect(root.querySelector('[role=alert]')?.textContent).toContain('Another editor changed this draft');
    expect(root.textContent).not.toContain('Latest saved draft');

    click('Review latest draft');
    click('Save my question over the reviewed version');
    expect(command).toHaveBeenLastCalledWith('PATCH', path + '/questions', { field: local, expectedVersionNo: 8 });
    expect(labels()).toEqual([local.label, independent.label]);
    expect(root.textContent).toContain('Draft saved.');
  });

  it('retains a proposed question when the saved draft removed it and offers manual reload', () => {
    vi.useFakeTimers();
    const local = { ...field, label: 'Proposed question' };
    const read = vi.fn()
      .mockReturnValueOnce(of({ revision: 5, questions: [{ field, versionNo: 3 }] }))
      .mockReturnValueOnce(of({ revision: 6, questions: [] }));
    const command = vi.fn().mockReturnValue(throwError(() => new HttpErrorResponse({ status: 409 })));
    const fixture = render(read, command);
    const root: HTMLElement = fixture.nativeElement;
    rename(root, local.label);
    vi.advanceTimersByTime(650);
    fixture.detectChanges();

    Array.from(root.querySelectorAll('button')).find(button => button.textContent?.trim() === 'Review latest draft')!.click();
    fixture.detectChanges();
    expect(root.textContent).toContain('Question is absent');
    expect(root.textContent).toContain(local.label);
    expect(root.textContent).toContain('Discard edits and reload');
    expect(root.textContent).not.toContain('Save my question over the reviewed version');
    expect(command).toHaveBeenCalledOnce();
  });

  it('clears draft content if the review read finds that editing access was revoked', () => {
    vi.useFakeTimers();
    const read = vi.fn()
      .mockReturnValueOnce(of({ revision: 5, questions: [{ field, versionNo: 3 }] }))
      .mockReturnValueOnce(throwError(() => normalizeApiError(new HttpErrorResponse({ status: 403 }))));
    const command = vi.fn().mockReturnValue(throwError(() => normalizeApiError(new HttpErrorResponse({ status: 409 }))));
    const fixture = render(read, command);
    const root: HTMLElement = fixture.nativeElement;
    rename(root, 'Proposed question');
    vi.advanceTimersByTime(650);
    fixture.detectChanges();

    Array.from(root.querySelectorAll('button')).find(button => button.textContent?.trim() === 'Review latest draft')!.click();
    fixture.detectChanges();
    expect(root.querySelector('app-aq-common-question-row')).toBeNull();
    expect(root.textContent).toContain('This survey draft is unavailable.');
    expect(command).toHaveBeenCalledOnce();
  });

  it('retains edits typed during a question save when that save also returns remote work', () => {
    vi.useFakeTimers();
    const other = { ...field, fieldKey: 'other-question', label: 'Other question' };
    const local = { ...field, label: 'Local edit' };
    const remote = { ...other, label: 'Remote edit' };
    const read = vi.fn().mockReturnValue(of({
      revision: 4, questions: [{ field, versionNo: 2 }, { field: other, versionNo: 4 }],
    }));
    const saving = new Subject<{
      revision: number; questions: { field: SurveyField; versionNo: number }[];
    }>();
    const command = vi.fn().mockReturnValue(saving);
    const fixture = render(read, command);
    const root: HTMLElement = fixture.nativeElement;
    rename(root, local.label);
    vi.advanceTimersByTime(650);
    rename(root, 'Newer local edit');
    saving.next({
      revision: 6, questions: [{ field: local, versionNo: 6 }, { field: remote, versionNo: 5 }],
    });
    saving.complete();

    vi.advanceTimersByTime(650);
    fixture.detectChanges();

    expect(command).toHaveBeenCalledExactlyOnceWith(
      'PATCH', path + '/questions', { expectedVersionNo: 2, field: local });
    expect(root.querySelector<HTMLInputElement>('app-aq-common-question-row input[type=text]')?.value).toBe('Newer local edit');
    expect(root.querySelector('[role=alert]')?.textContent).toContain('Another editor changed this draft');
  });

  it('debounces rapid edits and saves the final draft without publishing', () => {
    vi.useFakeTimers();
    const latest = { ...field, label: 'Latest label' };
    const command = vi.fn().mockReturnValue(of(draft(4, latest)));
    const fixture = render(vi.fn().mockReturnValue(of(draft(3, field))), command, true);
    const root: HTMLElement = fixture.nativeElement;
    rename(root, 'First edit');
    fixture.detectChanges();
    expect(root.textContent).toContain('Unsaved changes.');
    expect(root.textContent).not.toContain('Review first publication');
    vi.advanceTimersByTime(400);

    rename(root, latest.label);
    vi.advanceTimersByTime(649);
    expect(command).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    fixture.detectChanges();

    expect(command).toHaveBeenCalledExactlyOnceWith('PUT', path, { expectedVersionNo: 3, fields: [latest] });
    expect(root.textContent).toContain('Draft saved.');
    expect(root.textContent).toContain('Review first publication');
  });

  it('keeps edits made in flight and publishes only after saving their newer revision', () => {
    vi.useFakeTimers();
    const firstEdit = { ...field, label: 'First edit' };
    const laterEdit = { ...field, label: 'Edit during save' };
    const firstSave = new Subject<ReturnType<typeof draft>>();
    const command = vi.fn().mockReturnValueOnce(firstSave)
      .mockReturnValueOnce(of(draft(5, laterEdit)))
      .mockReturnValueOnce(of({ id: 'published', versionNo: 1 }));
    const fixture = render(vi.fn().mockReturnValue(of(draft(3, field))), command, true);
    const root: HTMLElement = fixture.nativeElement;
    rename(root, firstEdit.label);
    vi.advanceTimersByTime(650);
    fixture.detectChanges();
    expect(root.textContent).toContain('Saving draft…');
    expect(root.querySelector('fieldset')?.disabled).toBe(false);
    expect(root.querySelector('button[type=submit]')?.hasAttribute('disabled')).toBe(true);
    expect(root.textContent).not.toContain('Review first publication');

    rename(root, laterEdit.label);
    vi.advanceTimersByTime(650);
    expect(command).toHaveBeenCalledExactlyOnceWith('PUT', path, { expectedVersionNo: 3, fields: [firstEdit] });
    firstSave.next(draft(4, firstEdit));
    firstSave.complete();
    fixture.detectChanges();
    expect(root.querySelector<HTMLInputElement>('input[type=text]')?.value).toBe(laterEdit.label);
    expect(root.textContent).toContain('Unsaved changes.');

    vi.advanceTimersByTime(650);
    fixture.detectChanges();
    expect(command).toHaveBeenNthCalledWith(2, 'PUT', path, { expectedVersionNo: 4, fields: [laterEdit] });
    Array.from(root.querySelectorAll('button')).find(button => button.textContent?.trim() === 'Preview')!.click();
    fixture.detectChanges();
    Array.from(root.querySelectorAll('button')).find(button => button.textContent?.trim() === 'Review first publication')!.click();
    fixture.detectChanges();
    Array.from(root.querySelectorAll('button')).find(button => button.textContent?.trim() === 'Publish saved questions')!.click();
    expect(command).toHaveBeenNthCalledWith(3, 'POST', 'forms/survey/versions', {
      action: 'publish', expectedVersionNo: 1, expectedDraftRevision: 5,
    });
  });

  it('retains failed autosave values for an explicit retry and cancels the pending timer', () => {
    vi.useFakeTimers();
    const latest = { ...field, label: 'Still here' };
    const command = vi.fn().mockReturnValueOnce(throwError(() => new HttpErrorResponse({ status: 503 })))
      .mockReturnValueOnce(of(draft(4, latest)));
    const fixture = render(vi.fn().mockReturnValue(of(draft(3, field))), command, true);
    const root: HTMLElement = fixture.nativeElement;
    rename(root, latest.label);
    vi.advanceTimersByTime(650);
    fixture.detectChanges();
    expect(root.querySelector('[role=alert]')?.textContent).toContain('could not be loaded or saved');
    expect(root.textContent).toContain('Unsaved changes.');
    expect(root.querySelector<HTMLInputElement>('input[type=text]')?.value).toBe(latest.label);
    expect(root.textContent).not.toContain('Review first publication');
    vi.advanceTimersByTime(1_300);
    expect(command).toHaveBeenCalledTimes(1);

    root.querySelector('form')!.dispatchEvent(new Event('submit'));
    vi.advanceTimersByTime(650);
    fixture.detectChanges();
    expect(command).toHaveBeenCalledTimes(2);
    expect(command).toHaveBeenLastCalledWith('PUT', path, { expectedVersionNo: 3, fields: [latest] });
    expect(root.textContent).toContain('Draft saved.');

    rename(root, 'Discard me');
    fixture.destroy();
    vi.advanceTimersByTime(650);
    expect(command).toHaveBeenCalledTimes(2);
  });

  it('saves edited labels and shared constraints against the loaded revision', () => {
    vi.useFakeTimers();
    const read = vi.fn().mockReturnValue(of(draft(3, field)));
    const updated = { ...field, label: 'New draft label', constraints: { minLength: 5 } };
    const command = vi.fn().mockReturnValue(of(draft(4, updated)));
    const fixture = render(read, command);
    const root: HTMLElement = fixture.nativeElement;
    const questionRow = root.querySelector('app-aq-common-question-row')!;
    const label = questionRow.querySelector<HTMLInputElement>('input[type=text]')!;
    label.value = updated.label;
    label.dispatchEvent(new Event('input'));
    expect(label.maxLength).toBe(1000);
    const setting = root.querySelector<HTMLInputElement>('app-aq-draft-inspector input[data-setting=minLength]')!;
    setting.value = '5';
    setting.dispatchEvent(new Event('input'));
    root.querySelector('form')!.dispatchEvent(new Event('submit'));
    vi.advanceTimersByTime(650);
    fixture.detectChanges();

    expect(read).toHaveBeenCalledExactlyOnceWith(path);
    expect(command).toHaveBeenCalledExactlyOnceWith('PUT', path, { expectedVersionNo: 3, fields: [updated] });
    expect(root.textContent).toContain('Draft saved.');
  });

  it('autosaves the reordered fields and retains the server order when the draft reopens', () => {
    vi.useFakeTimers();
    const second = { ...field, fieldKey: 'second', label: 'Second question' };
    const read = vi.fn().mockReturnValueOnce(of(draft(3, field, second)))
      .mockReturnValueOnce(of(draft(4, second, field)));
    const command = vi.fn().mockReturnValue(of(draft(4, second, field)));
    const fixture = render(read, command, true);
    const root: HTMLElement = fixture.nativeElement;
    const up = root.querySelector<HTMLButtonElement>('[aria-label="Question 2 Move up"]')!;
    up.click();
    fixture.detectChanges();
    expect(root.querySelector('[aria-label="Question 1 Move up"]')).toBe(up);
    expect(up.disabled).toBe(true);
    expect(root.textContent).not.toContain('Review first publication');
    vi.advanceTimersByTime(650);
    fixture.detectChanges();
    expect(command).toHaveBeenCalledExactlyOnceWith('PUT', path, { expectedVersionNo: 3, fields: [second, field] });
    expect(root.textContent).toContain('Review first publication');

    fixture.destroy();
    const reopened = TestBed.createComponent(AqWorkspaceDraftEditor);
    reopened.componentRef.setInput('formId', 'survey');
    reopened.componentRef.setInput('title', 'Sample survey');
    reopened.detectChanges();
    const rows = (reopened.nativeElement as HTMLElement).querySelectorAll<HTMLInputElement>(
      'app-aq-common-question-row input[type=text]');
    expect(Array.from(rows, input => input.value)).toEqual([second.label, field.label]);
  });

  it('uses stable question keys to apply a drop and autosave the new order', () => {
    vi.useFakeTimers();
    const second = { ...field, fieldKey: 'second', label: 'Second question' };
    const command = vi.fn().mockReturnValue(of(draft(4, second, field)));
    const fixture = render(vi.fn().mockReturnValue(of(draft(3, field, second))), command);
    const dropList = fixture.debugElement.query(By.directive(CdkDropList)).injector.get(CdkDropList);
    const drag = fixture.debugElement.queryAll(By.directive(CdkDrag))[1].injector.get(CdkDrag);
    dropList.dropped.emit({
      container: dropList,
      previousContainer: dropList,
      previousIndex: 1,
      currentIndex: 0,
      item: drag,
      distance: { x: 0, y: -100 },
      dropPoint: { x: 10, y: 10 },
      isPointerOverContainer: true,
      event: new MouseEvent('mouseup'),
    });
    vi.advanceTimersByTime(650);
    expect(drag.data).toBe(second.fieldKey);
    expect(command).toHaveBeenCalledExactlyOnceWith('PUT', path, { expectedVersionNo: 3, fields: [second, field] });
  });

  it('retains a reordered draft when another editor has already advanced the revision', () => {
    vi.useFakeTimers();
    const second = { ...field, fieldKey: 'second', label: 'Second question' };
    const read = vi.fn().mockReturnValueOnce(of(draft(3, field, second)))
      .mockReturnValueOnce(of(draft(4, field, second)));
    const command = vi.fn().mockReturnValue(throwError(() => new HttpErrorResponse({ status: 409 })));
    const fixture = render(read, command, true);
    const root: HTMLElement = fixture.nativeElement;
    root.querySelector<HTMLButtonElement>('[aria-label="Question 2 Move up"]')!.click();
    vi.advanceTimersByTime(650);
    fixture.detectChanges();

    expect(command).toHaveBeenCalledExactlyOnceWith('PUT', path, { expectedVersionNo: 3, fields: [second, field] });
    expect(root.querySelector('[role=alert]')?.textContent).toContain('Another editor changed this draft.');
    expect(root.querySelector('fieldset')?.disabled).toBe(true);
    const firstLabel = () => root.querySelector<HTMLInputElement>('app-aq-common-question-row input[type=text]')?.value;
    expect(firstLabel()).toBe(second.label);
    Array.from(root.querySelectorAll('button'))
      .find(button => button.textContent?.includes('Discard edits and reload'))!.click();
    fixture.detectChanges();
    expect(firstLabel()).toBe(field.label);
    expect(command).toHaveBeenCalledTimes(1);
  });

  it('moves focus to the remaining section and then to Add section after removing empty sections', () => {
    const sections = [
      { sectionKey: 'first', label: 'First' },
      { sectionKey: 'second', label: 'Second' },
    ];
    const fixture = render(vi.fn().mockReturnValue(of({ ...draft(3, field), sections })), vi.fn());
    const root: HTMLElement = fixture.nativeElement;
    const removeFirstSection = () => root.querySelector<HTMLButtonElement>('[aria-label="Remove section 1"]')!;

    removeFirstSection().focus();
    removeFirstSection().click();
    fixture.detectChanges();
    expect(document.activeElement).toBe(root.querySelector('app-aq-draft-section-card h3'));

    removeFirstSection().focus();
    removeFirstSection().click();
    fixture.detectChanges();
    const addSection = [...root.querySelectorAll('app-aq-draft-toolbar button')]
      .find(button => button.textContent?.trim() === 'Add section');
    expect(document.activeElement).toBe(addSection);
  });

  it('duplicates a question next to the original with new field and option keys and keeps undo and redo', () => {
    vi.useFakeTimers();
    const choice: SurveyField = {
      ...field,
      type: 'multipleChoice',
      required: true,
      constraints: { minChoices: 1, labelTranslations: { ja: '設問' } },
      options: [
        { optionKey: 'first', label: 'First', labelTranslations: { ja: '最初' } },
        { optionKey: 'second', label: 'Second' },
      ],
    };
    const last = { ...field, fieldKey: 'last', label: 'Last question' };
    const command = vi.fn().mockImplementation(
      (_method: string, _path: string, body: { expectedVersionNo: number; fields: SurveyField[] }) => of(draft(4, ...body.fields)));
    const fixture = render(vi.fn().mockReturnValue(of(draft(3, choice, last))), command);
    const root: HTMLElement = fixture.nativeElement;
    const clickButton = (name: string) => Array.from(root.querySelectorAll('button'))
      .find(button => button.textContent?.trim() === name)!.click();

    root.querySelector<HTMLButtonElement>('[aria-label="Duplicate question 1"]')!.click();
    fixture.detectChanges();
    expect(root.querySelectorAll('app-aq-common-question-row')).toHaveLength(3);
    expect(document.activeElement).toBe(root.querySelectorAll('app-aq-draft-question-card h3')[1]);
    clickButton('Undo question edit');
    fixture.detectChanges();
    expect(root.querySelectorAll('app-aq-common-question-row')).toHaveLength(2);
    clickButton('Redo question edit');

    vi.advanceTimersByTime(650);
    expect(command).toHaveBeenCalledOnce();
    const [, , body] = command.mock.calls[0];
    const [original, duplicate, tail] = body.fields;
    expect(body).toMatchObject({ expectedVersionNo: 3, fields: [choice, expect.anything(), last] });
    expect(original).toEqual(choice);
    expect(tail).toEqual(last);
    expect(duplicate.fieldKey).not.toBe(choice.fieldKey);
    const optionKeys = duplicate.options!.map(option => option.optionKey);
    expect(new Set([...choice.options!.map(option => option.optionKey), ...optionKeys]).size).toBe(4);
    expect(duplicate).toEqual({
      ...choice,
      fieldKey: duplicate.fieldKey,
      options: choice.options!.map((option, index) => ({ ...option, optionKey: optionKeys[index] })),
    });
  });

  it('saves generated choice-option moves and their inverses without changing option data', () => {
    vi.useFakeTimers();
    const cases = fc.record({
      type: fc.constantFrom('singleChoice' as const, 'multipleChoice' as const),
      count: fc.integer({ min: 2, max: 6 }),
      position: fc.nat(15),
    });
    let initial: SurveyField = field;
    const command = vi.fn((_method: string, _path: string, body: {
      expectedVersionNo: number;
      fields: SurveyField[];
    }) => of(draft(body.expectedVersionNo + 1, ...body.fields)));
    configureEditor(vi.fn(() => of(draft(3, initial))), command);

    const verifyOptionMoves = ({ type, count, position }: {
      type: 'singleChoice' | 'multipleChoice';
      count: number;
      position: number;
    }): void => {
      const options = Array.from({ length: count }, (_, index) => ({
        optionKey: `option-${index}`,
        label: `Choice ${index}`,
        labelTranslations: { ja: `選択肢 ${index}` },
      }));
      const baseline = structuredClone(options);
      initial = { ...field, type, options };
      command.mockClear();
      const fixture = mountEditor();
      try {
        const root: HTMLElement = fixture.nativeElement;
        const move = (index: number, direction: 'up' | 'down') => {
          const button = root.querySelector<HTMLButtonElement>(
            `[aria-label="Question 1 Option ${index + 1} Move ${direction}"]`,
          );
          expect(button?.disabled).toBe(false);
          button!.click();
          fixture.detectChanges();
          vi.advanceTimersByTime(650);
          fixture.detectChanges();
        };

        const from = 1 + position % (count - 1);
        const expected = [...baseline];
        const [moved] = expected.splice(from, 1);
        expected.splice(from - 1, 0, moved);

        move(from, 'up');
        expect(command).toHaveBeenNthCalledWith(1, 'PUT', path, {
          expectedVersionNo: 3,
          fields: [{ ...field, type, options: expected }],
        });

        move(from - 1, 'down');
        expect(command).toHaveBeenNthCalledWith(2, 'PUT', path, {
          expectedVersionNo: 4,
          fields: [{ ...field, type, options: baseline }],
        });
        expect(command).toHaveBeenCalledTimes(2);
        expect(options).toEqual(baseline);
      } finally {
        fixture.destroy();
        vi.clearAllTimers();
      }
    };
    fc.assert(fc.property(cases, verifyOptionMoves), { seed: 3263, numRuns: 24 });
    verifyOptionMoves({ type: 'singleChoice', count: 3, position: 1 });
  }, 15_000);

  it('keeps choice keys and translations while undo and redo save against the latest revision', () => {
    vi.useFakeTimers();
    const first = { optionKey: 'first', label: 'First', labelTranslations: { ja: '最初' } };
    const second = { optionKey: 'second', label: 'Second', labelTranslations: { ja: '次' } };
    const choice: SurveyField = { ...field, type: 'singleChoice', options: [first, second] };
    const reordered = { ...choice, options: [second, first] };
    const saving = new Subject<ReturnType<typeof draft>>();
    const command = vi.fn().mockReturnValueOnce(saving)
      .mockReturnValueOnce(of(draft(5, choice)))
      .mockReturnValueOnce(throwError(() => new HttpErrorResponse({ status: 500 })))
      .mockReturnValueOnce(of(draft(6, reordered)));
    const fixture = render(vi.fn().mockReturnValue(of(draft(3, choice))), command, true);
    const root: HTMLElement = fixture.nativeElement;
    const button = (name: string) => Array.from(root.querySelectorAll('button')).find(
      item => item.textContent?.trim() === name)!;

    root.querySelector<HTMLButtonElement>('[aria-label="Question 1 Option 2 Move up"]')!.click();
    fixture.detectChanges();
    vi.advanceTimersByTime(650);
    expect(command).toHaveBeenLastCalledWith('PUT', path, { expectedVersionNo: 3, fields: [reordered] });

    button('Undo question edit').click();
    saving.next(draft(4, reordered));
    saving.complete();
    fixture.detectChanges();
    vi.advanceTimersByTime(650);
    expect(command).toHaveBeenLastCalledWith('PUT', path, { expectedVersionNo: 4, fields: [choice] });
    fixture.detectChanges();

    button('Redo question edit').click();
    vi.advanceTimersByTime(650);
    fixture.detectChanges();
    expect(command).toHaveBeenLastCalledWith('PUT', path, { expectedVersionNo: 5, fields: [reordered] });
    expect(root.querySelector('[role=alert]')?.textContent).toContain('could not be loaded or saved');
    root.querySelector('form')!.dispatchEvent(new Event('submit'));
    expect(command).toHaveBeenLastCalledWith('PUT', path, { expectedVersionNo: 5, fields: [reordered] });

    fixture.detectChanges();
    button('Undo question edit').click();
    rename(root, 'Branched edit');
    fixture.detectChanges();
    expect(button('Redo question edit').disabled).toBe(true);
  });

  it('keeps history revision-bound for settings and clears it on conflict reload', () => {
    vi.useFakeTimers();
    const server = { ...field, constraints: { minLength: 6 } };
    const read = vi.fn().mockReturnValueOnce(of(draft(3, field))).mockReturnValueOnce(of(draft(5, server)));
    const command = vi.fn().mockReturnValueOnce(of(draft(4, { ...field, constraints: { minLength: 5 } })))
      .mockReturnValueOnce(throwError(() => new HttpErrorResponse({ status: 409 })));
    const fixture = render(read, command);
    const root: HTMLElement = fixture.nativeElement;
    const minimum = root.querySelector<HTMLInputElement>('[data-setting=minLength]')!;
    minimum.value = '5';
    minimum.dispatchEvent(new Event('input'));
    vi.advanceTimersByTime(650);
    fixture.detectChanges();

    const button = (name: string) => Array.from(root.querySelectorAll('button')).find(
      item => item.textContent?.trim() === name)!;
    button('Undo question edit').click();
    vi.advanceTimersByTime(650);
    fixture.detectChanges();
    expect(command).toHaveBeenLastCalledWith('PUT', path, { expectedVersionNo: 4, fields: [field] });
    expect(root.querySelector('[role=alert]')?.textContent).toContain('Another editor changed this draft');
    button('Redo question edit').click();
    expect(command).toHaveBeenCalledTimes(2);
    button('Discard edits and reload').click();
    fixture.detectChanges();
    expect(root.querySelector<HTMLInputElement>('[data-setting=minLength]')!.value).toBe('6');
    expect(button('Undo question edit').disabled).toBe(true);
    expect(button('Redo question edit').disabled).toBe(true);
  });

  it('switches question settings language without losing unsaved constraints', () => {
    const locale = signal<'en' | 'ja'>('en');
    const command = vi.fn();
    const fixture = render(vi.fn().mockReturnValue(of(draft(3, field))), command, false, locale);
    const root: HTMLElement = fixture.nativeElement;
    const settings = root.querySelector('app-aq-question-settings')!;
    const minimum = settings.querySelector<HTMLInputElement>('[data-setting=minLength]')!;
    expect(settings.getAttribute('lang')).toBe('en');
    expect(settings.textContent).toContain('Minimum length');

    minimum.value = '5';
    minimum.dispatchEvent(new Event('input'));
    locale.set('ja');
    fixture.detectChanges();

    expect(settings.getAttribute('lang')).toBe('ja');
    expect(settings.textContent).toContain('最小文字数');
    expect(minimum.value).toBe('5');
    expect(command).not.toHaveBeenCalled();
  });

  it.each([
    { caseName: 'short', japaneseQuestion: '新しい設問', englishQuestion: 'New question' },
    { caseName: 'maximum-length Unicode', japaneseQuestion: '設問'.repeat(500), englishQuestion: 'e\u0301'.repeat(500) },
  ])('autosaves $caseName translations using the loaded revision and stable keys', ({ japaneseQuestion, englishQuestion }) => {
    vi.useFakeTimers();
    const locale = signal<'en' | 'ja'>('en');
    const choice: SurveyField = {
      fieldKey: 'weather',
      required: true,
      label: 'Default question',
      type: 'multipleChoice',
      constraints: { minChoices: 1, labelTranslations: { en: 'Old question' } },
      options: [{ optionKey: 'sky', label: 'Default option', labelTranslations: { ja: '以前の選択肢' } }],
    };
    let revision = 3;
    const command = vi.fn().mockImplementation((_verb, _path, body: { fields: SurveyField[] }) =>
      of(draft(++revision, ...body.fields)));
    const fixture = render(vi.fn().mockReturnValue(of(draft(revision, choice))), command, false, locale);
    const root: HTMLElement = fixture.nativeElement;
    const details = root.querySelector<HTMLInputElement>('[data-question-translation=ja]')!.closest('details')!;
    details.open = true;
    expect(details.querySelector('summary')?.textContent).toBe('Optional translations');

    function setTranslation(kind: 'question' | 'option', language: 'ja' | 'en', text: string) {
      const input = details.querySelector<HTMLInputElement>(`[data-${kind}-translation=${language}]`)!;
      expect(input.lang).toBe(language);
      expect(input.maxLength).toBe(1000);
      input.value = text;
      input.dispatchEvent(new Event('input'));
    }

    setTranslation('question', 'ja', japaneseQuestion);
    setTranslation('question', 'en', englishQuestion);
    setTranslation('option', 'ja', '新しい選択肢');
    setTranslation('option', 'en', 'New option');
    locale.set('ja');
    fixture.detectChanges();
    expect(details.querySelector('summary')?.textContent).toBe('翻訳（任意）');
    expect(details.querySelector<HTMLInputElement>('[data-question-translation=en]')?.value).toBe(englishQuestion);
    expect(command).not.toHaveBeenCalled();

    vi.advanceTimersByTime(650);
    const translated: SurveyField = {
      ...choice,
      constraints: { minChoices: 1, labelTranslations: { ja: japaneseQuestion, en: englishQuestion } },
      options: [{ optionKey: 'sky', label: 'Default option', labelTranslations: { ja: '新しい選択肢', en: 'New option' } }],
    };
    expect(command).toHaveBeenCalledExactlyOnceWith('PUT', path, { expectedVersionNo: 3, fields: [translated] });

    setTranslation('question', 'en', '  ');
    setTranslation('option', 'ja', '');
    setTranslation('option', 'en', '');
    vi.advanceTimersByTime(650);
    const [, , savedBody] = command.mock.calls[1];
    expect(command.mock.calls[1].slice(0, 2)).toEqual(['PUT', path]);
    expect(JSON.parse(JSON.stringify(savedBody))).toEqual({ expectedVersionNo: 4, fields: [{
      ...choice,
      constraints: { minChoices: 1, labelTranslations: { ja: japaneseQuestion } },
      options: [{ optionKey: 'sky', label: 'Default option' }],
    }] });
  });

  it('saves every supported question type with stable option keys', () => {
    const command = vi.fn().mockImplementation((_verb, _path, body: { fields: SurveyField[] }) =>
      of(draft(4, ...body.fields)));
    const fixture = render(vi.fn().mockReturnValue(of(draft(3, field))), command);
    const root: HTMLElement = fixture.nativeElement;
    const select = root.querySelector('select')!;
    const types = ['number', 'scale', 'date', 'boolean', 'singleChoice', 'multipleChoice'];
    for (const type of types) {
      select.value = type;
      select.dispatchEvent(new Event('change'));
      fixture.detectChanges();
      Array.from(root.querySelectorAll('button')).find(button => button.textContent?.trim() === 'Add question')!.click();
      fixture.detectChanges();
      const label = Array.from(root.querySelectorAll<HTMLInputElement>('app-aq-common-question-row input[type=text]')).at(-1)!;
      label.value = type;
      label.dispatchEvent(new Event('input'));
    }

    const choiceRows = Array.from(root.querySelectorAll('section.aq-management-section')).slice(-2);
    for (const row of choiceRows) {
      const options = () => Array.from(row.querySelectorAll<HTMLInputElement>('input[type=text]')).slice(1);
      const first = options()[0];
      first.value = 'First option';
      first.dispatchEvent(new Event('input'));
      Array.from(row.querySelectorAll('button')).find(button => button.textContent?.trim() === 'Add option')!.click();
      fixture.detectChanges();
      const second = options()[1];
      second.value = 'Second option';
      second.dispatchEvent(new Event('input'));
    }
    root.querySelector('form')!.dispatchEvent(new Event('submit'));
    fixture.detectChanges();

    const sent = command.mock.calls[0][2] as { expectedVersionNo: number; fields: SurveyField[] };
    expect(sent.expectedVersionNo).toBe(3);
    expect(sent.fields.map(item => item.type)).toEqual(['text', ...types]);
    expect(sent.fields[2].constraints).toEqual({ minimum: 1, maximum: 5, step: 1 });
    const options = sent.fields.slice(-2).flatMap(item => item.options ?? []);
    expect(options.map(option => option.label)).toEqual(['First option', 'Second option', 'First option', 'Second option']);
    expect(new Set(options.map(option => option.optionKey)).size).toBe(4);
    expect(root.querySelectorAll('app-aq-common-question-row')).toHaveLength(7);
    expect(root.textContent).toContain('Draft saved.');
  });

  it('keeps local edits on conflict until the editor explicitly reloads', () => {
    vi.useFakeTimers();
    const server = { ...field, label: 'Another editor’s label' };
    const read = vi.fn().mockReturnValueOnce(of(draft(6, field))).mockReturnValueOnce(of(draft(7, server)));
    const command = vi.fn().mockReturnValue(throwError(() => new HttpErrorResponse({ status: 409 })));
    const fixture = render(read, command);
    const root: HTMLElement = fixture.nativeElement;
    const label = root.querySelector<HTMLInputElement>('input[type=text]')!;
    label.value = 'My unsaved label';
    label.dispatchEvent(new Event('input'));
    vi.advanceTimersByTime(650);
    fixture.detectChanges();

    expect(label.value).toBe('My unsaved label');
    expect(root.querySelector('fieldset')?.disabled).toBe(true);
    expect(command).toHaveBeenCalledTimes(1);
    const reload = Array.from(root.querySelectorAll('button')).find(button => button.textContent?.includes('Discard edits and reload'))!;
    reload.click();
    fixture.detectChanges();
    expect(root.querySelector<HTMLInputElement>('input[type=text]')?.value).toBe(server.label);
    expect(command).toHaveBeenCalledTimes(1);
  });


  it('publishes the exact saved first version only after explicit authorized confirmation', () => {
    const read = vi.fn().mockReturnValue(of(draft(4, field)));
    const command = vi.fn().mockReturnValue(of({ id: 'first-publication', versionNo: 1 }));
    const fixture = render(read, command, true);
    const root: HTMLElement = fixture.nativeElement;
    const published = vi.fn();
    fixture.componentInstance.published.subscribe(published);

    const review = Array.from(root.querySelectorAll('button')).find(button => button.textContent?.includes('Review first publication'))!;
    review.click();
    fixture.detectChanges();
    expect(command).not.toHaveBeenCalled();

    const confirm = Array.from(root.querySelectorAll('button')).find(button => button.textContent?.includes('Publish saved questions'))!;
    confirm.click();
    fixture.detectChanges();
    expect(command).toHaveBeenCalledExactlyOnceWith('POST', 'forms/survey/versions',
      { action: 'publish', expectedVersionNo: 1, expectedDraftRevision: 4 });
    expect(published).toHaveBeenCalledExactlyOnceWith(1);
  });

  it('requires a reviewed change reason for another immutable question version', () => {
    const command = vi.fn().mockReturnValue(of({ id: 'published-next', versionNo: 2 }));
    const fixture = render(vi.fn().mockReturnValue(of(draft(4, field))), command);
    fixture.componentRef.setInput('formVersionNo', 2);
    fixture.componentRef.setInput('canPublishNextVersion', true);
    fixture.detectChanges();
    const root = fixture.nativeElement as HTMLElement;
    const button = (label: string) => [...root.querySelectorAll('button')].find(item => item.textContent?.trim() === label)!;

    button('Review new question version').click();
    fixture.detectChanges();
    expect(button('Publish saved questions').disabled).toBe(true);
    const reason = root.querySelector('textarea')!;
    reason.value = '  Refine the workshop prompt  ';
    reason.dispatchEvent(new Event('input'));
    fixture.detectChanges();
    expect(fixture.componentInstance.hasUnsavedChanges()).toBe(true);
    button('Publish saved questions').click();
    fixture.detectChanges();

    expect(command).toHaveBeenCalledExactlyOnceWith('POST', 'forms/survey/versions', {
      action: 'publish', expectedVersionNo: 2, expectedDraftRevision: 4, changeReason: 'Refine the workshop prompt',
    });
    expect(fixture.componentInstance.hasUnsavedChanges()).toBe(false);
  });

  it('offers no publication to an editor without the catalogue publication permission', () => {
    const read = vi.fn().mockReturnValue(of(draft(4, field)));
    const command = vi.fn();
    const fixture = render(read, command);
    expect(fixture.nativeElement.textContent).not.toContain('Review first publication');
    expect(command).not.toHaveBeenCalled();
  });

  it('restores only an explicitly selected published version into a new draft', () => {
    const read = vi.fn()
      .mockReturnValueOnce(of(draft(0)))
      .mockReturnValueOnce(of({ items: [{ id: 'immutable', versionNo: 1 }] }));
    const command = vi.fn().mockReturnValue(of(draft(9, field)));
    const fixture = render(read, command);
    const root: HTMLElement = fixture.nativeElement;

    expect(root.querySelector('form')).toBeNull();
    expect(read).toHaveBeenNthCalledWith(2, 'forms/survey/versions', {});
    const restore = Array.from(root.querySelectorAll('button')).find(button => button.textContent?.includes('Create draft from version'))!;
    restore.click();
    fixture.detectChanges();
    expect(command).toHaveBeenCalledExactlyOnceWith('PUT', path, { expectedVersionNo: 0, restoreFromVersionId: 'immutable' });
    expect(root.querySelector<HTMLInputElement>('input[type=text]')?.value).toBe(field.label);
  });
});

describe('Workspace saved branch preview context', () => {
  it('preserves an unsaved choice replacement across revision changes and keeps unsupported rules read-only', () => {
    const field: SurveyField = { fieldKey: 'choice', label: 'Choices', type: 'multipleChoice', required: false,
      options: [{ optionKey: 'first', label: 'First' }, { optionKey: 'next', label: 'Next' }] };
    const transition = {
      condition: { kind: 'comparison', fieldKey: field.fieldKey, comparison: 'containsOption', operand: 'first' },
      destination: { kind: 'complete' } as const,
    };
    const single = { fieldKey: field.fieldKey, transitions: [transition] };
    const complex = { ...single, transitions: [transition, transition] };
    TestBed.configureTestingModule({ providers: [
      { provide: AqApi, useValue: {} },
      { provide: I18nService, useValue: { locale: signal('en') } },
    ] });
    const fixture = TestBed.createComponent(AqWorkspaceBranchPreview);
    fixture.componentRef.setInput('formId', 'form');
    fixture.componentRef.setInput('revision', 4);
    fixture.componentRef.setInput('fields', [field]);
    fixture.componentRef.setInput('rules', [complex]);
    const save = vi.fn();
    fixture.componentInstance.save.subscribe(save);
    fixture.detectChanges();
    const root = fixture.nativeElement as HTMLElement;
    const button = (name: string) => Array.from(root.querySelectorAll('button')).find(
      item => item.textContent?.trim() === name);
    const unsupported = [
      [complex],
      [{ ...single, fallback: transition.destination }],
      [{ ...single, transitions: [{ ...transition, condition: { kind: 'all', conditions: [transition.condition] } }] }],
      [single, { ...single, fieldKey: 'other' }],
    ];
    for (const rules of unsupported) {
      fixture.componentRef.setInput('rules', rules);
      fixture.detectChanges();
      expect(button('Edit saved rule')).toBeUndefined();
      expect(button('Preview saved rules')).toBeDefined();
      expect(button('Clear saved rules')).toBeDefined();
    }

    fixture.componentRef.setInput('rules', [single]);
    fixture.detectChanges();
    button('Edit saved rule')!.click();
    fixture.detectChanges();
    const operand = root.querySelector<HTMLSelectElement>('[data-testid=aq-saved-rule-editor] select')!;
    expect(operand.value).toBe('first');
    operand.value = 'next';
    operand.dispatchEvent(new Event('change'));
    fixture.componentRef.setInput('revision', 5);
    fixture.componentRef.setInput('rules', [complex]);
    fixture.detectChanges();
    expect(root.querySelector<HTMLSelectElement>('[data-testid=aq-saved-rule-editor] select')?.value).toBe('next');
    expect(root.querySelector<HTMLFieldSetElement>('[data-testid=aq-saved-rule-editor]')?.disabled).toBe(true);
    expect(root.textContent).toContain('The saved draft changed');
    expect(save).not.toHaveBeenCalled();
    button('Cancel')!.click();
    fixture.detectChanges();
    expect(root.querySelector('[data-testid=aq-saved-rule-editor]')).toBeNull();
    expect(button('Edit saved rule')).toBeUndefined();
    expect(save).not.toHaveBeenCalled();

    fixture.componentRef.setInput('revision', 6);
    fixture.componentRef.setInput('rules', [single]);
    fixture.detectChanges();
    button('Edit saved rule')!.click();
    fixture.detectChanges();
    const currentOperand = root.querySelector<HTMLSelectElement>('[data-testid=aq-saved-rule-editor] select')!;
    currentOperand.value = 'next';
    currentOperand.dispatchEvent(new Event('change'));
    fixture.detectChanges();
    button('Save rule changes')!.click();
    expect(save).toHaveBeenCalledExactlyOnceWith([{ ...single, transitions: [
      { ...transition, condition: { ...transition.condition, operand: 'next' } },
    ] }]);
  });

  it.each([
    { type: 'text' as const, constraints: { minLength: 3, maxLength: 5 }, initial: ' A ', invalid: ' ', next: ' B ' },
    { type: 'date' as const, constraints: { minimumDate: '2026-02-01', maximumDate: '2026-02-28' },
      initial: '2026-02-14', invalid: '2026-01-31', next: '2026-02-20' },
  ])('replaces a saved $type comparison with an exact valid operand', ({ type, constraints, initial, invalid, next }) => {
    const source: SurveyField = { fieldKey: 'source', label: 'Comparison field', type, constraints, required: false };
    const original = { fieldKey: source.fieldKey, transitions: [{
      condition: { kind: 'comparison', fieldKey: source.fieldKey, comparison: 'notEqual', operand: initial },
      destination: { kind: 'complete' } as const,
    }] };
    TestBed.configureTestingModule({ providers: [
      { provide: AqApi, useValue: {} },
      { provide: I18nService, useValue: { locale: signal('en') } },
    ] });
    const fixture = TestBed.createComponent(AqWorkspaceBranchPreview);
    fixture.componentRef.setInput('formId', 'form');
    fixture.componentRef.setInput('revision', 4);
    fixture.componentRef.setInput('fields', [source]);
    fixture.componentRef.setInput('rules', [original]);
    const save = vi.fn();
    fixture.componentInstance.save.subscribe(save);
    fixture.detectChanges();
    const root = fixture.nativeElement as HTMLElement;
    const button = (name: string) => Array.from(root.querySelectorAll('button')).find(item => item.textContent?.trim() === name);

    button('Edit saved rule')!.click();
    fixture.detectChanges();
    const editor = root.querySelector<HTMLElement>('[data-testid=aq-saved-rule-editor]')!;
    const operand = editor.querySelector<HTMLInputElement | HTMLTextAreaElement>('input, textarea')!;
    const comparison = editor.querySelector('select')!;
    expect(operand.value).toBe(initial);
    expect(comparison.value).toBe('notEqual');
    expect(button('Save rule changes')?.disabled).toBe(true);

    operand.value = invalid;
    operand.dispatchEvent(new Event('input'));
    fixture.detectChanges();
    expect(operand.getAttribute('aria-invalid')).toBe('true');
    expect(button('Save rule changes')?.disabled).toBe(true);
    expect(save).not.toHaveBeenCalled();

    operand.value = next;
    operand.dispatchEvent(new Event('input'));
    comparison.value = 'equal';
    comparison.dispatchEvent(new Event('change'));
    fixture.detectChanges();
    button('Save rule changes')!.click();
    expect(save).toHaveBeenCalledExactlyOnceWith([{ ...original, transitions: [{
      ...original.transitions[0], condition: { ...original.transitions[0].condition, comparison: 'equal', operand: next },
    }] }]);
  });

  it('replaces only a supported presence rule and emits neither an operand nor a fallback', () => {
    const source: SurveyField = { fieldKey: 'source', label: 'Optional text', type: 'text', required: false };
    const end: SurveyField = { fieldKey: 'end', label: 'Next question', type: 'text', required: false };
    const condition = { kind: 'comparison', fieldKey: source.fieldKey, comparison: 'isPresent' };
    const transition = { condition, destination: { kind: 'complete' } as const };
    const rule = { fieldKey: source.fieldKey, transitions: [transition] };
    const locale = signal<'en' | 'ja'>('en');
    TestBed.configureTestingModule({ providers: [
      { provide: AqApi, useValue: {} },
      { provide: I18nService, useValue: { locale } },
    ] });
    const fixture = TestBed.createComponent(AqWorkspaceBranchPreview);
    fixture.componentRef.setInput('formId', 'form');
    fixture.componentRef.setInput('revision', 4);
    fixture.componentRef.setInput('fields', [source, end]);
    const save = vi.fn();
    fixture.componentInstance.save.subscribe(save);
    const root = fixture.nativeElement as HTMLElement;
    const button = (label: string) => [...root.querySelectorAll('button')].find(item => item.textContent?.trim() === label);
    const choose = (index: number, value: string) => {
      const select = root.querySelectorAll<HTMLSelectElement>('[data-testid=aq-saved-rule-editor] select')[index];
      select.value = value;
      select.dispatchEvent(new Event('change'));
      fixture.detectChanges();
    };
    for (const unsupported of [
      { ...rule, fallback: { kind: 'complete' } },
      { ...rule, transitions: [{ ...transition, condition: { ...condition, operand: null } }] },
      { ...rule, transitions: [{ ...transition, condition: { ...condition, fieldKey: 'end' } }] },
    ]) {
      fixture.componentRef.setInput('rules', [unsupported]);
      fixture.detectChanges();
      expect(button('Edit saved rule')).toBeUndefined();
      expect(button('Preview saved rules')).toBeDefined();
    }

    fixture.componentRef.setInput('rules', [rule]);
    fixture.detectChanges();
    button('Edit saved rule')!.click();
    fixture.detectChanges();
    expect(button('Save rule changes')?.disabled).toBe(true);
    choose(0, 'isAbsent');
    choose(1, 'question:end');
    locale.set('ja');
    fixture.detectChanges();
    expect(root.querySelector('option[value=isAbsent]')?.textContent).toBe('未回答');
    button('ルールの変更を保存')!.click();
    const changed = { ...rule, transitions: [{
      condition: { ...condition, comparison: 'isAbsent' },
      destination: { kind: 'question', key: 'end' },
    }] };
    expect(save).toHaveBeenCalledExactlyOnceWith([changed]);
    fixture.componentRef.setInput('revision', 5);
    fixture.componentRef.setInput('rules', [changed]);
    fixture.detectChanges();
    expect(root.querySelector('[data-testid=aq-saved-rule-editor]')).toBeNull();

    fixture.componentRef.setInput('fields', [{ ...source, required: true }, end]);
    fixture.detectChanges();
    expect(button('保存済みのルールを編集')).toBeUndefined();
  });

  it('offers only later question and section entries and saves keyed destinations without a fallback', () => {
    const opening = { sectionKey: 'opening', label: 'Opening' };
    const later = { sectionKey: 'later', label: 'Outcome', labelTranslations: { ja: '結果' } };
    const question = (fieldKey: string, label: string, section: typeof opening, type: SurveyField['type'] = 'text'): SurveyField => ({
      fieldKey, label, type, required: false, constraints: { section },
    });
    const locale = signal<'en' | 'ja'>('en');
    TestBed.configureTestingModule({ providers: [
      { provide: AqApi, useValue: {} },
      { provide: I18nService, useValue: { locale } },
    ] });
    const fixture = TestBed.createComponent(AqWorkspaceBranchPreview);
    fixture.componentRef.setInput('formId', 'form');
    fixture.componentRef.setInput('revision', 4);
    fixture.componentRef.setInput('fields', [
      question('earlier', 'Earlier', opening),
      question('source', 'Continue?', opening, 'boolean'),
      question('skipped', 'Skipped', opening),
      question('later', 'Next step', later),
      question('end', 'Done?', later, 'boolean'),
    ]);
    fixture.componentRef.setInput('rules', []);
    const save = vi.fn();
    fixture.componentInstance.save.subscribe(save);
    fixture.detectChanges();
    const root = fixture.nativeElement as HTMLElement;
    const [source, , destination] = root.querySelectorAll('select');
    const choose = (control: HTMLSelectElement, value: string) => {
      control.value = value;
      control.dispatchEvent(new Event('change'));
      fixture.detectChanges();
    };
    const button = root.querySelector('button')!;
    choose(source, 'source');
    expect(Array.from(destination.options, option => option.value)).toEqual([
      'complete', 'question:skipped', 'question:later', 'question:end', 'section:later',
    ]);

    choose(destination, 'question:later');
    button.click();
    const condition = { kind: 'comparison', fieldKey: 'source', comparison: 'equal', operand: true };
    expect(save).toHaveBeenLastCalledWith([{ fieldKey: 'source', transitions: [
      { condition, destination: { kind: 'question', key: 'later' } },
    ] }]);

    choose(source, 'end');
    expect(Array.from(destination.options, option => option.value)).toEqual(['complete']);
    expect(destination.value).toBe('complete');
    choose(source, 'source');
    locale.set('ja');
    fixture.detectChanges();
    expect(Array.from(destination.options).find(option => option.value === 'section:later')?.textContent)
      .toContain('セクション · 結果');
    choose(destination, 'section:later');
    button.click();
    expect(save).toHaveBeenLastCalledWith([{ fieldKey: 'source', transitions: [
      { condition, destination: { kind: 'section', key: 'later' } },
    ] }]);
  });

  it('saves typed choice predicates with localized options and resets option selection when the source changes', () => {
    const first: SurveyField = { fieldKey: 'single', label: 'Choose one', type: 'singleChoice', required: false, options: [
      { optionKey: 'shared', label: 'Displayed text', labelTranslations: { ja: '表示する文言' } },
      { optionKey: 'single-only', label: 'Other choice' },
    ] };
    const second: SurveyField = { fieldKey: 'multiple', label: 'Choose many', type: 'multipleChoice', required: false, options: [
      { optionKey: 'shared', label: 'Same key, different label' },
    ] };
    const locale = signal<'en' | 'ja'>('en');
    TestBed.configureTestingModule({ providers: [
      { provide: AqApi, useValue: {} },
      { provide: I18nService, useValue: { locale } },
    ] });
    const fixture = TestBed.createComponent(AqWorkspaceBranchPreview);
    fixture.componentRef.setInput('formId', 'form');
    fixture.componentRef.setInput('revision', 4);
    fixture.componentRef.setInput('fields', [first, second, { ...second, fieldKey: 'empty', options: [] }]);
    fixture.componentRef.setInput('rules', []);
    const save = vi.fn();
    fixture.componentInstance.save.subscribe(save);
    fixture.detectChanges();
    const root = fixture.nativeElement as HTMLElement;
    const select = (index: number) => root.querySelectorAll('select')[index];
    const choose = (index: number, value: string) => {
      const control = select(index);
      control.value = value;
      control.dispatchEvent(new Event('change'));
      fixture.detectChanges();
    };
    const button = root.querySelector('button')!;
    expect(Array.from(select(0).options, option => option.value)).toEqual(['', 'single', 'multiple', 'empty']);
    choose(0, 'single');
    expect(button.disabled).toBe(true);
    locale.set('ja');
    fixture.detectChanges();
    expect(Array.from(select(1).options).find(option => option.value === 'shared')?.textContent).toBe('表示する文言');
    choose(1, 'shared');
    button.click();
    expect(save).toHaveBeenLastCalledWith([{ fieldKey: 'single', transitions: [{
      condition: { kind: 'comparison', fieldKey: 'single', comparison: 'equal', operand: 'shared' },
      destination: { kind: 'complete' },
    }] }]);

    choose(0, 'multiple');
    expect(select(1).value).toBe('');
    expect(button.disabled).toBe(true);
    expect(save).toHaveBeenCalledTimes(1);
    choose(1, 'shared');
    button.click();
    expect(save).toHaveBeenLastCalledWith([{ fieldKey: 'multiple', transitions: [{
      condition: { kind: 'comparison', fieldKey: 'multiple', comparison: 'containsOption', operand: 'shared' },
      destination: { kind: 'complete' },
    }] }]);
  });

  it('saves exact numeric and rating predicates and resets thresholds when the source or revision changes', () => {
    const locale = signal<'en' | 'ja'>('ja');
    TestBed.configureTestingModule({ providers: [
      { provide: AqApi, useValue: {} },
      { provide: I18nService, useValue: { locale } },
    ] });
    const fixture = TestBed.createComponent(AqWorkspaceBranchPreview);
    fixture.componentRef.setInput('formId', 'form');
    fixture.componentRef.setInput('revision', 4);
    fixture.componentRef.setInput('fields', [
      { fieldKey: 'number', label: 'Number', type: 'number', required: false },
      { fieldKey: 'rating', label: 'Rating', type: 'scale', required: false, constraints: { minimum: 1, maximum: 5, step: 1 } },
    ]);
    fixture.componentRef.setInput('rules', []);
    const save = vi.fn();
    fixture.componentInstance.save.subscribe(save);
    fixture.detectChanges();
    const root = fixture.nativeElement as HTMLElement;
    const choose = (index: number, value: string) => {
      const control = root.querySelectorAll('select')[index];
      control.value = value;
      control.dispatchEvent(new Event('change'));
      fixture.detectChanges();
    };
    const enter = (value: string) => {
      const control = root.querySelector<HTMLInputElement>('input[inputmode=decimal]')!;
      control.value = value;
      control.dispatchEvent(new Event('input'));
      fixture.detectChanges();
      return control;
    };
    const button = root.querySelector('button')!;
    const expectCondition = (fieldKey: string, comparison: string, decimal: string) => {
      expect(save).toHaveBeenLastCalledWith([{ fieldKey, transitions: [{
        condition: { kind: 'comparison', fieldKey, comparison, operand: { decimal } },
        destination: { kind: 'complete' },
      }] }]);
    };

    choose(0, 'number');
    expect(button.disabled).toBe(true);
    const comparisons = [...root.querySelectorAll('select')[1].options].map(option => option.value);
    expect(comparisons).toEqual(['equal', 'notEqual', 'lessThan', 'atMost', 'greaterThan', 'atLeast']);
    expect(root.querySelectorAll('select')[1].options[5].textContent).toBe('以上');
    choose(1, 'atLeast');
    for (const invalid of ['Infinity', '1,5', '79228162514264337593543950336', '0.' + '0'.repeat(28) + '1']) {
      expect(enter(invalid).getAttribute('aria-invalid')).toBe('true');
      expect(button.disabled).toBe(true);
    }
    expect(save).not.toHaveBeenCalled();
    enter('-12.125');
    button.click();
    expectCondition('number', 'atLeast', '-12.125');
    enter('9007199254740993.000000000001');
    button.click();
    expectCondition('number', 'atLeast', '9007199254740993.000000000001');
    enter('0.' + '0'.repeat(27) + '1');
    button.click();
    expectCondition('number', 'atLeast', '0.' + '0'.repeat(27) + '1');

    choose(0, 'rating');
    expect(root.querySelectorAll('select')[1].value).toBe('equal');
    expect(root.querySelector<HTMLInputElement>('input[inputmode=decimal]')!.value).toBe('');
    for (const comparison of comparisons) {
      choose(1, comparison);
      enter('3');
      button.click();
      expectCondition('rating', comparison, '3');
    }
    choose(1, 'greaterThan');
    enter('2.5');
    button.click();
    expectCondition('rating', 'greaterThan', '2.5');
    fixture.componentRef.setInput('revision', 5);
    fixture.detectChanges();
    expect(root.querySelector('select')!.value).toBe('');
    expect(button.disabled).toBe(true);
  });

  it('authors date equality and inequality within the question range and retains saved date rules', () => {
    TestBed.configureTestingModule({ providers: [
      { provide: AqApi, useValue: {} },
      { provide: I18nService, useValue: { locale: signal<'en' | 'ja'>('en') } },
    ] });
    const fixture = TestBed.createComponent(AqWorkspaceBranchPreview);
    fixture.componentRef.setInput('formId', 'form');
    fixture.componentRef.setInput('revision', 4);
    fixture.componentRef.setInput('fields', [
      { fieldKey: 'date', label: 'Date', type: 'date', required: false,
        constraints: { minimumDate: '2024-02-28', maximumDate: '2024-03-02' } },
      { fieldKey: 'otherDate', label: 'Other date', type: 'date', required: false },
    ]);
    fixture.componentRef.setInput('rules', []);
    const save = vi.fn();
    fixture.componentInstance.save.subscribe(save);
    fixture.detectChanges();
    const root = fixture.nativeElement as HTMLElement;
    const choose = (control: HTMLSelectElement, value: string) => {
      control.value = value;
      control.dispatchEvent(new Event('change'));
      fixture.detectChanges();
    };
    const compare = () => {
      root.querySelector<HTMLInputElement>('input[value=compare]')!.click();
      fixture.detectChanges();
    };
    const dateInput = () => root.querySelector<HTMLInputElement>('input[type=date]')!;
    const saveButton = () => root.querySelector<HTMLButtonElement>('button')!;
    const enter = (value: string) => {
      const input = dateInput();
      input.value = value;
      input.dispatchEvent(new Event('input'));
      fixture.detectChanges();
    };
    const rule = (comparison: string, operand: string) => [{ fieldKey: 'date', transitions: [{
      condition: { kind: 'comparison', fieldKey: 'date', comparison, operand },
      destination: { kind: 'complete' },
    }] }];

    choose(root.querySelector('select')!, 'date');
    compare();
    expect(dateInput().min).toBe('2024-02-28');
    expect(dateInput().max).toBe('2024-03-02');
    const comparison = root.querySelectorAll('select')[1];
    expect([...comparison.options].map(option => option.value)).toEqual(['equal', 'notEqual']);
    for (const rejected of ['2024-02-27', '2024-02-30', '2024-03-03', '02024-02-29']) {
      enter(rejected);
      expect(saveButton().disabled).toBe(true);
    }
    expect(save).not.toHaveBeenCalled();
    enter('2024-02-29');
    saveButton().click();
    expect(save).toHaveBeenLastCalledWith(rule('equal', '2024-02-29'));
    choose(comparison, 'notEqual');
    enter('2024-03-02');
    saveButton().click();
    const saved = rule('notEqual', '2024-03-02');
    expect(save).toHaveBeenLastCalledWith(saved);

    choose(root.querySelector('select')!, 'otherDate');
    compare();
    expect(dateInput().value).toBe('');
    expect(root.querySelectorAll('select')[1].value).toBe('equal');
    expect(saveButton().disabled).toBe(true);

    fixture.componentRef.setInput('revision', 5);
    fixture.componentRef.setInput('rules', saved);
    fixture.detectChanges();
    expect(root.textContent).toContain('Edit saved rule');
    expect(root.textContent).toContain('Preview saved rule');
    expect(save).toHaveBeenCalledTimes(2);
  });

  it('authors bounded text comparisons without changing case, whitespace or line breaks', () => {
    TestBed.configureTestingModule({ providers: [
      { provide: AqApi, useValue: {} },
      { provide: I18nService, useValue: { locale: signal<'en' | 'ja'>('en') } },
    ] });
    const fixture = TestBed.createComponent(AqWorkspaceBranchPreview);
    fixture.componentRef.setInput('formId', 'form');
    fixture.componentRef.setInput('revision', 4);
    fixture.componentRef.setInput('fields', [
      { fieldKey: 'text', label: 'Text', type: 'text', required: false, constraints: { minLength: 3, maxLength: 8 } },
      { fieldKey: 'otherText', label: 'Other text', type: 'text', required: false },
    ]);
    fixture.componentRef.setInput('rules', []);
    const save = vi.fn();
    fixture.componentInstance.save.subscribe(save);
    fixture.detectChanges();
    const root = fixture.nativeElement as HTMLElement;
    const choose = (control: HTMLSelectElement, value: string) => {
      control.value = value;
      control.dispatchEvent(new Event('change'));
      fixture.detectChanges();
    };
    const compare = () => {
      root.querySelector<HTMLInputElement>('input[value=compare]')!.click();
      fixture.detectChanges();
    };
    const operand = () => root.querySelector('textarea')!;
    const saveButton = () => root.querySelector<HTMLButtonElement>('button')!;
    const enter = (value: string) => {
      const input = operand();
      input.value = value;
      input.dispatchEvent(new Event('input'));
      fixture.detectChanges();
    };
    const rule = (comparison: string, value: string) => [{ fieldKey: 'text', transitions: [{
      condition: { kind: 'comparison', fieldKey: 'text', comparison, operand: value },
      destination: { kind: 'complete' },
    }] }];

    choose(root.querySelector('select')!, 'text');
    compare();
    expect(operand().minLength).toBe(3);
    expect(operand().maxLength).toBe(8);
    const comparison = root.querySelectorAll('select')[1];
    expect([...comparison.options].map(option => option.value)).toEqual(['equal', 'notEqual']);
    for (const rejected of ['  \u0085', 'Ab', '123456789']) {
      enter(rejected);
      expect(saveButton().disabled).toBe(true);
    }
    expect(save).not.toHaveBeenCalled();
    const exact = ' AbC\nD ';
    enter(exact);
    saveButton().click();
    expect(save).toHaveBeenLastCalledWith(rule('equal', exact));
    choose(comparison, 'notEqual');
    saveButton().click();
    const saved = rule('notEqual', exact);
    expect(save).toHaveBeenLastCalledWith(saved);

    choose(root.querySelector('select')!, 'otherText');
    compare();
    expect(operand().maxLength).toBe(1_000);
    expect(operand().value).toBe('');
    enter('a'.repeat(1_001));
    expect(saveButton().disabled).toBe(true);

    fixture.componentRef.setInput('revision', 5);
    fixture.componentRef.setInput('rules', saved);
    fixture.detectChanges();
    expect(root.textContent).toContain('Edit saved rule');
    expect(root.textContent).toContain('Preview saved rules');
    expect(save).toHaveBeenCalledTimes(2);
  });

  it('authors self-source presence rules without an operand across question types and retains the saved rule', () => {
    const locale = signal<'en' | 'ja'>('en');
    const fields: SurveyField[] = [
      { fieldKey: 'text', label: 'Optional text', type: 'text', required: false },
      { fieldKey: 'date', label: 'Required date', type: 'date', required: true },
      { fieldKey: 'number', label: 'Optional number', type: 'number', required: false },
    ];
    TestBed.configureTestingModule({ providers: [
      { provide: AqApi, useValue: {} },
      { provide: I18nService, useValue: { locale } },
    ] });
    const fixture = TestBed.createComponent(AqWorkspaceBranchPreview);
    fixture.componentRef.setInput('formId', 'form');
    fixture.componentRef.setInput('revision', 4);
    fixture.componentRef.setInput('fields', fields);
    fixture.componentRef.setInput('rules', []);
    const save = vi.fn();
    fixture.componentInstance.save.subscribe(save);
    fixture.detectChanges();
    const root = fixture.nativeElement as HTMLElement;
    const selectSource = (key: string) => {
      const source = root.querySelector('select')!;
      source.value = key;
      source.dispatchEvent(new Event('change'));
      fixture.detectChanges();
    };
    const mode = (value: string) => root.querySelector<HTMLInputElement>('input[value="' + value + '"]');
    const clickSave = () => [...root.querySelectorAll('button')].find(button => button.textContent?.trim() === 'Save rule')!.click();

    selectSource('date');
    expect(mode('isAbsent')).toBeNull();
    expect(mode('isPresent')?.checked).toBe(true);
    clickSave();
    expect(save).toHaveBeenLastCalledWith([{ fieldKey: 'date', transitions: [{
      condition: { kind: 'comparison', fieldKey: 'date', comparison: 'isPresent' },
      destination: { kind: 'complete' },
    }] }]);

    selectSource('text');
    mode('isAbsent')!.click();
    fixture.detectChanges();
    clickSave();
    const absent = [{ fieldKey: 'text', transitions: [{
      condition: { kind: 'comparison', fieldKey: 'text', comparison: 'isAbsent' },
      destination: { kind: 'complete' },
    }] }];
    expect(save).toHaveBeenLastCalledWith(absent);

    selectSource('number');
    expect(mode('compare')?.checked).toBe(true);
    expect(root.querySelector('input[inputmode=decimal]')).not.toBeNull();
    mode('isPresent')!.click();
    fixture.detectChanges();
    expect(root.querySelector('input[inputmode=decimal]')).toBeNull();
    clickSave();
    expect(save).toHaveBeenLastCalledWith([{ fieldKey: 'number', transitions: [{
      condition: { kind: 'comparison', fieldKey: 'number', comparison: 'isPresent' },
      destination: { kind: 'complete' },
    }] }]);

    fixture.componentRef.setInput('rules', absent);
    locale.set('ja');
    fixture.detectChanges();
    expect(root.querySelector('li')?.textContent).toContain('未回答');
    expect(root.textContent).toContain('保存済みのルールを編集');
    expect(root.textContent).toContain('保存済みのルールをプレビュー');
  });

  it('discards samples, late results and clear confirmations when form or revision changes', () => {
    const pending = new Subject<{ draftRevision: number; reachedFields: string[] }>();
    const command = vi.fn().mockReturnValueOnce(pending).mockReturnValue(of({ draftRevision: 4, reachedFields: [] }));
    TestBed.configureTestingModule({ providers: [
      { provide: AqApi, useValue: { command } },
      { provide: I18nService, useValue: { locale: signal('en') } },
    ] });
    const fixture = TestBed.createComponent(AqWorkspaceBranchPreview);
    fixture.componentRef.setInput('formId', 'first');
    fixture.componentRef.setInput('revision', 4);
    fixture.componentRef.setInput('fields', [{ fieldKey: 'choice', label: 'Continue?', type: 'boolean', required: true }]);
    fixture.componentRef.setInput('rules', [{ fieldKey: 'choice', transitions: [] }]);
    fixture.detectChanges();
    const root = fixture.nativeElement as HTMLElement;
    const button = (name: string) => Array.from(root.querySelectorAll('button')).find(item => item.textContent?.trim() === name);

    root.querySelectorAll<HTMLInputElement>('input[type=radio]')[1].click();
    fixture.detectChanges();
    button('Preview saved rules')!.click();
    fixture.detectChanges();
    expect(command).toHaveBeenLastCalledWith('POST', 'forms/first/question-draft/branch-preview', {
      expectedDraftRevision: 4, answers: [{ fieldKey: 'choice', value: false }],
    });
    button('Clear saved rules')!.click();
    fixture.detectChanges();
    expect(button('Confirm clearing rules')).toBeDefined();

    fixture.componentRef.setInput('formId', 'second');
    fixture.detectChanges();
    pending.next({ draftRevision: 4, reachedFields: ['choice'] });
    fixture.detectChanges();
    expect(root.querySelector('ol')).toBeNull();
    expect(root.querySelector<HTMLInputElement>('input:checked')).toBeNull();
    expect(button('Confirm clearing rules')).toBeUndefined();
    button('Preview saved rules')!.click();
    expect(command).toHaveBeenLastCalledWith('POST', 'forms/second/question-draft/branch-preview', {
      expectedDraftRevision: 4,
    });

    button('Clear saved rules')!.click();
    fixture.detectChanges();
    expect(button('Confirm clearing rules')).toBeDefined();
    fixture.componentRef.setInput('revision', 5);
    fixture.detectChanges();
    expect(button('Confirm clearing rules')).toBeUndefined();
    expect(root.textContent).not.toContain('The saved rules are valid.');
  });
});
