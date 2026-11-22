'use client';

/**
 * Every remote participant's audio, in one place that never unmounts.
 *
 * The call tiles used to carry the sound: each <video> played its peer's stream,
 * so hearing the room depended on the video tab being the one currently open.
 * Clicking Users or Chat unmounted the whole grid and the call went silent -
 * still connected on the wire, but indistinguishable from having been hung up
 * on. Picture-in-picture had the mirror-image problem: two surfaces rendering
 * the same stream meant every voice played twice.
 *
 * Mounting the audio once at room level (see RoomPageContent.tsx) settles both.
 * Tiles are muted everywhere and are purely a picture; these elements are the
 * single output for the call and stay alive for as long as you're in it, no
 * matter which tab is open or where the video is being drawn.
 */

import React, { useEffect, useRef } from 'react';
import { useRoom } from '@/context/RoomContext';

/**
 * Elements whose play() the browser refused, waiting for a gesture.
 *
 * Autoplay with sound needs the page to have been interacted with, and a call
 * is regularly joined without that: the sidebar handover resumes the call in a
 * fresh document nobody has clicked in yet, Safari is strict about it for any
 * page that isn't capturing a microphone (a receive-only join), and a stream
 * swapped in after a rebuild is a new play() long after the click that joined.
 * The refusal used to be swallowed, so the call connected, the tiles moved,
 * and nobody could be heard - with nothing to say why. The first press of
 * anything is the first moment the browser will allow it, so that is when
 * every refused element is tried again.
 */
const blocked = new Set<HTMLAudioElement>();
let gestureListening = false;

function retryOnNextGesture() {
  if (gestureListening || typeof window === 'undefined') return;
  gestureListening = true;
  const retry = () => {
    window.removeEventListener('pointerdown', retry, true);
    window.removeEventListener('keydown', retry, true);
    gestureListening = false;
    const pending = Array.from(blocked);
    blocked.clear();
    pending.forEach((el) => playAudio(el));
  };
  window.addEventListener('pointerdown', retry, true);
  window.addEventListener('keydown', retry, true);
}

function playAudio(el: HTMLAudioElement) {
  if (!el.isConnected || !el.srcObject) return;
  void el.play().catch((err: unknown) => {
    if (err instanceof DOMException && err.name === 'NotAllowedError') {
      blocked.add(el);
      retryOnNextGesture();
    }
  });
}

function RemoteAudio({ stream, muted }: { stream: MediaStream; muted: boolean }) {
  const ref = useRef<HTMLAudioElement>(null);

  // Same shape as the tiles' attach helper: a srcObject assigned from script is
  // routinely left paused despite `autoPlay`, and the first play() can land
  // before there is anything to play - so try again once metadata arrives.
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    el.srcObject = stream;
    const play = () => playAudio(el);
    play();
    el.addEventListener('loadedmetadata', play);
    return () => {
      el.removeEventListener('loadedmetadata', play);
      blocked.delete(el);
    };
  }, [stream]);

  // Muting one person is a decision about your own speakers, so it's applied to
  // the element rather than their track - which is shared with every surface
  // rendering them and would silence them for real.
  useEffect(() => {
    if (ref.current) ref.current.muted = muted;
  }, [muted]);

  return <audio ref={ref} autoPlay />;
}

export default function CallAudio() {
  const { currentUser, remoteStreams, mutedUserIds, videoCallState } = useRoom();

  if (!videoCallState.inCall) return null;

  // Driven by the streams themselves rather than by the presence roster. The
  // call manager already decides when a peer has really gone (it drops their
  // stream after a grace period - see webrtc.ts DEPARTURE_GRACE_MS), whereas
  // presence flickers whenever a phone's websocket blinks. Keyed off presence,
  // every such blink unmounted the speaker's <audio> and mounted a fresh one,
  // cutting them off mid-sentence - and on a browser strict about autoplay,
  // leaving the new element refused until the next click.
  return (
    <>
      {Object.entries(remoteStreams)
        .filter(([userId]) => userId !== currentUser?.userId)
        .map(([userId, stream]) => (
          <RemoteAudio
            key={`call-audio-${userId}`}
            stream={stream}
            muted={mutedUserIds.includes(userId)}
          />
        ))}
    </>
  );
}
