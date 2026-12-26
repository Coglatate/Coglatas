import { GanttLinkType } from '@worktile/gantt';

import type { CoglatasGanttContract, CoglatasGanttDependency, CoglatasGanttItem } from '../../contracts/coglatas-complex-adapter.contracts';
import { projectWorktileChart } from './worktile-gantt-projection';

const window = { start: '2031-03-01', end: '2031-03-31' };
const permissions = { canEditSchedule: true, canEditProgress: true, canManageDependencies: true, canClearSchedule: true, canOpen: true };
const contract: CoglatasGanttContract<object> = {
  ariaLabel: 'Schedule', presentation: 'desktop', state: 'ready', timezone: 'Asia/Tokyo',
  tasks: [], taskIdentity: () => '', taskLabel: () => '', milestones: [], readOnly: false, permissions
};

function task(taskId: string, changes: Partial<CoglatasGanttItem> = {}): CoglatasGanttItem {
  return Object.freeze({
    taskId, title: taskId, kind: 'task', parentTaskId: null, milestoneId: null,
    plannedStartDate: '2031-03-02', plannedEndDate: '2031-03-10', milestoneDate: null,
    progressPercent: 50, progressIsDerived: false, workflowStageId: null, workflowStageName: null,
    stageCategory: 'inProgress', priority: 'medium', isBlocked: false, primaryAssignee: null,
    version: 5, scheduleEditPermissions: permissions, warnings: [], ...changes
  });
}

function dependency(target: string, type: CoglatasGanttDependency['type'] = 'finishToStart'): CoglatasGanttDependency {
  return Object.freeze({
    dependencyId: target, predecessorTaskId: 'parent', successorTaskId: target,
    type, editable: true, version: 1, warnings: []
  });
}

describe('Worktile Gantt visual projection', () => {
  it('preserves hierarchy and keeps partial, unscheduled and out-of-window rows inert', () => {
    const parent = task('parent', { plannedStartDate: '2031-02-01' });
    const partial = task('partial', { parentTaskId: parent.taskId, plannedEndDate: null });
    const unscheduled = task('unscheduled', { parentTaskId: parent.taskId, plannedStartDate: null, plannedEndDate: null });
    const outside = task('outside', { plannedStartDate: '2031-04-01', plannedEndDate: '2031-04-15' });

    const chart = projectWorktileChart({ ...contract, scheduledItems: [parent, partial, outside], unscheduledItems: [unscheduled] }, window);

    expect(chart?.items.map((row) => row.id)).toEqual(['parent', 'outside']);
    expect(chart?.items[0]).toMatchObject({ id: 'parent', start: new Date(2031, 2, 1), progress: 0.5 });
    const inertRows = [...(chart?.items[0].children ?? []), chart?.items[1]];
    expect(inertRows.map((row) => row?.id)).toEqual(['partial', 'unscheduled', 'outside']);
    expect(inertRows.every((row) => row?.type === 'custom' && row.start === undefined && row.end === undefined)).toBe(true);
    expect(inertRows.every((row) => row?.draggable === false && row?.linkable === false)).toBe(true);
    expect(parent.plannedStartDate).toBe('2031-02-01');
  });

  it('renders a dated milestone and copies only finish-to-start links with plotted endpoints', () => {
    const milestone = task('release', { kind: 'milestone', milestoneDate: '2031-03-20', plannedStartDate: null, plannedEndDate: null });
    const chart = projectWorktileChart({
      ...contract,
      scheduledItems: [task('parent', { progressIsDerived: true }), task('child'), task('legacy'), task('partial', { plannedStartDate: null }),
        task('clipped', { plannedStartDate: '2031-02-27' })],
      canonicalMilestones: [milestone],
      dependencies: [dependency('child'), dependency('legacy', 'startToStart'), dependency('partial'), dependency('clipped')]
    }, window);

    expect(chart?.items[0]).toMatchObject({ draggable: false, itemDraggable: false, linkable: false, links: [{ link: 'child', type: GanttLinkType.fs }] });
    expect(chart?.items[1]).toMatchObject({ draggable: true, itemDraggable: false, linkable: false });
    const renderedMilestone = chart?.items.at(-1);
    expect(renderedMilestone).toMatchObject({ type: 'custom', start: new Date(2031, 2, 20), end: new Date(2031, 2, 20) });
    if (renderedMilestone) {renderedMilestone.start = new Date(2031, 2, 21);}
    expect(milestone.milestoneDate).toBe('2031-03-20');
  });

  it('suppresses denied or narrow output and refuses invalid or overlong windows', () => {
    const input = { ...contract, scheduledItems: [task('parent')] };
    expect(projectWorktileChart(contract, window)).toBeNull();
    expect(projectWorktileChart({ ...input, state: 'permission-denied' }, window)).toBeNull();
    expect(projectWorktileChart({ ...input, presentation: 'narrow' }, window)).toBeNull();
    expect(projectWorktileChart(input, { start: '2031-02-29', end: '2031-03-31' })).toBeNull();
    expect(projectWorktileChart(input, { start: '2031-01-01', end: '2031-04-01' })).toBeNull();
  });

  it('preserves the maximum bounded projection and refuses larger inputs', () => {
    const items = Array.from({ length: 500 }, (_, index) => task(`row-${index}`));
    const dependencies = Array.from({ length: 2_000 }, (_, index): CoglatasGanttDependency => {
      const predecessor = Math.floor(index / 5);
      return {
        ...dependency(`row-${predecessor + (index % 5) + 1}`),
        dependencyId: `dependency-${index}`,
        predecessorTaskId: `row-${predecessor}`
      };
    });
    const input = { ...contract, scheduledItems: items, dependencies };
    const chart = projectWorktileChart(input, window);

    expect(chart?.items).toHaveLength(500);
    expect(chart?.items.flatMap((item) => item.links ?? [])).toHaveLength(2_000);
    expect(projectWorktileChart({ ...input, scheduledItems: [...items, task('overflow')] }, window)).toBeNull();
    expect(projectWorktileChart({ ...input, dependencies: [...dependencies, dependency('overflow')] }, window)).toBeNull();
  });
});
