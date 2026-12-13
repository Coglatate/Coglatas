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
});
