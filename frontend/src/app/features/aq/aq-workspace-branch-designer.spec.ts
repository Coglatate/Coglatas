import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { I18nService } from '../../core/i18n/i18n.service';
import { AqApi, type SurveyField } from './aq-api';
import { inspectBranchLayout } from './aq-branch-layout';
import { AqWorkspaceBranchPreview, type AqDraftBranchRule } from './aq-workspace-branch-preview';

const a: SurveyField = { fieldKey: 'a', label: 'First question', type: 'boolean', required: false };
const b: SurveyField = { fieldKey: 'b', label: 'Second question', type: 'boolean', required: false };
const c: SurveyField = {
  fieldKey: 'c', label: 'Last question', type: 'boolean', required: false,
  constraints: { section: { sectionKey: 'feedback', label: 'Feedback' } },
};
const fields = [a, b, c];
const condition = (fieldKey: string, operand = true) => ({ kind: 'comparison', fieldKey, comparison: 'equal', operand });
const firstRule: AqDraftBranchRule = {
  fieldKey: 'a', transitions: [{ condition: condition('a'), destination: { kind: 'section', key: 'feedback' } }],
};

function setup(rules: readonly AqDraftBranchRule[], draftFields = fields) {
  TestBed.configureTestingModule({ providers: [
    { provide: AqApi, useValue: {} },
    { provide: I18nService, useValue: { locale: signal('en') } },
  ] });
  const fixture = TestBed.createComponent(AqWorkspaceBranchPreview);
  fixture.componentRef.setInput('designer', true);
  fixture.componentRef.setInput('formId', 'form');
  fixture.componentRef.setInput('revision', 4);
  fixture.componentRef.setInput('fields', draftFields);
  fixture.componentRef.setInput('rules', rules);
  const save = vi.fn();
  fixture.componentInstance.save.subscribe(save);
  fixture.detectChanges();
  const root = fixture.nativeElement as HTMLElement;
  const click = (label: string) => {
    [...root.querySelectorAll('button')].find(item => item.textContent?.trim() === label)!.click();
    fixture.detectChanges();
  };
  const select = (label: string, value: string) => {
    const selector = [...root.querySelectorAll('label')].find(item =>
      item.firstChild?.textContent?.trim() === label)?.querySelector('select');
    expect(selector).toBeDefined();
    selector!.value = value;
    selector!.dispatchEvent(new Event('change'));
    fixture.detectChanges();
  };
  return { fixture, root, click, select, save };
}

