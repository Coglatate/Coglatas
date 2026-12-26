import type { CoglatasGanttContract, CoglatasGanttEditIntent, CoglatasGanttItem } from '../../contracts/coglatas-complex-adapter.contracts';
import { civilDate, civilDayAt, type GanttDateWindow } from './gantt-civil-date';
import { canPointEditGanttItem, GanttChartPointerEdit, type GanttChartPointerAction } from './gantt-chart-pointer';
import { canResizeGanttItem, GanttTaskScheduleDrag, type GanttTaskMotion, type GanttScheduleDateDraft } from './gantt-task-schedule-drag';

export type DhtmlxPointerAction = GanttTaskMotion | GanttChartPointerAction;

interface DhtmlxPointerStart {
  readonly taskId: string;
  readonly action: DhtmlxPointerAction;
  readonly clientX: number;
  readonly pixels: number;
}

interface CapturedScheduleMotion {
  readonly action: GanttTaskMotion;
  readonly clientX: number;
  readonly dayWidth: number;
  readonly startOrdinal: number;
  readonly endOrdinal: number;
  readonly draft: GanttScheduleDateDraft;
}

export function dhtmlxPointerAffordances(contract: CoglatasGanttContract<object>, item: CoglatasGanttItem,
  parents: ReadonlySet<string>, window: GanttDateWindow): string {
  const start = item.kind === 'milestone' ? item.milestoneDate : item.plannedStartDate;
  const end = item.kind === 'milestone' ? item.milestoneDate : item.plannedEndDate;
  if (!start || !end || start < window.start || end > window.end || end < start || !civilDate(start) || !civilDate(end)) {return '';}
  if (item.kind === 'milestone') {
    return canPointEditGanttItem(contract, item, parents, 'milestone') ? 'coglatas-dh-milestone' : '';
  }
  const classes = [];
  if (canResizeGanttItem(contract, item, parents)) {classes.push('coglatas-dh-schedule');}
  if (canPointEditGanttItem(contract, item, parents, 'progress')) {classes.push('coglatas-dh-progress');}
  return classes.join(' ');
}

export class DhtmlxPointerGesture {
  private readonly pointer = new GanttChartPointerEdit();
  private readonly taskMotion = new GanttTaskScheduleDrag();
  private activeAction: DhtmlxPointerAction | null = null;
  private schedule: CapturedScheduleMotion | null = null;

  begin(contract: CoglatasGanttContract<object>, window: GanttDateWindow, start: DhtmlxPointerStart): boolean {
    if (this.activeAction || !Number.isFinite(start.clientX) || !Number.isFinite(start.pixels) || start.pixels <= 0) {return false;}
    if (start.action === 'progress' || start.action === 'milestone') {
      if (!this.pointer.begin(contract, window, { ...start, action: start.action })) {return false;}
    } else {
      const item = contract.scheduledItems?.find((row) => row.taskId === start.taskId);
      const startDay = civilDate(item?.plannedStartDate ?? null);
      const endDay = civilDate(item?.plannedEndDate ?? null);
      if (!startDay || !endDay) {return false;}
      const draft = { id: start.taskId, start: startDay.date, end: endDay.date };
      if (!this.taskMotion.begin(contract, window, draft, start.action)) {return false;}
      this.schedule = { action: start.action, clientX: start.clientX, dayWidth: start.pixels,
        startOrdinal: startDay.ordinal, endOrdinal: endDay.ordinal, draft };
    }
    this.activeAction = start.action;
    return true;
  }

  end(contract: CoglatasGanttContract<object>, window: GanttDateWindow, clientX: number): CoglatasGanttEditIntent | null {
    if (!this.activeAction || !Number.isFinite(clientX)) {
      this.cancel();
      return null;
    }
    if (this.activeAction === 'milestone' || this.activeAction === 'progress') {
      this.activeAction = null;
      return this.pointer.end(contract, window, clientX);
    }
    const schedule = this.schedule;
    this.schedule = null;
    this.activeAction = null;
    if (!schedule) {
      this.taskMotion.cancel();
      return null;
    }
    const delta = Math.round((clientX - schedule.clientX) / schedule.dayWidth);
    const start = civilDate(civilDayAt(schedule.startOrdinal + (schedule.action === 'end' ? 0 : delta)));
    const end = civilDate(civilDayAt(schedule.endOrdinal + (schedule.action === 'start' ? 0 : delta)));
    if (!start || !end) {
      this.taskMotion.cancel();
      return null;
    }
    schedule.draft.start = start.date;
    schedule.draft.end = end.date;
    return this.taskMotion.end(contract, window, schedule.draft);
  }

  cancel(): void {
    this.activeAction = null;
    this.schedule = null;
    this.pointer.cancel();
    this.taskMotion.cancel();
  }
}

export interface DhtmlxCivilAxis {
  readonly anchorIndex: number;
  readonly positions: readonly number[];
}

export function dhtmlxCivilAxis(window: GanttDateWindow, anchor: string, position: (date: Date) => number): DhtmlxCivilAxis | null {
  const start = civilDate(window.start);
  const end = civilDate(window.end);
  const anchorDay = civilDate(anchor);
  if (!start || !end || !anchorDay || end.ordinal < start.ordinal || end.ordinal - start.ordinal >= 60) {return null;}
  const anchorIndex = anchorDay.ordinal - start.ordinal;
  const positions: number[] = [];
  for (let day = start.ordinal; day <= end.ordinal + 1; day++) {
    const date = civilDate(civilDayAt(day));
    if (!date) {return null;}
    const x = position(date.date);
    if (!Number.isFinite(x) || x < 0 || (positions.length && x <= positions[positions.length - 1])) {return null;}
    positions.push(x);
  }
  return anchorIndex >= 0 && anchorIndex < positions.length ? { anchorIndex, positions } : null;
}

export function dhtmlxCivilDragDays(axis: DhtmlxCivilAxis, deltaPixels: number): number | null {
  if (!Number.isFinite(deltaPixels)) {return null;}
  const position = axis.positions[axis.anchorIndex] + deltaPixels;
  if (position < axis.positions[0] || position > axis.positions[axis.positions.length - 1]) {return null;}
  for (let index = 1; index < axis.positions.length; index++) {
    const midpoint = (axis.positions[index - 1] + axis.positions[index]) / 2;
    if (position < midpoint) {return index - 1 - axis.anchorIndex;}
  }
  return axis.positions.length - 1 - axis.anchorIndex;
}
