import { HttpErrorResponse } from '@angular/common/http';
import { TestBed } from '@angular/core/testing';
import { of, Subject, throwError } from 'rxjs';
import { I18nService } from '../../core/i18n/i18n.service';
import { AqApi } from './aq-api';
import { AqWorkspaceSurveySharingSettings } from './aq-workspace-survey-sharing-settings';

const path = 'forms/survey-a/workspace-sharing';
const initial = { formId: 'survey-a', shareWithTeachers: true, shareWithAdministrators: true, revision: 7 };

function render(read = vi.fn().mockReturnValue(of(initial)), command = vi.fn()) {
  TestBed.configureTestingModule({ providers: [
    { provide: AqApi, useValue: { read, command } },
    { provide: I18nService, useValue: { locale: () => 'en' } },
  ] });
  const fixture = TestBed.createComponent(AqWorkspaceSurveySharingSettings);
  fixture.componentRef.setInput('formId', initial.formId);
  fixture.componentRef.setInput('authorityScope', { actorId: 'owner', authorizationRevision: 0 });
  fixture.detectChanges();
  const root: HTMLElement = fixture.nativeElement;
  const checkboxes = () => Array.from(root.querySelectorAll<HTMLInputElement>('input[type=checkbox]'));
  const button = (name: string) => Array.from(root.querySelectorAll<HTMLButtonElement>('button'))
    .find(element => element.textContent?.trim() === name);
  const choose = (index: number, value: boolean) => {
    const input = checkboxes()[index];
    input.checked = value;
    input.dispatchEvent(new Event('change'));
    fixture.detectChanges();
  };
  const save = () => {
    button('Save privacy settings')!.click();
    fixture.detectChanges();
  };
  return { fixture, root, checkboxes, button, choose, save };
}

describe(AqWorkspaceSurveySharingSettings.name, () => {
  it('saves independent choices at the current revision and clears the status when edited again', () => {
    const pending = new Subject<typeof initial>();
    const read = vi.fn().mockReturnValue(of(initial));
    const command = vi.fn().mockReturnValue(pending);
    const { fixture, root, checkboxes, button, choose, save } = render(read, command);

    expect(read).toHaveBeenCalledExactlyOnceWith(path);
    expect(button('Save privacy settings')?.disabled).toBe(true);
    choose(0, false);
    save();
    expect(command).toHaveBeenCalledExactlyOnceWith('PUT', path, {
      shareWithTeachers: false, shareWithAdministrators: true, expectedRevision: 7,
    });
    expect(root.querySelector('fieldset')?.disabled).toBe(true);
    pending.next({ ...initial, shareWithTeachers: false, revision: 8 });
    fixture.detectChanges();
    expect(checkboxes().map(input => input.checked)).toEqual([false, true]);
    expect(root.querySelector('[role="status"]')?.textContent).toContain('Privacy settings saved');

    choose(1, false);
    expect(root.querySelector('[role="status"]')).toBeNull();
    expect(checkboxes().map(input => input.checked)).toEqual([false, false]);
    save();
    expect(command).toHaveBeenLastCalledWith('PUT', path, {
      shareWithTeachers: false, shareWithAdministrators: false, expectedRevision: 8,
    });
  });

  it('hides uncertain choices after a revision conflict and reloads server settings', () => {
    const read = vi.fn()
      .mockReturnValueOnce(of(initial))
      .mockReturnValueOnce(of({ ...initial, shareWithAdministrators: false, revision: 8 }));
    const command = vi.fn().mockReturnValue(throwError(() => new HttpErrorResponse({ status: 409 })));
    const { fixture, root, checkboxes, button, choose, save } = render(read, command);
    choose(0, false);
    save();

    expect(root.querySelector('[role="alert"]')?.textContent).toContain('could not be confirmed');
    expect(checkboxes()).toHaveLength(0);
    button('Reload')!.click();
    fixture.detectChanges();
    expect(checkboxes().map(input => input.checked)).toEqual([true, false]);
    expect(button('Save privacy settings')?.disabled).toBe(true);
    expect(command).toHaveBeenCalledTimes(1);
  });

  it('never saves a receipt read under a previous authority, even before rerender', () => {
    const read = vi.fn().mockReturnValueOnce(of(initial)).mockReturnValueOnce(of({
      ...initial, shareWithTeachers: false, shareWithAdministrators: false, revision: 8,
    }));
    const command = vi.fn();
    const { fixture, checkboxes, button, choose } = render(read, command);
    choose(1, false);
    const previousButton = button('Save privacy settings')!;
    fixture.componentRef.setInput('authorityScope', { actorId: 'owner', authorizationRevision: 1 });
    previousButton.click();
    expect(command).not.toHaveBeenCalled();

    fixture.detectChanges();
    expect(checkboxes().map(input => input.checked)).toEqual([false, false]);
    expect(button('Save privacy settings')?.disabled).toBe(true);
  });

  it('discards an in-flight write when the authority changes for the same form', () => {
    const pending = new Subject<typeof initial>();
    const read = vi.fn().mockReturnValueOnce(of(initial)).mockReturnValueOnce(of({
      ...initial, shareWithTeachers: true, shareWithAdministrators: false, revision: 9,
    }));
    const command = vi.fn().mockReturnValue(pending);
    const { fixture, root, checkboxes, choose, save } = render(read, command);
    choose(0, false);
    save();
    fixture.componentRef.setInput('authorityScope', { actorId: 'owner', authorizationRevision: 2 });
    fixture.detectChanges();
    pending.next({ ...initial, shareWithTeachers: false, revision: 8 });
    fixture.detectChanges();

    expect(checkboxes().map(input => input.checked)).toEqual([true, false]);
    expect(root.querySelector('[role="status"]')).toBeNull();
  });

  it('requires a fresh read when the write response does not confirm the submitted settings', () => {
    const command = vi.fn().mockReturnValue(of({ ...initial, revision: 8 }));
    const { root, checkboxes, button, choose, save } = render(undefined, command);
    choose(0, false);
    save();
    expect(checkboxes()).toHaveLength(0);
    expect(button('Reload')).toBeDefined();
    expect(root.querySelector('[role="status"]')).toBeNull();
  });
});
