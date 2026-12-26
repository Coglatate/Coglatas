import { GanttItemType, GanttLinkType, type GanttItem } from '@worktile/gantt';

import type { CoglatasGanttContract, CoglatasGanttItem } from '../../contracts/coglatas-complex-adapter.contracts';
import { civilDate, type CivilDate, type WorktileDateWindow } from './worktile-gantt-civil-date';
import { canResizeWorktileItem, worktileParentIds } from './worktile-gantt-resize';

const maximumItems = 500;
const maximumDependencies = 2_000;
const maximumWindowDays = 90;
const visibleStates = new Set(['ready', 'empty', 'degraded', 'conflict', 'rollback']);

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

  const parents = worktileParentIds(canonical);
  const projected = canonical.map((item) => ({ item, chart: projectItem(item, start, end, canResizeWorktileItem(contract, item, parents)) }));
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

function projectItem(item: CoglatasGanttItem, windowStart: CivilDate, windowEnd: CivilDate, canResize: boolean): ProjectedItem {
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
      draggable: canResize && showsStart && showsEnd,
      start: showsStart ? start.date : new Date(windowStart.date.getTime()),
      end: showsEnd ? end.date : new Date(windowEnd.date.getTime()),
      type: item.kind === 'milestone' ? GanttItemType.custom : GanttItemType.bar
    },
    showsStart,
    showsEnd
  };
}
