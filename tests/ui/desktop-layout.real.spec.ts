import { readFile, writeFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { expect, test, type Page, type TestInfo } from '@playwright/test';

const viewports = [
  [375, 812], [390, 844], [768, 1024], [1024, 768], [1280, 720],
  [1366, 768], [1440, 900], [1920, 1080], [2560, 1440], [3840, 2160],
] as const;
const roles = ['learner', 'teacher', 'workspaceAdmin', 'tenantAdmin'] as const;
type Role = typeof roles[number];
type Locale = 'ja' | 'en';
type Fixture = {
  origin: string;
  workspaceId: string;
  managerFormId: string;
  managerFormTitle: string;
  learnerFormId: string;
  learnerFormTitle: string;
  respondentCode: string;
  respondentTitle: string;
  resultsFormId?: string;
  eventId?: string;
  eventPresentationId?: string;
  eventFormId?: string;
  states: Record<Role, string>;
};

const shell = '[data-testid="app-shell"]';
const main = '#app-shell-main-content';
const editor = 'app-aq-workspace-draft-editor > .aq-draft-editor';
const canvas = '.aq-form-canvas';
const save = '.aq-draft-toolbar button[type="submit"]';
const baseline = process.env.COGLATAS_DESKTOP_LAYOUT_BASELINE === '1';

async function loadFixture() {
  const file = process.env.COGLATAS_DESKTOP_LAYOUT_FIXTURE;
  if (!file) throw new Error('Set COGLATAS_DESKTOP_LAYOUT_FIXTURE to the isolated fixture JSON.');
  const fixture = JSON.parse(await readFile(file, 'utf8')) as Fixture;
  const origin = new URL(fixture.origin);
  if (origin.protocol !== 'http:' || origin.hostname !== '127.0.0.1' ||
      !origin.port || origin.href !== origin.origin + '/') {
    throw new Error('Desktop layout verification requires an explicit loopback HTTP origin.');
  }
  const statePaths = roles.map(role => resolve(dirname(file), fixture.states[role]));
  if (new Set(statePaths).size !== roles.length) {
    throw new Error('Provide a distinct real sign-in state for every actor.');
  }
  if (fixture.managerFormTitle.length < 50 || fixture.learnerFormTitle.length < 40 ||
      !/[\u3040-\u30ff\u3400-\u9fff]/u.test(fixture.learnerFormTitle)) {
    throw new Error('Seed long English and Japanese titles for the two editor forms.');
  }
  return { ...fixture, origin: origin.origin, statePaths };
}

async function open(page: Page, path: string, ready: string) {
  const response = await page.goto(path, { waitUntil: 'domcontentloaded' });
  expect(response?.ok()).toBe(true);
  await expect(page.locator(ready).first()).toBeVisible();
  expect(new URL(page.url()).pathname).toBe(path.split('?')[0]);
  await page.evaluate(() => document.fonts.ready.then(() => undefined));
}

async function sample(
  page: Page, info: TestInfo, name: string, contentSelector: string,
  options: { fullWidth?: boolean; command?: string; dialog?: boolean; editorPanels?: boolean } = {},
) {
  const result = await page.evaluate(({ shell, main, contentSelector, command, dialog }) => {
    function box(selector: string) {
      const element = document.querySelector(selector);
      if (!element?.checkVisibility()) return null;
      const { x, y, width, height } = element.getBoundingClientRect();
      return { x, y, width, height };
    }

    const element = document.querySelector(main);
    const style = element && getComputedStyle(element);
    const content = box(contentSelector);
    const frame = box(main);
    const leftPadding = style ? parseFloat(style.paddingLeft) : 0;
    const rightPadding = style ? parseFloat(style.paddingRight) : 0;
    const left = (frame?.x ?? 0) + leftPadding;
    const available = element ? element.clientWidth - leftPadding - rightPadding : innerWidth;
    const commandBox = command ? box(command) : null;
    const viewportWidth = document.documentElement.clientWidth;
    return {
      viewport: { width: innerWidth, height: innerHeight },
      shell: box(shell),
      main: frame,
      content,
      available,
      unusedLeft: content ? content.x - left : null,
      unusedRight: content ? left + available - content.x - content.width : null,
      utilization: content ? content.width / available : 0,
      overflow: document.documentElement.scrollWidth - viewportWidth,
      mainOverflow: element ? element.scrollWidth - element.clientWidth : null,
      panels: {
        outline: box('app-aq-workspace-draft-outline'),
        canvas: box('.aq-form-canvas'),
        inspector: box('app-aq-draft-inspector'),
        eventEditor: box('[data-testid="aq-event-editor"]'),
        dialog: dialog ? box('dialog[open], [role="dialog"]:not([aria-hidden="true"])') : null,
      },
      command: commandBox,
      commandInViewport: !!commandBox && commandBox.x >= -1 &&
        commandBox.x + commandBox.width <= viewportWidth + 1 &&
        commandBox.y >= -1 && commandBox.y + commandBox.height <= innerHeight + 1,
    };
  }, { shell, main, contentSelector, command: options.command, dialog: options.dialog });
  const metricsPath = info.outputPath(name + '.json');
  await writeFile(metricsPath, JSON.stringify(result, null, 2) + '\n');
  await info.attach(name + '.json', { path: metricsPath, contentType: 'application/json' });
  if (baseline || process.env.COGLATAS_DESKTOP_LAYOUT_SCREENSHOTS === '1') {
    const screenshotPath = info.outputPath(name + '.png');
    await page.screenshot({ path: screenshotPath, animations: 'disabled' });
    await info.attach(name + '.png', { path: screenshotPath, contentType: 'image/png' });
  }
  expect(result.content, name).not.toBeNull();
  if (baseline) return;

  expect.soft(result.overflow, name + ' document overflow').toBeLessThanOrEqual(1);
  if (contentSelector !== '.aq-audience') {
    expect.soft(result.shell?.width ?? 0, name + ' shell width').toBeGreaterThanOrEqual(result.viewport.width - 20);
    expect.soft(result.mainOverflow ?? 0, name + ' Main Workspace overflow').toBeLessThanOrEqual(1);
  } else if (result.viewport.width >= 1280) {
    expect.soft(result.utilization, 'respondent reading measure').toBeLessThan(0.85);
  }
  if (options.fullWidth && result.viewport.width >= 1280) {
    expect.soft(result.utilization, name + ' content utilization').toBeGreaterThanOrEqual(0.90);
  }
  if (options.command) {
    const command = page.locator(options.command);
    if (result.viewport.width < 1024) await command.scrollIntoViewIfNeeded();
    await expect.soft(command, name + ' command reachable in the viewport').toBeInViewport({ ratio: 0.95 });
  }
  if (options.editorPanels && result.viewport.width >= 1366) {
    const { outline, canvas, inspector } = result.panels;
    expect(outline && canvas && inspector, 'visible desktop editor panes').toBeTruthy();
    if (outline && canvas && inspector) {
      expect.soft(outline.x + outline.width, 'outline precedes canvas').toBeLessThanOrEqual(canvas.x + 1);
      expect.soft(canvas.x + canvas.width, 'canvas precedes inspector').toBeLessThanOrEqual(inspector.x + 1);
      expect.soft(canvas.width, 'canvas is the widest editor pane').toBeGreaterThan(Math.max(outline.width, inspector.width));
    }
  }
  if (options.dialog) expect(result.panels.dialog, name).not.toBeNull();
  if (result.panels.dialog) {
    const { x, y, width, height } = result.panels.dialog;
    expect.soft(x, 'dialog left').toBeGreaterThanOrEqual(-1);
    expect.soft(y, 'dialog top').toBeGreaterThanOrEqual(-1);
    expect.soft(x + width, 'dialog right').toBeLessThanOrEqual(result.viewport.width + 1);
    expect.soft(y + height, 'dialog bottom').toBeLessThanOrEqual(result.viewport.height + 1);
  }
}

for (const [width, height] of viewports) {
  test.describe(width + ' × ' + height, () => {
    for (const role of [...roles, 'respondent'] as const) {
      test(role, async ({ browser }, info) => {
        const fixture = await loadFixture();
        const workspace = '/app/workspaces/' + encodeURIComponent(fixture.workspaceId);
        const locale: Locale = role === 'learner' || role === 'respondent' ? 'ja' : 'en';
        const context = await browser.newContext({
          baseURL: fixture.origin,
          viewport: { width, height },
          locale: locale === 'ja' ? 'ja-JP' : 'en-US',
          storageState: role === 'respondent' ? undefined : fixture.statePaths[roles.indexOf(role)],
        });
        try {
          await context.addInitScript(language => localStorage.setItem('coglatas.locale', language), locale);
          const page = await context.newPage();
          if (role === 'respondent') {
            await open(page, '/app/aq/surveys/' + encodeURIComponent(fixture.respondentCode), '.aq-audience');
            await expect(page.getByRole('heading', { name: fixture.respondentTitle, exact: true })).toBeVisible();
            await sample(page, info, 'respondent', '.aq-audience');
            return;
          }

          const session = await context.request.get('/api/auth/me');
          expect(session.ok(), role + ' real authenticated session').toBe(true);
          if (role === 'teacher') {
            await open(page, '/app/aq/forms', '.forms-home');
            await sample(page, info, 'teacher-forms', '.forms-home', { fullWidth: true });
            return;
          }
          if (role === 'tenantAdmin') {
            await open(page, '/app/admin/capability-grants', main + ' .aq-page button');
            await sample(page, info, 'tenant-admin', main + ' .aq-page', { fullWidth: true });
            await open(page, '/app/workspaces', '[data-testid="workspace-dashboard"]');
            await page.getByTestId('create-workspace-action').click();
            await expect(page.getByRole('dialog')).toBeVisible();
            await sample(page, info, 'workspace-dialog', '[data-testid="workspace-dashboard"]', { dialog: true });
            await page.getByRole('dialog').getByRole('button', { name: /cancel|キャンセル/i }).click();
            await expect(page.getByRole('dialog')).toBeHidden();
            return;
          }
          if (role === 'workspaceAdmin') {
            await open(page, '/app/workspaces', '[data-testid="workspace-dashboard"]');
            await sample(page, info, 'dashboard', '[data-testid="workspace-dashboard"]', { fullWidth: true });
            await open(page, workspace + '/survey-forms', '.aq-page');
            await sample(page, info, 'workspace-forms', '.aq-page', { fullWidth: true });
            await open(page, workspace + '/survey-templates', '.template-manager');
            await sample(page, info, 'templates', '.template-manager', { fullWidth: true });
            const projects = '[data-testid="projects-overview-page"]';
            await open(page, workspace + '/projects', projects);
            await sample(page, info, 'workspace-projects', projects, { fullWidth: true });
            const members = '[data-testid="workspace-members-page"]';
            await open(page, workspace + '/members', members);
            await sample(page, info, 'workspace-members', members, { fullWidth: true });
          }

          const formId = role === 'learner' ? fixture.learnerFormId : fixture.managerFormId;
          const title = role === 'learner' ? fixture.learnerFormTitle : fixture.managerFormTitle;
          const editPath = workspace + '/survey-forms/' + encodeURIComponent(formId) + '/edit';
          await open(page, editPath + '?view=questions', canvas);
          await expect(page.getByRole('heading', { name: title, exact: true })).toBeVisible();
          await expect(page.locator(editor)).toHaveAttribute('lang', new RegExp('^' + locale));
          await expect(page.locator(save)).toBeVisible();
          await sample(page, info, role + '-questions', editor, {
            fullWidth: true,
            command: save,
            editorPanels: role === 'workspaceAdmin',
          });

          if (role === 'workspaceAdmin') {
            await open(page, editPath + '?view=publication', 'app-aq-workspace-publication');
            await sample(page, info, 'publication', editor, { fullWidth: true });
            if (fixture.resultsFormId) {
              const resultsPath = workspace + '/survey-forms/' + encodeURIComponent(fixture.resultsFormId) + '/edit';
              for (const view of ['responses', 'analytics']) {
                await open(page, resultsPath + '?view=' + view, 'app-aq-workspace-results .results-count');
                await sample(page, info, view, editor, { fullWidth: true });
              }
            }
            if (fixture.eventId && fixture.eventPresentationId) {
              const event = '/app/aq/manage/' + encodeURIComponent(fixture.eventId) + '/presentations/' +
                encodeURIComponent(fixture.eventPresentationId);
              await open(page, event, main + ' h1');
              await sample(page, info, 'event-presentation', main + ' .aq-page', { fullWidth: true });
            }
            if (fixture.eventId && fixture.eventFormId) {
              const event = '/app/aq/manage/' + encodeURIComponent(fixture.eventId) + '/evaluation-forms';
              const eventEditor = '[data-testid="aq-event-editor"]';
              await open(page, event, '[data-testid="aq-common-form"]');
              await page.getByTestId('aq-common-form').selectOption(fixture.eventFormId);
              await expect(page.locator(eventEditor)).toBeVisible();
              await sample(page, info, 'event-editor', eventEditor, { fullWidth: true });
            }
          }
        } finally {
          await context.close();
        }
      });
    }
  });
}
