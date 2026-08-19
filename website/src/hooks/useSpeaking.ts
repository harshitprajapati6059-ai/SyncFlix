'use client';

/**
 * Who is talking, per stream.
 *
 * This is what makes a call of more than two people legible on a phone. Once
 * everyone is a thumbnail, a name badge is far too small to answer "who said
 * that" - Meet answers it with a ring that lights on whoever is speaking, and
 * that ring is the only thing in a nine-tile grid the eye can follow. It also
 * carries the states there is otherwise no room to draw: a tile that never
 * lights while its owner's mouth moves is a tile whose owner is muted.
 *
 * The levels are read locally off the decoded audio rather than signalled, so
 * there is nothing to keep in sync and no message per syllable.
 */

import { useEffect, useRef, useState } from 'react';

/** Loud enough to be a voice rather than a fan or a room. Normalised RMS. */
const SPEAKING_RMS = 0.035;
/**
 * How long a tile stays lit after the level drops. Speech is full of gaps -
 * between words, and in every stop consonant - and a ring that tracks the
 * waveform honestly strobes several times a second. Holding it through the
 * gaps is what turns a level meter into "this person has the floor".
 */
const HOLD_MS = 700;
/** Roughly a frame at 12fps: fast enough to feel immediate, cheap enough for ten of them. */
const POLL_MS = 80;

/**
 * One context for the whole page. Browsers cap how many can exist (Chrome at
 * six), and a call of ten would hit the cap and start throwing.
 */
let sharedContext: AudioContext | null = null;

function audioContext(): AudioContext | null {
  if (typeof window === 'undefined') return null;
  const Ctor =
    window.AudioContext ??
    (window as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
  if (!Ctor) return null;
  if (!sharedContext || sharedContext.state === 'closed') sharedContext = new Ctor();
  // Autoplay policy suspends a context created outside a gesture. Joining a
  // call is a gesture, so this resolves; if it doesn't, nobody ever lights up,
  // which is a tile without a ring rather than a broken call.
  if (sharedContext.state === 'suspended') void sharedContext.resume().catch(() => {});
  return sharedContext;
}

interface Meter {
  stream: MediaStream;
  source: MediaStreamAudioSourceNode;
  analyser: AnalyserNode;
  // Spelled with its buffer type because getByteTimeDomainData insists on a
  // view over a plain ArrayBuffer, and a bare Uint8Array is now typed as a view
  // over anything buffer-like.
  samples: Uint8Array<ArrayBuffer>;
  /** When the level last cleared the threshold, for the hold above. */
  lastLoudAt: number;
}

/**
 * @param streams Keyed by whatever the caller wants back - a user id here.
 *   Entries without audio, and keys mapped to nothing, are simply never lit.
 * @param enabled False tears the whole graph down; used to stop metering the
 *   moment a call ends rather than leaving a poll running behind the room.
 */
export function useSpeaking(
  streams: Record<string, MediaStream | null | undefined>,
  enabled = true
): Record<string, boolean> {
  const [speaking, setSpeaking] = useState<Record<string, boolean>>({});
  // The graph, kept across renders: rebuilding an analyser every time the user
  // list changes would drop the hold state with it.
  const meters = useRef(new Map<string, Meter>());

  // The identity of the set, so the effect re-runs when someone joins, leaves
  // or has their stream replaced - but not on every render that merely passes a
  // fresh object literal with the same contents.
  const key = Object.entries(streams)
    .filter(([, s]) => s)
    .map(([id, s]) => `${id}:${s!.id}`)
    .sort()
    .join('|');

  useEffect(() => {
    const live = meters.current;

    if (!enabled) {
      live.forEach((m) => m.source.disconnect());
      live.clear();
      setSpeaking({});
      return;
    }

    const ctx = audioContext();
    if (!ctx) return;

    // Drop anyone who left, or whose stream was swapped underneath them.
    live.forEach((meter, id) => {
      if (streams[id]?.id === meter.stream.id) return;
      meter.source.disconnect();
      live.delete(id);
    });

    Object.entries(streams).forEach(([id, stream]) => {
      if (!stream || live.has(id) || stream.getAudioTracks().length === 0) return;
      try {
        const source = ctx.createMediaStreamSource(stream);
        const analyser = ctx.createAnalyser();
        // Small window: this is a level meter, not a spectrogram, and a short
        // window is what lets it react within a syllable.
        analyser.fftSize = 512;
        analyser.smoothingTimeConstant = 0.6;
        source.connect(analyser);
        // Deliberately not connected to the destination - the call's audio is
        // played by CallAudio's elements, and routing it here as well would
        // play every voice twice.
        live.set(id, {
          stream,
          source,
          analyser,
          samples: new Uint8Array(analyser.fftSize),
          lastLoudAt: 0,
        });
      } catch {
        // Safari refuses a source node for some remote streams. No ring for
        // that person, everything else unaffected.
      }
    });

    const timer = window.setInterval(() => {
      const now = performance.now();
      let changed = false;
      const next: Record<string, boolean> = {};

      live.forEach((meter, id) => {
        meter.analyser.getByteTimeDomainData(meter.samples);
        let sum = 0;
        for (let i = 0; i < meter.samples.length; i++) {
          const v = (meter.samples[i] - 128) / 128;
          sum += v * v;
        }
        const rms = Math.sqrt(sum / meter.samples.length);
        if (rms > SPEAKING_RMS) meter.lastLoudAt = now;
        next[id] = now - meter.lastLoudAt < HOLD_MS;
      });

      setSpeaking((prev) => {
        const ids = new Set([...Object.keys(prev), ...Object.keys(next)]);
        ids.forEach((id) => {
          if (Boolean(prev[id]) !== Boolean(next[id])) changed = true;
        });
        return changed ? next : prev;
      });
    }, POLL_MS);

    return () => window.clearInterval(timer);
    // `streams` is read through `key`, which is what actually changes when the
    // set does; depending on the object itself would rebuild the graph on every
    // render of the room.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, enabled]);

  // Tear the graph down when the component using it goes away - a source node
  // left connected keeps the stream referenced and the meter running.
  useEffect(() => {
    const live = meters.current;
    return () => {
      live.forEach((m) => m.source.disconnect());
      live.clear();
    };
  }, []);

  return speaking;
}
