import type { CoglatasGanttContract, CoglatasGanttItem } from '../../contracts/coglatas-complex-adapter.contracts';
import { WorktileRightEndResize } from './worktile-gantt-resize';

const window = { start: '2031-03-01', end: '2031-03-31' };
const permissions = { canEditSchedule: true, canEditProgress: false, canManageDependencies: false, canClearSchedule: false, canOpen: true };
const task: CoglatasGanttItem = {
  taskId: 'schedule-task', title: 'Schedule task', kind: 'task', parentTaskId: null, milestoneId: null,
  plannedStartDate: '2031-03-12', plannedEndDate: '2031-03-15', milestoneDate: null,
  progressPercent: 40, progressIsDerived: false, workflowStageId: null, workflowStageName: null, stageCategory: 'inProgress',
  priority: 'medium', isBlocked: false, primaryAssignee: null, version: 7, scheduleEditPermissions: permissions, warnings: []
};
const contract: CoglatasGanttContract<object> = {
  ariaLabel: 'Canonical Schedule', presentation: 'desktop', state: 'ready', timezone: 'Asia/Tokyo',
  tasks: [], taskIdentity: () => '', taskLabel: () => '', milestones: [], readOnly: false, permissions, scheduledItems: [task]
};

function vendorRow(): { id: string; start: number | Date; end: number | Date } {
  return { id: task.taskId, start: new Date(2031, 2, 12), end: new Date(2031, 2, 15) };
}

describe('Worktile right-end resize intent', () => {
  it('captures one canonical date-only pointer proposal with the pre-gesture version', () => {
    const resize = new WorktileRightEndResize();
    const row = vendorRow();
    expect(resize.begin(contract, window, row)).toBe(true);
    row.end = new Date(2031, 2, 18).getTime() / 1000;

    expect(resize.end(contract, window, row)).toEqual({
      kind: 'schedule', taskId: 'schedule-task', plannedStartDate: '2031-03-12', plannedEndDate: '2031-03-18',
      milestoneDate: null, expectedVersion: 7, source: 'pointer'
    });
    expect(resize.active).toBe(false);
    expect(resize.end(contract, window, row)).toBeNull();
    expect(task.plannedEndDate).toBe('2031-03-15');
  });

  it('discards a cancelled gesture and ignores its late vendor event during a new gesture', () => {
    const resize = new WorktileRightEndResize();
    const cancelled = vendorRow();
    expect(resize.begin(contract, window, cancelled)).toBe(true);
    resize.cancel();
    expect(resize.active).toBe(false);
    cancelled.end = new Date(2031, 2, 18);
    expect(resize.end(contract, window, cancelled)).toBeNull();

    const next = vendorRow();
    expect(resize.begin(contract, window, next)).toBe(true);
    expect(resize.end(contract, window, cancelled)).toBeNull();
    expect(resize.active).toBe(true);
    next.end = new Date(2031, 2, 19);
    expect(resize.end(contract, window, next)?.plannedEndDate).toBe('2031-03-19');
  });

  it.each([
    { start: new Date(2031, 2, 13), end: new Date(2031, 2, 16) },
    { start: new Date(2031, 2, 12), end: new Date(2031, 2, 15) },
    { start: new Date(2031, 2, 12), end: new Date(2031, 2, 11) },
    { start: new Date(2031, 2, 12), end: new Date(2031, 3, 1) }
  ])('rejects movement, no change and dates outside the allowed resize span %o', ({ start, end }) => {
    const resize = new WorktileRightEndResize();
    const row = vendorRow();
    expect(resize.begin(contract, window, row)).toBe(true);
    row.start = start;
    row.end = end;
    expect(resize.end(contract, window, row)).toBeNull();
  });

  it('discards a stale version or changed projected permissions before completion', () => {
    const resize = new WorktileRightEndResize();
    const row = vendorRow();
    expect(resize.begin(contract, window, row)).toBe(true);
    row.end = new Date(2031, 2, 18);
    expect(resize.end({ ...contract, scheduledItems: [{ ...task, version: 8 }] }, window, row)).toBeNull();

    const next = vendorRow();
    expect(resize.begin(contract, window, next)).toBe(true);
    next.end = new Date(2031, 2, 18);
    expect(resize.end({ ...contract, readOnly: true }, window, next)).toBeNull();
  });

  it('permits entry only for writable leaf tasks with both dates in view', () => {
    const resize = new WorktileRightEndResize();
    const row = vendorRow();
    const leafCannotEdit = { ...task, scheduleEditPermissions: { ...permissions, canEditSchedule: false } };
    expect(resize.begin({ ...contract, readOnly: true }, window, row)).toBe(false);
    expect(resize.begin({ ...contract, presentation: 'narrow' }, window, row)).toBe(false);
    expect(resize.begin({ ...contract, state: 'permission-denied' }, window, row)).toBe(false);
    expect(resize.begin({ ...contract, busyItemId: 'other-task' }, window, row)).toBe(false);
    expect(resize.begin({ ...contract, scheduledItems: [leafCannotEdit] }, window, row)).toBe(false);
    expect(resize.begin({ ...contract, scheduledItems: [{ ...task, plannedEndDate: null }] }, window, row)).toBe(false);
    expect(resize.begin({ ...contract, unscheduledItems: [{ ...task, taskId: 'child', parentTaskId: task.taskId }] }, window, row)).toBe(false);
    expect(resize.begin(contract, { ...window, start: '2031-03-13' }, row)).toBe(false);
    expect(resize.active).toBe(false);
  });
});
