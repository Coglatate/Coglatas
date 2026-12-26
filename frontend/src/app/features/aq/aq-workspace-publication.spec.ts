import { TestBed } from '@angular/core/testing';
import { of, Subject, throwError } from 'rxjs';
import { AqApi } from './aq-api';
import { AqWorkspacePublication } from './aq-workspace-publication';

describe('Workspace Survey public lifecycle', () => {
  const root = 'forms/form/workspace-publication';
  const versions = { items: [{ id: 'version', versionNo: 1 }] };

  it('reviews the active immutable version when it is outside the loaded versions page', () => {
    const read = vi.fn((path: string) => {
      if (path === root) return of({ formVersionId: 'active', versionNo: 5, receptionOpen: true, hasActivePublicCode: true });
      if (path === 'forms/form/versions') return of({ items: [{ id: 'newer', versionNo: 7 }], nextCursor: 'older' });
      if (path === 'forms/form/versions/active') return of({ id: 'active', versionNo: 2, fields: [{
        fieldKey: 'feedback', label: 'Original feedback prompt', required: false,
      }] });
      return throwError(() => new Error(path));
    });
    TestBed.configureTestingModule({ providers: [{ provide: AqApi, useValue: { read } }] });
    const fixture = TestBed.createComponent(AqWorkspacePublication);
    fixture.componentRef.setInput('formId', 'form');
    fixture.detectChanges();
    const dom = fixture.nativeElement as HTMLElement;
    expect(dom.querySelector('select')?.value).toBe('active');
    expect(dom.querySelector('select')?.selectedOptions[0].textContent).toContain('公開中の設問の版');
    [...dom.querySelectorAll('button')].find(button => button.textContent?.trim() === '選択した版を確認')!.click();
    fixture.detectChanges();
    expect(read).toHaveBeenLastCalledWith('forms/form/versions/active');
    expect(dom.textContent).toContain('Original feedback prompt');
    expect(dom.textContent).not.toContain('公開を確定');
  });

  it('compares the current immutable questions with the selected questions before activating a replacement', () => {
    const current = { formVersionId: 'active', versionNo: 5, receptionOpen: true, hasActivePublicCode: true };
    const read = vi.fn((path: string) => {
      if (path === root) return of(current);
      if (path === 'forms/form/versions') return of({ items: [{ id: 'newer', versionNo: 7 }], nextCursor: 'older' });
      if (path === 'forms/form/versions/active') return of({ id: 'active', versionNo: 2, fields: [{
        fieldKey: 'feedback', label: 'Original feedback prompt', required: false,
      }] });
      if (path === 'forms/form/versions/newer') return of({ id: 'newer', versionNo: 7, fields: [{
        fieldKey: 'feedback', label: 'Updated feedback prompt', required: true,
      }] });
      return throwError(() => new Error(path));
    });
    const command = vi.fn().mockReturnValue(of({ ...current, formVersionId: 'newer', versionNo: 6 }));
    TestBed.configureTestingModule({ providers: [{ provide: AqApi, useValue: { read, command } }] });
    const fixture = TestBed.createComponent(AqWorkspacePublication);
    fixture.componentRef.setInput('formId', 'form');
    fixture.detectChanges();
    const dom = fixture.nativeElement as HTMLElement;
    const select = dom.querySelector('select')!;
    select.value = 'newer';
    select.dispatchEvent(new Event('change'));
    const click = (name: string) => {
      [...dom.querySelectorAll('button')].find(button => button.textContent?.trim() === name)!.click();
      fixture.detectChanges();
    };
    fixture.detectChanges();
    click('選択した版を確認');
    const comparison = dom.querySelector('.aq-publication-comparison')!;
    const [active, selected] = comparison.querySelectorAll('section');
    expect(active.getAttribute('aria-label')).toBe('第2版（公開中）');
    expect(active.textContent).toContain('Original feedback prompt');
    expect(selected.getAttribute('aria-label')).toBe('第7版（選択中）');
    expect(selected.textContent).toContain('Updated feedback prompt');
    expect(command).not.toHaveBeenCalled();
    click('公開を確定');
    expect(command).toHaveBeenCalledExactlyOnceWith('PUT', root, { formVersionId: 'newer', expectedVersionNo: 5 });
    expect(dom.querySelector('.aq-publication-comparison')).toBeNull();
  });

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

  it('toggles pre-submit review with the current revision and keeps the confirmed state during saves', () => {
    const current = { formVersionId: 'version', versionNo: 4, receptionOpen: true, hasActivePublicCode: true };
    const changed = new Subject<typeof current & { requiresConfirmation: boolean }>();
    const read = vi.fn((path: string) => of(path === root ? current : versions));
    const command = vi.fn()
      .mockReturnValueOnce(changed)
      .mockReturnValueOnce(of({ ...current, versionNo: 6 }));
    TestBed.configureTestingModule({ providers: [{ provide: AqApi, useValue: { read, command } }] });
    const fixture = TestBed.createComponent(AqWorkspacePublication);
    fixture.componentRef.setInput('formId', 'form');
    fixture.detectChanges();
    const dom = fixture.nativeElement as HTMLElement;
    const toggle = dom.querySelector<HTMLButtonElement>('button[aria-pressed]')!;
    expect(toggle.getAttribute('aria-pressed')).toBe('false');

    toggle.click();
    fixture.detectChanges();
    expect(toggle.disabled).toBe(true);
    expect(toggle.getAttribute('aria-pressed')).toBe('false');
    expect(fixture.componentInstance.hasUnsavedChanges()).toBe(true);
    expect(command).toHaveBeenNthCalledWith(1, 'PATCH', root + '/reception', {
      expectedVersionNo: 4, requiresConfirmation: true,
    });

    changed.next({ ...current, versionNo: 5, requiresConfirmation: true });
    changed.complete();
    fixture.detectChanges();
    expect(toggle.getAttribute('aria-pressed')).toBe('true');
    expect(fixture.componentInstance.hasUnsavedChanges()).toBe(false);
    toggle.click();
    fixture.detectChanges();
    expect(command).toHaveBeenNthCalledWith(2, 'PATCH', root + '/reception', {
      expectedVersionNo: 5, requiresConfirmation: false,
    });
    expect(toggle.getAttribute('aria-pressed')).toBe('false');
  });

  it('publishes the reviewed image explicitly and revokes it using the latest revision', () => {
    const headerReviewDigest = 'CfDJ8Example_Protected-ReviewToken';
    const current = { formVersionId: 'version', versionNo: 4, receptionOpen: true, hasActivePublicCode: true };
    const read = vi.fn((path: string) => {
      if (path === root) return of(current);
      if (path === 'forms/form/versions') return of(versions);
      if (path === 'forms/form/versions/version') return of({ ...versions.items[0], fields: [] });
      if (path === root + '/header-review') return of({
        reviewDigest: headerReviewDigest, contentType: 'image/webp', imageBase64: 'AA==',
        placement: 'end', isDecorative: false, alternativeText: 'School crest',
      });
      return of({ items: [] });
    });
    const command = vi.fn()
      .mockReturnValueOnce(of({ ...current, versionNo: 5, headerImageRef: 'image' }))
      .mockReturnValueOnce(of({ ...current, versionNo: 6 }));
    TestBed.configureTestingModule({ providers: [{ provide: AqApi, useValue: { read, command } }] });
    const fixture = TestBed.createComponent(AqWorkspacePublication);
    fixture.componentRef.setInput('formId', 'form');
    const dom = fixture.nativeElement as HTMLElement;
    const click = (name: string) => {
      [...dom.querySelectorAll('button')].find(button => button.textContent?.trim() === name)!.click();
      fixture.detectChanges();
    };
    fixture.detectChanges();

    click('選択した版を確認');
    click('ヘッダー画像を確認');
    expect(read).toHaveBeenCalledWith(root + '/header-review', { formVersionId: 'version' });
    expect(dom.querySelector('img[alt="School crest"]')?.getAttribute('src')).toBe('data:image/webp;base64,AA==');
    expect(command).not.toHaveBeenCalled();

    click('画像を含めて公開を確定');
    expect(command).toHaveBeenNthCalledWith(1, 'PUT', root, { formVersionId: 'version', expectedVersionNo: 4, headerReviewDigest });
    expect(dom.querySelector('img[alt="School crest"]')).toBeNull();

    click('公開ヘッダー画像を取り消す');
    expect(command).toHaveBeenCalledTimes(1);
    click('画像公開の取り消しを確定');
    expect(command).toHaveBeenNthCalledWith(2, 'DELETE', root + '/header?expectedVersionNo=5', null);
    expect(dom.textContent).not.toContain('公開ヘッダー画像を取り消す');
  });

  it('saves a reviewed UTC reception window and keeps the manual control independent', () => {
    const current = { formVersionId: 'version', versionNo: 4, receptionOpen: true, hasActivePublicCode: true };
    const command = vi.fn().mockReturnValue(of({ ...current, versionNo: 5, receptionReason: 'notStarted',
      receptionOpensAtUtc: '2099-11-20T09:00:00Z', receptionClosesAtUtc: '2099-11-20T10:00:00Z' }));
    const read = vi.fn((path: string) => of(path === root ? current : versions));
    TestBed.configureTestingModule({ providers: [{ provide: AqApi, useValue: { read, command } }] });
    const fixture = TestBed.createComponent(AqWorkspacePublication);
    fixture.componentRef.setInput('formId', 'form');
    fixture.detectChanges();
    const dom: HTMLElement = fixture.nativeElement;
    const [start, end] = dom.querySelectorAll<HTMLInputElement>('input[type=datetime-local]');
    const form = start.form!;
    const edit = (input: HTMLInputElement, value: string) => {
      input.value = value;
      input.dispatchEvent(new Event('input'));
      fixture.detectChanges();
    };
    edit(start, '2099-11-20T09:00:00');
    edit(end, '2099-11-20T08:00:00');
    expect(fixture.componentInstance.hasUnsavedChanges()).toBe(true);
    form.dispatchEvent(new Event('submit'));
    expect(command).not.toHaveBeenCalled();

    edit(end, '2099-11-20T10:00:00');
    form.dispatchEvent(new Event('submit'));
    fixture.detectChanges();
    expect(command).toHaveBeenCalledWith('PATCH', root + '/reception', {
      expectedVersionNo: 4, window: { opensAtUtc: '2099-11-20T09:00:00.000Z', closesAtUtc: '2099-11-20T10:00:00.000Z' },
    });
    expect(dom.textContent).toContain('回答受付期間はまだ始まっていません');
    expect(dom.textContent).toContain('回答受付を終了');
    expect(fixture.componentInstance.hasUnsavedChanges()).toBe(false);
  });
});
