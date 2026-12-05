'use client';

/**
 * Keeps a full-screen layout inside the part of the screen you can actually
 * see - which, on a phone with the keyboard up, is about half of it.
 *
 * The room is one screen tall with the chat composer at its foot. Browsers
 * disagree about what "one screen" means once a keyboard appears:
 *
 *   - iOS Safari never resizes the page for it. 100dvh stays the whole screen,
 *     the composer stays at the bottom of that, and the keyboard covers it.
 *     Safari then scrolls the page to bring the focused field into view, which
 *     pushes the room's header off the top instead.
 *   - Chrome on Android does the same by default, and resizes the page only if
 *     the viewport meta asks for it (interactive-widget=resizes-content, which
 *     app/layout.tsx now does).
 *
 * window.visualViewport is the one measure that is right everywhere, so this
 * publishes its height as --app-height (see .app-viewport in tailwind.css) and
 * undoes the scroll iOS applies. It also marks the document while a keyboard
 * is up (data-keyboard-open), which is what lets the phone tab bar step aside
 * and give its height to the conversation.
 */

import { useEffect } from 'react';

/** Less than this much shorter than the tallest we have seen is a toolbar, not a keyboard. */
const KEYBOARD_MIN_PX = 120;

function isEditable(el: Element | null): boolean {
  if (!el) return false;
  if (el instanceof HTMLTextAreaElement) return true;
  if (el instanceof HTMLInputElement) {
    return !['button', 'checkbox', 'radio', 'range', 'file', 'submit', 'reset', 'color'].includes(
      el.type
    );
  }
  return (el as HTMLElement).isContentEditable === true;
}

export function useKeyboardViewport(): void {
  useEffect(() => {
    const viewport = window.visualViewport;
    if (!viewport) return;
    const root = document.documentElement;

    // The tallest the viewport has been at this width: the height with no
    // keyboard. Reset when the width changes, which is a rotation or a resize.
    let tallest = 0;
    let width = 0;
    let frame = 0;
    const touch = window.matchMedia('(pointer: coarse)');

    const apply = () => {
      frame = 0;
      // Pinch-zoomed: the visual viewport is a magnified window onto the page,
      // not the page's size. Leave the layout as it was.
      if (viewport.scale > 1.01) return;
      if (Math.abs(viewport.width - width) > 1) {
        width = viewport.width;
        tallest = 0;
      }
      const height = Math.round(viewport.height);
      tallest = Math.max(tallest, height);
      root.style.setProperty('--app-height', `${height}px`);

      // Only where there is an on-screen keyboard to speak of: on a desktop the
      // same arithmetic is just someone making the window shorter mid-sentence.
      const open =
        touch.matches && isEditable(document.activeElement) && tallest - height > KEYBOARD_MIN_PX;
      root.toggleAttribute('data-keyboard-open', open);

      // iOS scrolls the document under the keyboard to reveal the field. The
      // layout now fits without that, so put the page back where it belongs.
      if (viewport.offsetTop > 0 || window.scrollY > 0) window.scrollTo(0, 0);
    };

    const schedule = () => {
      if (frame) return;
      frame = requestAnimationFrame(apply);
    };

    apply();
    viewport.addEventListener('resize', schedule);
    viewport.addEventListener('scroll', schedule);
    window.addEventListener('orientationchange', schedule);
    // Focus moving between a field and a button changes the answer without the
    // viewport changing at all (a hardware keyboard, or the keyboard staying up).
    document.addEventListener('focusin', schedule);
    document.addEventListener('focusout', schedule);

    return () => {
      if (frame) cancelAnimationFrame(frame);
      viewport.removeEventListener('resize', schedule);
      viewport.removeEventListener('scroll', schedule);
      window.removeEventListener('orientationchange', schedule);
      document.removeEventListener('focusin', schedule);
      document.removeEventListener('focusout', schedule);
      root.style.removeProperty('--app-height');
      root.removeAttribute('data-keyboard-open');
    };
  }, []);
}
