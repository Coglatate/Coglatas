import { DOCUMENT } from '@angular/common';
import { ChangeDetectionStrategy, Component, DestroyRef, ElementRef, computed, effect, inject, input, output, signal, viewChild } from '@angular/core';
import { Gantt, escapeHTML, type GanttStatic, type Link, type Task } from 'dhtmlx-gantt';

import { I18nService } from '../../../../core/i18n/i18n.service';
import { civilDate, civilDayAt, type GanttDateWindow } from './gantt-civil-date';
import type { CoglatasGanttContract, CoglatasGanttEditIntent } from '../../contracts/coglatas-complex-adapter.contracts';

import { ganttParentIds } from './gantt-task-schedule-drag';
import { dhtmlxCivilAxis, dhtmlxCivilDragDays, dhtmlxPointerAffordances, DhtmlxPointerGesture,
  type DhtmlxCivilAxis, type DhtmlxPointerAction } from './dhtmlx-pointer-gesture';

interface PointerCapture {
  readonly element: HTMLElement;
  readonly pointerId: number;
  readonly originX: number;
  readonly axis: DhtmlxCivilAxis | null;
  readonly scrollX: number;
  readonly scrollY: number;
}

const visibleStates = new Set(['ready', 'empty', 'degraded', 'conflict', 'rollback']);
const dependencyTypes = { finishToStart: '0', startToStart: '1', finishToFinish: '2', startToFinish: '3' } as const;

function projectChart(contract: CoglatasGanttContract<object>) {
  const items = [...(contract.scheduledItems ?? []), ...(contract.unscheduledItems ?? []), ...(contract.canonicalMilestones ?? [])];
  const dependencies = contract.dependencies ?? [];
  if (contract.presentation !== 'desktop' || !visibleStates.has(contract.state) || items.length > 500 || dependencies.length > 2_000) {
    return null;
  }

  const ids = new Set(items.map((item) => item.taskId));
  if (ids.size !== items.length) { return null; }

  let firstDay = Infinity;
  const timedIds = new Set<string>();
  const tasks = items.map((item): Task => {
    const milestone = item.kind === 'milestone';
    const start = civilDate(milestone ? item.milestoneDate : item.plannedStartDate);
    const end = civilDate(milestone ? item.milestoneDate : item.plannedEndDate);
    const task: Task = {
      id: item.taskId,
      text: escapeHTML(item.title),
      progress: item.progressPercent / 100,
      type: milestone ? 'milestone' : 'task',
      readonly: true,
      open: true
    };
    if (item.parentTaskId && item.parentTaskId !== item.taskId && ids.has(item.parentTaskId)) {
      task.parent = item.parentTaskId;
    }
    if (!start || !end || end.ordinal < start.ordinal) {
      task.unscheduled = true;
      return task;
    }

    timedIds.add(item.taskId);
    firstDay = Math.min(firstDay, start.ordinal);
    task.start_date = start.date;
    task.end_date = end.date;
    if (!milestone) { task.end_date.setDate(task.end_date.getDate() + 1); }
    return task;
  });

  const start = civilDate(civilDayAt(firstDay));
  const end = civilDate(civilDayAt(firstDay + 60));
  if (!start || !end) { return null; }
  const links = dependencies
    .filter((link) => timedIds.has(link.predecessorTaskId) && timedIds.has(link.successorTaskId))
    .map((link): Link => ({ id: link.dependencyId, source: link.predecessorTaskId, target: link.successorTaskId,
      type: dependencyTypes[link.type], readonly: true }));
  const window = { start: civilDayAt(firstDay), end: civilDayAt(firstDay + 59) };
  if (!window.start || !window.end) {return null;}
  const parents = ganttParentIds(items);
  const affordances = new Map(items.filter((item) => timedIds.has(item.taskId))
    .map((item) => [item.taskId, dhtmlxPointerAffordances(contract, item, parents, window)]));
  return { start: start.date, end: end.date, tasks, links, window, affordances };
}

