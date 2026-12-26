import { HttpErrorResponse } from '@angular/common/http';
import { TestBed } from '@angular/core/testing';
import { EMPTY, of, Subject, throwError } from 'rxjs';
import { AqApi } from './aq-api';
import { AqWorkspaceSurveyExport } from './aq-workspace-survey-export';

describe('Workspace Survey CSV', () => {
  it('reuses an uncertain creation key and keeps the last valid status when the receipt is missing', () => {
    const id = '32efc2af-70ea-4179-9264-798b053c5315';
    const command = vi.fn()
      .mockReturnValueOnce(throwError(() => new Error('Response lost')))
      .mockReturnValueOnce(of({ exportRequestId: id, execution: 'durable', state: 'queued' }))
      .mockReturnValueOnce(of({ exportRequestId: 'other-export', state: 'ready' }))
      .mockReturnValueOnce(of({ exportRequestId: id, state: 'ready', attemptCount: 1 }));
    const read = vi.fn().mockReturnValue(EMPTY);
    TestBed.configureTestingModule({ providers: [{ provide: AqApi, useValue: { command, read } }] });
    const fixture = TestBed.createComponent(AqWorkspaceSurveyExport);
    fixture.componentRef.setInput('formId', 'form');
    fixture.componentRef.setInput('versionId', 'version');
    const dom = fixture.nativeElement as HTMLElement;
    const button = (name: string) => [...dom.querySelectorAll('button')].find(item => item.textContent?.trim() === name);
    const click = (name: string) => { button(name)!.click(); fixture.detectChanges(); };
    fixture.detectChanges();

    const option = dom.querySelectorAll<HTMLInputElement>('input[type=checkbox]')[4];
    option.click();
    fixture.detectChanges();
    click('CSVを準備');
    expect(dom.querySelector('fieldset')?.disabled).toBe(true);
    expect(dom.querySelector('[role=alert]')).not.toBeNull();
    click('CSVを準備');
    expect(command.mock.calls[0]).toEqual(command.mock.calls[1]);
    expect(command.mock.calls[0][2].columns).toContain('numericMean');
    expect(command.mock.calls[0][3]).toMatch(/^[0-9a-f-]{36}$/iu);
    click('CSVの状態を確認');
    expect(dom.querySelector('[role=status]')?.textContent).toContain('待機中');
    click('CSVを生成・再試行');
    expect(button('CSVをダウンロード')).toBeUndefined();
    expect(dom.querySelector('[role=alert]')).not.toBeNull();
    click('CSVを生成・再試行');
    expect(button('CSVをダウンロード')).toBeDefined();
    expect(dom.querySelector('[role=alert]')).toBeNull();
  });
  it('requires confirmation and a matching receipt before reporting a cancelled export', () => {
    const id = '32efc2af-70ea-4179-9264-798b053c5315';
    const command = vi.fn()
      .mockReturnValueOnce(of({ exportRequestId: id, execution: 'durable', state: 'queued' }))
      .mockReturnValueOnce(of({ exportRequestId: 'other-export', state: 'cancelled' }))
      .mockReturnValueOnce(of({ exportRequestId: id, state: 'cancelled', attemptCount: 0 }));
    TestBed.configureTestingModule({ providers: [{ provide: AqApi, useValue: { command } }] });
    const fixture = TestBed.createComponent(AqWorkspaceSurveyExport);
    fixture.componentRef.setInput('formId', 'form');
    fixture.componentRef.setInput('versionId', 'version');
    fixture.detectChanges();
    const dom: HTMLElement = fixture.nativeElement;
    const button = (name: string) => [...dom.querySelectorAll('button')].find(item => item.textContent?.trim() === name);
    const click = (name: string) => { button(name)!.click(); fixture.detectChanges(); };

    click('CSVを準備');
    click('CSV出力をキャンセル');
    click('出力を続ける');
    expect(command).toHaveBeenCalledTimes(1);
    click('CSV出力をキャンセル');
    click('キャンセルを確定');
    expect(dom.querySelector('[role=alert]')).not.toBeNull();
    expect(dom.querySelector('[role=status]')?.textContent).toContain('待機中');
    click('キャンセルを確定');
    expect(command).toHaveBeenLastCalledWith('POST', 'forms/form/workspace-publication/exports/' + id + '/cancel', {});
    expect(dom.querySelector('[role=status]')?.textContent).toContain('キャンセル済み');
    expect(button('CSVを生成・再試行')).toBeUndefined();
    expect(button('CSVを準備')).toBeDefined();
  });

  it('loads version-scoped history, ignores stale reads and checks authoritative status before allowing downloads', () => {
    const id = '32efc2af-70ea-4179-9264-798b053c5315';
    const recently = { items: [{ exportRequestId: id, mode: 'aggregate', recordedState: 'ready',
      createdAtUtc: '2026-06-01T10:00:00Z', attemptCount: 1 }], hasOlder: true };
    const old = new Subject<typeof recently>();
    const read = vi.fn().mockReturnValueOnce(old).mockReturnValueOnce(of(recently))
      .mockReturnValueOnce(of({ exportRequestId: id, state: 'revoked', attemptCount: 1 }));
    TestBed.configureTestingModule({ providers: [{ provide: AqApi, useValue: { read } }] });
    const fixture = TestBed.createComponent(AqWorkspaceSurveyExport);
    fixture.componentRef.setInput('formId', 'survey');
    fixture.componentRef.setInput('versionId', 'previous-version');
    fixture.detectChanges();
    const dom: HTMLElement = fixture.nativeElement;
    const button = (name: string) => [...dom.querySelectorAll('button')].find(item => item.textContent?.trim() === name);
    const click = (name: string) => { button(name)!.click(); fixture.detectChanges(); };

    click('最近の出力を表示');
    fixture.componentRef.setInput('versionId', 'current-version');
    fixture.detectChanges();
    old.next(recently);
    fixture.detectChanges();
    expect(button('状態を確認')).toBeUndefined();
    click('最近の出力を表示');
    expect(read).toHaveBeenNthCalledWith(2, 'forms/survey/workspace-publication/exports?versionId=current-version');
    expect(dom.textContent).toContain('最新20件');
    expect(button('CSVをダウンロード')).toBeUndefined();
    click('状態を確認');
    expect(read).toHaveBeenLastCalledWith('forms/survey/workspace-publication/exports/' + id);
    expect(dom.querySelector('[role=status]')?.textContent).toContain('アクセス取り消し済み');
    expect(button('CSVをダウンロード')).toBeUndefined();
  });

  it('uses a new idempotency key after an expired download grant', () => {
    const id = '32efc2af-70ea-4179-9264-798b053c5315';
    const grant = { grantId: 'c0f4a934-573f-463c-93f4-84f78e0b7d51', expiresAt: '2099-01-01T00:00:00Z' };
    const command = vi.fn()
      .mockReturnValueOnce(of({ exportRequestId: id, execution: 'durable', state: 'queued' }))
      .mockReturnValueOnce(of({ exportRequestId: id, state: 'ready' }))
      .mockReturnValue(of(grant));
    const download = vi.fn().mockReturnValue(throwError(() => new HttpErrorResponse({ status: 410 })));
    TestBed.configureTestingModule({ providers: [{ provide: AqApi, useValue: { command, download } }] });
    const fixture = TestBed.createComponent(AqWorkspaceSurveyExport);
    fixture.componentRef.setInput('formId', 'form');
    fixture.componentRef.setInput('versionId', 'version');
    fixture.detectChanges();
    const dom: HTMLElement = fixture.nativeElement;
    function click(name: string) {
      [...dom.querySelectorAll('button')].find(button => button.textContent?.trim() === name)!.click();
      fixture.detectChanges();
    }
    click('CSVを準備');
    click('CSVを生成・再試行');
    click('CSVをダウンロード');
    expect(dom.querySelector('[role=alert]')?.textContent).toContain('有効期限が切れました');
    click('CSVをダウンロード');
    expect(command.mock.calls[2][1]).toEqual(command.mock.calls[3][1]);
    expect(command.mock.calls[2][3]).not.toEqual(command.mock.calls[3][3]);
    expect(download).toHaveBeenCalledTimes(2);
  });

  it.each([404, 410])('requests a fresh grant after the previous grant becomes unavailable (%s)', status => {
    const exportRequestId = '32efc2af-70ea-4179-9264-798b053c5315';
    const grantId = '73dc4c75-2c68-4a58-9e62-a4e82bbb8cb0';
    const command = vi.fn()
      .mockReturnValueOnce(of({ exportRequestId, execution: 'durable', state: 'queued' }))
      .mockReturnValueOnce(of({ exportRequestId, state: 'ready', attemptCount: 1 }))
      .mockReturnValueOnce(throwError(() => new HttpErrorResponse({ status: 0 })))
      .mockReturnValueOnce(throwError(() => new HttpErrorResponse({ status })))
      .mockReturnValueOnce(of({ grantId, expiresAt: new Date(Date.now() + 60_000).toISOString() }));
    const download = vi.fn().mockReturnValue(of(new Blob(['Question,Count'], { type: 'text/csv' })));
    TestBed.configureTestingModule({ providers: [{ provide: AqApi, useValue: { command, download } }] });
    const fixture = TestBed.createComponent(AqWorkspaceSurveyExport);
    fixture.componentRef.setInput('formId', 'form');
    fixture.componentRef.setInput('versionId', 'version');
    const dom = fixture.nativeElement as HTMLElement;
    const click = (label: string) => {
      [...dom.querySelectorAll('button')].find(button => button.textContent?.trim() === label)!.click();
      fixture.detectChanges();
    };
    fixture.detectChanges();

    click('CSVを準備');
    click('CSVを生成・再試行');
    click('CSVをダウンロード');
    click('CSVをダウンロード');
    expect(command.mock.calls[3]).toEqual(command.mock.calls[2]);
    expect(download).not.toHaveBeenCalled();
    expect(dom.querySelector('[role=alert]')).not.toBeNull();

    const clickLink = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});
    const createUrl = vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:workspace-export');
    try {
      click('CSVをダウンロード');
      expect(command.mock.calls[4][3]).not.toBe(command.mock.calls[3][3]);
      const path = 'forms/form/workspace-publication/exports/' + exportRequestId;
      expect(download).toHaveBeenCalledWith(path + '/download-grants/' + grantId + '/content');
      expect(clickLink).toHaveBeenCalledOnce();
      expect(dom.querySelector('[role=alert]')).toBeNull();
    } finally {
      clickLink.mockRestore();
      createUrl.mockRestore();
    }
  });
});
