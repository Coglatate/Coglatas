import { HttpErrorResponse } from '@angular/common/http';
import { TestBed } from '@angular/core/testing';
import { EMPTY, of, throwError } from 'rxjs';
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

    click('CSVを準備');
    expect(dom.querySelector('[role=alert]')).not.toBeNull();
    click('CSVを準備');
    expect(command.mock.calls[0]).toEqual(command.mock.calls[1]);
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