describe('Workspace branching designer', () => {
  it('shows conditional and linear routes with a keyboard-accessible source filter', () => {
    const { root, select } = setup([firstRule]);
    expect(root.querySelector('details')).toBeNull();
    expect(root.querySelectorAll('.aq-branch-node')).toHaveLength(3);
    select('Show routes after', 'a');
    const nodes = root.querySelectorAll('.aq-branch-node');
    expect(nodes).toHaveLength(1);
    expect(nodes[0].textContent).toContain('First question · Equals · Yes');
    expect(nodes[0].textContent).toContain('Section · Feedback');
    expect(nodes[0].textContent).toContain('Otherwise');
    expect(nodes[0].textContent).toContain('Question · Second question');
  });

  it('adds a condition to a second source and preserves the existing rule', () => {
    const { fixture, select, click, save } = setup([firstRule]);
    select('Branch question', 'b');
    expect(fixture.componentInstance.hasUnsavedChanges()).toBe(true);
    click('Save rule');
    expect(save).toHaveBeenCalledWith([firstRule, {
      fieldKey: 'b', transitions: [{ condition: condition('b'), destination: { kind: 'complete' } }],
    }]);
    fixture.componentRef.setInput('revision', 5);
    fixture.detectChanges();
    expect(fixture.componentInstance.hasUnsavedChanges()).toBe(false);
  });

  it('edits one transition while retaining unrelated routing', () => {
    const second: AqDraftBranchRule = {
      fieldKey: 'b', transitions: [{ condition: condition('b'), destination: { kind: 'complete' } }],
    };
    const { fixture, root, click, select, save } = setup([firstRule, second]);
    root.querySelector<HTMLButtonElement>('button[aria-label="Edit saved rule · First question · 1"]')!.click();
    fixture.detectChanges();
    expect(root.querySelector('[data-testid=aq-saved-rule-editor]')).not.toBeNull();
    select('When the answer is', 'false');
    click('Save rule changes');
    expect(save).toHaveBeenCalledWith([second, {
      fieldKey: 'a', transitions: [{ condition: condition('a', false), destination: { kind: 'section', key: 'feedback' } }],
    }]);
  });

  it('blocks a default jump that makes content unreachable and shows the affected question', () => {
    const { root, select, click, save } = setup([firstRule]);
    select('Branch question', 'a');
    select('Set default destination', 'section:feedback');
    click('Save default destination');
    expect(save).not.toHaveBeenCalled();
    expect(root.querySelector('.aq-branch-issues')?.textContent).toContain('Unreachable question · Second question');
  });

  it('edits a nested group with native controls and preserves its destination and sibling routes', () => {
    const original: AqDraftBranchRule = {
      fieldKey: 'b',
      transitions: [{
        condition: { kind: 'all', children: [{ kind: 'any', children: [condition('b')] }] },
        destination: { kind: 'section', key: 'feedback' },
      }],
    };
    const { fixture, root, click, select, save } = setup([firstRule, original]);
    root.querySelector<HTMLButtonElement>('button[aria-label="Edit expression · Second question · 1"]')!.click();
    fixture.detectChanges();
    expect(root.ownerDocument.activeElement?.textContent).toContain('Condition expression');
    const tree = root.querySelector('app-aq-branch-expression-editor')!;
    const [outer, inner] = tree.querySelectorAll('select');
    outer.value = 'any';
    outer.dispatchEvent(new Event('change'));
    fixture.detectChanges();
    inner.value = 'all';
    inner.dispatchEvent(new Event('change'));
    fixture.detectChanges();

    const groupButtons = [...tree.querySelectorAll('button')].filter(button => button.textContent?.trim() === 'Add comparison here');
    groupButtons[0].click();
    fixture.detectChanges();
    expect((root.ownerDocument.activeElement as HTMLSelectElement).value).toBe('b');
    select('Comparison question', 'a');
    click('Add comparison to group');
    expect(fixture.componentInstance.hasUnsavedChanges()).toBe(true);
    click('Save expression');
    expect(save).toHaveBeenCalledExactlyOnceWith([firstRule, {
      ...original,
      transitions: [{
        ...original.transitions[0],
        condition: { kind: 'any', children: [{ kind: 'all', children: [condition('b'), condition('a')] }] },
      }],
    }]);
  });

  it('drops an unsaved expression when the saved revision changes without sending a candidate', () => {
    const { fixture, root, click, save } = setup([firstRule]);
    click('Edit expression');
    click('Wrap in a group');
    expect(fixture.componentInstance.hasUnsavedChanges()).toBe(true);
    fixture.componentRef.setInput('revision', 5);
    fixture.detectChanges();
    expect(root.querySelector('app-aq-branch-expression-editor')).toBeNull();
    expect(fixture.componentInstance.hasUnsavedChanges()).toBe(false);
    expect(save).not.toHaveBeenCalled();
  });

  it('rejects rewrites if the saved rule set changes at the same revision', () => {
    const { fixture, root, click, save } = setup([firstRule]);
    click('Edit expression');
    click('Wrap in a group');
    fixture.componentRef.setInput('rules', [{ ...firstRule }]);
    fixture.detectChanges();
    const button = [...root.querySelectorAll('button')].find(item => item.textContent?.trim() === 'Save expression');
    expect(button?.disabled).toBe(true);
    expect(root.textContent).toContain('The saved draft changed.');
    expect(save).not.toHaveBeenCalled();
  });

  it('reorders existing conditions without changing their predicates and destinations', () => {
    const secondTransition = { condition: condition('a', false), destination: { kind: 'complete' } as const };
    const rule = { ...firstRule, transitions: [...firstRule.transitions, secondTransition] };
    const { root, click, save } = setup([rule]);
    const actions = root.querySelector('details')!;
    actions.open = true;
    const up = [...actions.querySelectorAll('button')].find(button => button.textContent?.trim() === 'Move condition up');
    expect(up?.disabled).toBe(true);
    click('Move condition down');
    expect(save).toHaveBeenCalledExactlyOnceWith([{ ...rule, transitions: [secondTransition, ...firstRule.transitions] }]);
  });

  it('removes one condition only after confirmation and keeps the saved fallback', () => {
    const fallback = { kind: 'question', key: 'b' } as const;
    const { root, click, save } = setup([{ ...firstRule, fallback }]);
    root.querySelector('details')!.open = true;
    click('Remove condition');
    expect(root.textContent).toContain('Respondents who match this condition will follow the default path. Question · Second question');
    expect(save).not.toHaveBeenCalled();
    click('Confirm condition removal');
    expect(save).toHaveBeenCalledExactlyOnceWith([{ fieldKey: 'a', transitions: [], fallback }]);
  });

  it('reorders saved exact comparisons without converting their operands to numbers', () => {
    const exact = { kind: 'comparison', fieldKey: 'a', comparison: 'greaterThan', operand: { decimal: '9007199254740993.000000001' } };
    const first = { condition: exact, destination: { kind: 'section', key: 'feedback' } as const };
    const second = { condition: { kind: 'comparison', fieldKey: 'a', comparison: 'isAbsent' }, destination: { kind: 'complete' } as const };
    const rule = { fieldKey: 'a', transitions: [first, second] };
    const { root, click, save } = setup([rule], [{ ...a, type: 'number' }, b, c]);
    expect(root.textContent).toContain(exact.operand.decimal);
    root.querySelector('details')!.open = true;
    click('Move condition down');
    expect(save).toHaveBeenCalledExactlyOnceWith([{ ...rule, transitions: [second, first] }]);
  });

  it('keeps ordering disabled when a stored decimal cannot be round-tripped exactly', () => {
    const numericRule: AqDraftBranchRule = {
      fieldKey: 'a', transitions: [{
        condition: { ...condition('a'), operand: 0.12345678901234568 },
        destination: { kind: 'section', key: 'feedback' },
      }, {
        condition: { kind: 'comparison', fieldKey: 'a', comparison: 'isAbsent' },
        destination: { kind: 'complete' },
      }],
    };
    const { root, save } = setup([numericRule], [{ ...a, type: 'number' }, b, c]);
    const controls = [...root.querySelectorAll('details')];
    const downs = controls.map(details => [...details.querySelectorAll('button')].find(button => button.textContent?.trim() === 'Move condition down'));
    expect(downs.every(button => button?.disabled)).toBe(true);
    expect(save).not.toHaveBeenCalled();
  });

  it('clears pending condition removal when the saved revision changes', () => {
    const { fixture, root, click, save } = setup([{ ...firstRule, fallback: { kind: 'question', key: 'b' } }]);
    root.querySelector('details')!.open = true;
    click('Remove condition');
    expect(root.textContent).toContain('Confirm condition removal');
    fixture.componentRef.setInput('revision', 5);
    fixture.detectChanges();
    expect(root.textContent).not.toContain('Confirm condition removal');
    expect(save).not.toHaveBeenCalled();
  });

  it('requires confirmation before removing routing from a source', () => {
    const { root, click, save } = setup([firstRule]);
    click('Remove routing from this question');
    expect(save).not.toHaveBeenCalled();
    expect(root.textContent).toContain('Removing this routing sends respondents to the next question in order.');
    click('Confirm removal');
    expect(save).toHaveBeenCalledExactlyOnceWith(null);
  });
});

describe('branch layout inspection', () => {
  it('detects missing, backward, and conditional dependency references', () => {
    const rules: AqDraftBranchRule[] = [firstRule, {
      fieldKey: 'c',
      transitions: [{
        condition: { kind: 'all', children: [condition('b'), condition('missing')] },
        destination: { kind: 'question', key: 'a' },
      }],
      fallback: { kind: 'section', key: 'missingSection' },
    }];
    expect(inspectBranchLayout(fields, rules)).toEqual([
      { kind: 'skippedDependency', fieldKey: 'c', relatedKey: 'b' },
      { kind: 'missingDependency', fieldKey: 'c', relatedKey: 'missing' },
      { kind: 'backward', fieldKey: 'c', relatedKey: 'a' },
      { kind: 'missingDestination', fieldKey: 'c', relatedKey: 'missingSection' },
    ]);
  });
});
