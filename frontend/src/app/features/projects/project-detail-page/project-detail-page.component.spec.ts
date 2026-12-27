import { By } from '@angular/platform-browser';
import { signal } from '@angular/core';
import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { TestBed } from '@angular/core/testing';
import { ActivatedRoute, convertToParamMap, provideRouter, Router } from '@angular/router';
import { BehaviorSubject } from 'rxjs';
import { onTestFinished, vi } from 'vitest';

import { mapProjectKanbanSnapshot } from '../project-kanban.models';
import { snapshotDto } from '../project-kanban.test-data';
import { mapProjectGanttSnapshot } from '../project-gantt.models';
import { ganttSnapshotDto, viewerGanttSnapshotDto } from '../project-detail-gantt.test-data';
import {
  ProjectDetailFacade,
  ProjectDetailViewModel,
  ProjectKanbanViewModel,
  ProjectScheduleViewModel
} from '../project-detail.facade';
import { ProjectDetailPageComponent } from './project-detail-page.component';

beforeEach(() => localStorage.setItem('coglatas.locale', 'en'));

describe('ProjectDetailPageComponent canonical Kanban states', () => {
  it('opens an authorized Project artifact read-only list only on request', async () => {
    const { fixture } = await render(kanbanView('ready'));
    const host = fixture.nativeElement as HTMLElement;
    const button = host.querySelector<HTMLButtonElement>('[data-testid="project-artifacts-toggle"]');
    expect(button?.getAttribute('aria-expanded')).toBe('false');
    const http = TestBed.inject(HttpTestingController);
    http.expectNone((req) => req.url.includes('/artifacts'));

    button?.click();
    fixture.detectChanges();
    expect(button?.getAttribute('aria-expanded')).toBe('true');
    const req = http.expectOne('/api/projects/project-1/artifacts');
    expect(req.request.withCredentials).toBe(true);
    req.flush([]);
    fixture.detectChanges();
    expect(host.querySelector('[data-testid="project-artifacts-panel"]')?.textContent).toContain('No authorized artifacts');
    expect(http.match(() => true)).toHaveLength(0);
  });

  it('keeps the Project hierarchy breadcrumb as a real router link across locales', async () => {
    const { fixture } = await render(kanbanView('ready'));
    const root = fixture.nativeElement as HTMLElement;
    const landmark = root.querySelector<HTMLElement>('.project-detail-page__breadcrumb nav')!;
    const list = landmark.querySelector('ol[role="list"]')!;
    const items = Array.from(list.children);
    const link = items[0].querySelector<HTMLAnchorElement>('a')!;
    const current = items[1].querySelector<HTMLElement>('[aria-current="page"]')!;
    expect(landmark.getAttribute('aria-label')).toBe('Project hierarchy');
    expect(items.map((item) => item.tagName)).toEqual(['LI', 'LI']);
    expect(items[0].querySelector('[aria-hidden="true"]')?.textContent).toBe('/');
    expect(items[1].querySelector('a, [aria-hidden="true"]')).toBeNull();
    expect(landmark.querySelectorAll('[aria-current="page"]')).toHaveLength(1);
    expect(current.textContent?.trim()).toBe('Project');
    expect(link.getAttribute('href')).toBe('/projects');
    expect(link.textContent?.trim()).toBe('Projects');

    link.focus();

    fixture.componentInstance.i18n.setLocale('ja');
    fixture.detectChanges();
    expect(landmark.getAttribute('aria-label')).toBe('プロジェクトの階層');
    expect(root.querySelector('.project-detail-page__breadcrumb a')).toBe(link);
    expect(document.activeElement).toBe(link);
    expect(link.getAttribute('href')).toBe('/projects');
    expect(link.textContent?.trim()).toBe('プロジェクト');
    expect(landmark.querySelector('[aria-current="page"]')).toBe(current);
    expect(current.textContent?.trim()).toBe('Project');
  });

  it('keeps distinct breadcrumb items when the Project title equals the collection label', async () => {
    const { fixture, facade, setView } = await render(kanbanView('ready'));
    const root = fixture.nativeElement as HTMLElement;
    const hook = root.querySelector<HTMLElement>('.project-detail-page__breadcrumb')!;
    const link = hook.querySelector('a');
    const current = hook.querySelector('[aria-current="page"]');
    const project = fixture.componentInstance.page().project!;
    setView({ project: { ...project, name: 'Projects' } });
    fixture.detectChanges();

    expect(hook.querySelector('a')).toBe(link);
    expect(hook.querySelector('[aria-current="page"]')).toBe(current);
    expect(link?.textContent?.trim()).toBe('Projects');
    expect(link?.getAttribute('href')).toBe('/projects');
    expect(current?.textContent?.trim()).toBe('Projects');
    expect(current?.tagName).toBe('SPAN');

    setView({ status: 'permissionDenied' });
    fixture.detectChanges();
    expect(root.querySelector('.project-detail-page__breadcrumb')).toBeNull();
    expect(facade.load).toHaveBeenCalledTimes(1);
  });

  it('moves focus and selection together through the Project view tabs without loading another Project', async () => {
    const { fixture, facade } = await render(kanbanView('ready'));
    const host = fixture.nativeElement as HTMLElement;
    const tabs = Array.from(host.querySelectorAll<HTMLButtonElement>('[role="tab"]'));
    const overview = tabs[0];
    const first = tabs[1];
    const last = tabs[tabs.length - 1];
    const expectSelection = (tab: HTMLButtonElement) => {
      expect(tabs.filter((candidate) => candidate.tabIndex === 0)).toEqual([tab]);
      expect(tabs.filter((candidate) => candidate.getAttribute('aria-selected') === 'true')).toEqual([tab]);
      const panel = host.querySelector<HTMLElement>('[role="tabpanel"]:not([hidden])');
      expect(panel?.getAttribute('aria-labelledby')).toBe(tab.id);
      expect(panel?.id).toBe(tab.getAttribute('aria-controls'));
      expect(panel?.tabIndex).toBe(0);
      expect(Array.from(host.querySelectorAll('[role="tabpanel"][hidden]')).every((hidden) => hidden.childElementCount === 0)).toBe(true);
    };
    const press = (tab: HTMLButtonElement, key: string) => {
      const event = new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true });
      tab.dispatchEvent(event);
      fixture.detectChanges();
      expect(event.defaultPrevented).toBe(true);
    };

    overview.focus();
    expectSelection(overview);
    press(overview, 'ArrowLeft');
    expect(document.activeElement).toBe(last);
    expectSelection(last);
    press(last, 'ArrowRight');
    expect(document.activeElement).toBe(overview);
    expectSelection(overview);
    press(overview, 'ArrowRight');
    expect(document.activeElement).toBe(first);
    expectSelection(first);
    press(first, 'End');
    expectSelection(last);
    press(last, 'Home');
    expectSelection(overview);
    expect(facade.load).toHaveBeenCalledOnce();
    expect(facade.moveTask).not.toHaveBeenCalled();
  });

  it.each([{ isComposing: true }, { keyCode: 229 }])('leaves Project tab navigation to IME during composition (%o)', async (composition) => {
    const { fixture } = await render(kanbanView('ready'));
    const host = fixture.nativeElement as HTMLElement;
    const tab = host.querySelector<HTMLButtonElement>('[role="tab"][aria-selected="true"]')!;
    tab.focus();
    const event = new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true, cancelable: true, ...composition });
    tab.dispatchEvent(event);
    fixture.detectChanges();

    expect(event.defaultPrevented).toBe(false);
    expect(document.activeElement).toBe(tab);
    expect(fixture.componentInstance.tab()).toBe('overview');
  });

  it('provides the Overview panel and tab stop when the selected view is withdrawn', async () => {
    const { fixture, setView } = await render(kanbanView('ready'));
    const host = fixture.nativeElement as HTMLElement;
    fixture.componentInstance.tab.set('members');
    fixture.detectChanges();
    expect(host.querySelector('[role="tabpanel"]:not([hidden])')?.id).toBe('project-view-panel-members');

    setView({ project: { ...fixture.componentInstance.page().project!, isOperational: false } });
    fixture.detectChanges();
    expect(host.querySelectorAll('[role="tab"]')).toHaveLength(1);
    expect(host.querySelector<HTMLButtonElement>('[role="tab"]')?.tabIndex).toBe(0);
    const panel = host.querySelector('[role="tabpanel"]:not([hidden])');
    expect(panel?.id).toBe('project-view-panel-overview');
    expect(panel?.textContent).toContain('Review the Project before activation');
  });

  it('renders WIP, hierarchy, blocked, priority, recent-Done, and narrow-layout meaning as text', async () => {
    const { fixture } = await render(kanbanView('ready'));
    fixture.componentInstance.tab.set('tasks');
    fixture.detectChanges();
    const text = (fixture.nativeElement as HTMLElement).textContent ?? '';

    expect(text).toContain('Done shows 30 recent days');
    expect(text).toContain('Todo exceeds its warning limit.');
    expect(text).toContain('Warning: WIP limit 1 exceeded.');
    expect(text).toContain('Parent summary task');
    expect(text).toContain('Derived progress: 50%');
    expect(text).toContain('Derived dates: 2026-07-01 to 2026-07-31');
    expect(text).toContain('1 of 2 child tasks complete');
    expect(text).toContain('No parent task');
    expect(text).toContain('Priority: Critical');
    expect(text).toContain('Blocked');
    expect(text).toContain('grouped vertical list');
    expect((fixture.nativeElement as HTMLElement).querySelector('ejs-kanban')).toBeNull();
  });

  it.each([
    { value: 0, english: 'Low', japanese: '低' },
    { value: 1, english: 'Medium', japanese: '中' },
    { value: 2, english: 'High', japanese: '高' },
    { value: 3, english: 'Critical', japanese: '最重要' }
  ])('switches the $english Board priority label without translating supplied content or changing card state', async ({ value, english, japanese }) => {
    const dto = snapshotDto();
    const snapshot = mapProjectKanbanSnapshot({ ...dto,
      columns: dto.columns!.map((column, index) => index === 0 ? { ...column, displayName: 'High' } : column),
      cards: dto.cards!.map((card) => ({ ...card, summary: 'High', primaryAssigneeLabel: 'High', priority: value }))
    });
    const original = structuredClone(snapshot);
    const { fixture, facade } = await render({ ...kanbanView('ready'), snapshot });
    const component = fixture.componentInstance;
    const host = fixture.nativeElement as HTMLElement;
    component.tab.set('tasks');
    component.i18n.setLocale('ja');
    fixture.detectChanges();
    const card = host.querySelector<HTMLElement>('[data-kanban-card-id="task-1"]')!;
    const reads = facade.load.mock.calls.length;
    expect(card.textContent).toContain(`優先度：${japanese}`);
    expect(card.querySelector(':scope > strong')?.textContent).toBe('High');
    expect(host.querySelector('.coglatas-kanban__column h3')?.textContent).toBe('High');
    expect(card.textContent).toContain('主担当者：High');

    component.i18n.setLocale('en');
    fixture.detectChanges();

    expect(host.querySelector('[data-kanban-card-id="task-1"]')).toBe(card);
    expect(card.textContent).toContain(`Priority: ${english}`);
    expect(snapshot).toEqual(original);
    expect(facade.load).toHaveBeenCalledTimes(reads);
    expect(facade.moveTask).not.toHaveBeenCalled();
    expect(facade.updateKanbanConfig).not.toHaveBeenCalled();
  });

  it('renders an authorized empty board separately from permission denial', async () => {
    const emptySnapshot = { ...mapProjectKanbanSnapshot(snapshotDto()), cards: [] };
    const { fixture: emptyFixture } = await render({ ...kanbanView('empty'), snapshot: emptySnapshot });
    emptyFixture.componentInstance.tab.set('tasks');
    emptyFixture.detectChanges();
    expect((emptyFixture.nativeElement as HTMLElement).textContent).toContain('No authorized Tasks match');
    emptyFixture.destroy();
    TestBed.resetTestingModule();

    const { fixture: deniedFixture } = await render({ ...kanbanView('permissionDenied'), snapshot: null });
    deniedFixture.componentInstance.tab.set('tasks');
    deniedFixture.detectChanges();
    expect((deniedFixture.nativeElement as HTMLElement).textContent).toContain('Project Kanban is not available');
  });

  it('falls back to the maintained Project Task List when the presentation flag is disabled', async () => {
    const { fixture, facade } = await render(
      { ...kanbanView('disabled'), snapshot: null, feedback: 'Project Kanban is disabled. The maintained Task List remains available.' },
      scheduleView(),
      { taskListFeedback: 'The Task list could not be synchronized.' }
    );
    fixture.componentInstance.tab.set('tasks');
    fixture.detectChanges();

    const host = fixture.nativeElement as HTMLElement;
    expect(host.textContent).toContain('maintained Task List');
    expect(host.querySelector('coglatas-kanban')).toBeNull();
    expect(host.querySelector('[role="alert"]')?.textContent).toContain('could not be synchronized');
    host.querySelector<HTMLButtonElement>('[data-testid="task-list-retry"]')?.click();
    expect(facade.retryTaskList).toHaveBeenCalledOnce();
  });

  it('surfaces a transient authoritative Task-list refresh failure and offers a retry', async () => {
    const { fixture, facade } = await render(
      kanbanView('ready'),
      scheduleView(),
      { taskListFeedback: 'The Task list could not be synchronized. Temporarily unavailable.' }
    );
    fixture.componentInstance.tab.set('list');
    fixture.detectChanges();

    const host = fixture.nativeElement as HTMLElement;
    expect(host.querySelector('[role="alert"]')?.textContent).toContain('could not be synchronized');
    const retry = host.querySelector<HTMLButtonElement>('[data-testid="task-list-retry"]');
    expect(retry).not.toBeNull();
    retry?.click();
    expect(facade.retryTaskList).toHaveBeenCalledOnce();
  });

  it('renders the canonical narrow Schedule projection with calendar, WorkItem, dependency, warning, and form actions', async () => {
    const { fixture } = await render(kanbanView('ready'));
    fixture.componentInstance.tab.set('schedule');
    fixture.componentInstance.schedulePresentation.set('narrow');
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();

    const host = fixture.nativeElement as HTMLElement;
    const text = host.textContent ?? '';
    expect(text).toContain('Workspace timezone: Asia/Tokyo');
    expect(text).toContain('Scheduled work');
    expect(text).toContain('Canonical schedule task');
    expect(text).toContain('Milestones');
    expect(text).toContain('Launch');
    expect(text).toContain('Unscheduled work');
    expect(text).toContain('Unscheduled task');
    expect(text).toContain('UNSCHEDULED');
    expect(text).toContain('Dependencies');
    expect(text).toContain('Remove FS dependency');
    expect(text).toContain('Edit dates');
    expect(text).toContain('Edit progress');
    expect(text).toContain('Add FS predecessor');
    expect(host.querySelector('[data-testid="dhtmlx-schedule-renderer"]')).toBeNull();
  });

  it('uses backend permissions for read-only controls and the feature flag only for the maintained projection', async () => {
    const { fixture: viewerFixture } = await render(
      kanbanView('ready'),
      scheduleView({ snapshot: mapProjectGanttSnapshot(viewerGanttSnapshotDto()) })
    );
    viewerFixture.componentInstance.tab.set('schedule');
    viewerFixture.componentInstance.schedulePresentation.set('narrow');
    viewerFixture.detectChanges();
    const viewerHost = viewerFixture.nativeElement as HTMLElement;
    expect(viewerHost.textContent).toContain('Schedule is read-only for the current actor.');
    expect(buttonLabels(viewerHost)).not.toContain('Edit dates');
    expect(buttonLabels(viewerHost)).not.toContain('Add FS predecessor');
    viewerFixture.destroy();
    TestBed.resetTestingModule();

    const { fixture: fallbackFixture } = await render(
      kanbanView('ready'),
      scheduleView({ canonicalEnabled: false })
    );
    fallbackFixture.componentInstance.tab.set('schedule');
    fallbackFixture.componentInstance.schedulePresentation.set('narrow');
    fallbackFixture.detectChanges();
    const fallbackText = (fallbackFixture.nativeElement as HTMLElement).textContent ?? '';
    expect(fallbackText).toContain('Canonical Gantt presentation is disabled');
    expect(fallbackText).toContain('Canonical schedule task');
    expect(fallbackText).toContain('read-only because the current API does not provide an authorized versioned schedule-write contract');
  });

  it('updates compatibility schedule and workload framing while preserving supplied names and Stage text', async () => {
    const snapshot = mapProjectGanttSnapshot(ganttSnapshotDto());
    const sourceTask = { ...snapshot.scheduledItems[0], title: 'Source Task title', workflowStageName: 'Configured 保留' };
    const { fixture, facade } = await render(kanbanView('ready'), scheduleView({
      canonicalEnabled: false, snapshot: { ...snapshot, scheduledItems: [sourceTask] },
    }), { workload: [{ userId: 'member-1', displayName: 'Source member', projectRole: 'Contributor', assignedTaskCount: 1234, overdueTaskCount: 2, estimatedHours: 2345.5, actualHours: 1200 }] });
    const component = fixture.componentInstance;
    const host = fixture.nativeElement as HTMLElement;
    component.i18n.setLocale('ja');
    component.tab.set('schedule');
    component.schedulePresentation.set('narrow');
    fixture.detectChanges();
    const reads = facade.load.mock.calls.length;
    expect(host.textContent).toContain('スケジュールは閲覧のみです。');
    expect(host.textContent).toContain('Source Task title。2026年7月1日から2026年7月10日。Configured 保留。優先度:');
    expect(sourceTask.plannedStartDate).toBe('2026-07-01');

    component.i18n.setLocale('en');
    fixture.detectChanges();
    expect(host.textContent).toContain('Source Task title. Jul 1, 2026 to Jul 10, 2026. Configured 保留. Priority');
    component.tab.set('workload');
    fixture.detectChanges();
    expect(host.textContent).toContain('Source member');
    expect(host.textContent).toContain('Contributor | 1,234 assigned | 2 overdue | 2,345.5 estimated hours | 1,200 actual hours');
    component.i18n.setLocale('ja');
    fixture.detectChanges();
    expect(host.textContent).toContain('Contributor | 担当 1,234件 | 期限超過 2件 | 見積 2,345.5時間 | 実績 1,200時間');
    expect(facade.load).toHaveBeenCalledTimes(reads);
    expect(facade.applyGanttEdit).not.toHaveBeenCalled();
  });

  it('forwards canonical edit intents and opens the existing Task Detail route', async () => {
    const { fixture, facade } = await render(kanbanView('ready'));
    fixture.componentInstance.tab.set('schedule');
    fixture.componentInstance.schedulePresentation.set('narrow');
    fixture.detectChanges();
    const gantt = fixture.debugElement.query(By.css('coglatas-gantt')).componentInstance;
    const intent = {
      kind: 'progress' as const,
      taskId: 'task-1',
      progressPercent: 40,
      expectedVersion: 3,
      source: 'form' as const
    };

    gantt.editRequested.emit(intent);
    expect(facade.applyGanttEdit).toHaveBeenCalledWith(intent);

    const router = TestBed.inject(Router);
    const navigate = vi.spyOn(router, 'navigate').mockResolvedValue(true);
    gantt.itemActivated.emit(scheduleView().snapshot!.scheduledItems[0]);
    expect(navigate).toHaveBeenCalledWith(['/projects', 'project-1', 'tasks', 'task-1']);

    gantt.itemActivated.emit(scheduleView().snapshot!.milestones[0]);
    expect(navigate).toHaveBeenCalledTimes(1);
  });

  it('keeps preserved conflict intent actionable after authoritative refetch returns ready', async () => {
    const preservedIntent = {
      kind: 'progress' as const,
      taskId: 'task-1',
      progressPercent: 40,
      expectedVersion: 3,
      source: 'form' as const
    };
    const { fixture, facade } = await render(
      kanbanView('ready'),
      scheduleView({
        status: 'ready',
        feedback: 'Conflict reconciled from authoritative schedule data.',
        preservedIntent
      })
    );
    fixture.componentInstance.tab.set('schedule');
    fixture.detectChanges();
    const host = fixture.nativeElement as HTMLElement;
    const retry = [...host.querySelectorAll('button')].find((button) =>
      button.textContent?.includes('Retry preserved edit'));
    const discard = [...host.querySelectorAll('button')].find((button) =>
      button.textContent?.includes('Discard preserved edit'));

    expect(retry).toBeDefined();
    expect(discard).toBeDefined();
    retry!.click();
    discard!.click();
    expect(facade.retryPreservedScheduleIntent).toHaveBeenCalledOnce();
    expect(facade.clearPreservedScheduleIntent).toHaveBeenCalledOnce();
  });

  it('opens on Overview and renders only the canonical Draft explanation before activation', async () => {
    const { fixture, facade } = await render(
      { ...kanbanView('disabled'), snapshot: null },
      scheduleView({ status: 'empty', snapshot: null }),
      {
        project: draftProject(),
        activation: { status: 'idle', message: null }
      }
    );
    const host = fixture.nativeElement as HTMLElement;

    expect(fixture.componentInstance.tab()).toBe('overview');
    expect([...host.querySelectorAll('[role="tab"]')].map((tab) => tab.textContent?.trim())).toEqual(['Overview']);
    expect(host.textContent).toContain('saved as Draft');
    expect(host.textContent).toContain('sole Project Owner');
    expect(host.textContent).toContain('Project General and the Task workflow');
    expect(host.textContent).toContain('Members only');
    expect(host.textContent).not.toContain('project-1');

    host.querySelector<HTMLButtonElement>('[data-testid="activate-project"]')?.click();
    expect(facade.activate).toHaveBeenCalledOnce();
  });

  it('does not expose activation when the backend affordance is absent', async () => {
    const { fixture } = await render(
      { ...kanbanView('disabled'), snapshot: null },
      scheduleView({ status: 'empty', snapshot: null }),
      {
        project: { ...draftProject(), canActivate: false },
        activation: { status: 'idle', message: null }
      }
    );

    expect((fixture.nativeElement as HTMLElement).querySelector('[data-testid="activate-project"]')).toBeNull();
  });

  it('moves focus to the stable Overview announcement when activation removes the button', async () => {
    const rendered = await render(
      { ...kanbanView('disabled'), snapshot: null },
      scheduleView({ status: 'empty', snapshot: null }),
      {
        project: draftProject(),
        activation: { status: 'submitting', message: 'Activating Project…' }
      }
    );
    rendered.setView({
      project: {
        ...draftProject(),
        status: 'active',
        statusLabel: 'Running',
        activationState: 'activated',
        isOperational: true,
        canActivate: false
      },
      activation: { status: 'success', message: 'Project activated.' }
    });
    rendered.fixture.detectChanges();
    await rendered.fixture.whenStable();
    await Promise.resolve();

    const announcement = (rendered.fixture.nativeElement as HTMLElement)
      .querySelector<HTMLElement>('.project-detail-page__activation-status');
    expect(announcement).toBe(document.activeElement);
    expect((rendered.fixture.nativeElement as HTMLElement).querySelector('[data-testid="activate-project"]')).toBeNull();
  });

  it('restores focus to activation completion after authorization temporarily removes the live region', async () => {
    const rendered = await render(
      { ...kanbanView('disabled'), snapshot: null },
      scheduleView({ status: 'empty', snapshot: null }),
      {
        project: draftProject(),
        activation: { status: 'submitting', message: 'Activating Project…' }
      }
    );

    rendered.setView({
      status: 'loading',
      project: undefined,
      activation: { status: 'idle', message: null }
    });
    rendered.fixture.detectChanges();
    expect((rendered.fixture.nativeElement as HTMLElement)
      .querySelector('.project-detail-page__activation-status')).toBeNull();

    rendered.setView({
      status: 'ready',
      project: {
        ...draftProject(),
        status: 'active',
        statusLabel: 'Running',
        activationState: 'activated',
        isOperational: true,
        canActivate: false
      },
      activation: {
        status: 'success',
        message: 'Project activated. Operational views were loaded from authoritative state.'
      }
    });
    rendered.fixture.detectChanges();
    await rendered.fixture.whenStable();
    await Promise.resolve();

    const announcement = (rendered.fixture.nativeElement as HTMLElement)
      .querySelector<HTMLElement>('.project-detail-page__activation-status');
    expect(announcement).toBe(document.activeElement);
  });

  it('focuses the persistent page target when authorization clearing ends in denial', async () => {
    const rendered = await render(
      { ...kanbanView('disabled'), snapshot: null },
      scheduleView({ status: 'empty', snapshot: null }),
      {
        project: draftProject(),
        activation: { status: 'submitting', message: 'Activating Project…' }
      }
    );

    rendered.setView({
      status: 'permissionDenied',
      project: undefined,
      activation: { status: 'idle', message: null }
    });
    rendered.fixture.detectChanges();
    await rendered.fixture.whenStable();
    await Promise.resolve();

    const host = (rendered.fixture.nativeElement as HTMLElement)
      .querySelector<HTMLElement>('[data-testid="project-detail-page"]');
    expect(host).toBe(document.activeElement);
    expect((rendered.fixture.nativeElement as HTMLElement)
      .querySelector('.project-detail-page__activation-status')).toBeNull();
  });

  it('moves focus to the persistent page target when activation authorization is denied', async () => {
    const rendered = await render(
      { ...kanbanView('disabled'), snapshot: null },
      scheduleView({ status: 'empty', snapshot: null }),
      {
        project: draftProject(),
        activation: { status: 'submitting', message: 'Activating Project…' }
      }
    );

    rendered.setView({
      status: 'permissionDenied',
      project: undefined,
      activation: {
        status: 'permissionDenied',
        message: 'Project activation is not available for the current session.'
      }
    });
    rendered.fixture.detectChanges();
    await rendered.fixture.whenStable();
    await Promise.resolve();

    const host = (rendered.fixture.nativeElement as HTMLElement)
      .querySelector<HTMLElement>('[data-testid="project-detail-page"]');
    expect(host).toBe(document.activeElement);
    expect((rendered.fixture.nativeElement as HTMLElement)
      .querySelector('.project-detail-page__activation-status')).toBeNull();
  });

  it('restores focus to a freshly authorized Draft Activate button without sending a command', async () => {
    const rendered = await renderDraftActivation();
    const before = rendered.activateButton()!;
    before.focus();
    expect(document.activeElement).toBe(before);
    await rendered.deny();
    expect(before.isConnected).toBe(false);
    expect(rendered.activateButton()).toBeNull();
    expect(document.activeElement).toBe(document.body);

    await rendered.reauthorize();
    const after = rendered.activateButton();
    expect(after).not.toBe(before);
    expect(after?.disabled).toBe(false);
    expect(document.activeElement).toBe(after);
    expect(rendered.facade.activate).not.toHaveBeenCalled();
  });

  it.each(['overview', 'untrusted', 'secondary', 'completed', 'keyboard', 'interactive', 'second-focus', 'second-input'] as const)(
    'qualifies only the single Overview ancestor transfer during the live primary Activate pointer gesture (%s)', async (caseName) => {
      const rendered = await renderDraftActivation();
      const button = rendered.activateButton()!;
      const panel = button.closest<HTMLElement>('#project-view-panel-overview')!;
      const component = rendered.fixture.componentInstance;
      const pointer = { isTrusted: caseName !== 'untrusted', isPrimary: true, button: caseName === 'secondary' ? 2 : 0,
        pointerId: 7, target: button };
      button.focus();
      // JSDOM cannot dispatch trusted pointers. Keep focus transitions on the actual DOM.
      component['trackDraftActivationPointer'](pointer);
      if (caseName === 'completed') { component['endDraftActivationPointer'](pointer); }
      if (caseName === 'keyboard') { component['cancelDraftActivationPointerForInput']({ isTrusted: true }); }

      const interactive = document.createElement('button');
      const outside = document.createElement('button');
      if (caseName === 'interactive') { panel.append(interactive); }
      if (caseName === 'second-focus') { document.body.append(outside); }
      try {
        const target = caseName === 'interactive' ? interactive : panel;
        target.focus();
        expect(document.activeElement).toBe(target);
        if (caseName === 'second-input') { component['cancelDraftActivationPointerForInput']({ isTrusted: true }); }
        if (caseName === 'second-focus') {
          outside.focus();
          expect(document.activeElement).toBe(outside);
          outside.remove();
        }
        await rendered.deny();
        expect(document.activeElement).toBe(document.body);
        component['endDraftActivationPointer'](pointer);
        await rendered.reauthorize();

        expect(document.activeElement).toBe(caseName === 'overview' ? rendered.activateButton() : document.body);
        expect(rendered.facade.activate).not.toHaveBeenCalled();
      } finally {
        interactive.remove();
        outside.remove();
      }
    }
  );

  it('does not restore Draft focus when another focused control was then removed', async () => {
    const rendered = await renderDraftActivation();
    const outside = document.createElement('button');
    document.body.append(outside);
    try {
      rendered.activateButton()!.focus();
      await rendered.deny();
      outside.focus();
      expect(document.activeElement).toBe(outside);
      outside.remove();
      expect(document.activeElement).toBe(document.body);

      await rendered.reauthorize();
      expect(rendered.activateButton()?.disabled).toBe(false);
      expect(document.activeElement).toBe(document.body);
      expect(rendered.facade.activate).not.toHaveBeenCalled();
    } finally {
      outside.remove();
    }
  });

  it.each(['scope-clear', 'route-replacement', 'different-version', 'window-blur'] as const)(
    'does not restore Draft focus after %s', async (boundary) => {
      const rendered = await renderDraftActivation();
      rendered.activateButton()!.focus();
      await rendered.deny();
      if (boundary === 'scope-clear') { rendered.facade.scopeGeneration.update((value) => value + 1); }
      if (boundary === 'route-replacement') {
        rendered.setProjectId('project-2');
        rendered.fixture.detectChanges();
        rendered.setProjectId('project-1');
      }
      if (boundary === 'window-blur') { window.dispatchEvent(new Event('blur')); }

      await rendered.reauthorize(boundary === 'different-version' ? { ...draftProject(), versionNo: 2 } : draftProject());
      expect(rendered.activateButton()?.disabled).toBe(false);
      expect(document.activeElement).toBe(document.body);
      expect(rendered.facade.activate).not.toHaveBeenCalled();
    }
  );

  it('offers New Task only from an operational Project with server create authority', async () => {
    const rendered = await render(kanbanView('ready'));
    const router = TestBed.inject(Router);
    const navigate = vi.spyOn(router, 'navigate').mockResolvedValue(true);
    const host = rendered.fixture.nativeElement as HTMLElement;
    const create = host.querySelector<HTMLButtonElement>('[data-testid="project-create-task"]');

    expect(create).not.toBeNull();
    create?.click();
    expect(navigate).toHaveBeenCalledWith(['/projects', 'project-1', 'tasks', 'new']);

    rendered.setView({ project: { ...rendered.fixture.componentInstance.page().project!, canCreateTask: false } });
    rendered.fixture.detectChanges();
    expect(host.querySelector('[data-testid="project-create-task"]')).toBeNull();
  });

  it('reloads a reused detail page for each distinct route Project and resets local tabs', async () => {
    const rendered = await render(kanbanView('ready'));
    expect(rendered.facade.load).toHaveBeenCalledWith('project-1');

    rendered.fixture.componentInstance.tab.set('tasks');
    rendered.setProjectId('project-2');
    rendered.fixture.detectChanges();

    expect(rendered.facade.load).toHaveBeenNthCalledWith(2, 'project-2');
    expect(rendered.fixture.componentInstance.tab()).toBe('overview');

    rendered.setProjectId('project-2');
    expect(rendered.facade.load).toHaveBeenCalledTimes(2);
  });
});

