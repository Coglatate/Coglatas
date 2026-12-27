import type { DestroyRef } from '@angular/core';

const composerSelector = 'form[data-fit-visual-viewport]';
const visualBottomProperty = '--app-shell-composer-visual-bottom';
const layoutTolerance = 2;

export function observeComposerVisualViewport(
  host: HTMLElement,
  narrowShellQuery: string,
  destroyRef: DestroyRef,
): (() => void) | undefined {
  const doc = host.ownerDocument;
  const view = doc.defaultView;
  const viewport = view?.visualViewport;
  if (!view || !viewport) {
    return undefined;
  }

  const narrowShell = view.matchMedia(narrowShellQuery);
  const listeners = new AbortController();
  const options = { signal: listeners.signal };
  let activeComposer: Element | null = null;
  let composerPointer: number | null = null;
  let frame = 0;
  let visualBottom: number | null = null;

  const update = (): void => {
    frame = 0;
    const draft = activeComposer?.querySelector('textarea:enabled:not([readonly])');
    if (!activeComposer || !host.contains(activeComposer) || !draft ||
        (!activeComposer.contains(doc.activeElement) && composerPointer === null)) {
      activeComposer = null;
      composerPointer = null;
    }

    const bottom = activeComposer && narrowShell.matches
      ? getVisualBottom(viewport, doc.documentElement)
      : null;
    if (bottom === visualBottom) {
      return;
    }
    visualBottom = bottom;
    if (bottom === null) {
      host.style.removeProperty(visualBottomProperty);
    } else {
      host.style.setProperty(visualBottomProperty, `${bottom}px`);
      const scrollport = activeComposer?.closest('main');
      if (scrollport && activeComposer) {
        // A tall route header can leave the sticky composer below the shortened scrollport.
        const clipped = activeComposer.getBoundingClientRect().bottom - scrollport.getBoundingClientRect().bottom;
        if (clipped > 0) {
          scrollport.scrollTop += Math.ceil(clipped);
        }
      }
    }
  };

  const refresh = (): void => {
    if (!frame) {
      frame = view.requestAnimationFrame(update);
    }
  };

  host.addEventListener('focusin', (event) => {
    const target = event.target;
    if (target instanceof Element && target.matches('textarea:enabled:not([readonly])')) {
      activeComposer = target.closest(composerSelector);
    }
    refresh();
  }, options);
  host.addEventListener('focusout', refresh, options);
  // A tap on Send can blur the draft before the browser dispatches its click.
  host.addEventListener('pointerdown', (event) => {
    if (event.target instanceof Node && activeComposer?.contains(event.target)) {
      composerPointer = event.pointerId;
    }
  }, options);
  const releaseComposerPointer = (event: PointerEvent): void => {
    if (event.pointerId === composerPointer) {
      composerPointer = null;
      refresh();
    }
  };
  view.addEventListener('pointerup', releaseComposerPointer, options);
  view.addEventListener('pointercancel', releaseComposerPointer, options);
  view.addEventListener('resize', refresh, options);
  viewport.addEventListener('resize', refresh, options);
  viewport.addEventListener('scroll', refresh, options);
  destroyRef.onDestroy(() => {
    listeners.abort();
    view.cancelAnimationFrame(frame);
    host.style.removeProperty(visualBottomProperty);
  });

  refresh();
  return refresh;
}

function getVisualBottom(viewport: VisualViewport, layout: HTMLElement): number | null {
  const { width, height, offsetLeft, offsetTop, scale } = viewport;
  if (![width, height, offsetLeft, offsetTop, scale].every(Number.isFinite) ||
      height <= 0 || width <= 0 || Math.abs(scale - 1) > 0.02 ||
      Math.abs(offsetLeft) > layoutTolerance || offsetTop < -layoutTolerance ||
      Math.abs(layout.clientWidth - width) > layoutTolerance) {
    return null;
  }

  // When the browser resizes both viewports, the existing CSS already fits.
  const bottom = Math.floor(Math.min(layout.clientHeight, height + Math.max(0, offsetTop)));
  return bottom > 0 && layout.clientHeight - bottom > layoutTolerance ? bottom : null;
}
