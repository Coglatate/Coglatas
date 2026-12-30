import assert from 'node:assert/strict';
import test from 'node:test';

import {
  findAgGridEnterpriseImports,
  findDisallowedDhtmlxImports,
  findDisallowedSignalrImports,
  findRetiredUiVendorSources,
  findRetiredUiVendorBuildBindings,
  findLegacyThemeTokens,
  findRetiredStandaloneGridSources
} from './check-architecture.mjs';

test('keeps DHTMLX imports inside the visual adapter', () => {
  assert.deepEqual(findDisallowedDhtmlxImports([
    { path: '/repo/frontend/src/app/features/projects/page.ts', source: "const gantt = import('dhtmlx-gantt');" },
    { path: '/repo/frontend/src/app/shared/ui/adapters/dhtmlx/dhtmlx-gantt.component.ts',
      source: "import { Gantt } from 'dhtmlx-gantt';" }
  ]), ['/repo/frontend/src/app/features/projects/page.ts']);
});

test('rejects the retired vendor from feature, former adapter, and legacy browser sources', () => {
  const feature = '/repo/frontend/src/app/features/files/files-page.component.ts';
  const formerAdapter = '/repo/frontend/src/app/shared/ui/adapters/syncfusion/gantt.ts';
  const theme = '/repo/frontend/src/index.html';
  const legacyRegistration = '/repo/coglatas-frontend/src/main.ts';
  assert.deepEqual(findRetiredUiVendorSources([
    { path: feature, source: "const grid = import('@syncfusion/ej2-angular-grids/safe-path');" },
    { path: formerAdapter, source: 'export const placeholder = true;' },
    { path: theme, source: '<link href="assets/vendor/syncfusion/gantt/material3.css">' },
    { path: legacyRegistration, source: 'registerLicense(value);' },
    { path: '/repo/frontend/src/app/shared/grid/community.ts', source: "import { GridApi } from 'ag-grid-community';" },
  ]), [feature, formerAdapter, theme, legacyRegistration]);
});

test('rejects active vendor build inputs while retaining secret exclusion checks', () => {
  const sources = [
    { path: 'Dockerfile', source: 'RUN --mount=type=secret,id=syncfusion_license npm run build:licensed' },
    { path: 'build.yml', source: 'SYNCFUSION_LICENSE: ${{ secrets.SYNCFUSION_LICENSE }}' },
    { path: 'prod.csproj', source: '<Exec Command="npm --prefix frontend run build:hosted:licensed" />' },
    { path: 'build-image.yml', source: 'environment: syncfusion-licensed-build\nrun: "! env | grep -q ^SYNCFUSION_LICENSE="' },
  ];
  assert.deepEqual(findRetiredUiVendorBuildBindings(sources), ['Dockerfile', 'build.yml', 'prod.csproj']);
});

test('rejects restoring the obsolete Grid rollout selector', () => {
  const routeSelector = '/repo/frontend/src/app/features/admin/audit.html';
  const adapterInput = '/repo/frontend/src/app/shared/grid/app-data-grid/app-data-grid.component.ts';
  assert.deepEqual(findRetiredStandaloneGridSources([
    { path: routeSelector, source: '<app-data-grid [migrationTarget]="target" />' },
    { path: adapterInput, source: '@Input() migrationTarget?: string;' },
    { path: '/repo/frontend/src/app/shared/grid/community.ts', source: "import { GridApi } from 'ag-grid-community';" },
  ]), [routeSelector, adapterInput]);
});

test('rejects direct SignalR imports outside the realtime transport adapter', () => {
  const offenders = findDisallowedSignalrImports([
    {
      path: '/repo/frontend/src/app/features/messaging/messaging.facade.ts',
      source: "import { HubConnectionBuilder } from '@microsoft/signalr';"
    },
    {
      path: '/repo/frontend/src/app/core/realtime/signalr-realtime.transport.ts',
      source: "import { HubConnectionBuilder } from '@microsoft/signalr';"
    }
  ]);

  assert.deepEqual(offenders, ['/repo/frontend/src/app/features/messaging/messaging.facade.ts']);
});

test('rejects AG Grid Enterprise from every frontend boundary', () => {
  assert.deepEqual(findAgGridEnterpriseImports([
    { path: '/repo/frontend/src/app/features/projects/project-board.ts', source: "import 'ag-grid-enterprise';" },
    { path: '/repo/frontend/src/app/features/projects/project-grid.ts', source: "const grid = import('ag-grid-enterprise/charts');" },
    { path: '/repo/frontend/src/app/shared/grid/community.ts', source: "import { GridApi } from 'ag-grid-community';" }
  ]), [
    '/repo/frontend/src/app/features/projects/project-board.ts',
    '/repo/frontend/src/app/features/projects/project-grid.ts'
  ]);
});

test('rejects legacy and undefined theme token namespaces from active components', () => {
  const offenders = findLegacyThemeTokens([
    { path: '/repo/frontend/src/app/shared/uploader.ts', source: 'background: var(--coglatas-surface-raised);' },
    { path: '/repo/frontend/src/app/shared/card.scss', source: 'background: var(--coglatas-color-bg-subtle);' },
    { path: '/repo/frontend/src/app/features/admin/audit.scss', source: 'color: var(--coglatas-color-text-on-action);' },
    { path: '/repo/frontend/src/app/shared/good.scss', source: 'background: var(--coglatas-color-bg-surface-subtle); color: var(--coglatas-color-text-inverse);' }
  ]);

  assert.deepEqual(offenders, [
    '/repo/frontend/src/app/shared/uploader.ts',
    '/repo/frontend/src/app/shared/card.scss',
    '/repo/frontend/src/app/features/admin/audit.scss'
  ]);
});
