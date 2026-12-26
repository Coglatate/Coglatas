import {
  AfterViewInit,
  ChangeDetectionStrategy,
  Component,
  EventEmitter,
  Input,
  Output,
  ViewChild,
  computed,
  effect,
  inject,
} from '@angular/core';
import { AgGridAngular } from 'ag-grid-angular';
import {
  AllCommunityModule,
  CellClickedEvent,
  ColDef,
  type FilterChangedEvent,
  type GridApi,
  GridOptions,
  type GridReadyEvent,
  Module,
  ModuleRegistry,
  type PaginationChangedEvent,
  type SortChangedEvent,
  type TextFilterModel,
} from 'ag-grid-community';

import { I18nService } from '../../../core/i18n/i18n.service';
import { bindGridActionKeyboard } from './app-data-grid-action-keyboard';
import {
  APP_DATA_GRID_DEFAULT_PAGE_SIZE,
  APP_DATA_GRID_MAXIMUM_PAGE_SIZE,
  AppDataGridActionEvent,
  AppDataGridColumnDef,
  AppDataGridFilterChange,
  AppDataGridPageChange,
  AppDataGridRowActivationEvent,
  AppDataGridSelectionChange,
  AppDataGridSelectionMode,
  AppDataGridSortChange,
  clampAppDataGridPageSize
} from './app-data-grid.types';

ModuleRegistry.registerModules([AllCommunityModule]);

@Component({
  changeDetection: ChangeDetectionStrategy.Eager,
  selector: 'app-data-grid',
  standalone: true,
  imports: [AgGridAngular],
  templateUrl: './app-data-grid.component.html',
  styleUrl: './app-data-grid.component.scss',
})
export class AppDataGridComponent<TData extends object> implements AfterViewInit {
  protected readonly i18n = inject(I18nService);
  @ViewChild(AgGridAngular) private agGrid?: AgGridAngular<TData>;

  private sourceRows: readonly TData[] = [];
  private sourceColumns: readonly AppDataGridColumnDef<TData>[] = [];
  rowData: TData[] = [];
  columnDefs: ColDef<TData>[] = [];

  // Refresh the grid only when its inputs change. Unrelated host updates
  // should leave rendered action controls mounted and focused.
  @Input()
  set rows(rows: readonly TData[]) {
    this.sourceRows = rows;
    this.rowData = [...rows];
  }
  get rows(): readonly TData[] { return this.sourceRows; }

  @Input()
  set columns(columns: readonly AppDataGridColumnDef<TData>[]) {
    this.sourceColumns = columns;
    this.columnDefs = columns.map((column) => ({
      ...column,
      ...(column.filter ? {
        filter: 'agTextColumnFilter',
        filterParams: { filterOptions: ['contains'], maxNumConditions: 1 },
      } : {}),
      valueGetter: column.valueGetter
        ? (params) => column.valueGetter?.({ data: params.data })
        : undefined,
      valueFormatter: column.valueFormatter
        ? (params) => column.valueFormatter?.({ data: params.data, value: params.value })
        : undefined,
      // Feature-owned renderers take precedence over the shared action renderer.
      cellRenderer: column.cellRenderer ?? (column.actions
        ? (params: { data?: TData }) => this.renderActions(column, params.data)
        : undefined)
    })) as unknown as ColDef<TData>[];
  }
  get columns(): readonly AppDataGridColumnDef<TData>[] { return this.sourceColumns; }

