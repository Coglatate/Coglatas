import { TestBed } from '@angular/core/testing';
import { I18nService } from '../../core/i18n/i18n.service';
import { AqDesignPreview } from './aq-design-preview';

describe('AQ form design preview', () => {
  it('uses the current form description and supports desktop, tablet and phone widths', () => {
    TestBed.configureTestingModule({
      providers: [{ provide: I18nService, useValue: { locale: () => 'en', localeTag: () => 'en' } }],
    });
    const fixture = TestBed.createComponent(AqDesignPreview);
    fixture.componentRef.setInput('formId', 'survey');
    fixture.componentRef.setInput('title', 'Real title');
    fixture.componentRef.setInput('fields', []);
    fixture.componentRef.setInput('persistedDescription', 'Actual **instructions**');
    fixture.detectChanges();
    const root: HTMLElement = fixture.nativeElement;
    root.querySelector('button')!.click();
    fixture.detectChanges();
    expect(root.querySelector('.preview-surface h4')?.textContent).toBe('Real title');
    expect(root.querySelector('.preview-surface strong')?.textContent).toBe('instructions');
    expect(root.querySelector('textarea')).toBeNull();

    const width = [...root.querySelectorAll('select')].find(select => select.value === 'desktop')!;
    for (const viewport of ['tablet', 'phone', 'desktop']) {
      width.value = viewport;
      width.dispatchEvent(new Event('change'));
      fixture.detectChanges();
      expect(root.querySelector('.preview-surface')?.classList.contains('preview-tablet')).toBe(viewport === 'tablet');
      expect(root.querySelector('.preview-surface')?.classList.contains('preview-phone')).toBe(viewport === 'phone');
    }

    fixture.componentRef.setInput('persistedDescription', null);
    fixture.detectChanges();
    expect(root.querySelector('app-aq-description, textarea')).toBeNull();
  });
});
