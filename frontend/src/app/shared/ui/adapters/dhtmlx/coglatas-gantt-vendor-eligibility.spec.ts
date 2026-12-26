import { TestBed } from '@angular/core/testing';
import { By } from '@angular/platform-browser';

import {
  CoglatasGanttContract,
  CoglatasGanttItem
} from '../../contracts/coglatas-complex-adapter.contracts';
import { CoglatasGanttComponent } from '../syncfusion/coglatas-adapter-shells.components';
import { DhtmlxGanttComponent } from './dhtmlx-gantt.component';

vi.mock('dhtmlx-gantt', () => ({ Gantt: { getGanttInstance: vi.fn() }, escapeHTML: (title: string) => title }));

describe('CoglatasGanttComponent vendor eligibility', () => {
  beforeEach(async () => {
    await TestBed.configureTestingModule({ imports: [CoglatasGanttComponent] }).compileComponents();
  });

  afterEach(() => {
    vi.restoreAllMocks();
    TestBed.resetTestingModule();
  });

  it('keeps the desktop visual timeline eligible for an empty canonical snapshot', () => {
    const fixture = TestBed.createComponent(CoglatasGanttComponent);
    fixture.componentInstance.presentation = 'desktop';
    fixture.componentInstance.state = 'empty';
    fixture.componentInstance.contract = ganttContract();

    expect(fixture.componentInstance.vendorEligible).toBe(true);
  });

  it('keeps the desktop visual timeline eligible when every Task is unscheduled', () => {
    const fixture = TestBed.createComponent(CoglatasGanttComponent);
    fixture.componentInstance.presentation = 'desktop';
    fixture.componentInstance.state = 'ready';
    fixture.componentInstance.contract = ganttContract([unscheduledTask()]);

    expect(fixture.componentInstance.vendorEligible).toBe(true);
  });

  it('does not load the visual timeline for narrow presentation', () => {
    const fixture = TestBed.createComponent(CoglatasGanttComponent);
    fixture.componentInstance.presentation = 'narrow';
    fixture.componentInstance.state = 'ready';
    fixture.componentInstance.contract = ganttContract([unscheduledTask()]);

    expect(fixture.componentInstance.vendorEligible).toBe(false);
  });

  it('keeps a failed visual stylesheet on fallback across contract updates and retries after leaving desktop', async () => {
    const task = unscheduledTask();
    const permissions = { ...task.scheduleEditPermissions, canEditSchedule: true };
    const item = { ...task, scheduleEditPermissions: permissions };
    const contract = { ...ganttContract([item]), readOnly: false, permissions };
    const fixture = TestBed.createComponent(CoglatasGanttComponent);
    fixture.componentRef.setInput('contract', contract);
    const failed = vi.fn(() => {
      fixture.componentRef.setInput('state', 'degraded');
      fixture.componentRef.setInput('contract', { ...contract, state: 'degraded' });
    });
    fixture.componentInstance.vendorFailed.subscribe(failed);
    fixture.detectChanges();

    const firstStyle = await vi.waitFor(() => {
      const link = document.head.querySelector('link[href$="dhtmlx-chart.css"]');
      expect(link).not.toBeNull();
      return link!;
    });
    firstStyle.dispatchEvent(new Event('error'));
    await vi.waitFor(() => expect(failed).toHaveBeenCalledTimes(1));
    fixture.detectChanges();
    expect(fixture.nativeElement.querySelector('[data-testid="coglatas-gantt-vendor-error"]')).not.toBeNull();
    expect(fixture.nativeElement.querySelector('.coglatas-gantt__visual')).toBeNull();

    fixture.componentInstance.openSchedule(item, new Event('click'));
    fixture.componentRef.setInput('contract', { ...contract, state: 'degraded', feedback: 'Schedule refreshed' });
    fixture.detectChanges();
    await fixture.whenStable();
    expect(fixture.nativeElement.querySelector('[role="dialog"] form')).not.toBeNull();
    expect(firstStyle.isConnected).toBe(false);
    expect(document.head.querySelector('link[href$="dhtmlx-chart.css"]')).toBeNull();
    expect(failed).toHaveBeenCalledTimes(1);

    fixture.componentInstance.cancelEditor();
    fixture.componentRef.setInput('presentation', 'narrow');
    fixture.detectChanges();
    expect(fixture.nativeElement.querySelector('[data-testid="coglatas-gantt-vendor-error"]')).toBeNull();
    fixture.componentRef.setInput('presentation', 'desktop');
    fixture.detectChanges();
    await vi.waitFor(() => {
      const link = document.head.querySelector('link[href$="dhtmlx-chart.css"]');
      expect(link).not.toBeNull();
      expect(link).not.toBe(firstStyle);
    });
    expect(failed).toHaveBeenCalledTimes(1);
    expect(fixture.debugElement.query(By.directive(DhtmlxGanttComponent))).not.toBeNull();
  });

  it.each([false, true])('ends the pointer edit when narrowing with native editor open=%s', async (nativeEditorOpen) => {
    TestBed.overrideComponent(DhtmlxGanttComponent, { set: { template: '' } });
    const fixture = TestBed.createComponent(CoglatasGanttComponent);
    const baseContract = ganttContract();
    const task = unscheduledTask();
    const permissions = { ...task.scheduleEditPermissions, canEditSchedule: true };
    const item: CoglatasGanttItem = {
      ...task,
      title: 'Scheduled Task',
      plannedStartDate: '2026-12-23',
      plannedEndDate: '2026-12-26',
      scheduleEditPermissions: permissions
    };
    fixture.componentRef.setInput('contract', {
      ...baseContract,
      readOnly: false,
      scheduledItems: [item],
      permissions
    });
    fixture.componentRef.setInput('presentation', 'desktop');
    fixture.componentRef.setInput('state', 'ready');
    const interactions: boolean[] = [];
    const editRequested = vi.fn();
    fixture.componentInstance.interactionActiveChange.subscribe((active) => interactions.push(active));
    fixture.componentInstance.editRequested.subscribe(editRequested);
    fixture.detectChanges();

    const vendor = await vi.waitFor(() => {
      const element = fixture.debugElement.query(By.directive(DhtmlxGanttComponent));
      expect(element).not.toBeNull();
      return element.componentInstance as DhtmlxGanttComponent;
    });
    vendor.interactionActiveChange.emit(true);
    if (nativeEditorOpen) {fixture.componentInstance.openSchedule(item, new Event('click'));}
    expect(interactions).toEqual([true]);

    fixture.componentRef.setInput('presentation', 'narrow');
    fixture.detectChanges();
    await Promise.resolve();

    expect(fixture.debugElement.query(By.directive(DhtmlxGanttComponent))).toBeNull();
    if (nativeEditorOpen) {
      expect(fixture.componentInstance.activeEditor).toBe('schedule');
      expect(interactions).toEqual([true]);
      fixture.componentInstance.cancelEditor();
    }
    expect(interactions).toEqual([true, false]);
    expect(editRequested).not.toHaveBeenCalled();
  });
});

