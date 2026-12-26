import type { CoglatasGanttContract, CoglatasGanttEditIntent, CoglatasGanttItem } from '../../contracts/coglatas-complex-adapter.contracts';
import { civilDate, civilDayAt, type GanttDateWindow } from './gantt-civil-date';
import { ganttParentIds } from './gantt-task-schedule-drag';

export type GanttChartPointerAction = 'progress' | 'milestone';

interface PointerStart {
  readonly taskId: string;
  readonly action: GanttChartPointerAction;
  readonly clientX: number;
  readonly pixels: number;
}

interface ActivePointerEdit extends PointerStart {
  readonly item: CoglatasGanttItem;
  readonly window: GanttDateWindow;
}

export function canPointEditGanttItem(contract: CoglatasGanttContract<object>, item: CoglatasGanttItem,
  parents: ReadonlySet<string>, action: GanttChartPointerAction): boolean {
  if (contract.presentation !== 'desktop' || (contract.state !== 'ready' && contract.state !== 'degraded')
    || contract.readOnly || contract.busyItemId || item.progressIsDerived || parents.has(item.taskId)) {return false;}

  return action === 'progress'
    ? item.kind === 'task' && contract.permissions?.canEditProgress === true && item.scheduleEditPermissions.canEditProgress
    : item.kind === 'milestone' && contract.permissions?.canEditSchedule === true && item.scheduleEditPermissions.canEditSchedule;
}

export class GanttChartPointerEdit {
  private gesture: ActivePointerEdit | null = null;

  begin(contract: CoglatasGanttContract<object>, window: GanttDateWindow, start: PointerStart): boolean {
    if (this.gesture || !Number.isFinite(start.clientX) || !Number.isFinite(start.pixels) || start.pixels <= 0) {return false;}
    const item = eligibleItem(contract, window, start.taskId, start.action);
    if (!item) {return false;}
    this.gesture = { ...start, item, window: { ...window } };
    return true;
  }

  end(contract: CoglatasGanttContract<object>, window: GanttDateWindow, clientX: number): CoglatasGanttEditIntent | null {
    const gesture = this.gesture;
    this.cancel();
    if (!gesture || !Number.isFinite(clientX) || gesture.window.start !== window.start || gesture.window.end !== window.end) {return null;}
    const item = eligibleItem(contract, window, gesture.taskId, gesture.action);
    if (!item || item.version !== gesture.item.version || item.progressPercent !== gesture.item.progressPercent
      || item.milestoneDate !== gesture.item.milestoneDate || item.plannedStartDate !== gesture.item.plannedStartDate
      || item.plannedEndDate !== gesture.item.plannedEndDate) {return null;}

    const offset = (clientX - gesture.clientX) / gesture.pixels;
    const identity = { taskId: item.taskId, expectedVersion: gesture.item.version, source: 'pointer' } as const;
    if (gesture.action === 'progress') {
      const progressPercent = Math.max(0, Math.min(100, Math.round(gesture.item.progressPercent + offset * 100)));
      return progressPercent === item.progressPercent ? null : { kind: 'progress', ...identity, progressPercent };
    }

    const date = civilDate(gesture.item.milestoneDate);
    const milestoneDate = date && civilDayAt(date.ordinal + Math.round(offset));
    return milestoneDate && milestoneDate !== item.milestoneDate && milestoneDate >= window.start && milestoneDate <= window.end
      ? { kind: 'schedule', ...identity, plannedStartDate: null, plannedEndDate: null, milestoneDate }
      : null;
  }

  cancel(): void { this.gesture = null; }
}

function eligibleItem(contract: CoglatasGanttContract<object>, window: GanttDateWindow, taskId: string,
  action: GanttChartPointerAction): CoglatasGanttItem | null {
  const tasks = contract.scheduledItems ?? [];
  const milestones = contract.canonicalMilestones ?? [];
  const item = (action === 'progress' ? tasks : milestones).find((candidate) => candidate.taskId === taskId);
  const parentIds = ganttParentIds([...tasks, ...(contract.unscheduledItems ?? []), ...milestones]);
  if (!item || !canPointEditGanttItem(contract, item, parentIds, action)) {return null;}
  const start = action === 'milestone' ? item.milestoneDate : item.plannedStartDate;
  const end = action === 'milestone' ? item.milestoneDate : item.plannedEndDate;
  return start && end && civilDate(start) && civilDate(end) && start >= window.start && end <= window.end && start <= end
    ? item : null;
}
