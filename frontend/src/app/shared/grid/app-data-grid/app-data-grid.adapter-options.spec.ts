import { TestBed } from '@angular/core/testing';
import { By } from '@angular/platform-browser';
import { AgGridAngular } from 'ag-grid-angular';
import type { CellClickedEvent, FilterChangedEvent, GridReadyEvent, PaginationChangedEvent, SortChangedEvent } from 'ag-grid-community';

import { FrontendFeatureFlagsService } from '../../../core/feature-flags/frontend-feature-flags.service';
import { AppDataGridComponent } from './app-data-grid.component';

interface TestRow {
  readonly id: string;
  readonly label: string;
}

describe('AppDataGrid adapter options', () => {
  afterEach(() => TestBed.resetTestingModule());

  it('forwards Community user column events with stable IDs and explicit clears', async () => {
    await TestBed.configureTestingModule({
      imports: [AppDataGridComponent],
      providers: [{ provide: FrontendFeatureFlagsService, useValue: { syncfusionGridEnabled: () => false } }],
    }).compileComponents();
    const fixture = TestBed.createComponent(AppDataGridComponent<TestRow>);
    fixture.componentRef.setInput('ariaLabel', 'Documents');
    fixture.componentRef.setInput('columns', [{ field: 'label', colId: 'document-label', headerName: 'Document', filter: 'text' }]);
    fixture.detectChanges();
    const grid = fixture.debugElement.query(By.directive(AgGridAngular)).componentInstance as AgGridAngular<TestRow>;
    const sort = vi.fn();
    const filter = vi.fn();
    fixture.componentInstance.sortChanged.subscribe(sort);
    fixture.componentInstance.filterChanged.subscribe(filter);
    const column = { getColId: () => 'document-label', getSort: () => 'asc' };

    expect(fixture.componentInstance.columnDefs[0]).toMatchObject({
      filter: 'agTextColumnFilter',
      filterParams: { filterOptions: ['contains'], maxNumConditions: 1 },
    });
    grid.sortChanged.emit({ source: 'api', columns: [column] } as unknown as SortChangedEvent<TestRow>);
    grid.sortChanged.emit({ source: 'uiColumnSorted', columns: [column] } as unknown as SortChangedEvent<TestRow>);
    grid.sortChanged.emit({ source: 'uiColumnSorted', columns: [{ ...column, getSort: () => null }] } as unknown as SortChangedEvent<TestRow>);

    const api = { getColumnFilterModel: vi.fn().mockReturnValue({ filterType: 'text', filter: 'draft' }) };
    const filterEvent = { api, columns: [column] };
    grid.filterChanged.emit({ ...filterEvent, source: 'api' } as unknown as FilterChangedEvent<TestRow>);
    grid.filterChanged.emit({ ...filterEvent, source: 'columnFilter' } as unknown as FilterChangedEvent<TestRow>);
    api.getColumnFilterModel.mockReturnValue(null);
    grid.filterChanged.emit({ ...filterEvent, source: 'columnFilter' } as unknown as FilterChangedEvent<TestRow>);

    expect(sort.mock.calls).toEqual([
      [{ columnId: 'document-label', direction: 'ascending' }],
      [{ columnId: 'document-label', direction: null }],
    ]);
    expect(filter.mock.calls).toEqual([
      [{ columnId: 'document-label', value: 'draft' }],
      [{ columnId: 'document-label', value: null }],
    ]);
  });

  it('emits each Community page and size change once without echoing grid setup or row replacement', async () => {
    await TestBed.configureTestingModule({
      imports: [AppDataGridComponent],
      providers: [{ provide: FrontendFeatureFlagsService, useValue: { syncfusionGridEnabled: () => false } }],
    }).compileComponents();
    const fixture = TestBed.createComponent(AppDataGridComponent<TestRow>);
    fixture.componentRef.setInput('ariaLabel', 'Documents');
    fixture.detectChanges();
    const grid = fixture.debugElement.query(By.directive(AgGridAngular)).componentInstance as AgGridAngular<TestRow>;
    const change = vi.fn();
    fixture.componentInstance.pageChanged.subscribe(change);
    const api = {
      paginationGetCurrentPage: vi.fn().mockReturnValue(0),
      paginationGetPageSize: vi.fn().mockReturnValue(50),
    };
    const emit = (event: Pick<PaginationChangedEvent<TestRow>, 'newData' | 'newPage' | 'newPageSize'>) => {
      grid.paginationChanged.emit({ api, ...event } as unknown as PaginationChangedEvent<TestRow>);
    };

    grid.gridReady.emit({ api } as unknown as GridReadyEvent<TestRow>);
    emit({ newPage: true });
    expect(change).not.toHaveBeenCalled();

    api.paginationGetCurrentPage.mockReturnValue(1);
    emit({ newPage: true });
    api.paginationGetCurrentPage.mockReturnValue(0);
    api.paginationGetPageSize.mockReturnValue(100);
    emit({ newPage: true });
    emit({ newPage: false, newPageSize: true });
    api.paginationGetPageSize.mockReturnValue(50);
    emit({ newPage: true, newPageSize: true, newData: true });
    fixture.componentRef.setInput('pagination', false);
    emit({ newPage: true });

    expect(change.mock.calls).toEqual([[{ page: 2, pageSize: 50 }], [{ page: 1, pageSize: 100 }]]);
  });

  it('keeps the Community column and row inputs stable until their source inputs change', () => {
    TestBed.configureTestingModule({
      providers: [{ provide: FrontendFeatureFlagsService, useValue: { syncfusionGridEnabled: () => false } }],
    });
    const component = TestBed.runInInjectionContext(() => new AppDataGridComponent<TestRow>());
    const row = { id: 'file-row', label: 'Unicode notes' };
    component.columns = [{ headerName: 'File', actions: () => [{ id: 'preview', label: 'Preview', row }] }];
    component.rows = [row];

    const columns = component.columnDefs;
    const rows = component.rowData;
    expect(component.columnDefs).toBe(columns);
    expect(component.rowData).toBe(rows);

    component.columns = [{ headerName: 'ファイル', field: 'label' }];
    const currentRow = { ...row, label: 'Updated notes' };
    component.rows = [currentRow];
    expect(component.columnDefs).not.toBe(columns);
    expect(component.columnDefs[0].headerName).toBe('ファイル');
    expect(component.rowData).not.toBe(rows);
    expect(component.rowData).toEqual([currentRow]);
  });

  it.each(['Enter', ' '])('activates an enabled fallback action once with %s without grid interception', (key) => {
    TestBed.configureTestingModule({
      providers: [{ provide: FrontendFeatureFlagsService, useValue: { syncfusionGridEnabled: () => false } }],
    });
    const component = TestBed.runInInjectionContext(() => new AppDataGridComponent<TestRow>());
    const row = { id: 'file-row', label: 'Unicode notes' };
    component.columns = [{ headerName: 'File', actions: () => [{ id: 'preview', label: 'Preview', row }] }];
    const render = component.columnDefs[0].cellRenderer as (params: { data: TestRow }) => HTMLElement;
    const container = render({ data: row });
    const button = container.querySelector('button')!;
    expect(button.dataset['gridActionRowId']).toBe(row.id);
    const actions: unknown[] = [];
    const intercepted: unknown[] = [];
    component.actionInvoked.subscribe((event) => actions.push(event));
    container.addEventListener('keydown', (event) => intercepted.push(event));

    const press = (repeat = false) => new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, repeat });
    const event = press();
    button.dispatchEvent(event);
    expect(actions).toEqual([{ actionId: 'preview', row, trigger: button }]);
    expect(event.defaultPrevented).toBe(true);
    expect(intercepted).toEqual([]);

    button.dispatchEvent(press(true));
    button.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, isComposing: true }));
    button.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, keyCode: 229 }));
    button.setAttribute('aria-disabled', 'true');
    button.dispatchEvent(press());
    expect(actions).toHaveLength(1);
    const tab = new KeyboardEvent('keydown', { key: 'Tab', bubbles: true, cancelable: true });
    button.dispatchEvent(tab);
    expect(tab.defaultPrevented).toBe(false);
    expect(intercepted).toEqual([tab]);
  });

  it('uses the bounded AG scroll surface and emits a row activation with its focus trigger', () => {
    TestBed.configureTestingModule({
      providers: [{ provide: FrontendFeatureFlagsService, useValue: { syncfusionGridEnabled: () => false } }],
    });
    const component = TestBed.runInInjectionContext(() => new AppDataGridComponent<TestRow>());
    component.stickyHeader = true;
    expect(component.pagination).toBe(true);
    const activations: unknown[] = [];
    component.rowActivated.subscribe((event) => activations.push(event));
    const cell = document.createElement('div');
    cell.className = 'ag-cell';
    document.body.append(cell);

    component.handleCellClicked({
      data: { id: 'ag-row', label: 'AG row' },
      event: { target: cell } as unknown as Event,
    } as CellClickedEvent<TestRow>);

    expect(component.gridOptions.domLayout).toBe('normal');
    expect(component.gridOptions).toBe(component.gridOptions);
    expect(activations).toEqual([{
      row: { id: 'ag-row', label: 'AG row' },
      trigger: cell,
    }]);
    cell.remove();
  });

  it('does not activate a row when its disabled AG action is clicked', () => {
    TestBed.configureTestingModule({
      providers: [{ provide: FrontendFeatureFlagsService, useValue: { syncfusionGridEnabled: () => false } }],
    });
    const component = TestBed.runInInjectionContext(() => new AppDataGridComponent<TestRow>());
    const actions: unknown[] = [];
    const activations: unknown[] = [];
    component.actionInvoked.subscribe((event) => actions.push(event));
    component.rowActivated.subscribe((event) => activations.push(event));
    const action = document.createElement('button');
    action.dataset['gridAction'] = 'openAuditDetail';
    action.setAttribute('aria-disabled', 'true');
    document.body.append(action);

    component.handleCellClicked({
      data: { id: 'ag-row', label: 'AG row' },
      event: { target: action } as unknown as Event,
    } as CellClickedEvent<TestRow>);

    expect(actions).toEqual([]);
    expect(activations).toEqual([]);
    action.remove();
  });

  it('does not mount a Community grid with retained rows when its owner signals denial or an error', async () => {
    await TestBed.configureTestingModule({
      imports: [AppDataGridComponent],
      providers: [{ provide: FrontendFeatureFlagsService, useValue: { syncfusionGridEnabled: () => false } }],
    }).compileComponents();
    const fixture = TestBed.createComponent(AppDataGridComponent<TestRow>);
    const host = fixture.nativeElement as HTMLElement;
    fixture.componentRef.setInput('ariaLabel', 'Documents');
    fixture.componentRef.setInput('rows', [{ id: 'known', label: 'Previous projection' }]);
    fixture.componentRef.setInput('columns', [{ field: 'label', headerName: 'Name' }]);
    fixture.componentRef.setInput('permissionDenied', true);
    fixture.componentRef.setInput('error', 'Documents could not be loaded.');
    fixture.detectChanges();

    expect(host.querySelector('[data-testid="app-data-grid-permission-denied"]')?.getAttribute('role')).toBe('alert');
    expect(host.querySelector('ag-grid-angular')).toBeNull();
    expect(host.textContent).not.toContain('Previous projection');

    fixture.componentRef.setInput('permissionDenied', false);
    fixture.detectChanges();
    expect(host.querySelector('[data-testid="app-data-grid-error"]')?.textContent).toContain('Documents could not be loaded.');
    expect(host.querySelector('ag-grid-angular')).toBeNull();
  });

  it('uses the owner-provided empty message when the Community grid finishes loading without rows', async () => {
    await TestBed.configureTestingModule({
      imports: [AppDataGridComponent],
      providers: [{ provide: FrontendFeatureFlagsService, useValue: { syncfusionGridEnabled: () => false } }],
    }).compileComponents();
    const fixture = TestBed.createComponent(AppDataGridComponent<TestRow>);
    const host = fixture.nativeElement as HTMLElement;
    fixture.componentRef.setInput('ariaLabel', 'Documents');
    fixture.componentRef.setInput('emptyState', 'No documents match.');
    fixture.detectChanges();

    expect(host.querySelector('[data-testid="app-data-grid-empty"]')?.textContent).toContain('No documents match.');
    expect(host.querySelector('ag-grid-angular')).toBeNull();
  });
});
