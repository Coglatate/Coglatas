import { ChangeDetectionStrategy, Component, computed, Directive, input } from '@angular/core';
import { GANTT_GLOBAL_CONFIG, GanttConfigService, GanttDate, GanttI18nLocale, GanttViewType, NgxGanttModule, type GanttItem } from '@worktile/gantt';

import type { AppLocale } from '../../../../core/i18n/i18n.service';
import type { CoglatasGanttContract } from '../../contracts/coglatas-complex-adapter.contracts';
import { projectWorktileChart, type WorktileDateWindow } from './worktile-gantt-projection';

const viewportTemplate = `
    <ngx-gantt [items]="items()" [start]="start()" [end]="end()" [viewOptions]="viewOptions()"
      [viewType]="dayView" [draggable]="false" [linkable]="false" [selectable]="false"
      [disabledLoadOnScroll]="true" [virtualScrollEnabled]="true" [showToolbar]="false" [showTodayLine]="false">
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
  template: `
    @if (chart(); as chart) {
      <section class="worktile-chart" [attr.aria-label]="contract().ariaLabel" data-testid="worktile-chart">
        <p class="worktile-chart__window">{{ window().start }} – {{ window().end }}</p>
        <div class="worktile-chart__viewport">
          @for (view of [viewportKey()]; track view) {
            @if (locale() === 'ja') {
              <coglatas-worktile-ja [items]="chart.items" [start]="chart.start" [end]="chart.end" />
            } @else {
              <coglatas-worktile-en [items]="chart.items" [start]="chart.start" [end]="chart.end" />
            }
          }
        </div>
      </section>
    }
  `
})
export class WorktileGanttComponent {
  readonly contract = input.required<CoglatasGanttContract<object>>();
  readonly window = input.required<WorktileDateWindow>();
  readonly locale = input.required<AppLocale>();
  readonly chart = computed(() => projectWorktileChart(this.contract(), this.window()));
  readonly viewportKey = computed(() => `${this.window().start}:${this.window().end}`);
}