async function renderDraftActivation() {
  const activeWindow = vi.spyOn(document, 'hasFocus').mockReturnValue(true);
  onTestFinished(() => activeWindow.mockRestore());
  const rendered = await render({ ...kanbanView('disabled'), snapshot: null }, scheduleView({ status: 'empty', snapshot: null }), {
    project: draftProject(), activation: { status: 'idle', message: null }
  });
  const update = async (next: Partial<ProjectDetailViewModel>) => {
    rendered.setView(next);
    rendered.fixture.detectChanges();
    await rendered.fixture.whenStable();
  };
  return {
    ...rendered,
    activateButton: () => (rendered.fixture.nativeElement as HTMLElement).querySelector<HTMLButtonElement>('[data-testid="activate-project"]'),
    deny: () => update({ status: 'permissionDenied', project: undefined }),
    reauthorize: (project = draftProject()) => update({ status: 'ready', project })
  };
}

async function render(
  kanban: ProjectKanbanViewModel,
  schedule: ProjectScheduleViewModel = scheduleView(),
  overrides: Partial<ProjectDetailViewModel> = {}
) {
  const view: ProjectDetailViewModel = {
    status: 'ready',
    project: {
      id: 'project-1',
      workspaceId: 'workspace-1',
      groupId: null,
      ownerUserId: 'owner-1',
      name: 'Project',
      description: '',
      status: 'active',
      statusLabel: 'Active',
      visibility: 'membersOnly',
      visibilityLabel: 'Members only',
      activationState: 'activated',
      versionNo: 3,
      isOperational: true,
      startDate: '',
      dueDate: '',
      group: 'Group',
      canCreateTask: true,
      canActivate: false,
      taskCounts: { total: 0, done: 0, blocked: 0 }
    },
    tasks: [],
    taskListFeedback: null,
    kanban,
    schedule,
    workload: [],
    members: [],
    activation: { status: 'idle', message: null },
    ...overrides
  };
  const viewState = signal(view);
  const routeParams = new BehaviorSubject(convertToParamMap({ projectId: 'project-1' }));
  const facade = {
    view: () => viewState(),
    scopeGeneration: signal(0),
    load: vi.fn(),
    release: vi.fn(),
    retryKanban: vi.fn(),
    retryTaskList: vi.fn(),
    retrySchedule: vi.fn(),
    activate: vi.fn(),
    retryPreservedScheduleIntent: vi.fn(),
    moveTask: vi.fn(),
    applyGanttEdit: vi.fn(),
    reportGanttAdapterFailure: vi.fn(),
    clearPreservedScheduleIntent: vi.fn(),
    updateKanbanConfig: vi.fn(),
    setKanbanInteractionActive: vi.fn(),
    setScheduleInteractionActive: vi.fn(),
    setKanbanSwimlane: vi.fn(),
    setIncludeOlderCompleted: vi.fn()
  };
  await TestBed.configureTestingModule({
    imports: [ProjectDetailPageComponent],
    providers: [
      provideRouter([]),
      provideHttpClient(),
      provideHttpClientTesting(),
      { provide: ProjectDetailFacade, useValue: facade },
      {
        provide: ActivatedRoute,
        useFactory: (router: Router) => ({
          paramMap: routeParams.asObservable(),
          // RouterLink builds a real UrlTree from an ActivatedRouteSnapshot.
          // Preserve the test-only reactive Project parameter stream while
          // using Router's proper snapshot for the absolute breadcrumb link.
          snapshot: router.routerState.root.snapshot,
        }),
        deps: [Router]
      }
    ]
  }).compileComponents();
  const fixture = TestBed.createComponent(ProjectDetailPageComponent);
  fixture.detectChanges();
  return {
    fixture,
    facade,
    setView: (changes: Partial<ProjectDetailViewModel>) => viewState.set({ ...viewState(), ...changes }),
    setProjectId: (projectId: string) => routeParams.next(convertToParamMap({ projectId }))
  };
}

