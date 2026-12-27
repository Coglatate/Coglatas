import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { vi } from 'vitest';

import { AppMentionInputComponent } from './app-mention-input.component';

const taskId = '11111111-1111-4111-8111-111111111111';
const anotherTaskId = '22222222-2222-4222-8222-222222222222';
const userId = '33333333-3333-4333-8333-333333333333';

describe('AppMentionInputComponent canonical mention boundaries', () => {
  let fixture: ComponentFixture<AppMentionInputComponent>;
  let component: AppMentionInputComponent;
  let http: HttpTestingController;

  beforeEach(async () => {
    localStorage.setItem('coglatas.locale', 'en');
    await TestBed.configureTestingModule({
      imports: [AppMentionInputComponent],
      providers: [provideHttpClient(), provideHttpClientTesting()]
    }).compileComponents();
    fixture = TestBed.createComponent(AppMentionInputComponent);
    component = fixture.componentInstance;
    fixture.componentRef.setInput('taskId', taskId);
    fixture.detectChanges();
    http = TestBed.inject(HttpTestingController);
  });

  afterEach(() => {
    http.verify();
    fixture.destroy();
    TestBed.resetTestingModule();
    localStorage.removeItem('coglatas.locale');
  });

  function editor(): HTMLTextAreaElement {
    const textarea = (fixture.nativeElement as HTMLElement).querySelector<HTMLTextAreaElement>('textarea');
    expect(textarea).not.toBeNull();
    return textarea!;
  }

  function edit(next: string): void {
    const textarea = editor();
    textarea.value = next;
    textarea.setSelectionRange(next.length, next.length);
    textarea.dispatchEvent(new Event('input', { bubbles: true }));
    fixture.detectChanges();
  }

  it('renders canonical mention identities using known display names and stable ARIA targets', () => {
    fixture.componentRef.setInput('knownMentions', [{ userId, displayName: 'Alex' }]);
    fixture.componentRef.setInput('value', 'Hi @{' + userId + '}!');
    fixture.componentRef.setInput('inputId', 'comment-editor');
    fixture.detectChanges();
    expect(editor().value).toBe('Hi @Alex!');
    expect(editor().id).toBe('comment-editor');
    expect(component.listboxId).toBe('comment-editor-candidates');
    expect(component.statusId).toBe('comment-editor-status');
    expect(component.activeOptionId()).toBeNull();
    expect((fixture.nativeElement as HTMLElement).querySelector('[role="listbox"]')).toBeNull();
    expect(editor().getAttribute('aria-autocomplete')).toBe('list');
    expect(editor().getAttribute('aria-describedby')).toBe(component.statusId);
    expect(editor().hasAttribute('aria-expanded')).toBe(false);
    expect(editor().hasAttribute('aria-controls')).toBe(false);
    expect(editor().hasAttribute('aria-activedescendant')).toBe(false);
  });

  it('preserves an unchanged token while extending adjacent plaintext', () => {
    fixture.componentRef.setInput('knownMentions', [{ userId, displayName: 'Alex' }]);
    fixture.componentRef.setInput('value', 'Hi @{' + userId + '}!');
    fixture.detectChanges();
    const emitted: string[] = [];
    component.valueChange.subscribe(value => emitted.push(value));
    edit('Hi @Alex!!');
    expect(component.displayValue()).toBe('Hi @Alex!!');
    expect(emitted).toEqual(['Hi @{' + userId + '}!!']);
  });

  it('drops canonical identity when the displayed mention itself is modified', () => {
    fixture.componentRef.setInput('knownMentions', [{ userId, displayName: 'Alex' }]);
    fixture.componentRef.setInput('value', 'Hi @{' + userId + '}!');
    fixture.detectChanges();
    const emitted: string[] = [];
    component.valueChange.subscribe(value => emitted.push(value));
    edit('Hi @Al!');
    expect(emitted).toEqual(['Hi @Al!']);
  });

  it('does not treat a missing display-name lookup as a trusted identity label', () => {
    fixture.componentRef.setInput('value', 'Hi @{' + userId + '}!');
    fixture.detectChanges();
    expect(editor().value).toBe('Hi @Mention!');
    expect(component.displayValue()).toBe('Hi @Mention!');
  });

  it('bounds keyboard navigation and clears locally displayed candidates', () => {
    component.candidates.set([{ userId, displayName: 'Alex' }, {
      userId: anotherTaskId, displayName: 'Jordan'
    }]);
    fixture.detectChanges();
    const host = fixture.nativeElement as HTMLElement;
    const listbox = host.querySelector('[role="listbox"]');
    expect(listbox?.id).toBe(editor().getAttribute('aria-controls'));
    expect(editor().hasAttribute('aria-expanded')).toBe(false);
    const down = new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true, cancelable: true });
    editor().dispatchEvent(down);
    fixture.detectChanges();
    expect(down.defaultPrevented).toBe(true);
    expect(component.selectedIndex()).toBe(1);
    expect(component.activeOptionId()).toBe(component.optionId(1));
    const currentOption = listbox?.querySelector('[aria-selected="true"]');
    expect(currentOption?.id).toBe(editor().getAttribute('aria-activedescendant'));

    editor().dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true, cancelable: true }));
    expect(component.selectedIndex()).toBe(1);
    editor().dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowUp', bubbles: true, cancelable: true }));
    expect(component.selectedIndex()).toBe(0);
    editor().dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
    fixture.detectChanges();
    expect(component.candidates()).toEqual([]);
    expect(component.activeOptionId()).toBeNull();
    expect(host.querySelector('[role="listbox"]')).toBeNull();
    expect(editor().hasAttribute('aria-controls')).toBe(false);
    expect(editor().hasAttribute('aria-activedescendant')).toBe(false);
  });

  for (const key of ['Enter', 'ArrowDown', 'Escape']) {
    it.each(['composing', 'legacy 229', 'already handled'] as const)(`ignores ${key} when the event state is %s`, async (owner) => {
      const input = 'Hi @Al';
      edit(input);
      const request = await vi.waitFor(
        () => http.expectOne('/api/tasks/' + taskId + '/mention-candidates?query=Al&limit=10'),
        { timeout: 5000 }
      );
      request.flush([{ userId, displayName: 'Alex' }, { userId: anotherTaskId, displayName: 'Alma' }]);
      fixture.detectChanges();
      const textarea = editor();
      const selected = textarea.getAttribute('aria-activedescendant');
      expect(selected).toBe(component.optionId(0));
      const event = new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, isComposing: owner === 'composing' });
      if (owner === 'legacy 229') Object.defineProperty(event, 'keyCode', { value: 229 });
      if (owner === 'already handled') event.preventDefault();

      textarea.dispatchEvent(event);
      fixture.detectChanges();

      expect(event.defaultPrevented).toBe(owner === 'already handled');
      expect(textarea.value).toBe(input);
      expect(textarea.selectionStart).toBe(input.length);
      expect(textarea.selectionEnd).toBe(input.length);
      const openList = (fixture.nativeElement as HTMLElement).querySelector('[role="listbox"]');
      expect(openList?.id).toBe(textarea.getAttribute('aria-controls'));
      expect(textarea.getAttribute('aria-activedescendant')).toBe(selected);
    });
  }

  it('uses a credentialed, scoped mention query and emits canonical tokens on selection', async () => {
    const emitted: string[] = [];
    component.valueChange.subscribe(value => emitted.push(value));
    edit('Hi @Al');
    const request = await vi.waitFor(
      () => http.expectOne('/api/tasks/' + taskId + '/mention-candidates?query=Al&limit=10'),
      { timeout: 5000 }
    );
    expect(request.request.withCredentials).toBe(true);
    expect(request.request.method).toBe('GET');
    request.flush([{ userId, displayName: 'Alex' }]);
    fixture.detectChanges();
    expect(component.candidates()).toEqual([{ userId, displayName: 'Alex' }]);

    const button = (fixture.nativeElement as HTMLElement).querySelector<HTMLButtonElement>('[role="option"] button');
    expect(button).not.toBeNull();
    button!.click();
    fixture.detectChanges();
    await Promise.resolve();
    expect(emitted.at(-1)).toBe('Hi @{' + userId + '}');
    expect(component.displayValue()).toBe('Hi @Alex');
    expect(component.candidates()).toEqual([]);
  });

  it.each([
    { code: 403, key: 'mention.denied' },
    { code: 429, key: 'mention.rateLimited' },
    { code: 500, key: 'mention.error' }
  ] as const)('shows authorization, rate-limit and server failures without stale suggestions: $code', async ({ code, key }) => {
    edit('Hi @Al');
    const request = await vi.waitFor(
      () => http.expectOne('/api/tasks/' + taskId + '/mention-candidates?query=Al&limit=10'),
      { timeout: 5000 }
    );
    expect(request.request.withCredentials).toBe(true);
    request.flush({ message: 'Controlled test error' }, { status: code, statusText: 'Denied' });
    fixture.detectChanges();
    expect(component.candidates()).toEqual([]);
    expect(component.activeOptionId()).toBeNull();
    expect(component.status()).toBe(component.i18n.translate(key));
    expect((fixture.nativeElement as HTMLElement).querySelector('[role="listbox"]')).toBeNull();
  });

  it('clears a completed suggestion list after a real caret movement', async () => {
    edit('Hi @Al');
    const request = await vi.waitFor(
      () => http.expectOne('/api/tasks/' + taskId + '/mention-candidates?query=Al&limit=10'),
      { timeout: 5000 }
    );
    request.flush([{ userId, displayName: 'Alex' }]);
    fixture.detectChanges();
    expect(component.candidates()).toHaveLength(1);

    const textarea = editor();
    textarea.setSelectionRange(0, 0);
    textarea.dispatchEvent(new Event('click', { bubbles: true }));
    fixture.detectChanges();

    expect(component.candidates()).toEqual([]);
    expect(component.activeOptionId()).toBeNull();
    expect(component.status()).toBe(component.i18n.translate('mention.caretMoved'));
  });

  it('ignores a late suggestion after the authoritative task scope changes', async () => {
    edit('Hi @Al');
    const request = await vi.waitFor(
      () => http.expectOne('/api/tasks/' + taskId + '/mention-candidates?query=Al&limit=10'),
      { timeout: 5000 }
    );
    fixture.componentRef.setInput('taskId', anotherTaskId);
    fixture.detectChanges();
    request.flush([{ userId, displayName: 'Alex' }]);
    fixture.detectChanges();
    expect(component.candidates()).toEqual([]);
    expect(component.activeOptionId()).toBeNull();
  });
});