@Component({
  selector: 'coglatas-dhtmlx-schedule-fixture',
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: {
    '(pointerdown)': 'beginPointer($event)',
    '(window:pointerup)': 'finishPointer($event)',
    '(window:pointercancel)': 'cancelPointerIfOwner($event)',
    '(lostpointercapture)': 'cancelPointerIfOwner($event)',
    '(window:blur)': 'cancelPointer()',
    '(window:resize)': 'cancelPointer()',
    '(document:keydown.escape)': 'cancelPointer()'
  },
  template: '<div #timeline class="dhtmlx-schedule-fixture" data-testid="dhtmlx-schedule-renderer" data-pointer-active="false" aria-hidden="true"></div>',
  styleUrl: './dhtmlx-schedule-fixture.scss'
})
export class DhtmlxScheduleFixtureComponent {
  readonly contract = input.required<CoglatasGanttContract<object>>();
  readonly editRequested = output<CoglatasGanttEditIntent>();
  readonly interactionActiveChange = output<boolean>();
  readonly vendorFailed = output<void>();
  private readonly timeline = viewChild<ElementRef<HTMLElement>>('timeline');
  private readonly stylesReady = signal(false);
  private readonly locale = inject(I18nService).locale;
  private readonly chartContract = computed(() => this.contract(), {
    equal: (previous, next) => previous.state === next.state && previous.presentation === next.presentation &&
      previous.readOnly === next.readOnly && previous.busyItemId === next.busyItemId &&
      previous.permissions?.canEditSchedule === next.permissions?.canEditSchedule &&
      previous.permissions?.canEditProgress === next.permissions?.canEditProgress &&
      previous.scheduledItems === next.scheduledItems && previous.unscheduledItems === next.unscheduledItems &&
      previous.canonicalMilestones === next.canonicalMilestones && previous.dependencies === next.dependencies
  });
  private gantt?: GanttStatic;
  private vendorFaulted = false;
  private readonly destroyRef = inject(DestroyRef);
  private readonly pointer = new DhtmlxPointerGesture();
  private capture: PointerCapture | null = null;
  private chartWindow: GanttDateWindow | null = null;
  private affordances = new Map<string, string>();

  constructor() {
    const document = inject(DOCUMENT);
    const stylesheet = document.createElement('link');
    const loaded = () => this.stylesReady.set(true);
    const failed = () => this.failVendor();
    stylesheet.rel = 'stylesheet';
    stylesheet.href = new URL('dhtmlx-chart.css', document.baseURI).href;
    stylesheet.addEventListener('load', loaded, { once: true });
    stylesheet.addEventListener('error', failed, { once: true });
    document.head.append(stylesheet);
    this.destroyRef.onDestroy(() => {
      stylesheet.removeEventListener('load', loaded);
      stylesheet.removeEventListener('error', failed);
      stylesheet.remove();
      this.clearChart();
    });

    effect(() => {
      const host = this.timeline()?.nativeElement;
      if (!host || this.vendorFaulted || !this.stylesReady()) { return; }
      const locale = this.locale();
      const contract = this.chartContract();
      try {
        this.renderChart(host, locale, contract);
      } catch {
        this.failVendor();
      }
    });
  }

  private renderChart(host: HTMLElement, locale: string, contract: CoglatasGanttContract<object>): void {
    const data = projectChart(contract);
    this.cancelPointer();
    if (!data) {
      this.clearChart();
      return;
    }

    this.chartWindow = data.window;
    this.affordances = data.affordances;
    const needsInit = !this.gantt;
    const gantt = this.gantt ??= Gantt.getGanttInstance();
    if (needsInit) {this.configureChart(gantt);}
    gantt.i18n.setLocale(locale === 'ja' ? 'jp' : 'en');
    gantt.config.columns = [{ name: 'text', label: locale === 'ja' ? 'タスク' : 'Task', width: '*', tree: true }];
    gantt.config.start_date = data.start;
    gantt.config.end_date = data.end;
    if (needsInit) {gantt.init(host);}
    gantt.batchUpdate(() => {
      gantt.clearAll();
      gantt.parse({ data: data.tasks, links: data.links });
    });
  }

  private failVendor(): void {
    if (this.vendorFaulted) {return;}
    this.vendorFaulted = true;
    try {
      this.clearChart();
    } catch {
      // A partially initialized instance can also throw during destruction.
      this.timeline()?.nativeElement.replaceChildren();
    }
    queueMicrotask(() => {
      if (!this.destroyRef.destroyed) {this.vendorFailed.emit();}
    });
  }

  beginPointer(event: PointerEvent): void {
    const { target } = event;
    const gantt = this.gantt;
    const window = this.chartWindow;
    if (this.capture || !event.isPrimary || event.button !== 0 || !gantt || !window || !(target instanceof HTMLElement)) {return;}
    const bar = target.closest<HTMLElement>('.gantt_task_line[task_id]');
    const taskId = bar?.getAttribute('task_id');
    if (!bar || !taskId || !gantt.isTaskExists(taskId)) {return;}
    const action = pointerAction(target, bar, event.clientX);
    if (!action) {return;}
    const contract = this.contract();
    const item = (action === 'milestone' ? contract.canonicalMilestones : contract.scheduledItems)?.find((row) => row.taskId === taskId);
    if (!item) {return;}
    const end = civilDate(item.plannedEndDate);
    const anchor = action === 'end' ? end && civilDayAt(end.ordinal + 1) : item.milestoneDate ?? item.plannedStartDate;
    const axis = action === 'progress' || !anchor ? null : dhtmlxCivilAxis(window, anchor, (date) => gantt.posFromDate(date));
    if (action !== 'progress' && !axis) {return;}
    const pixels = axis ? 1 : bar.getBoundingClientRect().width;
    if (!this.pointer.begin(contract, window, { taskId, action, clientX: axis ? 0 : event.clientX, pixels })) {return;}
    try { bar.setPointerCapture(event.pointerId); }
    catch {
      this.pointer.cancel();
      return;
    }
    event.preventDefault();
    event.stopPropagation();
    const scroll = gantt.getScrollState();
    this.capture = { element: bar, pointerId: event.pointerId, originX: event.clientX, axis,
      scrollX: scroll.x, scrollY: scroll.y };
    bar.dataset['coglatasPointerGesture'] = action;
    bar.addEventListener('pointermove', this.movePointer);
    this.timeline()?.nativeElement.setAttribute('data-pointer-active', 'true');
    this.interactionActiveChange.emit(true);
  }

