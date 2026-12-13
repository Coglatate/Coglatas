import { TestBed } from '@angular/core/testing';
import { of, throwError } from 'rxjs';
import { AQ_FEEDBACK_DETAIL_COPY } from './aq-feedback-detail-copy';
import { AQ_FEEDBACK_INBOX_COPY } from './aq-feedback-inbox-copy';
import { AqApi } from './aq-api';
import { AqWorkspacePublication } from './aq-workspace-publication';

describe('Workspace Survey public lifecycle', () => {
  const root = 'forms/form/workspace-publication';
  const versions = { items: [{ id: 'version', versionNo: 1 }] };

  it('uses the reviewed version and current publication revision through sharing and closure', async () => {
    const read = vi.fn((path: string) => {
      if (path === root) return of({ versionNo: 0, receptionOpen: false, hasActivePublicCode: false });
      if (path === 'forms/form/versions') return of(versions);
      if (path === 'forms/form/versions/version') return of({ ...versions.items[0], fields: [{
        fieldKey: 'session', label: 'Preferred session', required: true,
        options: [{ optionKey: 'workshop', label: 'Workshop' }],
      }] });
      if (path === root + '/qr-share') return of({
        title: 'Synthetic Survey', surveyUrl: 'https://example.test/app/aq/surveys/' + 'a'.repeat(64),
        pngBase64: 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aW5kAAAAASUVORK5CYII=',
      });
      return throwError(() => new Error(path));
    });
    const command = vi.fn()
      .mockReturnValueOnce(of({ formVersionId: 'version', versionNo: 1, receptionOpen: true, hasActivePublicCode: false }))
      .mockReturnValueOnce(of({ versionNo: 2, state: 'active' }))
      .mockReturnValueOnce(of({ formVersionId: 'version', versionNo: 3, receptionOpen: false, hasActivePublicCode: true }));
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
    click('選択した版を確認');
    expect(dom.textContent).toContain('Preferred session');
    expect(dom.textContent).toContain('Workshop');
    expect(command).not.toHaveBeenCalled();
    click('公開を確定');
    expect(command).toHaveBeenNthCalledWith(1, 'PUT', root, { formVersionId: 'version', expectedVersionNo: 0 });
    expect(dom.textContent).not.toContain('回答リンクとQRコードを表示');
    click('回答リンクを発行');
    click('リンクの発行を確定');
    expect(command).toHaveBeenNthCalledWith(2, 'POST', root + '/public-code/rotate', { expectedVersionNo: 1 });
    await fixture.whenStable();
    fixture.detectChanges();
    expect(read).toHaveBeenCalledWith(root + '/qr-share');
    expect(dom.querySelector('input[type=url]')).not.toBeNull();
    click('回答リンクを更新');
    expect(dom.textContent).toContain('配布済みのURLとQRコードは無効になります');
    click('キャンセル');
    click('回答受付を終了');
    click('受付状態の変更を確定');
    expect(command).toHaveBeenNthCalledWith(3, 'PATCH', root + '/reception', {
      expectedVersionNo: 2, receptionOpen: false,
    });
    expect(dom.textContent).toContain('回答の受付を終了しました。');
  });

  it('renders visible historical response labels and downgrades missing labels without exposing keys', () => {
    const read = vi.fn((path: string) => {
      if (path === root) return of({ formVersionId: 'version', versionNo: 1, receptionOpen: true, hasActivePublicCode: true });
      if (path === 'forms/form/versions') return of(versions);
      if (path === root + '/summary') return of({ responses: 1, questions: [], canExportAggregate: false });
      if (path === root + '/responses') return of({ items: [{
        id: 'response', submittedAt: '2026-12-12T10:00:00Z', answers: [
          { id: 'selection', visibility: 'visible', fieldKey: 'private-label-key',
            value: ['private-option-key', 'another-key'], choiceLabels: ['Reviewed choice', null] },
          { id: 'hidden', visibility: 'hidden', label: 'Confidential', value: 'Hidden response' },
          { id: 'boolean', visibility: 'visible', label: 'Confirmed', value: false },
        ],
      }] });
      return throwError(() => new Error(path));
    });
    TestBed.configureTestingModule({ providers: [{ provide: AqApi, useValue: { read } }] });
    const fixture = TestBed.createComponent(AqWorkspacePublication);
    fixture.componentRef.setInput('formId', 'form');
    fixture.detectChanges();
    const dom: HTMLElement = fixture.nativeElement;
    [...dom.querySelectorAll('button')].find(button => button.textContent?.trim() === '回答・集計を表示')!.click();
    fixture.detectChanges();
    const visible = dom.querySelector('[aria-labelledby="aq-workspace-responses"]')!;
    expect(visible.textContent).toContain('Reviewed choice');
    expect(visible.textContent).toContain(AQ_FEEDBACK_DETAIL_COPY.ja.unavailableQuestionLabel);
    expect(visible.textContent).toContain(AQ_FEEDBACK_INBOX_COPY.ja.unavailableChoiceLabel);
    expect(visible.textContent).toContain(AQ_FEEDBACK_INBOX_COPY.ja.no);
    for (const forbidden of ['private-label-key', 'private-option-key', 'another-key', 'Confidential', 'Hidden response']) {
      expect(dom.textContent).not.toContain(forbidden);
    }
    expect(dom.querySelector('app-aq-workspace-survey-export')).toBeNull();
    expect(read).toHaveBeenCalledWith(root + '/summary', { versionId: 'version' });
  });
});
