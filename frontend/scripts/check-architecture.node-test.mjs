import assert from 'node:assert/strict';
import test from 'node:test';

import {
  findAgGridEnterpriseImports,
  findDisallowedDhtmlxImports,
  findDisallowedSignalrImports,
  findDisallowedSyncfusionImports,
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

test('rejects direct Syncfusion imports from a feature path', () => {
  const offenders = findDisallowedSyncfusionImports([
    {
      path: '/repo/frontend/src/app/features/files/files-page.component.ts',
      source: "import { UploaderComponent } from '@syncfusion/ej2-angular-inputs';"
    }
  ]);

  assert.deepEqual(offenders, ['/repo/frontend/src/app/features/files/files-page.component.ts']);
});

test('allows Syncfusion imports only in approved adapter locations', () => {
  const offenders = findDisallowedSyncfusionImports([
    {
      path: '/repo/frontend/src/app/shared/ui/adapters/syncfusion/syncfusion-uploader.adapter.ts',
      source: "import { UploaderComponent } from '@syncfusion/ej2-angular-inputs';"
    },
    {
      path: '/repo/frontend/src/app/shared/ui/adapters/syncfusion/syncfusion-uploader.adapter.ts',
      source: "import { UploaderComponent } from '@syncfusion/ej2-angular-inputs';"
    },
    {
      path: '/repo/frontend/src/app/shared/ui/adapters/syncfusion/syncfusion-gantt.component.ts',
      source: "import { GanttModule } from '@syncfusion/ej2-angular-gantt';"
    }
  ]);

  assert.deepEqual(offenders, []);
});

test('rejects standalone Grid restoration while allowing its Gantt and Community replacements', () => {
  const standaloneImport = '/repo/frontend/src/app/shared/ui/adapters/syncfusion/grid-loader.ts';
  const standaloneComponent = '/repo/frontend/src/app/shared/ui/adapters/syncfusion/syncfusion-data-grid.component.html';
  const routeSelector = '/repo/frontend/src/app/features/admin/audit.html';
  const adapterInput = '/repo/frontend/src/app/shared/grid/app-data-grid/app-data-grid.component.ts';
  assert.deepEqual(findRetiredStandaloneGridSources([
    { path: standaloneImport, source: "const grid = import('@syncfusion/ej2-angular-grids/safe-path');" },
    { path: standaloneComponent, source: '<section></section>' },
    { path: routeSelector, source: '<app-data-grid [migrationTarget]="target" />' },
    { path: adapterInput, source: '@Input() migrationTarget?: string;' },
    { path: '/repo/frontend/src/app/shared/ui/adapters/syncfusion/gantt.ts', source: "import { GanttModule } from '@syncfusion/ej2-angular-gantt';" },
    { path: '/repo/frontend/src/app/shared/ui/adapters/syncfusion/treegrid.ts', source: "import { Grid } from '@syncfusion/ej2-grids';" },
    { path: '/repo/frontend/src/app/shared/grid/community.ts', source: "import { GridApi } from 'ag-grid-community';" },
  ]), [standaloneImport, standaloneComponent, routeSelector, adapterInput]);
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
