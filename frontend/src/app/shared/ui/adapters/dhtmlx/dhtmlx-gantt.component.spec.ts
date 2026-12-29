import { TestBed } from '@angular/core/testing';
import { Gantt } from 'dhtmlx-gantt';

import type { CoglatasGanttContract, CoglatasGanttItem } from '../../contracts/coglatas-complex-adapter.contracts';
import { DhtmlxGanttComponent } from './dhtmlx-gantt.component';

vi.mock('dhtmlx-gantt', () => ({ Gantt: { getGanttInstance: vi.fn() }, escapeHTML: (title: string) => title }));

const permissions = { canEditSchedule: true, canEditProgress: true, canManageDependencies: true, canClearSchedule: true, canOpen: true };
const item: CoglatasGanttItem = {
  taskId: 'task', title: 'Scheduled task', kind: 'task', parentTaskId: null, milestoneId: null,
  plannedStartDate: '2026-11-29', plannedEndDate: '2026-12-04', milestoneDate: null, progressPercent: 10,
  progressIsDerived: false, workflowStageId: null, workflowStageName: null, stageCategory: 'inProgress',
  priority: 'medium', isBlocked: false, primaryAssignee: null, version: 1, scheduleEditPermissions: permissions, warnings: []
};
const contract: CoglatasGanttContract<object> = {
  ariaLabel: 'Schedule', presentation: 'desktop', state: 'ready', timezone: 'UTC', tasks: [],
  taskIdentity: () => '', taskLabel: () => '', milestones: [], readOnly: false, permissions, scheduledItems: [item]
};

describe('DHTMLX canonical projection', () => {
  it('preserves inclusive dates, hierarchy, unscheduled rows and read-only links', async () => {
    const gantt = {
      i18n: { setLocale: vi.fn() }, attachEvent: vi.fn(), templates: {}, config: {},
      init: vi.fn(), clearAll: vi.fn(), parse: vi.fn(), destructor: vi.fn(),
      batchUpdate: (update: () => void) => update()
    };
    vi.mocked(Gantt.getGanttInstance).mockReset().mockReturnValue(
      gantt as unknown as ReturnType<typeof Gantt.getGanttInstance>);
    const child: CoglatasGanttItem = { ...item, taskId: 'child', parentTaskId: 'task' };
    const unscheduled: CoglatasGanttItem = { ...item, taskId: 'unscheduled', plannedStartDate: null, plannedEndDate: null };
    const milestone: CoglatasGanttItem = {
      ...item, taskId: 'milestone', kind: 'milestone', milestoneId: 'milestone', milestoneDate: '2026-12-09',
      plannedStartDate: null, plannedEndDate: null
    };
    const dependency = { type: 'finishToStart' as const, editable: true, version: 1, warnings: [] };
    const fixture = TestBed.createComponent(DhtmlxGanttComponent);
    fixture.componentRef.setInput('contract', {
      ...contract, scheduledItems: [item, child], unscheduledItems: [unscheduled], canonicalMilestones: [milestone],
      dependencies: [
        { ...dependency, dependencyId: 'dated', predecessorTaskId: 'child', successorTaskId: 'milestone' },
        { ...dependency, dependencyId: 'undated', predecessorTaskId: 'task', successorTaskId: 'unscheduled' }
      ]
    });
    fixture.detectChanges();
    const stylesheet = document.head.querySelector('link[href$="dhtmlx-chart.css"]');
    expect(gantt.parse).not.toHaveBeenCalled();
    stylesheet!.dispatchEvent(new Event('load'));
    fixture.detectChanges();
    await fixture.whenStable();

    expect(gantt.parse).toHaveBeenCalledExactlyOnceWith({
      data: [
        expect.objectContaining({ id: 'task', type: 'task', readonly: true, start_date: new Date(2026, 10, 29), end_date: new Date(2026, 11, 5) }),
        expect.objectContaining({ id: 'child', parent: 'task', readonly: true }),
        expect.objectContaining({ id: 'unscheduled', unscheduled: true, readonly: true }),
        expect.objectContaining({ id: 'milestone', type: 'milestone', start_date: new Date(2026, 11, 9), end_date: new Date(2026, 11, 9) })
      ],
      links: [{ id: 'dated', source: 'child', target: 'milestone', type: '0', readonly: true }]
    });
    expect(gantt.config).toMatchObject({
      readonly: true, drag_move: false, drag_resize: false, drag_progress: false, drag_links: false, show_unscheduled: true
    });
    fixture.destroy();
    expect(gantt.destructor).toHaveBeenCalledOnce();
    expect(stylesheet!.isConnected).toBe(false);
  });
});

describe('DHTMLX runtime failure boundary', () => {
  it.each(['instance', 'init', 'parse'] as const)('latches a %s failure and releases the partial chart', async (failure) => {
    const fixture = TestBed.createComponent(DhtmlxGanttComponent);
    const failed = vi.fn();
    const edit = vi.fn();
    fixture.componentInstance.vendorFailed.subscribe(failed);
    fixture.componentInstance.editRequested.subscribe(edit);
    const gantt = {
      i18n: { setLocale: vi.fn() }, attachEvent: vi.fn(), templates: {}, config: {}, clearAll: vi.fn(),
      init: vi.fn((host: HTMLElement) => {
        host.append(document.createElement('canvas'));
        if (failure === 'init') {throw Error('Fixture init failed');}
      }),
      batchUpdate: (update: () => void) => update(),
      parse: vi.fn(() => {if (failure === 'parse') {throw Error('Fixture parse failed');}}),
      destructor: vi.fn(() => {throw Error('Partial instance cannot destroy itself');})
    };
    const getInstance = vi.mocked(Gantt.getGanttInstance).mockReset().mockImplementation(() => {
      if (failure === 'instance') {throw Error('Fixture factory failed');}
      return gantt as unknown as ReturnType<typeof Gantt.getGanttInstance>;
    });
    fixture.componentRef.setInput('contract', contract);
    fixture.detectChanges();
    const stylesheet = document.head.querySelector('link[href$="dhtmlx-chart.css"]');
    expect(stylesheet).not.toBeNull();
    stylesheet!.dispatchEvent(new Event('load'));
    fixture.detectChanges();
    await fixture.whenStable();
    expect(failed).toHaveBeenCalledTimes(1);
    expect(edit).not.toHaveBeenCalled();
    expect(getInstance).toHaveBeenCalledTimes(1);
    expect(gantt.destructor).toHaveBeenCalledTimes(failure === 'instance' ? 0 : 1);
    expect(fixture.nativeElement.querySelector('canvas')).toBeNull();

    fixture.componentRef.setInput('contract', { ...contract, state: 'degraded' });
    fixture.detectChanges();
    await fixture.whenStable();
    expect(failed).toHaveBeenCalledTimes(1);
    expect(getInstance).toHaveBeenCalledTimes(1);
    fixture.destroy();
    expect(stylesheet!.isConnected).toBe(false);
  });
});