function ganttContract(unscheduledItems: readonly CoglatasGanttItem[] = []): CoglatasGanttContract<object> {
  return {
    ariaLabel: 'Canonical schedule',
    presentation: 'desktop',
    state: 'ready',
    tasks: [],
    taskIdentity: () => '',
    taskLabel: () => '',
    milestones: [],
    timezone: 'Asia/Tokyo',
    readOnly: true,
    scheduledItems: [],
    unscheduledItems,
    canonicalMilestones: [],
    dependencies: [],
    warnings: [],
    permissions: {
      canEditSchedule: false,
      canEditProgress: false,
      canManageDependencies: false,
      canClearSchedule: false,
      canOpen: true
    }
  };
}

function unscheduledTask(): CoglatasGanttItem {
  return {
    taskId: 'task-unscheduled',
    kind: 'task',
    parentTaskId: null,
    milestoneId: null,
    title: 'Unscheduled Task',
    plannedStartDate: null,
    plannedEndDate: null,
    milestoneDate: null,
    progressPercent: 0,
    progressIsDerived: false,
    workflowStageId: 'stage-todo',
    workflowStageName: 'Todo',
    stageCategory: 'todo',
    priority: 'medium',
    isBlocked: false,
    primaryAssignee: null,
    version: 1,
    scheduleEditPermissions: {
      canEditSchedule: false,
      canEditProgress: false,
      canManageDependencies: false,
      canClearSchedule: false,
      canOpen: true
    },
    warnings: []
  };
}
