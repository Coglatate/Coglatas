import { TestBed } from '@angular/core/testing';
import { of, Subject } from 'rxjs';
import { AqApi, Page } from './aq-api';
import { AqWorkspacePublicationHistory } from './aq-workspace-publication-history';

it('loads bounded publication history on demand and refreshes the current revision', () => {
  const path = 'forms/form/workspace-publication/history';
  const version = {
    id: 'published', recordedAtUtc: '2026-12-01T10:00:00Z', kind: 'version-activated',
    publicationRevision: 1, questionVersionId: 'version',
  };
  const reception = {
    id: 'closed', recordedAtUtc: '2026-12-03T11:00:00Z', kind: 'reception-closed',
    publicationRevision: 3,
  };
  const older = new Subject<Page<typeof version>>();
  const read = vi.fn().mockReturnValueOnce(of({ items: [reception], nextCursor: 'older' }))
    .mockReturnValueOnce(older).mockReturnValueOnce(of({ items: [{
      id: 'reopened', recordedAtUtc: '2026-12-03T12:00:00Z', kind: 'reception-opened', publicationRevision: 4,
    }] }));
  TestBed.configureTestingModule({ providers: [{ provide: AqApi, useValue: { read } }] });
  const fixture = TestBed.createComponent(AqWorkspacePublicationHistory);
  fixture.componentRef.setInput('formId', 'form');
  fixture.componentRef.setInput('revision', 3);
  fixture.componentRef.setInput('versions', [{ id: 'version', versionNo: 1 }]);
  fixture.detectChanges();
  const root = fixture.nativeElement as HTMLElement;
  const click = (name: string) => {
    [...root.querySelectorAll('button')].find(button => button.textContent?.trim() === name)!.click();
    fixture.detectChanges();
  };

  expect(read).not.toHaveBeenCalled();
  click('公開履歴');
  expect(read).toHaveBeenNthCalledWith(1, path, {});
  expect(root.textContent).toContain('回答受付を終了');
  click('以前の変更');
  expect(read).toHaveBeenNthCalledWith(2, path, { cursor: 'older' });
  older.next({ items: [version] });
  fixture.detectChanges();
  expect(root.textContent).toContain('設問の第1版を公開');

  fixture.componentRef.setInput('revision', 4);
  fixture.detectChanges();
  older.next({ items: [version] });
  fixture.detectChanges();
  expect(read).toHaveBeenNthCalledWith(3, path, {});
  expect(root.textContent).toContain('回答受付を開始');
  expect(root.textContent).not.toContain('設問の第1版を公開');
});