  @Input() loading = false;
  @Input() defaultPageSize = APP_DATA_GRID_DEFAULT_PAGE_SIZE;
  @Input() maximumPageSize = APP_DATA_GRID_MAXIMUM_PAGE_SIZE;
  /** Disable local paging when a feature already supplies one server page. */
  @Input() pagination = true;
  @Input() showPageLimit = true;
  @Input() rowIdField: keyof TData & string = 'id' as keyof TData & string;
  @Input({ required: true }) ariaLabel = '';
  @Input() selectionMode: AppDataGridSelectionMode = 'none';
  @Input() rowHeight?: number;
  /** Adapter-neutral request for a sticky header in long, in-page grids. */
  @Input() stickyHeader = false;
  @Input() page = 1;
  @Input() error: string | null = null;
  @Input() emptyState: string | null = null;
  @Input() permissionDenied = false;
  @Output() actionInvoked = new EventEmitter<AppDataGridActionEvent<TData>>();
  @Output() rowActivated = new EventEmitter<AppDataGridRowActivationEvent<TData>>();
  @Output() selectionChanged = new EventEmitter<AppDataGridSelectionChange<TData>>();
  @Output() pageChanged = new EventEmitter<AppDataGridPageChange>();
  @Output() sortChanged = new EventEmitter<AppDataGridSortChange>();
  @Output() filterChanged = new EventEmitter<AppDataGridFilterChange>();

  readonly agGridLocaleText = computed(() => this.i18n.agGridLocaleText());
  private communityPage?: AppDataGridPageChange;
  private readonly refreshLocalizedGrid = effect(() => {
    this.i18n.locale();
    this.refreshAgGridLocale();
  });

  readonly modules: Module[] = [AllCommunityModule];
  readonly defaultColDef: ColDef<TData> = {
    resizable: true,
    sortable: true,
    filter: false,
    suppressHeaderMenuButton: true,
    wrapHeaderText: true,
    autoHeaderHeight: true
  };
  // Keep these references stable. Recreating GridOptions on every Angular
  // change-detection pass causes AG Grid to reprocess its configuration while
  // a feature updates unrelated local state such as density or columns.
  private readonly autoHeightGridOptions: GridOptions<TData> = {
    theme: 'legacy',
    rowModelType: 'clientSide',
    domLayout: 'autoHeight',
    suppressContextMenu: true,
    suppressCellFocus: false,
    enableCellTextSelection: true,
    ensureDomOrder: true,
    suppressCsvExport: true
  };
  private readonly stickyHeaderGridOptions: GridOptions<TData> = {
    ...this.autoHeightGridOptions,
    // A sticky audit header needs a bounded adapter scroll surface. With
    // autoHeight, an overflow-x ancestor prevents CSS sticky from following
    // document scroll; normal layout keeps the native AG header fixed while
    // its rows scroll beneath it instead.
    domLayout: 'normal',
  };

  get gridOptions(): GridOptions<TData> {
    return this.stickyHeader ? this.stickyHeaderGridOptions : this.autoHeightGridOptions;
  }

  get rowSelection(): GridOptions<TData>['rowSelection'] {
    if (this.selectionMode === 'none') {
      return undefined;
    }

    return this.selectionMode === 'multiple'
      ? { mode: 'multiRow', checkboxes: true, headerCheckbox: true, enableClickSelection: false }
      : { mode: 'singleRow', checkboxes: true, enableClickSelection: false };
  }

  get boundedPageSize(): number {
    return clampAppDataGridPageSize(this.defaultPageSize, this.maximumPageSize);
  }

  get pageSizeOptions(): number[] {
    return [this.boundedPageSize, this.maximumPageSize]
      .map((size) => clampAppDataGridPageSize(size, this.maximumPageSize))
      .filter((size, index, sizes) => sizes.indexOf(size) === index);
  }

  get maximumPageSizeLabel(): string {
    return this.i18n.formatNumber(Math.min(this.maximumPageSize, APP_DATA_GRID_MAXIMUM_PAGE_SIZE));
  }

  getRowId = (params: { data: TData }): string => String(params.data[this.rowIdField]);

  ngAfterViewInit(): void {
    this.refreshAgGridLocale();
  }

