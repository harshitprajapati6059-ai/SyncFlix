'use client';

/**
 * Picture-in-picture for the video call, in two flavours because no single API
 * covers both kinds of device.
 *
 * Desktop uses the Document Picture-in-Picture API (Chrome/Edge 116+), which is
 * the only way to float an interactive surface - multiple tiles, controls, chat
 * - instead of one raw video frame. The PiP window shares this page's JS
 * context, so a React portal into it keeps full access to RoomContext.
 *
 * No mobile browser implements that. Phones instead get the classic
 * single-<video> PiP (`requestPictureInPicture`, or `webkitSetPresentationMode`
 * on iOS), which floats one video over the home screen and other apps. Since it
 * can only carry one frame, it shows the pinned participant - the person you
 * said you cared about - falling back to whoever else has their camera on.
 *
 * Mounted once at the room level (see RoomPageContent.tsx) so it stays alive
 * - and can auto-trigger on tab-hide - no matter which sidebar tab is open.
 */

import React, { createContext, useCallback, useContext, useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { toast } from 'sonner';
import { useRoom } from '@/context/RoomContext';
import { CallControls } from './VideoCallTiles';
import CallStage from './CallStage';
import ChatPanel from './ChatPanel';

interface PiPContextValue {
  isSupported: boolean;
  isActive: boolean;
  toggle: () => void;
  /**
   * Whether the call floats by itself when it goes off screen, as opposed to
   * only when the button is pressed. On unless the user turns it off.
   */
  autoEnabled: boolean;
  setAutoEnabled: (enabled: boolean) => void;
  /**
   * Whether the call is currently drawn somewhere on the page.
   *
   * The room shows one sidebar panel at a time, so opening Users or Chat takes
   * the call off screen - the reason picture-in-picture exists. RoomLayout
   * reports that here and the floating window follows it.
   */
  setCallSurfaceVisible: (visible: boolean) => void;
}

const PiPContext = createContext<PiPContextValue>({
  isSupported: false,
  isActive: false,
  toggle: () => {},
  autoEnabled: true,
  setAutoEnabled: () => {},
  setCallSurfaceVisible: () => {},
});

export const usePiP = () => useContext(PiPContext);

const PIP_WINDOW_WIDTH = 380;
const PIP_WINDOW_HEIGHT = 560;

/** Remembered per browser, so the choice survives leaving the room. */
const AUTO_PIP_PREF_KEY = 'syncflix-auto-pip';

/** iOS exposes element PiP under a prefix and never implemented the standard one. */
interface WebkitVideoElement extends HTMLVideoElement {
  webkitSupportsPresentationMode?: (mode: string) => boolean;
  webkitSetPresentationMode?: (mode: 'picture-in-picture' | 'inline') => void;
  webkitPresentationMode?: string;
  /**
   * WebKit's opt-in for floating the video automatically when the user leaves
   * the app. There is no user gesture available at that moment, so this
   * attribute is the *only* way the auto-trigger can work on iOS - a scripted
   * request from a visibilitychange handler is always refused.
   */
  autoPictureInPicture?: boolean;
}

/**
 * Whether a stream is carrying a picture right now, as opposed to merely
 * having a video track on it.
 *
 * `enabled` is our own camera toggle, `muted` is the far end's - a track
 * failing either is attached and live but sending no frames.
 */
function hasLiveVideo(stream: MediaStream | null): boolean {
  return Boolean(
    stream?.getVideoTracks().some((t) => t.readyState === 'live' && t.enabled && !t.muted)
  );
}

/** True where a single <video> can be floated out of the page. */
function elementPipSupported(): boolean {
  if (typeof document === 'undefined') return false;
  if (document.pictureInPictureEnabled) return true;
  const probe = document.createElement('video') as WebkitVideoElement;
  return typeof probe.webkitSupportsPresentationMode === 'function';
}

/** Copies the app's stylesheets (and theme/font classes) into the PiP document - it starts blank. */
function hydratePipDocument(pipDoc: Document) {
  pipDoc.title = 'SyncFlix - Call';
  pipDoc.documentElement.className = document.documentElement.className;
  pipDoc.body.className = `${document.body.className} bg-background`;

  Array.from(document.styleSheets).forEach((styleSheet) => {
    try {
      const cssText = Array.from(styleSheet.cssRules)
        .map((rule) => rule.cssText)
        .join('\n');
      const style = pipDoc.createElement('style');
      style.textContent = cssText;
      pipDoc.head.appendChild(style);
    } catch {
      // Cross-origin stylesheet (e.g. a font host) - .cssRules throws; link it instead.
      if (styleSheet.href) {
        const link = pipDoc.createElement('link');
        link.rel = 'stylesheet';
        link.href = styleSheet.href;
        pipDoc.head.appendChild(link);
      }
    }
  });
}

export default function VideoCallPiP({ children }: { children: React.ReactNode }) {
  const { videoCallState, users, currentUser, remoteStreams, pinnedUserId, getLocalCallStream } =
    useRoom();
  const [docPipSupported, setDocPipSupported] = useState(false);
  const [elemPipSupported, setElemPipSupported] = useState(false);
  const [pipWindow, setPipWindow] = useState<Window | null>(null);
  const [elemPipActive, setElemPipActive] = useState(false);
  const pipWindowRef = useRef<Window | null>(null);
  const elemVideoRef = useRef<HTMLVideoElement>(null);

  // Defaults to on: the call following you off screen is the behaviour this
  // whole file exists for, and someone who dislikes it can say so once. The
  // stored value is read in an effect rather than during render, so the server
  // and the first client render agree on the default.
  const [autoEnabled, setAutoEnabledState] = useState(true);
  useEffect(() => {
    try {
      setAutoEnabledState(localStorage.getItem(AUTO_PIP_PREF_KEY) !== 'false');
    } catch {
      // Storage blocked (private mode, third-party cookie rules) - keep the default.
    }
  }, []);
  const setAutoEnabled = useCallback((enabled: boolean) => {
    setAutoEnabledState(enabled);
    try {
      localStorage.setItem(AUTO_PIP_PREF_KEY, String(enabled));
    } catch {
      // Not remembered next time, but honoured for this call.
    }
  }, []);

  // Client-only checks, deferred to an effect so SSR/hydration render the same
  // "unsupported" state before this resolves - evaluating it during render
  // would mismatch between server and browser.
  useEffect(() => {
    const hasDocPip = typeof window !== 'undefined' && 'documentPictureInPicture' in window;
    setDocPipSupported(hasDocPip);
    // Only offered where the richer surface isn't, so one button never has two
    // different meanings on the same machine.
    setElemPipSupported(!hasDocPip && elementPipSupported());
  }, []);

  // Which single stream the phone's floating window shows: the pinned person if
  // they're sending a picture, else the first participant who is.
  //
  // Everyone here has to be actually sending video. A floating window is a
  // picture and nothing else - no name, no avatar, no mute badge - so someone
  // with their camera off would float as a black rectangle, which is worse than
  // not floating at all.
  const sendingVideo = (u: (typeof users)[number]) =>
    u.inCall && u.userId !== currentUser?.userId && (u.cameraOn || u.screenSharing);
  const elemPipUser =
    users.find((u) => sendingVideo(u) && u.userId === pinnedUserId && remoteStreams[u.userId]) ??
    users.find((u) => sendingVideo(u) && remoteStreams[u.userId]);
  const remotePipStream = elemPipUser ? (remoteStreams[elemPipUser.userId] ?? null) : null;

  // Keep the element loaded with whatever it would float, at all times - not
  // only at the moment of the tap.
  //
  // Both halves matter. A stream assigned during the click handler has no
  // decoded frames yet, and PiP is refused outright on an element whose
  // metadata hasn't loaded; and falling back to our own camera means the
  // button still does something when nobody else is sending video, instead of
  // returning silently as if it were broken.
  //
  // Once the window is actually floating, though, the element is left alone.
  // Assigning srcObject to an element in picture-in-picture drops iOS and
  // Android straight back out of it - and every call control changes something
  // this effect watches: your own camera flag, your own screen-share flag, and
  // (through `sendingVideo`) the far side's. That is what made muting or
  // turning the camera off from the floating window tear the picture down
  // mid-call. The one source change still worth taking while floating is a
  // replacement for a picture that has genuinely stopped being one, since
  // there is nothing left to protect.
  useEffect(() => {
    const el = elemVideoRef.current;
    if (!el) return;
    const current = el.srcObject as MediaStream | null;
    const stream = remotePipStream ?? (videoCallState.inCall ? getLocalCallStream() : null);
    if (current === stream) {
      if (stream) void el.play().catch(() => {});
      return;
    }
    if (elemPipActive && hasLiveVideo(current)) return;
    el.srcObject = stream;
    if (stream) void el.play().catch(() => {});
  }, [
    elemPipSupported,
    elemPipActive,
    remotePipStream,
    videoCallState.inCall,
    videoCallState.cameraOn,
    videoCallState.screenSharing,
    getLocalCallStream,
  ]);

  const exitElementPip = useCallback(() => {
    const el = elemVideoRef.current as WebkitVideoElement | null;
    if (!el) return;
    if (document.pictureInPictureElement === el)
      void document.exitPictureInPicture().catch(() => {});
    else el.webkitSetPresentationMode?.('inline');
  }, []);

  /**
   * Float the single <video>. Deliberately synchronous.
   *
   * Nothing here may be awaited before the PiP call: iOS honours the request
   * only while the tap that caused it is still on the stack, so the previous
   * `await el.play()` spent the gesture and Safari refused every time - the
   * button looked dead on iPhone and iPad. play() is still kicked off, just
   * not waited on.
   */
  const enterElementPip = useCallback((viaGesture: boolean) => {
    const el = elemVideoRef.current as WebkitVideoElement | null;
    if (!el) return;
    // PiP opened on a stream with no picture in it is a black rectangle.
    if (!hasLiveVideo(el.srcObject as MediaStream | null)) {
      // A floating window can only carry a picture. Say so rather than no-op.
      if (viaGesture)
        toast.info('Nothing to float yet - turn your camera on, or wait for someone else to.');
      return;
    }
    void el.play().catch(() => {});
    try {
      if (document.pictureInPictureEnabled && typeof el.requestPictureInPicture === 'function') {
        void el.requestPictureInPicture().catch((err) => {
          console.warn('[SyncFlix] Picture-in-picture unavailable:', err);
        });
      } else if (typeof el.webkitSetPresentationMode === 'function') {
        el.webkitSetPresentationMode('picture-in-picture');
      } else if (viaGesture) {
        toast.info("This browser can't float the call in a separate window.");
      }
    } catch (err) {
      console.warn('[SyncFlix] Picture-in-picture unavailable:', err);
    }
  }, []);

  // The floating window can be dismissed from OS chrome we don't own, so the
  // element's own events - not our click handler - are the source of truth.
  //
  // Bound on `elemPipSupported` rather than on mount: the element only exists
  // once that flag flips, which is a render *after* mount, so a mount-only
  // effect found no element and silently bound nothing - leaving the button
  // permanently convinced PiP was closed.
  useEffect(() => {
    const el = elemVideoRef.current as WebkitVideoElement | null;
    if (!el) return;
    // Lets iOS float the call by itself when the user leaves Safari, which is
    // the moment this feature exists for and the one moment no script can ask.
    // Following the user's toggle here is the only way to turn that off: once
    // the attribute is set, WebKit acts without consulting any of our code.
    if ('autoPictureInPicture' in el) el.autoPictureInPicture = autoEnabled;
    const onEnter = () => setElemPipActive(true);
    const onLeave = () => setElemPipActive(false);
    el.addEventListener('enterpictureinpicture', onEnter);
    el.addEventListener('leavepictureinpicture', onLeave);
    const onWebkitChange = () => {
      setElemPipActive(el.webkitPresentationMode === 'picture-in-picture');
    };
    el.addEventListener('webkitpresentationmodechanged', onWebkitChange);
    return () => {
      el.removeEventListener('enterpictureinpicture', onEnter);
      el.removeEventListener('leavepictureinpicture', onLeave);
      el.removeEventListener('webkitpresentationmodechanged', onWebkitChange);
    };
  }, [elemPipSupported, autoEnabled]);

  const exit = useCallback(() => {
    if (elemPipSupported) exitElementPip();
    else pipWindowRef.current?.close();
  }, [elemPipSupported, exitElementPip]);

  const openDocumentPip = useCallback(async () => {
    if (pipWindowRef.current || !window.documentPictureInPicture) return;
    try {
      const pip = await window.documentPictureInPicture.requestWindow({
        width: PIP_WINDOW_WIDTH,
        height: PIP_WINDOW_HEIGHT,
      });
      hydratePipDocument(pip.document);
      pip.addEventListener('pagehide', () => {
        pipWindowRef.current = null;
        setPipWindow(null);
      });
      pipWindowRef.current = pip;
      setPipWindow(pip);
    } catch (err) {
      // Most likely: no active user gesture and the browser declined the
      // auto-trigger path. The manual button remains the reliable fallback.
      console.warn('[SyncFlix] Picture-in-picture unavailable:', err);
    }
  }, []);

  /** `viaGesture` distinguishes the button from the auto-trigger, which must stay silent. */
  const enter = useCallback(
    (viaGesture: boolean) => {
      // Not awaited, and not async itself: the element path has to reach the
      // browser inside the tap that asked for it.
      if (elemPipSupported) {
        enterElementPip(viaGesture);
        return;
      }
      void openDocumentPip();
    },
    [elemPipSupported, enterElementPip, openDocumentPip]
  );

  const isActive = elemPipSupported ? elemPipActive : pipWindow !== null;

  const toggle = useCallback(() => {
    if (isActive) exit();
    else enter(true);
  }, [isActive, enter, exit]);

  const isSupported = docPipSupported || elemPipSupported;

  // ─── Auto-trigger ──────────────────────────────────────────────────────────
  //
  // Being on a call and being *looking at* the call are two different things,
  // and only the second one ends when you open the Users tab. So the floating
  // window follows the call off screen - whether it went off screen because
  // another sidebar tab took the panel, or because you left the browser tab
  // altogether - and folds back in when the call is on screen again. Hanging up
  // stays the one and only way to leave the call.
  //
  // Driven by the two events that can take the call off screen rather than
  // reconciled from a derived "should it be open" flag: dismissing the floating
  // window from OS chrome we don't own has to stick, and a reconciler would
  // reopen it on the spot.
  //
  // `autoEnabled` gates the opening half only. Folding a window that is already
  // up back into a call surface you are looking at is never unwanted, and
  // leaving it floating over the very panel it duplicates would be.
  const [callSurfaceVisible, setCallSurfaceVisible] = useState(true);

  // Read inside the handlers below so that neither one re-fires on a change to
  // the *other* condition - only on its own.
  const isActiveRef = useRef(isActive);
  const surfaceVisibleRef = useRef(callSurfaceVisible);
  useEffect(() => {
    isActiveRef.current = isActive;
    surfaceVisibleRef.current = callSurfaceVisible;
  }, [isActive, callSurfaceVisible]);

  // Left the browser tab (switched tabs, minimised, app-switched on a phone).
  useEffect(() => {
    if (!isSupported || !videoCallState.inCall) return;
    const handleVisibility = () => {
      if (document.hidden) {
        if (autoEnabled && !isActiveRef.current) enter(false);
      } else if (isActiveRef.current && surfaceVisibleRef.current) {
        // Back on the tab *and* the call is drawn here again. If the room is
        // still sitting on some other sidebar tab the window stays up - there
        // is nowhere else the call is being shown.
        exit();
      }
    };
    document.addEventListener('visibilitychange', handleVisibility);
    return () => document.removeEventListener('visibilitychange', handleVisibility);
  }, [isSupported, videoCallState.inCall, autoEnabled, enter, exit]);

  // Moved between tabs inside the room. This is the one auto-trigger that can
  // never be refused for want of a user gesture: switching tabs is a click, and
  // its activation is still live by the time this effect runs.
  const wasSurfaceVisible = useRef(callSurfaceVisible);
  useEffect(() => {
    const changed = wasSurfaceVisible.current !== callSurfaceVisible;
    wasSurfaceVisible.current = callSurfaceVisible;
    if (!changed || !isSupported || !videoCallState.inCall) return;
    if (!callSurfaceVisible && autoEnabled && !isActiveRef.current) enter(false);
    else if (callSurfaceVisible && isActiveRef.current && !document.hidden) exit();
  }, [callSurfaceVisible, isSupported, videoCallState.inCall, autoEnabled, enter, exit]);

  // Chrome opens a Document PiP window by itself when you leave the tab, but
  // only for a page that has claimed this media-session action and is capturing
  // camera or mic - which is exactly a call. It's the only route that works on
  // tab-hide, where visibilitychange runs with no user activation and
  // requestWindow() is refused outright. (Its iOS counterpart is the
  // `autoPictureInPicture` attribute set on the floated element above.)
  useEffect(() => {
    if (!docPipSupported || !videoCallState.inCall || !autoEnabled) return;
    const session = typeof navigator !== 'undefined' ? navigator.mediaSession : undefined;
    if (!session) return;
    const action = 'enterpictureinpicture' as MediaSessionAction;
    try {
      session.setActionHandler(action, () => void openDocumentPip());
    } catch {
      return; // Browser doesn't know the action - the handlers above still apply.
    }
    return () => {
      try {
        session.setActionHandler(action, null);
      } catch {
        // Nothing registered to undo.
      }
    };
  }, [docPipSupported, videoCallState.inCall, autoEnabled, openDocumentPip]);

  // The call ended (e.g. the other side hung up while we were tabbed away) -
  // don't leave an empty floating window behind.
  useEffect(() => {
    if (!videoCallState.inCall && isActive) exit();
  }, [videoCallState.inCall, isActive, exit]);

  // Leaving the room entirely: close the floating window with it.
  useEffect(() => () => pipWindowRef.current?.close(), []);

  const value: PiPContextValue = {
    isSupported,
    isActive,
    toggle,
    autoEnabled,
    setAutoEnabled,
    setCallSurfaceVisible,
  };

  return (
    <PiPContext.Provider value={value}>
      {children}
      {/* The element the phone floats. Kept mounted at room level so it
          survives tab switches.
          It is a real, rendered, on-screen element - one corner pixel at 1%
          opacity - and not the off-screen `opacity-0` box it used to be:
          WebKit declines to float a video it considers invisible, and throttles
          playback of one parked outside the viewport, so the element that was
          meant to be ready to float was neither. Muted like every other tile:
          the call's sound comes from one place (see CallAudio.tsx), so no
          surface rendering a stream ever plays it a second time. */}
      {elemPipSupported && (
        <video
          ref={elemVideoRef}
          autoPlay
          muted
          playsInline
          aria-hidden
          className="fixed bottom-0 left-0 w-px h-px opacity-[0.01] pointer-events-none"
        />
      )}
      {pipWindow && createPortal(<PiPContent />, pipWindow.document.body)}
    </PiPContext.Provider>
  );
}

function pipTabClass(active: boolean) {
  return `flex-1 py-2.5 text-xs font-semibold transition-all duration-150 border-b-2 ${
    active
      ? 'border-primary text-primary'
      : 'border-transparent text-muted-foreground hover:text-foreground'
  }`;
}

function PiPContent() {
  const [tab, setTab] = useState<'video' | 'chat'>('video');

  return (
    <div className="flex flex-col h-screen w-screen bg-background text-foreground overflow-hidden">
      <div className="flex border-b border-border shrink-0">
        <button onClick={() => setTab('video')} className={pipTabClass(tab === 'video')}>
          Video
        </button>
        <button onClick={() => setTab('chat')} className={pipTabClass(tab === 'chat')}>
          Chat
        </button>
      </div>
      <div className="flex-1 min-h-0 overflow-hidden">
        {tab === 'video' ? <CallStage /> : <ChatPanel />}
      </div>
      {tab === 'video' && <CallControls inPipWindow />}
    </div>
  );
}
