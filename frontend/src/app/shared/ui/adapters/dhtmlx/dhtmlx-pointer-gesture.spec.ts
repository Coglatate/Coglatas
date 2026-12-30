import type { CoglatasGanttContract, CoglatasGanttItem } from '../../contracts/coglatas-complex-adapter.contracts';
import { DhtmlxPointerGesture, dhtmlxCivilAxis, dhtmlxCivilDragDays, dhtmlxPointerAffordances } from './dhtmlx-pointer-gesture';

const permissions = { canEditSchedule: true, canEditProgress: true, canManageDependencies: true, canClearSchedule: true, canOpen: true };
const window = { start: '2032-02-28', end: '2032-04-15' };
const task: CoglatasGanttItem = {
  taskId: 'task', title: 'Leaf task', kind: 'task', parentTaskId: null, milestoneId: null,
  plannedStartDate: '2032-03-11', plannedEndDate: '2032-03-15', milestoneDate: null, progressPercent: 35,
  progressIsDerived: false, workflowStageId: null, workflowStageName: null, stageCategory: 'inProgress',
  priority: 'medium', isBlocked: false, primaryAssignee: null, version: 7, scheduleEditPermissions: permissions, warnings: []
};
const milestone: CoglatasGanttItem = {
  ...task, taskId: 'milestone', kind: 'milestone', plannedStartDate: null, plannedEndDate: null,
  milestoneDate: '2032-03-15', progressPercent: 0, version: 11
};
const contract: CoglatasGanttContract<object> = {
  ariaLabel: 'Schedule', presentation: 'desktop', state: 'ready', timezone: 'Asia/Tokyo', tasks: [],
  taskIdentity: () => '', taskLabel: () => '', milestones: [], readOnly: false, permissions,
  scheduledItems: [task], canonicalMilestones: [milestone]
};

describe('DHTMLX product-owned pointer gestures', () => {
  it.each([
    ['end', '2032-03-11', '2032-03-17'],
    ['start', '2032-03-13', '2032-03-15'],
    ['move', '2032-03-13', '2032-03-17']
  ] as const)('emits canonical civil dates for %s with the pre-gesture version', (action, plannedStartDate, plannedEndDate) => {
    const gesture = new DhtmlxPointerGesture();
    expect(gesture.begin(contract, window, { action, taskId: task.taskId, clientX: 0, pixels: 1 })).toBe(true);
    expect(gesture.end(contract, window, 2)).toEqual({
      kind: 'schedule', taskId: task.taskId, plannedStartDate, plannedEndDate, milestoneDate: null,
      expectedVersion: task.version, source: 'pointer'
    });
    expect(task.plannedStartDate).toBe('2032-03-11');
    expect(task.plannedEndDate).toBe('2032-03-15');
    expect(gesture.end(contract, window, 2)).toBeNull();
  });

  it('preserves independent leaf progress and dated milestone edit contracts', () => {
    const gesture = new DhtmlxPointerGesture();
    expect(gesture.begin(contract, window, { action: 'progress', taskId: task.taskId, clientX: 150, pixels: 200 })).toBe(true);
    expect(gesture.end(contract, window, 180)).toEqual({
      kind: 'progress', taskId: task.taskId, progressPercent: 50, expectedVersion: task.version, source: 'pointer'
    });
    expect(gesture.begin(contract, window, { action: 'milestone', taskId: milestone.taskId, clientX: 0, pixels: 1 })).toBe(true);
    expect(gesture.end(contract, window, -2)).toEqual({
      kind: 'schedule', taskId: milestone.taskId, plannedStartDate: null, plannedEndDate: null,
      milestoneDate: '2032-03-13', expectedVersion: milestone.version, source: 'pointer'
    });
  });

  it('cancels invalid, unauthorized, stale or changed-window proposals', () => {
    const gesture = new DhtmlxPointerGesture();
    const start = { action: 'end', taskId: task.taskId, clientX: 0, pixels: 1 } as const;
    expect(gesture.begin({ ...contract, readOnly: true }, window, start)).toBe(false);
    expect(gesture.begin(contract, window, { ...start, pixels: 0 })).toBe(false);
    expect(gesture.begin(contract, window, start)).toBe(true);
    expect(gesture.begin(contract, window, start)).toBe(false);
    gesture.cancel();
    expect(gesture.end(contract, window, 2)).toBeNull();
    expect(gesture.begin(contract, window, start)).toBe(true);
    expect(gesture.end({ ...contract, scheduledItems: [{ ...task, version: task.version + 1 }] }, window, 2)).toBeNull();
    expect(gesture.begin(contract, window, start)).toBe(true);
    expect(gesture.end({ ...contract, permissions: { ...permissions, canEditSchedule: false } }, window, 2)).toBeNull();
    expect(gesture.begin(contract, window, start)).toBe(true);
    expect(gesture.end(contract, { ...window, end: '2032-04-16' }, 2)).toBeNull();
  });

  it('only advertises authorized complete, in-window leaf and milestone affordances', () => {
    const noParents = new Set<string>();
    expect(dhtmlxPointerAffordances(contract, task, noParents, window)).toBe('coglatas-dh-schedule coglatas-dh-progress');
    expect(dhtmlxPointerAffordances(contract, milestone, noParents, window)).toBe('coglatas-dh-milestone');
    expect(dhtmlxPointerAffordances(contract, task, new Set([task.taskId]), window)).toBe('');
    expect(dhtmlxPointerAffordances(contract, { ...task, plannedEndDate: null }, noParents, window)).toBe('');
    expect(dhtmlxPointerAffordances(contract, { ...task, plannedEndDate: '2032-04-16' }, noParents, window)).toBe('');
    expect(dhtmlxPointerAffordances({ ...contract, readOnly: true }, milestone, noParents, window)).toBe('');
  });

  it('snaps actual rendered day positions rather than assuming uniform elapsed hours or pixels', () => {
    const positions = [0, 32, 90, 120];
    const map = dhtmlxCivilAxis({ start: '2032-02-28', end: '2032-03-01' }, '2032-02-29', () => positions.shift() ?? -1);
    expect(map).toEqual({ anchorIndex: 1, positions: [0, 32, 90, 120] });
    expect(map && dhtmlxCivilDragDays(map, 32)).toBe(1);
    expect(map && dhtmlxCivilDragDays(map, -30)).toBe(-1);
    expect(map && dhtmlxCivilDragDays(map, 90)).toBeNull();
    expect(dhtmlxCivilAxis(window, '2032-03-11', () => 0)).toBeNull();
  });
});
