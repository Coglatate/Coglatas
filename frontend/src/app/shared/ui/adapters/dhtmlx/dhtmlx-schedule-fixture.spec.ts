import { TestBed } from '@angular/core/testing';
import { Gantt } from 'dhtmlx-gantt';

import type { CoglatasGanttContract, CoglatasGanttItem } from '../../contracts/coglatas-complex-adapter.contracts';
import { DhtmlxScheduleFixtureComponent } from './dhtmlx-schedule-fixture';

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

describe('DHTMLX runtime failure boundary', () => {
  it.each(['instance', 'init', 'parse'] as const)('latches a %s failure and releases the partial chart', async (failure) => {
    const fixture = TestBed.createComponent(DhtmlxScheduleFixtureComponent);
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
