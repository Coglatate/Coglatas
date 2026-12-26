import { ChangeDetectionStrategy, Component, computed, signal } from '@angular/core';
import { bootstrapApplication } from '@angular/platform-browser';

import type { AppLocale } from './app/core/i18n/i18n.service';
import { CoglatasGanttComponent } from './app/shared/ui/adapters/syncfusion/coglatas-adapter-shells.components';
import { WorktileGanttComponent } from './app/shared/ui/adapters/worktile/worktile-gantt.component';
import type { CoglatasGanttContract, CoglatasGanttDependency, CoglatasGanttItem, CoglatasGanttScheduleEditIntent } from './app/shared/ui/contracts/coglatas-complex-adapter.contracts';

const permissions = { canEditSchedule: false, canEditProgress: false, canManageDependencies: false, canClearSchedule: false, canOpen: false };
const task: CoglatasGanttItem = {
  taskId: 'work-01', kind: 'task', parentTaskId: null, milestoneId: null, title: 'Delivery',
  plannedStartDate: '2031-03-01', plannedEndDate: '2031-03-31', milestoneDate: null,
  progressPercent: 40, progressIsDerived: true, workflowStageId: null, workflowStageName: null,
  stageCategory: 'inProgress', priority: 'medium', isBlocked: false, primaryAssignee: null,
  version: 1, scheduleEditPermissions: permissions, warnings: []
};
const child = { ...task, taskId: 'work-02', parentTaskId: task.taskId, title: 'Prepare', plannedStartDate: '2031-03-03', plannedEndDate: '2031-03-11', progressIsDerived: false };
const editableSchedule = { ...permissions, canEditSchedule: true };
const successor = {
  ...child, taskId: 'work-03', title: 'Verify', plannedStartDate: '2031-03-12', plannedEndDate: '2031-03-15',
  scheduleEditPermissions: editableSchedule
};
const partial = { ...child, taskId: 'work-04', title: 'Start date only', plannedEndDate: null };
const unscheduled = { ...partial, taskId: 'work-05', title: 'Unscheduled work', plannedStartDate: null };
const milestone: CoglatasGanttItem = {
  ...task, taskId: 'milestone-01', kind: 'milestone', title: 'Release milestone', milestoneId: 'release',
  plannedStartDate: null, plannedEndDate: null, milestoneDate: '2031-03-20'
};
const dependency: CoglatasGanttDependency = {
  dependencyId: 'dependency-01', predecessorTaskId: child.taskId, successorTaskId: successor.taskId,
  type: 'finishToStart', editable: false, version: 1, warnings: []
};
const contract: CoglatasGanttContract<object> = {
  ariaLabel: 'Worktile Schedule preview', presentation: 'desktop', state: 'ready', timezone: 'Asia/Tokyo',
  tasks: [], taskIdentity: () => '', taskLabel: () => '', milestones: [], readOnly: false, permissions: editableSchedule,
  scheduledItems: [task, child, successor, partial], unscheduledItems: [unscheduled], canonicalMilestones: [milestone],
  dependencies: [dependency], warnings: []
};

@Component({
  selector: 'worktile-preview',
  imports: [WorktileGanttComponent, CoglatasGanttComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <main>
      <h1>Worktile Schedule preview</h1>
      <label>Locale
        <select #localePicker (change)="setLocale(localePicker.value)">
          <option value="en">English</option>
          <option value="ja">日本語</option>
        </select>
      </label>
      <label>Window
        <select #windowPicker (change)="nextWindow.set(windowPicker.value === 'next')">
          <option value="current">March 2031</option>
          <option value="next">April 2031</option>
        </select>
      </label>
      <coglatas-worktile-gantt [contract]="contract" [window]="window()" [locale]="locale()"
        (editRequested)="recordPreviewIntent($event)" (interactionActiveChange)="resizeActive.set($event)" />
      <p role="status" data-testid="worktile-resize-result" [attr.data-active]="resizeActive()" [attr.data-proposals]="proposalCount()">
        @if (previewIntent(); as proposal) {
          Captured preview intent for {{ proposal.taskId }} ending {{ proposal.plannedEndDate }} (version {{ proposal.expectedVersion }}).
        }
      </p>
      @defer (on interaction) {
        <coglatas-gantt [contract]="nativeContract" presentation="narrow" state="ready" />
      } @placeholder {
        <button type="button">Show native Schedule</button>
      }
    </main>
  `
})
class WorktilePreviewComponent {
  readonly contract = contract;
  readonly nativeContract: CoglatasGanttContract<object> = { ...contract, presentation: 'narrow', readOnly: true };
  readonly locale = signal<AppLocale>('en');
  readonly nextWindow = signal(false);
  readonly resizeActive = signal(false);
  readonly proposalCount = signal(0);
  readonly previewIntent = signal<CoglatasGanttScheduleEditIntent | null>(null);
  readonly window = computed(() => this.nextWindow()
    ? { start: '2031-04-01', end: '2031-04-30' }
    : { start: '2031-03-01', end: '2031-03-31' });

  setLocale(locale: string): void {
    if (locale === 'en' || locale === 'ja') {this.locale.set(locale);}
  }

  recordPreviewIntent(intent: CoglatasGanttScheduleEditIntent): void {
    this.previewIntent.set(intent);
    this.proposalCount.update((count) => count + 1);
  }
}

void bootstrapApplication(WorktilePreviewComponent);