function draftProject(): NonNullable<ProjectDetailViewModel['project']> {
  return {
    id: 'project-1',
    workspaceId: 'workspace-1',
    groupId: null,
    ownerUserId: 'owner-1',
    name: 'Draft Project',
    description: 'A canonical Draft.',
    status: 'planning',
    statusLabel: 'Draft',
    visibility: 'membersOnly',
    visibilityLabel: 'Members only',
    activationState: 'neverActivated',
    versionNo: 3,
    isOperational: false,
    startDate: '',
    dueDate: '',
    group: 'No Group',
    canCreateTask: false,
    canActivate: true,
    taskCounts: { total: 0, done: 0, blocked: 0 }
  };
}

function kanbanView(status: ProjectKanbanViewModel['status']): ProjectKanbanViewModel {
  return {
    status,
    snapshot: mapProjectKanbanSnapshot(snapshotDto()),
    busyTaskId: null,
    focusTaskId: null,
    feedback: null,
    realtimeDegraded: false,
    reconciliationQueued: false
  };
}

function scheduleView(overrides: Partial<ProjectScheduleViewModel> = {}): ProjectScheduleViewModel {
  return {
    status: 'ready',
    snapshot: mapProjectGanttSnapshot(ganttSnapshotDto()),
    canonicalEnabled: true,
    busyItemId: null,
    focusItemId: null,
    feedback: null,
    preservedIntent: null,
    realtimeDegraded: false,
    reconciliationQueued: false,
    ...overrides
  };
}

function buttonLabels(host: HTMLElement): readonly string[] {
  return [...host.querySelectorAll('button')].map((button) => button.textContent?.trim() ?? '');
}
