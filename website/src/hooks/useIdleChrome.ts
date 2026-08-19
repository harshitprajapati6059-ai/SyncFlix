'use client';

/**
 * Controls that take themselves away, and come back when asked.
 *
 * Any surface that has been given over to video wants this: the call is the
 * thing, and a bar of buttons sitting on top of someone's face for the whole
 * call is the app talking over the conversation. Both full-bleed surfaces use
 * it - the phone, where a tap toggles them, and the desktop theatre, where
 * moving the mouse brings them back the way it does in every video player.
 *
 * What differs between those two is only which gesture counts as "still here",
 * so that is the caller's business and the timing is this hook's.
 */

import { useCallback, useEffect, useRef, useState } from 'react';

export interface IdleChrome {
  /** Whether the controls should currently be drawn. */
  visible: boolean;
  /** Something happened: show the controls and restart the clock. */
  reveal: () => void;
  /** Ask for the controls, or dismiss them early. The phone's tap. */
  toggle: () => void;
  /** Put them away now, without waiting out the clock. */
  hide: () => void;
}

/**
 * @param idleMs How long the controls stay up after the last sign of life.
 * @param holdOpen Something the controls opened is still up - a menu, a sheet,
 *   a picker. The clock is suspended rather than merely restarted, because the
 *   user may take as long as they like reading it without touching anything,
 *   and having the surface swallow the menu underneath them would be the app
 *   overruling a decision it just asked them to make.
 */
export function useIdleChrome(idleMs = 3000, holdOpen = false): IdleChrome {
  const [visible, setVisible] = useState(true);

  /**
   * When something last happened, in a ref rather than in state.
   *
   * This is what makes the desktop's "reveal on mouse move" affordable. A
   * pointer crossing the stage fires upwards of sixty events a second, and a
   * counter in state would re-render the whole call - every tile, every video
   * element's className - on each one. Written to a ref, an already-visible
   * bar costs a number assignment and a `setVisible(true)` that React bails out
   * of, and nothing renders at all until the bar actually changes.
   */
  const lastActive = useRef(typeof performance === 'undefined' ? 0 : performance.now());

  // A timeout that re-arms itself against that timestamp, instead of one that
  // is cancelled and recreated per event: the clock is read when it goes off,
  // so activity in between is picked up without touching the timer at all.
  useEffect(() => {
    if (!visible || holdOpen) return;
    let timer = 0;
    const tick = () => {
      const remaining = idleMs - (performance.now() - lastActive.current);
      if (remaining <= 0) {
        setVisible(false);
        return;
      }
      timer = window.setTimeout(tick, remaining);
    };
    timer = window.setTimeout(tick, idleMs);
    return () => window.clearTimeout(timer);
  }, [visible, holdOpen, idleMs]);

  const reveal = useCallback(() => {
    lastActive.current = performance.now();
    setVisible(true);
  }, []);

  const hide = useCallback(() => setVisible(false), []);

  const toggle = useCallback(() => {
    lastActive.current = performance.now();
    setVisible((shown) => !shown);
  }, []);

  return { visible, reveal, toggle, hide };
}
