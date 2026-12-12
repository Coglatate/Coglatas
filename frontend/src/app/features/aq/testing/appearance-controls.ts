export function requireFontSelection(panel: Element): HTMLSelectElement {
  const font = [...panel.querySelectorAll('label')].find(item => item.textContent?.trim().startsWith('Font'))
    ?.querySelector('select');
  if (!font) {
    throw new Error('Expected Font selection control');
  }
  return font;
}
