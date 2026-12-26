import { ChangeDetectionStrategy, Component, computed, Directive, effect, input, OnDestroy, output, signal, untracked } from '@angular/core';
import { GANTT_GLOBAL_CONFIG, GanttConfigService, GanttDate, GanttI18nLocale, GanttViewType, NgxGanttModule, type GanttDragEvent, type GanttItem } from '@worktile/gantt';

import type { AppLocale } from '../../../../core/i18n/i18n.service';
import type { CoglatasGanttContract, CoglatasGanttScheduleEditIntent } from '../../contracts/coglatas-complex-adapter.contracts';
import type { WorktileDateWindow } from './worktile-gantt-civil-date';
import { projectWorktileChart } from './worktile-gantt-projection';
import { WorktileRightEndResize } from './worktile-gantt-resize';

const viewportTemplate = `
    <ngx-gantt [items]="items()" [start]="start()" [end]="end()" [viewOptions]="viewOptions()"
      [viewType]="dayView" [draggable]="true" [linkable]="false" [selectable]="false"
      [disabledLoadOnScroll]="true" [virtualScrollEnabled]="true" [showToolbar]="false" [showTodayLine]="false"
      (dragStarted)="dragStarted.emit($event)" (dragEnded)="dragEnded.emit($event)">
      <ngx-gantt-table [draggable]="false">
        <ngx-gantt-column [name]="itemHeading" width="224px" [showExpandIcon]="true">
          <ng-template #cell let-item="item">{{ item.title }}</ng-template>
        </ngx-gantt-column>
        <ng-template #tableEmpty>{{ emptyLabel }}</ng-template>
      </ngx-gantt-table>
      <ng-template #item let-item="item" let-refs="refs">
        @if (item.start && item.end && refs) {
          <span class="worktile-chart__milestone" [style.left.px]="refs.x + refs.width / 2"
            [style.top.px]="refs.y" [attr.title]="item.title" aria-hidden="true">◆</span>
        }
      </ng-template>
    </ngx-gantt>
`;

@Directive()
abstract class WorktileViewport {
  readonly items = input.required<GanttItem[]>();
  readonly start = input.required<Date>();
  readonly end = input.required<Date>();
  readonly dragStarted = output<GanttDragEvent>();
  readonly dragEnded = output<GanttDragEvent>();
  readonly viewOptions = computed(() => ({ minBoundary: new GanttDate(this.start()), maxBoundary: new GanttDate(this.end()) }));
  readonly dayView = GanttViewType.day;
  abstract readonly itemHeading: string;
  abstract readonly emptyLabel: string;
}

@Component({
  selector: 'coglatas-worktile-en',
  imports: [NgxGanttModule],
  providers: [GanttConfigService, { provide: GANTT_GLOBAL_CONFIG, useValue: { locale: GanttI18nLocale.enUs } }],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: viewportTemplate
})
class WorktileEnglishViewport extends WorktileViewport {
  readonly itemHeading = 'Item';
  readonly emptyLabel = 'No schedule items';
}

@Component({
  selector: 'coglatas-worktile-ja',
  imports: [NgxGanttModule],
  providers: [GanttConfigService, { provide: GANTT_GLOBAL_CONFIG, useValue: { locale: GanttI18nLocale.jaJp } }],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: viewportTemplate
})
class WorktileJapaneseViewport extends WorktileViewport {
  readonly itemHeading = '項目';
  readonly emptyLabel = '予定項目がありません';
}

@Component({
  selector: 'coglatas-worktile-gantt',
  imports: [WorktileEnglishViewport, WorktileJapaneseViewport],
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: {
    '(pointerdown)': 'armResize($event)',
    '(window:pointerup)': 'disarmResize()',
    '(window:pointercancel)': 'cancelResize()',
    '(window:blur)': 'cancelResize()',
    '(document:keydown.escape)': 'cancelResize()'
  },
  template: `
    @if (chart(); as chart) {
      <section class="worktile-chart" [attr.aria-label]="contract().ariaLabel" data-testid="worktile-chart">
        <p class="worktile-chart__window">{{ window().start }} – {{ window().end }}</p>
        <div class="worktile-chart__viewport">
          @for (view of [viewportKey()]; track view) {
            @if (locale() === 'ja') {
              <coglatas-worktile-ja [items]="chart.items" [start]="chart.start" [end]="chart.end"
                (dragStarted)="beginResize($event)" (dragEnded)="finishResize($event)" />
            } @else {
              <coglatas-worktile-en [items]="chart.items" [start]="chart.start" [end]="chart.end"
                (dragStarted)="beginResize($event)" (dragEnded)="finishResize($event)" />
            }
          }
        </div>
      </section>
    }
  `
})
export class WorktileGanttComponent implements OnDestroy {
  readonly contract = input.required<CoglatasGanttContract<object>>();
  readonly window = input.required<WorktileDateWindow>();
  readonly locale = input.required<AppLocale>();
  readonly editRequested = output<CoglatasGanttScheduleEditIntent>();
  readonly interactionActiveChange = output<boolean>();

  private readonly resize = new WorktileRightEndResize();
  private readonly renderRevision = signal(0);
  private dragRow: GanttItem | null = null;
  private rightHandleArmed = false;

  readonly chart = computed(() => {
    this.renderRevision();
    return projectWorktileChart(this.contract(), this.window());
  });
  readonly viewportKey = computed(() => `${this.window().start}:${this.window().end}:${this.renderRevision()}`);

  constructor() {
    effect(() => {
      this.contract();
      this.window();
      this.locale();
      untracked(() => this.cancelResize());
    });
  }

  armResize(event: PointerEvent): void {
    // The pinned Worktile drag event does not distinguish start and end handles.
    this.rightHandleArmed = event.isPrimary && event.button === 0 && event.target instanceof Element
      && event.target.closest('.drag-handles > .handle:last-child') !== null;
  }

  disarmResize(): void { this.rightHandleArmed = false; }

  beginResize(event: GanttDragEvent): void {
    if (this.dragRow !== null) {return;}
    this.dragRow = event.item;
    const armed = this.rightHandleArmed;
    this.disarmResize();
    if (armed && this.resize.begin(this.contract(), this.window(), event.item)) {this.interactionActiveChange.emit(true);}
  }

  finishResize(event: GanttDragEvent): void {
    if (this.dragRow !== event.item) {return;}
    this.dragRow = null;
    const wasActive = this.resize.active;
    const intent = this.resize.end(this.contract(), this.window(), event.item);
    this.renderRevision.update((revision) => revision + 1);
    if (intent) {this.editRequested.emit(intent);}
    if (wasActive) {this.interactionActiveChange.emit(false);}
  }

  cancelResize(): void {
    this.disarmResize();
    if (!this.dragRow) {return;}
    this.dragRow = null;
    const wasActive = this.resize.active;
    this.resize.cancel();
    this.renderRevision.update((revision) => revision + 1);
    if (wasActive) {this.interactionActiveChange.emit(false);}
  }

  ngOnDestroy(): void {
    if (!this.resize.active) {return;}
    this.resize.cancel();
    this.interactionActiveChange.emit(false);
  }
}
