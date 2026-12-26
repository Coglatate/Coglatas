import type { CoglatasGanttContract, CoglatasGanttItem, CoglatasGanttScheduleEditIntent } from '../../contracts/coglatas-complex-adapter.contracts';
import { civilDate, type GanttDateWindow } from './gantt-civil-date';

export type GanttTaskMotion = 'start' | 'end' | 'move';

export interface GanttScheduleDateDraft {
  readonly id: string;
  start: Date;
  end: Date;
}

interface ActiveResize {
  readonly row: GanttScheduleDateDraft;
  readonly motion: GanttTaskMotion;
  readonly window: GanttDateWindow;
  readonly start: string;
  readonly end: string;
  readonly version: number;
}

export function canResizeGanttItem(contract: CoglatasGanttContract<object>, item: CoglatasGanttItem, parentIds: ReadonlySet<string>): boolean {
  return contract.presentation === 'desktop' && ['ready', 'degraded'].includes(contract.state)
    && !contract.readOnly && !contract.busyItemId && contract.permissions?.canEditSchedule === true
    && item.kind === 'task' && !item.progressIsDerived && !parentIds.has(item.taskId)
    && item.scheduleEditPermissions.canEditSchedule;
}

export function ganttParentIds(items: readonly CoglatasGanttItem[]): ReadonlySet<string> {
  return new Set(items.flatMap((item) => item.parentTaskId ? [item.parentTaskId] : []));
}

export class GanttTaskScheduleDrag {
  private gesture: ActiveResize | null = null;

  begin(contract: CoglatasGanttContract<object>, window: GanttDateWindow, row: GanttScheduleDateDraft, motion: GanttTaskMotion): boolean {
    if (this.gesture) {return false;}
    const item = eligibleTask(contract, window, row.id);
    if (!item || formatCivilDay(row.start) !== item.start || formatCivilDay(row.end) !== item.end) {return false;}
    this.gesture = { ...item, row, motion, window: { ...window } };
    return true;
  }

  end(contract: CoglatasGanttContract<object>, window: GanttDateWindow, row: GanttScheduleDateDraft): CoglatasGanttScheduleEditIntent | null {
    const gesture = this.gesture;
    if (!gesture || gesture.row !== row) {return null;}
    this.gesture = null;

    if (window.start !== gesture.window.start || window.end !== gesture.window.end) {return null;}
    const item = eligibleTask(contract, window, row.id);
    const proposedStart = formatCivilDay(row.start);
    const proposedEnd = formatCivilDay(row.end);
    if (!item || item.version !== gesture.version || item.start !== gesture.start || item.end !== gesture.end
      || !proposedStart || !proposedEnd || proposedStart > proposedEnd
      || proposedStart < window.start || proposedEnd > window.end) {return null;}

    const startOffset = dayDifference(gesture.start, proposedStart);
    const endOffset = dayDifference(gesture.end, proposedEnd);
    const matchesMotion = gesture.motion === 'start' ? endOffset === 0 && startOffset !== 0
      : gesture.motion === 'end' ? startOffset === 0 && endOffset !== 0
      : startOffset !== 0 && startOffset === endOffset;
    if (!matchesMotion) {return null;}

    return {
      kind: 'schedule', taskId: row.id, plannedStartDate: proposedStart, plannedEndDate: proposedEnd,
      milestoneDate: null, expectedVersion: gesture.version, source: 'pointer'
    };
  }

  cancel(): void { this.gesture = null; }
}

function eligibleTask(contract: CoglatasGanttContract<object>, window: GanttDateWindow, id: string) {
  const items = contract.scheduledItems ?? [];
  const item = items.find((candidate) => candidate.taskId === id);
  const parents = ganttParentIds([...items, ...(contract.unscheduledItems ?? []), ...(contract.canonicalMilestones ?? [])]);
  if (!item || !canResizeGanttItem(contract, item, parents)) {return null;}

  const start = item.plannedStartDate;
  const end = item.plannedEndDate;
  if (!start || !end || !civilDate(start) || !civilDate(end) || !civilDate(window.start) || !civilDate(window.end)
    || start > end || start < window.start || end > window.end) {return null;}
  return { start, end, version: item.version };
}

function dayDifference(before: string, after: string): number {
  const start = civilDate(before);
  const end = civilDate(after);
  return start && end ? end.ordinal - start.ordinal : Number.NaN;
}

function formatCivilDay(date: Date): string | null {
  if (Number.isNaN(date.getTime())) {return null;}
  const year = String(date.getFullYear()).padStart(4, '0');
  const month = String(date.getMonth() + 1).padStart(2, '0');
  const day = String(date.getDate()).padStart(2, '0');
  const valueAsDateOnly = `${year}-${month}-${day}`;
  return civilDate(valueAsDateOnly) ? valueAsDateOnly : null;
}
