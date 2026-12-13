import { Component, signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { provideRouter, Router } from '@angular/router';
import { RouterTestingHarness } from '@angular/router/testing';
import { I18nService } from '../../core/i18n/i18n.service';
import { confirmAqDraftExit, type AqDraftExitAware } from './aq-draft-exit.guard';

@Component({ template: '' })
class DraftEditorStub implements AqDraftExitAware {
  unsaved = false;

  hasUnsavedChanges(): boolean {
    return this.unsaved;
  }
}

@Component({ template: '' })
class CatalogueStub {}

describe('Forms draft exit guard', () => {
  async function setup(locale: 'en' | 'ja' = 'en') {
    TestBed.configureTestingModule({
      providers: [
        { provide: I18nService, useValue: { locale: signal(locale) } },
        provideRouter([
          { path: 'draft/:formId', component: DraftEditorStub, canDeactivate: [confirmAqDraftExit] },
          { path: 'catalogue', component: CatalogueStub },
        ]),
      ],
    });
    const confirm = vi.spyOn(window, 'confirm').mockReturnValue(false);
    const harness = await RouterTestingHarness.create();
    const editor = await harness.navigateByUrl('/draft/first', DraftEditorStub);
    return { router: TestBed.inject(Router), editor, confirm };
  }

  afterEach(() => vi.restoreAllMocks());

  it('leaves a saved draft without prompting', async () => {
    const { router, confirm } = await setup();
    expect(await router.navigateByUrl('/catalogue')).toBe(true);
    expect(confirm).not.toHaveBeenCalled();
  });

  it('retains unsaved edits on cancel and leaves on explicit confirmation', async () => {
    const { router, editor, confirm } = await setup();
    editor.unsaved = true;

    expect(await router.navigateByUrl('/catalogue')).toBe(false);
    expect(router.url).toBe('/draft/first');
    expect(editor.hasUnsavedChanges()).toBe(true);
    expect(confirm).toHaveBeenCalledExactlyOnceWith('Leave this form and discard the unsaved draft changes?');

    confirm.mockReturnValue(true);
    expect(await router.navigateByUrl('/catalogue')).toBe(true);
  });

  it('checks a form change on the same route using the active locale', async () => {
    const { router, editor, confirm } = await setup('ja');
    editor.unsaved = true;
    expect(await router.navigateByUrl('/draft/second')).toBe(false);
    expect(router.url).toBe('/draft/first');
    expect(confirm).toHaveBeenCalledExactlyOnceWith('未保存の下書きの変更を破棄して、このフォームから移動しますか？');
  });
});
