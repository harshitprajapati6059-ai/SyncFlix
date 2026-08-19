'use client';

/**
 * The keyboard half of the call, which on a desktop is most of it.
 *
 * A phone call is driven by a thumb on a bar of buttons. A desktop call is not:
 * the window is behind a browser, the call is in a sidebar, and the moment
 * someone needs to unmute is the moment they are least willing to go hunting
 * for a 36px circle. Meet's two bindings are the ones people already have in
 * their hands, so they are the ones used here.
 *
 *   Ctrl/Cmd + D   mic on or off
 *   Ctrl/Cmd + E   camera on or off
 *   Space (held)   talk while held, then go back to muted
 *
 * Push-to-talk is the one that isn't Meet's, and it is here because a watch
 * party is mostly silence: you are listening to a film, muted, and you want to
 * say one thing about it. Toggling costs two deliberate acts around a sentence
 * and is how a room ends up with somebody's kitchen in it for ten minutes.
 * Holding a key costs nothing and cannot be left on by accident.
 *
 * It is also the one binding a surface can decline - see `pushToTalk`.
 */

import { useEffect, useRef } from 'react';

/** Somewhere a keystroke means a character, not a command. */
function isTyping(target: EventTarget | null): boolean {
  const el = target as HTMLElement | null;
  if (!el || !el.tagName) return false;
  const tag = el.tagName.toLowerCase();
  return tag === 'input' || tag === 'textarea' || tag === 'select' || el.isContentEditable;
}

/** Something Space would press, if Space were left alone to reach it. */
function isActivatable(el: Element | null): boolean {
  if (!el || el === document.body) return false;
  return Boolean(el.closest('button, a[href], [role="button"], summary, input, select, textarea'));
}

interface CallHotkeyOptions {
  /** False off the call, or on a phone, where none of this applies. */
  enabled: boolean;
  micOn: boolean;
  toggleMic: () => void;
  toggleCamera: () => void;
  /** Offered only by a surface that has somewhere to go full screen from. */
  toggleFullscreen?: () => void;
  /**
   * Whether Space holds the mic open. On by default; off in the sidebar docked
   * into a streaming page.
   *
   * Space is not ours there. It belongs to the player the sidebar is docked
   * beside, where it is play/pause - so a key held down to say one thing over
   * a film would stop the film to say it, for everybody. The two Ctrl bindings
   * have no such owner and stay.
   */
  pushToTalk?: boolean;
}

export function useCallHotkeys({
  enabled,
  micOn,
  toggleMic,
  toggleCamera,
  toggleFullscreen,
  pushToTalk = true,
}: CallHotkeyOptions) {
  // Read through a ref so the listener can be bound once per call rather than
  // rebound on every mute - rebinding mid-hold would drop the keyup that ends
  // push-to-talk, and leave the mic open.
  const latest = useRef({ micOn, toggleMic, toggleCamera, toggleFullscreen, pushToTalk });
  useEffect(() => {
    latest.current = { micOn, toggleMic, toggleCamera, toggleFullscreen, pushToTalk };
  });

  useEffect(() => {
    if (!enabled) return;

    // Whether *this* hold is the thing keeping the mic open. Anything else that
    // unmutes mid-hold - the button, the other shortcut - takes ownership away,
    // so releasing the key then leaves the mic where the user last put it
    // rather than cutting them off in the middle of a word.
    let talking = false;

    const onKeyDown = (e: KeyboardEvent) => {
      const {
        micOn: on,
        toggleMic: mic,
        toggleCamera: cam,
        toggleFullscreen: full,
      } = latest.current;

      if (isTyping(e.target)) return;

      if ((e.ctrlKey || e.metaKey) && !e.altKey) {
        const key = e.key.toLowerCase();
        if (key === 'd') {
          e.preventDefault();
          mic();
          return;
        }
        if (key === 'e') {
          e.preventDefault();
          cam();
          return;
        }
        return;
      }

      if (e.ctrlKey || e.metaKey || e.altKey) return;

      if (e.key === 'f' && full) {
        e.preventDefault();
        full();
        return;
      }

      if (e.code !== 'Space' || !latest.current.pushToTalk) return;
      // A focused control is already listening for this - Space is how a
      // keyboard presses a button, and swallowing it here would break every
      // control on the surface for anyone not using a mouse.
      if (isActivatable(document.activeElement)) return;
      // Nothing to hold open: the mic is already on, so Space is left alone
      // and goes on scrolling whatever it would have scrolled.
      if (on && !talking) return;
      // Repeats arrive for as long as the key is down; only the first is the
      // start of a hold, but all of them are ours to swallow.
      e.preventDefault();
      if (e.repeat || talking) return;
      talking = true;
      mic();
    };

    const onKeyUp = (e: KeyboardEvent) => {
      if (e.code !== 'Space' || !talking) return;
      talking = false;
      // Only if the hold is still what is keeping it open.
      if (latest.current.micOn) latest.current.toggleMic();
    };

    // A hold that is still down when the window loses focus would otherwise
    // never see its keyup, and the mic would stay open into whatever the user
    // switched to.
    const onBlur = () => {
      if (!talking) return;
      talking = false;
      if (latest.current.micOn) latest.current.toggleMic();
    };

    window.addEventListener('keydown', onKeyDown);
    window.addEventListener('keyup', onKeyUp);
    window.addEventListener('blur', onBlur);
    return () => {
      window.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('keyup', onKeyUp);
      window.removeEventListener('blur', onBlur);
      if (talking && latest.current.micOn) latest.current.toggleMic();
    };
  }, [enabled]);
}