  finishPointer(event: PointerEvent): void {
    const capture = this.capture;
    const gantt = this.gantt;
    const window = this.chartWindow;
    if (!capture || capture.pointerId !== event.pointerId || event.button !== 0) {return;}
    const scroll = gantt?.getScrollState();
    if (!window || !scroll || !capture.element.isConnected || scroll.x !== capture.scrollX || scroll.y !== capture.scrollY) {
      this.cancelPointer();
      return;
    }
    const position = capture.axis ? dhtmlxCivilDragDays(capture.axis, event.clientX - capture.originX) : event.clientX;
    const intent = position === null ? null : this.pointer.end(this.contract(), window, position);
    if (position === null) {this.pointer.cancel();}
    this.clearCapture();
    if (intent) {this.editRequested.emit(intent);}
    this.interactionActiveChange.emit(false);
  }

  cancelPointerIfOwner(event: PointerEvent): void {
    if (this.capture?.pointerId === event.pointerId) {this.cancelPointer();}
  }

  cancelPointer(): void {
    if (!this.capture) {return;}
    this.pointer.cancel();
    this.clearCapture();
    this.interactionActiveChange.emit(false);
  }

  private readonly movePointer = (event: PointerEvent): void => {
    const capture = this.capture;
    if (capture?.pointerId === event.pointerId) {
      capture.element.style.setProperty('--coglatas-dh-pointer-offset', `${event.clientX - capture.originX}px`);
    }
  };

  private clearCapture(): void {
    const capture = this.capture;
    this.capture = null;
    if (!capture) {return;}
    capture.element.removeEventListener('pointermove', this.movePointer);
    capture.element.style.removeProperty('--coglatas-dh-pointer-offset');
    delete capture.element.dataset['coglatasPointerGesture'];
    if (capture.element.hasPointerCapture(capture.pointerId)) {capture.element.releasePointerCapture(capture.pointerId);}
    this.timeline()?.nativeElement.setAttribute('data-pointer-active', 'false');
  }

  private configureChart(gantt: GanttStatic): void {
    gantt.config.readonly = true;
    gantt.config.drag_move = false;
    gantt.config.drag_resize = false;
    gantt.config.drag_progress = false;
    gantt.config.drag_links = false;
    gantt.config.autofit = false;
    gantt.config.fit_tasks = false;
    gantt.config.smart_rendering = true;
    gantt.config.show_unscheduled = true;
    gantt.config.grid_width = 270;
    gantt.config.min_column_width = 35;
    gantt.config.work_time = false;
    gantt.config.skip_off_time = false;
    gantt.attachEvent('onGanttScroll', () => this.cancelPointer());
    gantt.templates.task_class = (_start, _end, task) => this.affordances.get(String(task.id)) ?? '';
    gantt.templates.task_text = (_start, _end, task) => {
      const text = task.text;
      if (!this.affordances.get(String(task.id))?.includes('coglatas-dh-progress')) {return text;}
      const progress = Number.isFinite(task.progress) ? Math.min(100, Math.max(0, task.progress * 100)) : 0;
      return `${text}<span class="coglatas-dh-progress-handle" aria-hidden="true" data-testid="dhtmlx-progress-handle"
        style="--coglatas-dh-progress:${progress}%"></span>`;
    };
    gantt.config.scales = [{ unit: 'day', step: 1, format: '%d %M' }];
  }

  private clearChart(): void {
    this.cancelPointer();
    this.chartWindow = null;
    this.affordances.clear();
    const gantt = this.gantt;
    this.gantt = undefined;
    gantt?.destructor();
  }
}

function pointerAction(target: HTMLElement, bar: HTMLElement, clientX: number): DhtmlxPointerAction | null {
  if (bar.classList.contains('coglatas-dh-milestone')) {return 'milestone';}
  if (target.closest('.coglatas-dh-progress-handle')) {return 'progress';}
  if (!bar.classList.contains('coglatas-dh-schedule')) {return null;}
  const box = bar.getBoundingClientRect();
  const edge = Math.min(8, box.width / 3);
  if (clientX <= box.left + edge) {return 'start';}
  if (clientX >= box.right - edge) {return 'end';}
  return 'move';
}

// The build-only selection substitutes the existing Schedule shell's lazy adapter.
export { DhtmlxScheduleFixtureComponent as SyncfusionGanttComponent };
