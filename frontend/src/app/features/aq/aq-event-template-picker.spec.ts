import { TestBed } from '@angular/core/testing';
import { HttpErrorResponse } from '@angular/common/http';
import { of, Subject, throwError } from 'rxjs';
import { AuthSessionFacade } from '../../core/auth/auth-session.facade';
import { RealtimeFacade, type ProtectedStateClearer, type RealtimeCatchUpCallback } from '../../core/realtime/realtime.facade';
import { AqApi } from './aq-api';
import { AqEventTemplatePicker } from './aq-event-template-picker';

describe(AqEventTemplatePicker.name, () => {
  it('loads permitted Personal and Tenant libraries when Workspace access is denied and clears stale preview responses', () => {
    const personalPreview = new Subject<unknown>();
    const read = vi.fn((path: string, params?: Record<string, string>) => {
      switch (path) {
        case 'survey-templates':
          if (params?.['scopeType'] === 'personal') {
            return of({ items: [{ id: 'private', scope: 'personal', title: 'Personal draft template' }] });
          }
          if (params?.['scopeType'] === 'tenant') {
            return of({ items: [{ id: 'shared', scope: 'tenant', title: 'Tenant template' }] });
          }
          return throwError(() => new HttpErrorResponse({ status: 404 }));
        case 'survey-templates/private/versions':
          return of({ items: [{ id: 'pv', title: 'Personal draft template', versionNo: 1 }] });
        case 'survey-templates/private/versions/pv': return personalPreview;
        case 'survey-templates/shared/versions':
          return of({ items: [{ id: 'tv', title: 'Tenant template', versionNo: 1 }] });
        case 'survey-templates/shared/versions/tv':
          return of({ id: 'tv', title: 'Tenant template', versionNo: 1, fields: [] });
        default: throw new Error(path);
      }
    });
    const selection = vi.fn();
    TestBed.configureTestingModule({ providers: [
      { provide: AqApi, useValue: { read } },
      { provide: RealtimeFacade, useValue: {
        registerProtectedStateClearer: () => () => {}, registerCatchUp: () => () => {},
      } },
      { provide: AuthSessionFacade, useValue: {
        currentUser: () => ({ userId: 'actor' }),
        currentTenant: () => ({ tenantId: 'organization', isAvailable: true, isPlatformScope: false }),
      } },
    ] });
    const fixture = TestBed.createComponent(AqEventTemplatePicker);
    fixture.componentRef.setInput('workspaceId', 'workspace');
    fixture.componentInstance.selection.subscribe(selection);
    fixture.detectChanges();
    const choose = (index: number, value: string) => {
      const control: HTMLSelectElement = fixture.nativeElement.querySelectorAll('select')[index];
      control.value = value;
      control.dispatchEvent(new Event('change'));
      fixture.detectChanges();
    };

    expect(fixture.nativeElement.querySelector('[role="alert"]')).not.toBeNull();
    choose(0, 'personal');
    expect(read).toHaveBeenCalledWith('survey-templates', { scopeType: 'personal', scopeId: 'actor' });
    choose(1, 'private');
    choose(2, 'pv');
    choose(0, 'tenant');
    expect(read).toHaveBeenCalledWith('survey-templates', { scopeType: 'tenant', scopeId: 'organization' });
    personalPreview.next({ id: 'pv', title: 'Personal draft template', versionNo: 1, fields: [] });
    expect(selection).not.toHaveBeenCalledWith({ templateId: 'private', templateVersionId: 'pv' });
    choose(1, 'shared');
    choose(2, 'tv');
    expect(selection).toHaveBeenLastCalledWith({ templateId: 'shared', templateVersionId: 'tv' });
  });

  it('reloads its library after authorization catch-up without bringing back the old search results', async () => {
    const pendingSearch = new Subject<unknown>();
    const initial = { id: 'initial', scope: 'workspace', title: 'Initial template' };
    const refreshed = { id: 'refreshed', scope: 'workspace', title: 'Current template' };
    const read = vi.fn()
      .mockReturnValueOnce(of({ items: [initial] }))
      .mockReturnValueOnce(pendingSearch)
      .mockReturnValueOnce(of({ items: [refreshed] }));
    let clear!: ProtectedStateClearer;
    let catchUp!: RealtimeCatchUpCallback;
    TestBed.configureTestingModule({ providers: [
      { provide: AqApi, useValue: { read } },
      { provide: RealtimeFacade, useValue: {
        registerProtectedStateClearer: (_owner: string, callback: ProtectedStateClearer) => {
          clear = callback;
          return () => {};
        },
        registerCatchUp: (_owner: string, callback: RealtimeCatchUpCallback) => {
          catchUp = callback;
          return () => {};
        },
      } },
      { provide: AuthSessionFacade, useValue: {
        currentUser: () => ({ userId: 'actor' }),
        currentTenant: () => ({ tenantId: 'organization', isAvailable: true, isPlatformScope: false }),
      } },
    ] });
    const fixture = TestBed.createComponent(AqEventTemplatePicker);
    fixture.componentRef.setInput('workspaceId', 'workspace');
    fixture.detectChanges();
    const search: HTMLInputElement = fixture.nativeElement.querySelector('input[type="search"]');
    search.value = 'old query';
    search.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    fixture.detectChanges();
    expect(read).toHaveBeenLastCalledWith('survey-templates', { scopeType: 'all', scopeId: 'workspace', search: 'old query' });

    clear('authorization');
    pendingSearch.next({ items: [{ id: 'stale', scope: 'workspace', title: 'Stale template' }] });
    fixture.detectChanges();
    expect(read).toHaveBeenCalledTimes(2);
    expect(search.value).toBe('');
    expect(fixture.nativeElement.textContent).not.toContain('Stale template');

    await catchUp({ deniedOwners: new Set() });
    fixture.detectChanges();
    expect(read).toHaveBeenLastCalledWith('survey-templates', { scopeType: 'all', scopeId: 'workspace' });
    expect(fixture.nativeElement.textContent).toContain('Current template');
    clear('workspace');
    await catchUp({ deniedOwners: new Set() });
    expect(read).toHaveBeenCalledTimes(3);
  });
});
