import { TestBed } from '@angular/core/testing';

import { I18nService } from './i18n.service';

describe('I18nService', () => {
  beforeEach(() => {
    window.localStorage.removeItem('coglatas.locale');
  });

  afterEach(() => {
    window.localStorage.removeItem('coglatas.locale');
    TestBed.resetTestingModule();
  });

  it('uses Japanese by default and persists an explicit English selection', () => {
    const service = TestBed.inject(I18nService);
    TestBed.tick();

    expect(service.locale()).toBe('ja');
    expect(service.translate('account.eyebrow')).toBe('アカウント');
    expect(document.documentElement.lang).toBe('ja');
    expect(service.navigationLabel('drafts', 'fallback')).toBe('ローカルの下書き');

    service.setLocale('en');
    TestBed.tick();

    expect(service.translate('account.eyebrow')).toBe('Account');
    expect(document.documentElement.lang).toBe('en');
    expect(service.navigationLabel('drafts', 'fallback')).toBe('Local drafts');
    expect(window.localStorage.getItem('coglatas.locale')).toBe('en');
  });

  it('restores a previously saved language preference', () => {
    window.localStorage.setItem('coglatas.locale', 'en');

    const service = TestBed.inject(I18nService);
    TestBed.tick();

    expect(service.locale()).toBe('en');
    expect(service.translate('login.title')).toBe('Sign in');
  });

  it('keeps calendar-only dates on their original day across locale and timezone preferences', () => {
    const service = TestBed.inject(I18nService);
    expect(service.formatDateOnly('2026-01-01', { timeZone: 'America/Los_Angeles', dateStyle: 'long' }))
      .toBe('2026年1月1日');
    expect(service.formatDateOnly('2024-02-29')).not.toBe('');
    expect(service.formatDateOnly('2026-02-29')).toBe('');
    expect(service.formatDateOnly('2026-13-01')).toBe('');
    expect(service.formatDateOnly('2026-01-01T00:00:00Z')).toBe('');
    service.setLocale('en');
    expect(service.formatDateOnly('2026-01-01', { timeZone: 'Pacific/Honolulu', dateStyle: 'long' }))
      .toBe('January 1, 2026');
  });

  it.each([
    { locale: 'ja', date: '2026年11月1日', unit: 'キロメートル' },
    { locale: 'en', date: 'November 1, 2026', unit: 'kilometers' },
  ] as const)('formats the repeated local hour and rounds a localized number in $locale', ({ locale, date, unit }) => {
    const service = TestBed.inject(I18nService);
    service.setLocale(locale);
    const options: Intl.DateTimeFormatOptions = {
      timeZone: 'America/New_York', year: 'numeric', month: 'long', day: 'numeric',
      hour: '2-digit', minute: '2-digit', hourCycle: 'h23', timeZoneName: 'shortOffset',
    };

    const summerOffset = service.formatDateTime('2026-11-01T05:30:00Z', options);
    const winterOffset = service.formatDateTime('2026-11-01T06:30:00Z', options);
    expect(summerOffset).toContain(date);
    expect(winterOffset).toContain(date);
    expect(summerOffset).toMatch(/01:30\s+GMT-4$/u);
    expect(winterOffset).toMatch(/01:30\s+GMT-5$/u);
    expect(service.formatNumber(12_345.67, {
      style: 'unit', unit: 'kilometer', unitDisplay: 'long', maximumFractionDigits: 1,
    }).replace(/\s+/gu, ' ')).toBe(`12,345.7 ${unit}`);
  });

  it.each([
    { locale: 'ja', date: '2026年3月8日' },
    { locale: 'en', date: 'March 8, 2026' },
  ] as const)('skips the nonexistent spring hour in $locale', ({ locale, date }) => {
    const service = TestBed.inject(I18nService);
    service.setLocale(locale);
    const options: Intl.DateTimeFormatOptions = {
      timeZone: 'America/New_York', year: 'numeric', month: 'long', day: 'numeric',
      hour: '2-digit', minute: '2-digit', hourCycle: 'h23', timeZoneName: 'shortOffset',
    };

    const before = service.formatDateTime('2026-03-08T06:59:00Z', options);
    const after = service.formatDateTime('2026-03-08T07:00:00Z', options);
    expect(before).toContain(date);
    expect(after).toContain(date);
    expect(before).toMatch(/01:59\s+GMT-5$/u);
    expect(after).toMatch(/03:00\s+GMT-4$/u);
    expect(service.formatDateTime(Date.UTC(2026, 2, 8, 7), options)).toBe(after);
  });

  it('switches typed work statuses without changing their machine identities', () => {
    const service = TestBed.inject(I18nService);
    expect(service.workStatusLabel('needsReview')).toBe('要レビュー');
    service.setLocale('en');
    expect(service.workStatusLabel('needsReview')).toBe('Needs review');
    expect(service.workStatusLabel('cancelled')).toBe('Cancelled');
  });

  it('supplies Japanese Files, API error, and grid labels from the same locale source', () => {
    const service = TestBed.inject(I18nService);
    TestBed.tick();

    expect(service.translate('files.actions.download')).toBe('ダウンロード');
    expect(service.fileScanStatusLabel('blocked')).toBe('ブロック済み');
    expect(service.fileContentTypeLabel('application/pdf')).toBe('PDF');
    expect(service.fileContentTypeLabel('application/pdf; charset=utf-8')).toBe('PDF');
    expect(service.fileContentTypeLabel('application/zip')).toBe('アーカイブ');
    expect(service.apiErrorMessage({ httpStatus: 403, message: 'Forbidden' })).toBe('この操作を行う権限がありません。');
    expect(service.agGridLocaleText()['noRowsToShow']).toBe('表示する行がありません');
    expect(service.agGridLocaleText()['ariaRowToggleSelection']).toBe('行の選択を切り替え');
    expect(service.agGridLocaleText()['ariaSortableColumn']).toBe('Enterキーを押して並べ替え');
    expect(service.agGridLocaleText()['pageSizeSelectorLabel']).toBe('1ページあたりの件数');
    expect(service.syncfusionLocale()).toBe('ja');
  });
});
