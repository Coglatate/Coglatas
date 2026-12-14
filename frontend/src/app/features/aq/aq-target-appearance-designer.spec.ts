import { TestBed } from '@angular/core/testing';
import { aqBuiltInThemes } from './aq-survey-theme';
import { AqTargetAppearanceDesigner } from './aq-target-appearance-designer';

describe('Event target Appearance Designer', () => {
  it('selects restored preset and custom values when their option lists first render', () => {
    const fixture = TestBed.createComponent(AqTargetAppearanceDesigner);
    fixture.componentRef.setInput('preset', 'event');
    fixture.componentRef.setInput('draftStatus', 'savedDraftTheme');
    fixture.componentRef.setInput('pinned', { theme: null });
    fixture.componentRef.setInput('custom', {
      ...aqBuiltInThemes.event, mode: 'dark', font: 'systemSerif', radius: 'large', spacing: 'spacious',
    });
    fixture.detectChanges();
    const root = fixture.nativeElement as HTMLElement;
    const values = () => Array.from(root.querySelectorAll('select'), control => control.value);
    expect(values()).toEqual(['event']);

    fixture.componentRef.setInput('preset', 'custom');
    fixture.componentRef.setInput('draftStatus', 'savedCustom');
    fixture.detectChanges();
    expect(values()).toEqual(['custom', 'dark', 'systemSerif', 'large', 'spacious']);
  });
});
