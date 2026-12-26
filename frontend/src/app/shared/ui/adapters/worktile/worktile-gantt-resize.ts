import type { GanttItem } from '@worktile/gantt';

import type { CoglatasGanttContract, CoglatasGanttItem, CoglatasGanttScheduleEditIntent } from '../../contracts/coglatas-complex-adapter.contracts';
import { civilDate, type WorktileDateWindow } from './worktile-gantt-civil-date';

type ResizeRow = Pick<GanttItem, 'id' | 'start' | 'end'>;

interface ActiveResize {
  readonly row: ResizeRow;
  readonly window: WorktileDateWindow;
  readonly start: string;
  readonly end: string;
  readonly version: number;
}

export function canResizeWorktileItem(contract: CoglatasGanttContract<object>, item: CoglatasGanttItem, parentIds: ReadonlySet<string>): boolean {
  return contract.presentation === 'desktop' && ['ready', 'degraded'].includes(contract.state)
    && !contract.readOnly && !contract.busyItemId && contract.permissions?.canEditSchedule === true
    && item.kind === 'task' && !item.progressIsDerived && !parentIds.has(item.taskId)
    && item.scheduleEditPermissions.canEditSchedule;
}

export function worktileParentIds(items: readonly CoglatasGanttItem[]): ReadonlySet<string> {
  return new Set(items.flatMap((item) => item.parentTaskId ? [item.parentTaskId] : []));
}

export class WorktileRightEndResize {
  private gesture: ActiveResize | null = null;

  get active(): boolean { return this.gesture !== null; }

  begin(contract: CoglatasGanttContract<object>, window: WorktileDateWindow, row: ResizeRow): boolean {
    if (this.gesture) {return false;}
    const item = eligibleTask(contract, window, row.id);
    if (!item || formatVendorDay(row.start) !== item.start || formatVendorDay(row.end) !== item.end) {return false;}
    this.gesture = { ...item, row, window: { ...window } };
    return true;
  }

  end(contract: CoglatasGanttContract<object>, window: WorktileDateWindow, row: ResizeRow): CoglatasGanttScheduleEditIntent | null {
    const gesture = this.gesture;
    if (!gesture || gesture.row !== row) {return null;}
    this.gesture = null;

    if (window.start !== gesture.window.start || window.end !== gesture.window.end) {return null;}
    const item = eligibleTask(contract, window, row.id);
    const proposedEnd = formatVendorDay(row.end);
    if (!item || item.version !== gesture.version || item.start !== gesture.start || item.end !== gesture.end
      || formatVendorDay(row.start) !== gesture.start || !proposedEnd || proposedEnd === gesture.end
      || proposedEnd < gesture.start || proposedEnd > window.end) {return null;}

    return {
      kind: 'schedule', taskId: row.id, plannedStartDate: gesture.start, plannedEndDate: proposedEnd,
      milestoneDate: null, expectedVersion: gesture.version, source: 'pointer'
    };
  }

  cancel(): void { this.gesture = null; }
}

function eligibleTask(contract: CoglatasGanttContract<object>, window: WorktileDateWindow, id: string) {
  const items = contract.scheduledItems ?? [];
  const item = items.find((candidate) => candidate.taskId === id);
  const parents = worktileParentIds([...items, ...(contract.unscheduledItems ?? []), ...(contract.canonicalMilestones ?? [])]);
  if (!item || !canResizeWorktileItem(contract, item, parents)) {return null;}

  const start = item.plannedStartDate;
  const end = item.plannedEndDate;
  if (!start || !end || !civilDate(start) || !civilDate(end) || !civilDate(window.start) || !civilDate(window.end)
    || start > end || start < window.start || end > window.end) {return null;}
  return { start, end, version: item.version };
}

function formatVendorDay(value: number | Date | undefined): string | null {
  // Worktile writes Unix seconds to its mutable row after dragging.
  const date = typeof value === 'number' ? new Date(value * 1000) : value;
  if (!date || Number.isNaN(date.getTime())) {return null;}
  const year = String(date.getFullYear()).padStart(4, '0');
  const month = String(date.getMonth() + 1).padStart(2, '0');
  const day = String(date.getDate()).padStart(2, '0');
  const valueAsDateOnly = `${year}-${month}-${day}`;
  return civilDate(valueAsDateOnly) ? valueAsDateOnly : null;
}
