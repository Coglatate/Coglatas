import { HttpErrorResponse } from '@angular/common/http';
import { Component, signal } from '@angular/core';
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

function setup(read = vi.fn(), command = vi.fn(), revision: number | null = null, target?: string) {
  TestBed.configureTestingModule({ providers: [
    { provide: AqApi, useValue: { read, command } },
    { provide: I18nService, useValue: { locale: signal('en'), localeTag: () => 'en-US' } },
  ] });
  const fixture = TestBed.createComponent(AqBranchReviewHistory);
  fixture.componentRef.setInput('formId', 'form-a');
  fixture.componentRef.setInput('freezeRevision', revision);
  if (target) fixture.componentRef.setInput('targetId', target);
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

it('keeps sample radio answers independent across open review panels', () => {
  @Component({
    imports: [AqBranchReviewHistory],
    template: `
      <app-aq-branch-review-history formId="form-a" />
      <app-aq-branch-review-history formId="form-b" />
    `,
  })
  class ReviewPanels {}

  const secondPath = 'forms/form-b/branch-review-snapshots';
  const read = vi.fn((request: string) => request.endsWith('/frozen')
    ? of({ snapshot: frozen, fields })
    : of({ items: [frozen], canFreeze: false }));
  const command = vi.fn().mockReturnValue(of({ snapshotId: frozen.id, digest: frozen.digest, reachedFields: ['route'] }));
  TestBed.configureTestingModule({ providers: [
    { provide: AqApi, useValue: { read, command } },
    { provide: I18nService, useValue: { locale: signal('en'), localeTag: () => 'en-US' } },
  ] });
  const fixture = TestBed.createComponent(ReviewPanels);
  fixture.detectChanges();
  const panels = [...(fixture.nativeElement as HTMLElement).querySelectorAll('details')];

  for (const panel of panels) {
    panel.open = true;
    panel.dispatchEvent(new Event('toggle'));
    fixture.detectChanges();
    panel.querySelector<HTMLButtonElement>('li button')!.click();
    fixture.detectChanges();
  }

  const yes = panels[0].querySelectorAll<HTMLInputElement>('input[type="radio"]')[0];
  const no = panels[1].querySelectorAll<HTMLInputElement>('input[type="radio"]')[1];
  yes.click();
  fixture.detectChanges();
  no.click();
  fixture.detectChanges();

  expect(yes.name).not.toBe(no.name);
  expect(yes.checked).toBe(true);
  expect(no.checked).toBe(true);

  for (const panel of panels) {
    const preview = [...panel.querySelectorAll('button')]
      .find(button => button.textContent?.trim() === 'Preview frozen questions')!;
    preview.click();
    fixture.detectChanges();
  }
  expect(command).toHaveBeenNthCalledWith(1, 'POST', path + '/frozen/preview', { answers: [{ fieldKey: 'route', value: true }] });
  expect(command).toHaveBeenNthCalledWith(2, 'POST', secondPath + '/frozen/preview', { answers: [{ fieldKey: 'route', value: false }] });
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

it('previews frozen common and exact pinned supplemental fields together without offering freeze', () => {
  const target = 'survey-targets/target';
  const route = target + '/branch-review-composition';
  const binding = { targetVersionNo: 11, publicationId: 'schema', commonVersionId: 'common', supplementalVersionId: 'pinned' };
  const supplemental = { fieldKey: 'reflection', label: 'Pinned reflection', type: 'text', required: true };
  const read = vi.fn()
    .mockReturnValueOnce(of({ items: [frozen], canFreeze: true }))
    .mockReturnValueOnce(of(binding))
    .mockReturnValueOnce(of({ snapshot: frozen, fields }))
    .mockReturnValueOnce(of({ id: 'pinned', fields: [supplemental] }));
  const command = vi.fn().mockReturnValue(of({
    snapshotId: frozen.id, snapshotDigest: frozen.digest, binding, candidateSchemaDigest: 'candidate',
    reachedFields: ['route', 'detail', 'reflection'], error: 'required', fieldKey: 'reflection',
  }));
  const { root, click, button, openHistory } = setup(read, command, 5, 'target');
  openHistory();
  expect(read).toHaveBeenCalledWith(route);
  expect(button('Freeze saved revision')).toBeUndefined();
  click('Open snapshot');
  expect(read).toHaveBeenLastCalledWith(target + '/question-set-versions/pinned');
  expect([...root.querySelectorAll('app-aq-survey-question')].map(question => question.textContent))
    .toEqual([expect.stringContaining('Frozen yes or no'), expect.stringContaining('Frozen details'),
      expect.stringContaining('Pinned reflection')]);
  const yes = root.querySelector<HTMLInputElement>('input[type="radio"]')!;
  yes.checked = true;
  yes.dispatchEvent(new Event('change'));
  click('Preview this composition');
  expect(command).toHaveBeenCalledExactlyOnceWith('POST', route, {
    binding, snapshotId: frozen.id, snapshotDigest: frozen.digest, answers: [{ fieldKey: 'route', value: true }],
  });
  expect(root.querySelector('ol')?.textContent).toContain('Pinned reflection');
  expect(root.querySelectorAll('[role=status]').item(0)?.textContent).toContain('A reached question needs an answer.');
});

it.each([null, 'skipped'])('clears only a skipped sample and keeps the pinned target binding (fieldKey: %s)', fieldKey => {
  const target = 'survey-targets/target';
  const route = target + '/branch-review-composition';
  const binding = { targetVersionNo: 11, publicationId: 'schema', commonVersionId: 'common', supplementalVersionId: 'pinned' };
  const choice = { fieldKey: 'skipped', label: 'Pinned skipped question', type: 'singleChoice', required: false,
    options: [{ optionKey: 'sample', label: 'Sample choice' }] };
  const read = vi.fn()
    .mockReturnValueOnce(of({ items: [frozen], canFreeze: true }))
    .mockReturnValueOnce(of(binding))
    .mockReturnValueOnce(of({ snapshot: frozen, fields }))
    .mockReturnValueOnce(of({ id: 'pinned', fields: [choice] }));
  const preview = { snapshotId: frozen.id, snapshotDigest: frozen.digest, binding, candidateSchemaDigest: 'candidate',
    reachedFields: ['route'] };
  const command = vi.fn()
    .mockReturnValueOnce(of({ ...preview, error: 'outsidePath', fieldKey }))
    .mockReturnValueOnce(of(preview));
  const { root, click, button, openHistory } = setup(read, command, null, 'target');
  openHistory();
  click('Open snapshot');
  const choose = (index: number) => {
    const radio = root.querySelectorAll<HTMLInputElement>('input[type="radio"]')[index];
    radio.checked = true;
    radio.dispatchEvent(new Event('change'));
    return radio;
  };
  const routeSample = choose(1);
  const skippedSample = choose(2);

  click('Preview this composition');
  expect(command).toHaveBeenLastCalledWith('POST', route, {
    binding, snapshotId: frozen.id, snapshotDigest: frozen.digest,
    answers: [{ fieldKey: 'route', value: false }, { fieldKey: 'skipped', value: 'sample' }],
  });
  expect(root.querySelector('[role=status]')?.textContent).toContain('Pinned skipped question');
  click('Clear the skipped sample answer');
  expect(routeSample.checked).toBe(true);
  expect(skippedSample.checked).toBe(false);
  expect(button('Clear the skipped sample answer')).toBeUndefined();
  expect(command).toHaveBeenCalledTimes(1);

  click('Preview this composition');
  expect(command).toHaveBeenLastCalledWith('POST', route, {
    binding, snapshotId: frozen.id, snapshotDigest: frozen.digest, answers: [{ fieldKey: 'route', value: false }],
  });
});

it('clears sampled answers and requires a new binding when a target publication changes', () => {
  const target = 'survey-targets/target';
  const route = target + '/branch-review-composition';
  const binding = { targetVersionNo: 11, publicationId: 'schema', commonVersionId: 'common', supplementalVersionId: 'pinned' };
  const read = vi.fn((request: string) => {
    if (request === path) return of({ items: [frozen], canFreeze: true });
    if (request === route) return of(binding);
    if (request === path + '/frozen') return of({ snapshot: frozen, fields });
    return of({ id: 'pinned', fields: [] });
  });
  const command = vi.fn().mockReturnValueOnce(throwError(() =>
    new HttpErrorResponse({ status: 409, error: { error: { code: 'RowVersionConflict' } } })))
    .mockReturnValueOnce(of({
      snapshotId: frozen.id, snapshotDigest: frozen.digest, binding, candidateSchemaDigest: 'candidate', reachedFields: [],
    }));
  const { root, click, button, openHistory } = setup(read, command, null, 'target');
  openHistory();
  click('Open snapshot');
  const no = root.querySelectorAll<HTMLInputElement>('input[type="radio"]')[1];
  no.checked = true;
  no.dispatchEvent(new Event('change'));
  click('Preview this composition');
  expect(root.textContent).toContain('The target publication changed.');
  expect(button('Preview this composition')).toBeUndefined();
  expect(button('Open snapshot')).toBeUndefined();
  click('Reload review history');
  expect(read.mock.calls.filter(([request]) => request === route)).toHaveLength(2);
  click('Open snapshot');
  click('Preview this composition');
  expect(command).toHaveBeenLastCalledWith('POST', route, { binding, snapshotId: frozen.id, snapshotDigest: frozen.digest });
});

it('binds the open current frozen review only to the explicitly loaded common version', () => {
  const version = { id: 'published', number: 2, formVersionNo: 3 };
  const graphPath = 'forms/form-a/versions/published/branch-graphs';
  const read = vi.fn().mockReturnValueOnce(of({ items: [frozen], canFreeze: true }))
    .mockReturnValueOnce(of({ snapshot: frozen, fields }));
  const command = vi.fn().mockReturnValueOnce(of({
    id: 'graph', commonVersionId: version.id, snapshotId: frozen.id, snapshotDigest: frozen.digest,
  }));
  const { root, fixture, button, click, openHistory } = setup(read, command, 5);
  openHistory();
  click('Open snapshot');
  expect(button('Bind graph to common version')).toBeUndefined();
  fixture.componentRef.setInput('selectedCommonVersion', version);
  fixture.detectChanges();
  expect(command).not.toHaveBeenCalled();
  click('Bind graph to common version 2');
  expect(command).toHaveBeenCalledExactlyOnceWith('POST', graphPath, {
    expectedFormVersionNo: 3, expectedDraftRevision: 5, snapshotId: frozen.id, snapshotDigest: frozen.digest,
  });
  expect(root.textContent).toContain('The graph version was recorded.');
  fixture.componentRef.setInput('freezeRevision', 6);
  fixture.detectChanges();
  expect(button('Bind graph to common version')).toBeUndefined();
});

it('does not offer binding when the server reports editor-only access', () => {
  const read = vi.fn().mockReturnValueOnce(of({ items: [frozen], canFreeze: false }))
    .mockReturnValueOnce(of({ snapshot: frozen, fields }));
  const command = vi.fn();
  const { fixture, button, click, openHistory } = setup(read, command, 5);
  fixture.componentRef.setInput('selectedCommonVersion', { id: 'published', number: 2, formVersionNo: 3 });
  openHistory();
  click('Open snapshot');
  expect(button('Bind graph to common version')).toBeUndefined();
  expect(command).not.toHaveBeenCalled();
});

it('previews only the explicitly selected bound graph and discards a reply for another graph', () => {
  const target = 'survey-targets/target';
  const route = target + '/branch-review-composition';
  const binding = { targetVersionNo: 11, publicationId: 'schema', commonVersionId: 'common', supplementalVersionId: 'pinned' };
  const firstGraph = { id: 'g1', commonVersionId: 'common', snapshotId: frozen.id, snapshotDigest: frozen.digest,
    createdAtUtc: frozen.createdAtUtc };
  const secondGraph = { ...firstGraph, id: 'g2', snapshotId: other.id, snapshotDigest: other.digest };
  const graphPath = 'forms/form-a/versions/common/branch-graphs';
  const read = vi.fn((request: string) => {
    if (request === path) return of({ items: [frozen], canFreeze: true });
    if (request === route) return of(binding);
    if (request === graphPath) return of({ items: [firstGraph, secondGraph] });
    if (request === path + '/other') return of({ snapshot: other, fields });
    return of({ id: 'pinned', fields: [] });
  });
  const preview = {
    binding, snapshotId: other.id, snapshotDigest: other.digest, graphVersionId: secondGraph.id,
    candidateSchemaDigest: 'candidate', reachedFields: ['route'],
  };
  const command = vi.fn()
    .mockReturnValueOnce(of(preview))
    .mockReturnValueOnce(of({ ...preview, graphVersionId: firstGraph.id }));
  const { root, fixture, button, click, openHistory } = setup(read, command, null, 'target');
  openHistory();
  click('Load bound graph versions');
  expect(read).toHaveBeenLastCalledWith(graphPath, {});
  expect(button('Preview this composition')).toBeUndefined();
  expect(command).not.toHaveBeenCalled();
  const choices = [...root.querySelectorAll('button')].filter(control =>
    control.textContent?.trim().startsWith('Preview graph version'));
  expect(choices).toHaveLength(2);
  choices[1].click();
  fixture.detectChanges();
  expect(root.textContent).toContain('Bound graph version');
  click('Preview this composition');
  expect(command).toHaveBeenCalledExactlyOnceWith('POST', route, {
    binding, graphVersionId: secondGraph.id, snapshotDigest: other.digest,
  });
  expect(root.querySelector('ol')?.textContent).toContain('Frozen yes or no');

  const sample = root.querySelectorAll<HTMLInputElement>('input[type="radio"]')[1];
  sample.checked = true;
  sample.dispatchEvent(new Event('change'));
  click('Preview this composition');
  expect(command).toHaveBeenLastCalledWith('POST', route, {
    binding, graphVersionId: secondGraph.id, snapshotDigest: other.digest,
    answers: [{ fieldKey: 'route', value: false }],
  });
  expect(root.textContent).toContain('The review action could not be completed.');
  expect(root.querySelector('ol')).toBeNull();
  expect(root.querySelector('app-aq-survey-question')).toBeNull();
  expect(button('Preview this composition')).toBeUndefined();
});

it('clears the pinned graph and its preview when a catalog refresh is denied', () => {
  const target = 'survey-targets/target';
  const route = target + '/branch-review-composition';
  const graphPath = 'forms/form-a/versions/common/branch-graphs';
  const binding = { targetVersionNo: 11, publicationId: 'schema', commonVersionId: 'common', supplementalVersionId: 'pinned' };
  const graph = { id: 'g1', commonVersionId: 'common', snapshotId: frozen.id, snapshotDigest: frozen.digest,
    createdAtUtc: frozen.createdAtUtc };
  const catalog = vi.fn()
    .mockReturnValueOnce(of({ items: [graph] }))
    .mockReturnValueOnce(throwError(() => new HttpErrorResponse({ status: 404 })));
  const read = vi.fn((request: string) => {
    if (request === path) return of({ items: [frozen], canFreeze: false });
    if (request === route) return of(binding);
    if (request === graphPath) return catalog();
    if (request === path + '/frozen') return of({ snapshot: frozen, fields });
    return of({ id: 'pinned', fields: [] });
  });
  const command = vi.fn().mockReturnValue(of({
    binding, snapshotId: frozen.id, snapshotDigest: frozen.digest, graphVersionId: graph.id,
    candidateSchemaDigest: 'candidate', reachedFields: ['route'],
  }));
  const { root, button, click, openHistory } = setup(read, command, null, 'target');
  openHistory();
  click('Load bound graph versions');
  click('Preview graph version');
  click('Preview this composition');
  expect(root.querySelector('ol')?.textContent).toContain('Frozen yes or no');

  click('Load bound graph versions');
  expect(root.textContent).toContain('Branch review history is unavailable.');
  expect(root.querySelector('ol')).toBeNull();
  expect(root.querySelector('app-aq-survey-question')).toBeNull();
  expect(button('Open snapshot')).toBeUndefined();
  expect(button('Preview graph version')).toBeUndefined();
  expect(button('Preview this composition')).toBeUndefined();
  expect(command).toHaveBeenCalledTimes(1);
});

it('requires explicit confirmation of the inspected Event graph and clears it when sample answers change', () => {
  const target = 'survey-targets/target';
  const composition = target + '/branch-review-composition';
  const publication = target + '/branch-publication';
  const binding = { targetVersionNo: 11, publicationId: 'schema', commonVersionId: 'common', supplementalVersionId: 'pinned' };
  const graph = { id: 'graph', commonVersionId: 'common', snapshotId: frozen.id, snapshotDigest: frozen.digest,
    createdAtUtc: frozen.createdAtUtc };
  const supplement: SurveyField = { fieldKey: 'additional', label: 'Extra question', type: 'text', required: true };
  const read = vi.fn((request: string) => {
    if (request === path) return of({ items: [frozen], canFreeze: false });
    if (request === composition) return of(binding);
    if (request === 'forms/form-a/versions/common/branch-graphs') return of({ items: [graph] });
    if (request === path + '/frozen') return of({ snapshot: frozen, fields });
    return of({ id: 'pinned', fields: [supplement] });
  });
  const preview = {
    binding, snapshotId: frozen.id, snapshotDigest: frozen.digest, graphVersionId: graph.id,
    candidateSchemaDigest: 'pinned-digest', reachedFields: [],
    branchSnapshot: { version: 1, questions: [
      { fieldKey: 'route', transitions: [{ condition: { kind: 'comparison', fieldKey: 'route', comparison: 'equal', operand: false },
        destination: { kind: 'complete' } }] },
      { fieldKey: 'detail', transitions: [] }, { fieldKey: 'additional', transitions: [] },
    ] },
  };
  const command = vi.fn()
    .mockReturnValueOnce(of(preview))
    .mockReturnValueOnce(of(preview))
    .mockReturnValueOnce(of({
      id: 'new-schema', targetVersionNo: 12, branchGraphVersionId: graph.id, schemaDigest: preview.candidateSchemaDigest,
    }));
  const { root, fixture, button, click, openHistory } = setup(read, command, null, 'target');
  const published = vi.fn();
  fixture.componentInstance.branchPublished.subscribe(published);
  const acknowledge = (checked: boolean) => {
    const control = root.querySelector<HTMLInputElement>('input[type="checkbox"]')!;
    control.checked = checked;
    control.dispatchEvent(new Event('change'));
    fixture.detectChanges();
  };

  openHistory();
  click('Load bound graph versions');
  click('Preview graph version');
  expect(button('Publish reviewed branching')).toBeUndefined();
  click('Preview this composition');
  expect(root.textContent).toContain('Frozen yes or no equals No → Complete the survey');
  expect(root.textContent).toContain('Continue to the supplemental questions');
  expect(button('Publish reviewed branching')?.disabled).toBe(true);
  acknowledge(true);
  expect(button('Publish reviewed branching')?.disabled).toBe(false);

  acknowledge(false);
  expect(button('Publish reviewed branching')?.disabled).toBe(true);
  click('Publish reviewed branching');
  expect(command).toHaveBeenCalledTimes(1);
  expect(published).not.toHaveBeenCalled();
  acknowledge(true);
  expect(button('Publish reviewed branching')?.disabled).toBe(false);

  const sample = root.querySelector<HTMLInputElement>('input[type="radio"]')!;
  sample.checked = true;
  sample.dispatchEvent(new Event('change'));
  fixture.detectChanges();
  expect(button('Publish reviewed branching')).toBeUndefined();
  click('Preview this composition');
  expect(button('Publish reviewed branching')?.disabled).toBe(true);
  acknowledge(true);
  click('Publish reviewed branching');
  expect(command).toHaveBeenLastCalledWith('POST', publication, {
    binding, branchGraphVersionId: graph.id, snapshotDigest: frozen.digest,
    candidateSchemaDigest: preview.candidateSchemaDigest, confirmPublicPublication: true,
  });
  expect(published).toHaveBeenCalledTimes(1);
  expect(root.textContent).toContain('Reviewed branching was published.');
  expect(button('Publish reviewed branching')).toBeUndefined();
});

it('reviews and publishes an explicit replacement component pair on a branched Event target', () => {
  const target = 'survey-targets/target';
  const route = target + '/branch-review-composition';
  const binding = {
    targetVersionNo: 11, publicationId: 'schema', commonVersionId: 'old-common',
    supplementalVersionId: 'old-supplemental', isPublicBranch: true,
  };
  const candidateVersions = { commonVersionId: 'next-common', supplementalVersionId: 'next-supplemental' };
  const graph = { id: 'new-graph', commonVersionId: candidateVersions.commonVersionId, snapshotId: frozen.id,
    snapshotDigest: frozen.digest, createdAtUtc: frozen.createdAtUtc };
  const supplement: SurveyField = { fieldKey: 'additional', label: 'New supplemental question', type: 'text', required: true };
  const read = vi.fn((request: string) => {
    if (request === path) return of({ items: [frozen], canFreeze: false });
    if (request === route) return of(binding);
    if (request === 'forms/form-a/versions') return of({ items: [{ id: 'next-common', versionNo: 2, state: 'published' }] });
    if (request === target + '/question-set-versions') {
      return of({ items: [{ id: 'next-supplemental', versionNo: 2, state: 'published' }] });
    }
    if (request === 'forms/form-a/versions/next-common/branch-graphs') return of({ items: [graph] });
    if (request === path + '/frozen') return of({ snapshot: frozen, fields });
    return of({ id: candidateVersions.supplementalVersionId, fields: [supplement] });
  });
  const preview = {
    binding, candidateVersions, snapshotId: frozen.id, snapshotDigest: frozen.digest, graphVersionId: graph.id,
    candidateSchemaDigest: 'reviewed-replacement-digest', reachedFields: [],
    branchSnapshot: { version: 1, questions: [
      { fieldKey: 'route', transitions: [] }, { fieldKey: 'detail', transitions: [] },
      { fieldKey: 'additional', transitions: [] },
    ] },
  };
  const command = vi.fn().mockReturnValueOnce(of(preview)).mockReturnValueOnce(of({
    id: 'replacement-schema', targetVersionNo: 12, branchGraphVersionId: graph.id, schemaDigest: preview.candidateSchemaDigest,
  }));
  const { root, fixture, click, button, openHistory } = setup(read, command, null, 'target');
  openHistory();
  click('Load versions · Choose a common question version');
  click('Load versions · Choose a supplemental question version');
  const select = (index: number, value: string) => {
    const input = root.querySelectorAll('select')[index];
    input.value = value;
    input.dispatchEvent(new Event('change'));
    fixture.detectChanges();
  };
  select(0, candidateVersions.commonVersionId);
  select(1, candidateVersions.supplementalVersionId);
  click('Load bound graph versions');
  expect(read).toHaveBeenLastCalledWith('forms/form-a/versions/next-common/branch-graphs', {});
  click('Preview graph version');
  expect(read).toHaveBeenLastCalledWith(target + '/question-set-versions/next-supplemental');
  click('Preview this composition');
  expect(command).toHaveBeenLastCalledWith('POST', route, {
    binding, candidateVersions, graphVersionId: graph.id, snapshotDigest: frozen.digest,
  });
  expect(root.textContent).toContain(supplement.label);
  expect(button('Publish reviewed branching')?.disabled).toBe(true);
  const confirmation = root.querySelector<HTMLInputElement>('input[type="checkbox"]')!;
  confirmation.checked = true;
  confirmation.dispatchEvent(new Event('change'));
  fixture.detectChanges();
  click('Publish reviewed branching');
  expect(command).toHaveBeenLastCalledWith('POST', target + '/branch-publication', {
    binding, candidateVersions, branchGraphVersionId: graph.id, snapshotDigest: frozen.digest,
    candidateSchemaDigest: preview.candidateSchemaDigest, confirmPublicPublication: true,
  });
});
