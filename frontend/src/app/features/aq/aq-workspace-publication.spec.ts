import { TestBed } from '@angular/core/testing';
import { of, throwError } from 'rxjs';
import { AqApi } from './aq-api';
import { AqWorkspacePublication } from './aq-workspace-publication';

describe('Workspace Survey public lifecycle', () => {
  const root = 'forms/form/workspace-publication';
  const versions = { items: [{ id: 'version', versionNo: 1 }] };

  it('uses the reviewed version and current publication revision through sharing and closure', async () => {
    const read = vi.fn((path: string) => {
      if (path === root) {return of({ versionNo: 0, receptionOpen: false });}
      if (path === 'forms/form/versions') {return of(versions);}
      if (path === root + '/qr-share') {return of({
        title: 'Synthetic Survey', surveyUrl: 'https://example.test/app/aq/surveys/' + 'a'.repeat(64),
        pngBase64: 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aW5kAAAAASUVORK5CYII=',
      });}
      return throwError(() => new Error(path));
    });
    const command = vi.fn()
      .mockReturnValueOnce(of({ formVersionId: 'version', versionNo: 1, receptionOpen: true }))
      .mockReturnValueOnce(of({ versionNo: 2, state: 'active' }))
      .mockReturnValueOnce(of({ formVersionId: 'version', versionNo: 3, receptionOpen: false }));
    TestBed.configureTestingModule({ providers: [{ provide: AqApi, useValue: { read, command } }] });
    const fixture = TestBed.createComponent(AqWorkspacePublication);
    fixture.componentRef.setInput('formId', 'form');
    const dom = fixture.nativeElement as HTMLElement;
    const click = (name: string) => {
      [...dom.querySelectorAll('button')].find(button => button.textContent?.trim() === name)!.click();
      fixture.detectChanges();
    };
    fixture.detectChanges();
    const select = dom.querySelector('select')!;
    select.value = 'version';
    select.dispatchEvent(new Event('change'));
    fixture.detectChanges();
    click('選択した版を公開');
    click('公開を確定');
    expect(command).toHaveBeenNthCalledWith(1, 'PUT', root, { formVersionId: 'version', expectedVersionNo: 0 });
    click('回答リンクを発行・更新');
    click('リンクの発行を確定');
    expect(command).toHaveBeenNthCalledWith(2, 'POST', root + '/public-code/rotate', { expectedVersionNo: 1 });
    await fixture.whenStable();
    fixture.detectChanges();
    expect(read).toHaveBeenCalledWith(root + '/qr-share');
    expect(dom.querySelector('input[type=url]')).not.toBeNull();
    click('回答受付を終了');
    click('受付状態の変更を確定');
    expect(command).toHaveBeenNthCalledWith(3, 'PATCH', root + '/reception', {
      expectedVersionNo: 2, receptionOpen: false,
    });
    expect(dom.textContent).toContain('回答の受付を終了しました。');
  });
});
