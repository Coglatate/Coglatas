type U22PilotReceipt = {
  status: 'running' | 'checks-observed' | 'failed';
  stage: string;
  checkpoints: Record<string, boolean | number>;
};

async function exerciseU22TaskDetailPilot(
  page: Page,
  owner: SmokeEvidence,
  ids: { workspaceId: string; workspaceName: string; projectId: string; taskId: string },
  receipt: U22PilotReceipt,
  expectedOwnerFailures: SmokeFailedApiResponse[],
): Promise<void> {
  const { workspaceId, workspaceName, projectId, taskId } = ids;
  const origin = new URL(page.url()).origin;
  expect(new URL(origin).hostname, 'isolated real pilot host').toBe('127.0.0.1');
  expect(origin).toBe(new URL(owner.baseURL).origin);
  expect(smokeEmail.endsWith('.test'), 'synthetic owner').toBe(true);
  expect(pr06ViewerEmail.endsWith('.test'), 'synthetic viewer').toBe(true);
  const browser = page.context().browser();
  expect(browser, 'maintained browser fixture').not.toBeNull();
  if (!browser) throw new Error('Pilot needs a Playwright browser.');
  const taskPath = '/api/tasks/' + taskId;
  const taskUrl = origin + taskPath;
  const routePath = '/app/projects/' + projectId + '/tasks/' + taskId;
  const editor = page.getByTestId('task-description-input');
  const save = page.getByTestId('task-save-button');
  const updatedText = 'U22 accepted Task notes ' + randomUUID().slice(0, 8);
  const staleText = 'U22 unsaved Task notes ' + randomUUID().slice(0, 8);
  const winningText = 'U22 concurrent Task notes ' + randomUUID().slice(0, 8);

  async function readCurrent(actorPage: Page, editable: boolean) {
    const response = await fetchJsonFromPage(actorPage, taskPath);
    expect(response.status, 'authorized canonical Task detail').toBe(200);
    const task = response.body?.task;
    expect(task).toMatchObject({ id: taskId, projectId, workspaceId, uiPermissions: { canUpdate: editable } });
    expect(typeof task?.description).toBe('string');
    const version = Number(task?.version);
    expect(Number.isSafeInteger(version) && version > 0, 'positive canonical version').toBe(true);
    return { version, description: String(task.description) };
  }

  receipt.stage = 'owner-save';
  const original = await readCurrent(page, true);
  receipt.checkpoints.initialVersion = original.version;
  await editor.fill(updatedText);
  const [positive] = await Promise.all([waitForApiResponse(page, 'PATCH', taskPath), save.click()]);
  receipt.checkpoints.ownerSaveStatus = positive.status();
  expect(positive.status()).toBe(200);
  expect(positive.request().postDataJSON()).toMatchObject({ description: updatedText, expectedVersion: original.version });
  expect(Boolean((await positive.request().allHeaders())['x-csrf-token'])).toBe(true);
  await expect(page.getByTestId('task-save-success')).toBeVisible();
  const saved = await readCurrent(page, true);
  expect(saved).toEqual({ version: original.version + 1, description: updatedText });
  await page.reload();
  await expect(editor).toHaveValue(updatedText);
  expect(await readCurrent(page, true)).toEqual(saved);
  receipt.checkpoints.persistedVersion = saved.version;

  receipt.stage = 'competing-owner-session';
  const secondContext = await browser.newContext({ baseURL: origin });
  let winningRequest: Record<string, unknown> | undefined;
  try {
    const secondPage = await secondContext.newPage();
    const second: SmokeEvidence = {
      baseURL: origin, email: smokeEmail, steps: [], pageErrors: [], consoleErrors: [], failedApiResponses: [],
    };
    secondPage.on('pageerror', (error) => second.pageErrors.push(error.message));
    secondPage.on('console', (message) => { if (message.type() === 'error') second.consoleErrors.push(message.text()); });
    secondPage.on('response', (response) => recordFailedApiResponse(response, second));
    await loginAndVerifySession(secondPage, second);
    expect(second.userId).toBe(owner.userId);
    expect(await readCurrent(secondPage, true)).toEqual(saved);
    await editor.fill(staleText);

    let ownerPatchCount = 0;
    let barrierError: unknown;
    const holdOwnerWrite = async (route: import('@playwright/test').Route) => {
      if (route.request().method() !== 'PATCH') {
        await route.fallback();
        return;
      }
      ownerPatchCount++;
      try {
        expect(ownerPatchCount).toBe(1);
        const originalBody = route.request().postDataJSON() as Record<string, unknown>;
        expect(originalBody).toMatchObject({ description: staleText, expectedVersion: saved.version });
        expect(Boolean((await route.request().allHeaders())['x-csrf-token'])).toBe(true);
        receipt.checkpoints.earlierVersionSent = saved.version;
        winningRequest = { ...originalBody, description: winningText };
        const winner = await requestWithCsrf(secondPage, 'PATCH', taskPath, winningRequest);
        receipt.checkpoints.competingSaveStatus = winner.status;
        expect(winner.csrfHeaderPresent).toBe(true);
        expect(winner.status).toBe(200);
        const committed = await readCurrent(secondPage, true);
        expect(committed).toEqual({ version: saved.version + 1, description: winningText });
        receipt.checkpoints.competingVersion = committed.version;
        // Resume the original request bytes. The production controller determines its response.
        await route.continue();
      } catch (error) {
        barrierError = error;
        await route.abort();
      }
    };

    receipt.stage = 'owner-stale-response';
    await page.route(taskUrl, holdOwnerWrite);
    try {
      const [stale] = await Promise.all([
        waitForApiResponse(page, 'PATCH', taskPath, { timeout: 20_000 }),
        save.click(),
      ]).catch((error: unknown) => { throw barrierError ?? error; });
      receipt.checkpoints.staleStatus = stale.status();
      expect(stale.status()).toBe(409);
      expect(await stale.json()).toMatchObject({ error: { code: 'TASK_STALE_VERSION' } });
      expectedOwnerFailures.push({ method: 'PATCH', path: taskPath, status: 409 });
      expect(ownerPatchCount).toBe(1);
      await expect(page.getByTestId('task-save-conflict')).toBeVisible();
      await expect(editor).toHaveValue(staleText);
    } finally {
      await page.unroute(taskUrl, holdOwnerWrite);
    }

    receipt.stage = 'owner-conflict-reload';
    const committed = { version: saved.version + 1, description: winningText };
    expect(await readCurrent(secondPage, true)).toEqual(committed);
    const [reloaded] = await Promise.all([
      waitForApiResponse(page, 'GET', taskPath),
      page.getByTestId('task-conflict-reload-button').click(),
    ]);
    expect(reloaded.status()).toBe(200);
    await expect(page.getByTestId('task-save-conflict')).toHaveCount(0);
    await expect(editor).toHaveValue(winningText);
    expect(await readCurrent(page, true)).toEqual(committed);
    expect(second.pageErrors).toEqual([]);
    expectUnexpectedConsoleErrors(second);
    expectUnexpectedApiFailures(second);
    receipt.checkpoints.conflictRecovered = true;
  } finally {
    await secondContext.close();
  }

  receipt.stage = 'viewer-allowed-read-and-denied-write';
  if (!winningRequest) throw new Error('No canonical competing request was recorded.');
  const viewerContext = await browser.newContext({ baseURL: origin });
  try {
    const viewerPage = await viewerContext.newPage();
    const viewer: SmokeEvidence = {
      baseURL: origin, email: pr06ViewerEmail, steps: [], pageErrors: [], consoleErrors: [], failedApiResponses: [],
    };
    viewerPage.on('pageerror', (error) => viewer.pageErrors.push(error.message));
    viewerPage.on('console', (message) => { if (message.type() === 'error') viewer.consoleErrors.push(message.text()); });
    viewerPage.on('response', (response) => recordFailedApiResponse(response, viewer));
    await loginAndVerifySession(viewerPage, viewer, { email: pr06ViewerEmail, password: smokePassword + ':recipient' });
    expect(viewer.userId).toMatch(/^[0-9a-f-]{36}$/iu);
    expect(viewer.userId).not.toBe(owner.userId);
    const viewerId = viewer.userId;
    const workspaceGrant = await requestWithCsrf(page, 'POST', '/api/workspaces/' + workspaceId + '/members', {
      userId: viewerId, role: 3, // Workspace Member
    });
    expect(workspaceGrant.status).toBe(200);
    expect(workspaceGrant.csrfHeaderPresent).toBe(true);
    const projectGrant = await requestWithCsrf(page, 'POST', '/api/projects/' + projectId + '/members', {
      userId: viewerId, role: 4, // Project Viewer
    });
    expect(projectGrant.status).toBe(200);
    expect(projectGrant.csrfHeaderPresent).toBe(true);
    expect(parseJson(projectGrant.text)).toMatchObject({ userId: viewerId, role: 4 });

    await viewerPage.goto('/app/workspaces');
    const workspaceSwitch = viewerPage.getByTestId('workspace-switcher');
    await workspaceSwitch.selectOption(workspaceId);
    await expect(workspaceSwitch).toHaveValue(workspaceId);
    await expect(viewerPage.getByTestId('workspace-selection-status')).toHaveText(workspaceName);
    await viewerPage.goto(routePath);
    await expect(viewerPage.getByTestId('task-detail-page')).toBeVisible();
    await expect(viewerPage.getByTestId('task-editor-readonly-note')).toBeVisible();
    await expect(viewerPage.getByTestId('task-description-input')).toHaveValue(winningText);
    await expect(viewerPage.getByTestId('task-description-input')).toHaveJSProperty('readOnly', true);
    await expect(viewerPage.getByTestId('task-save-button')).toBeDisabled();
    const viewerSnapshot = await readCurrent(viewerPage, false);
    expect(viewerSnapshot).toEqual({ version: saved.version + 1, description: winningText });
    receipt.checkpoints.viewerReadStatus = 200;
    const denied = await requestWithCsrf(viewerPage, 'PATCH', taskPath, {
      ...winningRequest, expectedVersion: viewerSnapshot.version, description: 'U22 denied Viewer Task notes',
    });
    receipt.checkpoints.viewerWriteStatus = denied.status;
    receipt.checkpoints.viewerWriteCsrfPresent = denied.csrfHeaderPresent;
    expect(denied.csrfHeaderPresent).toBe(true);
    expect(denied.status).toBe(403);
    expect(parseJson(denied.text)).toMatchObject({ error: { code: 'TASK_FORBIDDEN' } });
    expect(await readCurrent(viewerPage, false)).toEqual(viewerSnapshot);
    expect(await readCurrent(page, true)).toEqual(viewerSnapshot);
    expect(viewer.pageErrors).toEqual([]);
    const expectedViewerFailure = [{ method: 'PATCH', path: taskPath, status: 403 }];
    expectUnexpectedConsoleErrors(viewer, expectedViewerFailure);
    expectUnexpectedApiFailures(viewer, expectedViewerFailure);
    receipt.checkpoints.viewerDenialLeftStateUnchanged = true;
  } finally {
    await viewerContext.close();
  }
  receipt.stage = 'complete';
}
