'use client';

import { useLayoutEffect, useState } from 'react';
import type { RefObject } from 'react';

export interface Size {
  width: number;
  height: number;
}

/**
 * The element's own box, kept up to date.
 *
 * Read before paint so the first frame is already laid out - a grid that has to
 * wait for an effect to learn its size would flash a one-column stack first.
 *
 * The observer is taken from the element's own window, not this one: the call
 * renders inside the picture-in-picture document too, which is a different
 * document with a different `ResizeObserver`, and an observer from the wrong
 * realm silently never fires.
 *
 * Sub-pixel changes are ignored. A tile whose height wobbles by a third of a
 * pixel as the page scrolls would otherwise re-render every frame, and the
 * things measured here - which grid to use, whether a frame needs cropping -
 * cannot tell the difference anyway.
 */
export function useElementSize(ref: RefObject<HTMLElement | null>): Size {
  const [size, setSize] = useState<Size>({ width: 0, height: 0 });

  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const measure = () => {
      const { width, height } = el.getBoundingClientRect();
      setSize((prev) =>
        Math.abs(prev.width - width) < 1 && Math.abs(prev.height - height) < 1
          ? prev
          : { width, height }
      );
    };
    measure();
    const Observer = el.ownerDocument.defaultView?.ResizeObserver ?? window.ResizeObserver;
    if (!Observer) return;
    const observer = new Observer(measure);
    observer.observe(el);
    return () => observer.disconnect();
  }, [ref]);

  return size;
}
