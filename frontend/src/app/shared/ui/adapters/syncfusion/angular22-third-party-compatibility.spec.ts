import { ChangeDetectionStrategy, Component } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { By } from '@angular/platform-browser';
import { LucideCircle } from '@lucide/angular';
import { firstValueFrom, map, of } from 'rxjs';

import { SignalrRealtimeTransport } from '../../../../core/realtime/signalr-realtime.transport';
import { AppDataGridComponent } from '../../../grid/app-data-grid/app-data-grid.component';
import { CoglatasDialogComponent } from '../../coglatas-dialog/coglatas-dialog.component';
import { CoglatasFileUploaderComponent } from '../../file-uploader/coglatas-file-uploader.component';
import { SyncfusionDataGridComponent } from './syncfusion-data-grid.component';
import { SYNCFUSION_GANTT_THEME_ASSETS, SyncfusionGanttComponent } from './syncfusion-gantt.component';

@Component({
  changeDetection: ChangeDetectionStrategy.Eager,
  selector: 'app-angular22-third-party-compat-host',
  imports: [CoglatasDialogComponent, CoglatasFileUploaderComponent, LucideCircle],
  standalone: true,
  template: `
    <svg lucideCircle aria-hidden="true" data-testid="lucide-circle"></svg>
    <app-coglatas-file-uploader [multiple]="true" />
    <app-coglatas-dialog [open]="true" title="Compatibility check" />
  `,
})
// eslint-disable-next-line @typescript-eslint/no-extraneous-class -- Angular TestBed requires a template host type even when it has no class logic.
class Angular22ThirdPartyCompatibilityHostComponent {}

describe('Angular 22 third-party compatibility', () => {
  afterEach(() => TestBed.resetTestingModule());

  it('renders the native uploader and shared CDK dialog alongside Lucide', async () => {
    await TestBed.configureTestingModule({
      imports: [Angular22ThirdPartyCompatibilityHostComponent],
    }).compileComponents();

    const fixture = TestBed.createComponent(Angular22ThirdPartyCompatibilityHostComponent);
    fixture.detectChanges();
    await fixture.whenStable();

    {
      const icon = fixture.debugElement.query(By.directive(LucideCircle)).injector.get(LucideCircle);
      const host = fixture.nativeElement as HTMLElement;
      const dialog = host.querySelector('[role="dialog"]');
      const uploader = host.querySelector<HTMLInputElement>('[data-adapter="native"] input[type="file"]');

      expect(uploader?.multiple).toBe(true);
      expect(dialog?.getAttribute('aria-modal')).toBe('true');
      expect(dialog?.textContent).toContain('Compatibility check');
      expect(icon).toBeInstanceOf(LucideCircle);
    }
  });

  it('loads the production Gantt, Syncfusion Grid, and AG Grid Angular integration classes', () => {
    expect(SyncfusionGanttComponent).toBeDefined();
    expect(SyncfusionDataGridComponent).toBeDefined();
    expect(AppDataGridComponent).toBeDefined();
    expect(SYNCFUSION_GANTT_THEME_ASSETS).toContain('assets/vendor/syncfusion/popups/material3.css');
  });

  it('loads the production SignalR transport and preserves RxJS execution in the jsdom test runtime', async () => {
    const inputValue = Number('21'),
      outputValue = await firstValueFrom(of(inputValue).pipe(map((value) => value + value)));

    expect(SignalrRealtimeTransport).toBeDefined();
    expect(outputValue).toBe(Number('42'));
    expect(window.document).toBe(document);
    expect(document.createElement('div')).toBeInstanceOf(HTMLElement);
  });

  it('loads the zone.js runtime used by the retained Storybook browser target', async () => {
    await import('zone.js');

    expect(Reflect.get(globalThis, 'Zone')).toBeDefined();
  });
});