  handleCellClicked(event: CellClickedEvent<TData>): void {
    const target = event.event?.target;
    if (!(target instanceof HTMLElement) || !event.data) {
      return;
    }

    const actionTarget = target.closest<HTMLElement>('[data-grid-action]');
    const actionId = actionTarget?.dataset['gridAction'];
    if (actionTarget) {
      if (actionId && actionTarget.getAttribute('aria-disabled') !== 'true') {
        this.actionInvoked.emit({ actionId, row: event.data, trigger: actionTarget });
      }
      return;
    }

    const trigger = target.closest<HTMLElement>('.ag-cell') ?? target;
    this.rowActivated.emit({ row: event.data, trigger });
  }

  handleSelectionChanged(event: { api: { getSelectedRows(): TData[] } }): void {
    if (this.selectionMode === 'none') {
      return;
    }
    this.selectionChanged.emit({ rows: event.api.getSelectedRows() });
  }

  handleSortChanged(event: SortChangedEvent<TData>): void {
    if (event.source !== 'uiColumnSorted') { return; }
    for (const column of event.columns ?? []) {
      const sort = column.getSort();
      this.sortChanged.emit({
        columnId: column.getColId(),
        direction: sort === 'asc' ? 'ascending' : sort === 'desc' ? 'descending' : null,
      });
    }
  }

  handleFilterChanged(event: FilterChangedEvent<TData>): void {
    if (event.source !== 'columnFilter' || event.afterDataChange) { return; }
    for (const column of event.columns) {
      const columnId = column.getColId();
      const model = event.api.getColumnFilterModel<TextFilterModel>(columnId);
      this.filterChanged.emit({ columnId, value: model?.filter ?? null });
    }
  }

  handleCommunityGridReady(event: GridReadyEvent<TData>): void {
    this.communityPage = this.readCommunityPage(event.api);
  }

  handlePaginationChanged(event: PaginationChangedEvent<TData>): void {
    if (!this.pagination) { return; }
    const previous = this.communityPage;
    const current = this.readCommunityPage(event.api);
    this.communityPage = current;
    if (!previous || event.newData || !(event.newPage || event.newPageSize)) { return; }
    if (previous.page !== current.page || previous.pageSize !== current.pageSize) {
      this.pageChanged.emit(current);
    }
  }

  private readCommunityPage(api: GridApi<TData>): AppDataGridPageChange {
    return { page: api.paginationGetCurrentPage() + 1, pageSize: api.paginationGetPageSize() };
  }

  /** Adapter-neutral imperative reset for feature-owned contextual toolbars. */
  clearSelection(): void {
    this.agGrid?.api.deselectAll();
  }

  /** Select every row currently rendered by the adapter. */
  selectAllRows(): void {
    if (this.selectionMode !== 'multiple') {
      return;
    }

    this.agGrid?.api.selectAll();
  }

  private renderActions(column: AppDataGridColumnDef<TData>, row: TData | undefined): HTMLElement | string {
    if (!row || !column.actions) {
      return '';
    }

    const actions = column.actions(row);
    const container = document.createElement('div');
    container.className = 'app-grid-actions';

    if (actions.length === 0) {
      const empty = document.createElement('span');
      empty.className = 'app-grid-actions__empty';
      empty.textContent = this.i18n.translate('grid.noActions');
      container.append(empty);
      return container;
    }

    for (const action of actions) {
      const button = document.createElement('button');
      button.type = 'button';
      button.className = action.destructive
        ? 'app-grid-actions__button app-grid-actions__button--danger'
        : 'app-grid-actions__button';
      button.textContent = action.label;
      button.dataset['gridAction'] = action.id;
      button.dataset['gridActionRowId'] = String(row[this.rowIdField]);
      button.setAttribute('aria-label', action.label);
      button.setAttribute('aria-disabled', action.disabled ? 'true' : 'false');
      bindGridActionKeyboard(button, () => {
        this.actionInvoked.emit({ actionId: action.id, row, trigger: button });
      });
      if (action.disabledReason) {
        button.title = action.disabledReason;
      }
      container.append(button);
    }

    return container;
  }

  private refreshAgGridLocale(): void {
    this.agGrid?.api.refreshHeader();
    this.agGrid?.api.refreshCells({ force: true });
  }
}
