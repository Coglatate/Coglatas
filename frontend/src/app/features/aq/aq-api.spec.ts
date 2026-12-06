import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { TestBed } from '@angular/core/testing';
import { CsrfTokenService } from '../../core/auth/csrf-token.service';
import { AqApi } from './aq-api';

describe('AQ workspace member reads', () => {
  it('resolves the workspace from the authorized project response before reading its member projection', () => {
    TestBed.configureTestingModule({ providers: [
      provideHttpClient(), provideHttpClientTesting(), { provide: CsrfTokenService, useValue: {} },
    ] });
    const api = TestBed.inject(AqApi);
    const http = TestBed.inject(HttpTestingController);
    const received = vi.fn();
    api.projectWorkspaceMembers('project').subscribe(received);

    http.expectNone('/api/workspaces/workspace/members');
    http.expectOne({ method: 'GET', url: '/api/projects/project' }).flush({ workspaceId: 'workspace' });
    const members = [{ userId: 'visible', displayName: 'Visible member' }];
    http.expectOne({ method: 'GET', url: '/api/workspaces/workspace/members' }).flush(members);
    expect(received).toHaveBeenCalledWith(members);
    http.verify();
  });
});

it('encodes the selected QR PDF target IDs as repeated query values', () => {
  TestBed.configureTestingModule({ providers: [
    provideHttpClient(), provideHttpClientTesting(), { provide: CsrfTokenService, useValue: {} },
  ] });
  const api = TestBed.inject(AqApi);
  const http = TestBed.inject(HttpTestingController);
  const route = 'survey-campaigns/campaign/qr-export/selected';
  const pdf = new Blob(['%PDF-1.4'], { type: 'application/pdf' });
  const received = vi.fn();
  api.download(route, { targetIds: ['first', 'second'], layout: 'poster' }).subscribe(received);
  const request = http.expectOne({
    method: 'GET',
    url: '/api/v1/core/' + route + '?targetIds=first&targetIds=second&layout=poster',
  });
  expect(request.request.responseType).toBe('blob');
  request.flush(pdf);
  expect(received).toHaveBeenCalledExactlyOnceWith(pdf);
  http.verify();
});
