import { HttpErrorResponse } from '@angular/common/http';
import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { of, Subject, throwError } from 'rxjs';
import { I18nService } from '../../core/i18n/i18n.service';
import { AqApi, SurveyField } from './aq-api';
import { AqBranchReviewHistory } from './aq-branch-review-history';

const path = 'forms/form-a/branch-review-snapshots';
const frozen = { id: 'frozen', sourceDraftRevision: 5, digest: 'frozen-digest', createdAtUtc: '2026-09-03T09:00:00Z' };
const other = { ...frozen, id: 'other', sourceDraftRevision: 4, digest: 'other-digest' };
const fields: SurveyField[] = [
  { fieldKey: 'route', label: 'Frozen yes or no', type: 'boolean', required: true },
  { fieldKey: 'detail', label: 'Frozen details', type: 'text', required: true },
];

function setup(read = vi.fn(), command = vi.fn(), revision: number | null = null) {
  TestBed.configureTestingModule({ providers: [
    { provide: AqApi, useValue: { read, command } },
    { provide: I18nService, useValue: { locale: signal('en'), localeTag: () => 'en-US' } },
  ] });
  const fixture = TestBed.createComponent(AqBranchReviewHistory);
  fixture.componentRef.setInput('formId', 'form-a');
  fixture.componentRef.setInput('freezeRevision', revision);
  fixture.detectChanges();
  const root = fixture.nativeElement as HTMLElement;
  const button = (label: string) => [...root.querySelectorAll('button')].find(node => node.textContent?.trim().startsWith(label));
  const click = (label: string) => {
    const control = button(label);
    expect(control).toBeDefined();
    control!.click();
    fixture.detectChanges();
  };
  const openHistory = () => {
    const details = root.querySelector('details')!;
    details.open = true;
    details.dispatchEvent(new Event('toggle'));
    fixture.detectChanges();
  };
  return { root, fixture, button, click, openHistory };
}

it('loads history lazily, freezes the exact revision and previews only the frozen fields', () => {
  const read = vi.fn()
    .mockReturnValueOnce(of({ items: [other], nextCursor: 'cursor', canFreeze: true }))
    .mockReturnValueOnce(of({ items: [other], canFreeze: true }))
    .mockReturnValueOnce(of({ snapshot: frozen, fields }));
  const command = vi.fn()
    .mockReturnValueOnce(of(frozen))
    .mockReturnValueOnce(of({ snapshotId: frozen.id, digest: frozen.digest, reachedFields: ['route'] }));
  const { root, fixture, click, button, openHistory } = setup(read, command, 5);
  expect(read).not.toHaveBeenCalled();
  openHistory();
  expect(read).toHaveBeenLastCalledWith(path, {});
  click('Load more snapshots');
  expect(read).toHaveBeenLastCalledWith(path, { cursor: 'cursor' });
  expect(root.querySelectorAll('li')).toHaveLength(1);
  click('Freeze saved revision');
  expect(command).toHaveBeenLastCalledWith('POST', path, { expectedDraftRevision: 5 });
  expect(read).toHaveBeenLastCalledWith(path + '/frozen');
  expect(root.textContent).toContain('Frozen yes or no');
  fixture.componentRef.setInput('freezeRevision', null);
  fixture.detectChanges();
  expect(button('Freeze saved revision')).toBeUndefined();
  expect(root.textContent).toContain('Frozen yes or no');

  const no = root.querySelectorAll<HTMLInputElement>('input[type="radio"]')[1];
  no.checked = true;
  no.dispatchEvent(new Event('change'));
  click('Preview frozen questions');
  expect(command).toHaveBeenLastCalledWith('POST', path + '/frozen/preview', { answers: [{ fieldKey: 'route', value: false }] });
  expect(root.querySelector('ol')?.textContent).toContain('Frozen yes or no');
});

it('allows eligible readers to preview without freeze and discards a mismatched preview response', () => {
  const read = vi.fn()
    .mockReturnValueOnce(of({ items: [frozen], canFreeze: false }))
    .mockReturnValueOnce(of({ snapshot: frozen, fields }));
  const command = vi.fn().mockReturnValue(of({ snapshotId: frozen.id, digest: 'incorrect', reachedFields: ['route'] }));
  const { root, click, button, openHistory } = setup(read, command, 5);
  openHistory();
  expect(button('Freeze saved revision')).toBeUndefined();
  click('Open snapshot');
  click('Preview frozen questions');
  expect(command).toHaveBeenLastCalledWith('POST', path + '/frozen/preview', {});
  expect(root.querySelector('app-aq-survey-question')).toBeNull();
  expect(root.textContent).toContain('The review action could not be completed.');
});

it('treats missing endpoints as unavailable without exposing a freeze or an empty history', () => {
  const read = vi.fn().mockReturnValue(throwError(() => new HttpErrorResponse({ status: 404 })));
  const command = vi.fn();
  const { root, button, openHistory } = setup(read, command, 5);
  openHistory();
  expect(root.textContent).toContain('Branch review history is unavailable.');
  expect(root.textContent).not.toContain('No branch review snapshots yet.');
  expect(button('Freeze saved revision')).toBeUndefined();
  expect(command).not.toHaveBeenCalled();
});

it('does not open a late freeze response after the selected draft revision changes', () => {
  const read = vi.fn().mockReturnValue(of({ items: [], canFreeze: true }));
  const response = new Subject<typeof frozen>();
  const command = vi.fn().mockReturnValue(response);
  const { fixture, click, openHistory } = setup(read, command, 5);
  openHistory();
  click('Freeze saved revision');
  fixture.componentRef.setInput('freezeRevision', 6);
  fixture.detectChanges();
  response.next(frozen);
  fixture.detectChanges();
  expect(read).toHaveBeenCalledExactlyOnceWith(path, {});
});

it('discards protected history after a concealed freeze denial and can reload as a read-only editor', () => {
  const read = vi.fn()
    .mockReturnValueOnce(of({ items: [frozen], canFreeze: true }))
    .mockReturnValueOnce(of({ snapshot: frozen, fields }))
    .mockReturnValueOnce(of({ items: [frozen], canFreeze: false }))
    .mockReturnValueOnce(of({ snapshot: frozen, fields }));
  const command = vi.fn()
    .mockReturnValueOnce(of({ snapshotId: frozen.id, digest: frozen.digest, reachedFields: ['route'] }))
    .mockReturnValueOnce(throwError(() => new HttpErrorResponse({ status: 404 })))
    .mockReturnValueOnce(of({ snapshotId: frozen.id, digest: frozen.digest, reachedFields: [] }));
  const { root, click, button, openHistory } = setup(read, command, 5);
  openHistory();
  click('Open snapshot');
  const no = root.querySelectorAll<HTMLInputElement>('input[type="radio"]')[1];
  no.checked = true;
  no.dispatchEvent(new Event('change'));
  click('Preview frozen questions');
  expect(root.querySelector('ol')?.textContent).toContain('Frozen yes or no');

  click('Freeze saved revision');
  expect(root.textContent).toContain('Branch review history is unavailable.');
  expect(button('Freeze saved revision')).toBeUndefined();
  expect(button('Open snapshot')).toBeUndefined();
  expect(root.querySelector('app-aq-survey-question')).toBeNull();
  expect(root.querySelector('ol')).toBeNull();

  click('Reload review history');
  expect(read).toHaveBeenLastCalledWith(path, {});
  expect(button('Freeze saved revision')).toBeUndefined();
  click('Open snapshot');
  click('Preview frozen questions');
  expect(command).toHaveBeenLastCalledWith('POST', path + '/frozen/preview', {});
});
