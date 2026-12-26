import { GanttItemType, GanttLinkType, type GanttItem } from '@worktile/gantt';

import type { CoglatasGanttContract, CoglatasGanttItem } from '../../contracts/coglatas-complex-adapter.contracts';

const maximumItems = 500;
const maximumDependencies = 2_000;
const maximumWindowDays = 90;
const millisecondsPerDay = 86_400_000;
const visibleStates = new Set(['ready', 'empty', 'degraded', 'conflict', 'rollback']);

export interface WorktileDateWindow {
  readonly start: string;
  readonly end: string;
}

interface ChartWindow {
  readonly start: Date;
  readonly end: Date;
  readonly items: GanttItem[];
}

interface ProjectedItem {
  readonly row: GanttItem;
  readonly showsStart: boolean;
  readonly showsEnd: boolean;
}

export function projectWorktileChart(contract: CoglatasGanttContract<object>, window: WorktileDateWindow): ChartWindow | null {
  if (contract.presentation !== 'desktop' || !visibleStates.has(contract.state)) {return null;}
  if (!contract.scheduledItems && !contract.unscheduledItems && !contract.canonicalMilestones) {return null;}

  const start = civilDate(window.start);
  const end = civilDate(window.end);
  if (!start || !end || end.ordinal < start.ordinal || end.ordinal - start.ordinal >= maximumWindowDays) {return null;}

  const canonical = [...(contract.scheduledItems ?? []), ...(contract.unscheduledItems ?? []), ...(contract.canonicalMilestones ?? [])];
  if (canonical.length > maximumItems || (contract.dependencies?.length ?? 0) > maximumDependencies) {return null;}

  const projected = canonical.map((item) => ({ item, chart: projectItem(item, start, end) }));
  const rendered = new Map(projected.map(({ item, chart }) => [item.taskId, chart]));
  if (rendered.size !== canonical.length) {return null;}

  const roots: GanttItem[] = [];
  for (const { item, chart } of projected) {
    const parent = item.parentTaskId === null ? undefined : rendered.get(item.parentTaskId);
    if (parent) {parent.row.children?.push(chart.row);}
    else {roots.push(chart.row);}
  }

  for (const dependency of contract.dependencies ?? []) {
    if (dependency.type !== 'finishToStart') {continue;}
    const predecessor = rendered.get(dependency.predecessorTaskId);
    const successor = rendered.get(dependency.successorTaskId);
    if (predecessor?.showsEnd && successor?.showsStart) {
      predecessor.row.links?.push({ link: successor.row.id, type: GanttLinkType.fs });
    }
  }

  return { start: start.date, end: end.date, items: roots };
}

function projectItem(item: CoglatasGanttItem, windowStart: CivilDate, windowEnd: CivilDate): ProjectedItem {
  const row: GanttItem = {
    id: item.taskId,
    title: item.title,
    progress: item.progressPercent / 100,
    draggable: false,
    itemDraggable: false,
    linkable: false,
    type: GanttItemType.custom,
    expanded: true,
    children: [],
    links: []
  };
  const start = civilDate(item.kind === 'milestone' ? item.milestoneDate : item.plannedStartDate);
  const end = civilDate(item.kind === 'milestone' ? item.milestoneDate : item.plannedEndDate);
  if (!start || !end || start.ordinal > end.ordinal || end.ordinal < windowStart.ordinal || start.ordinal > windowEnd.ordinal) {
    return { row, showsStart: false, showsEnd: false };
  }

  const showsStart = start.ordinal >= windowStart.ordinal;
  const showsEnd = end.ordinal <= windowEnd.ordinal;
  return {
    row: {
      ...row,
      start: showsStart ? start.date : new Date(windowStart.date.getTime()),
      end: showsEnd ? end.date : new Date(windowEnd.date.getTime()),
      type: item.kind === 'milestone' ? GanttItemType.custom : GanttItemType.bar
    },
    showsStart,
    showsEnd
  };
}

interface CivilDate {
  readonly date: Date;
  readonly ordinal: number;
}

function civilDate(value: string | null): CivilDate | null {
  const parts = value?.match(/^(\d{4})-(\d{2})-(\d{2})$/u);
  if (!parts) {return null;}
  const year = Number(parts[1]);
  const month = Number(parts[2]) - 1;
  const day = Number(parts[3]);
  const date = new Date(0);
  date.setFullYear(year, month, day);
  date.setHours(0, 0, 0, 0);
  if (year < 1 || date.getFullYear() !== year || date.getMonth() !== month || date.getDate() !== day) {return null;}

  const utc = new Date(0);
  utc.setUTCFullYear(year, month, day);
  return { date, ordinal: utc.getTime() / millisecondsPerDay };
}
