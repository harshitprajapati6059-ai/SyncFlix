'use client';

/**
 * Audio diagnostics - why does joining a call make the film quiet?
 *
 * A development-only bench for one question that source code cannot answer:
 * when YouTube goes quiet as a call starts, *what* went quiet. The page itself
 * changing the player's volume, a second copy of the audio playing over the
 * first, and the operating system quietening every stream on the machine around
 * something it has decided is a phone call all sound identical from the sofa,
 * and only the first two are the page's to fix.
 *
 * So the bench isolates one variable at a time. Each test acquires exactly one
 * thing, releasing whatever the last test held, and records the YouTube player's
 * own reported volume on either side of it. Two readings come out of every test:
 *
 *   - getVolume() before vs after. If it moves, the page (or the embed) is
 *     turning the video down and there is a bug to find. If it stays at 100 and
 *     the video is still quiet, nothing in the document is responsible - the
 *     attenuation is being applied below it, on the way to the speakers.
 *
 *   - whether audio *outside this tab* went quiet too. This is the one that
 *     separates the browser from the operating system, and it cannot be read
 *     from script at all, which is why the page asks for it. Chrome's own
 *     ducking is scoped to a tab's media session and cannot reach another
 *     application; Windows' communications ducking, and the ducking built into
 *     OEM audio drivers, attenuate everything on the machine at once.
 *
 * Test F builds a real, fully connected WebRTC session against a second peer
 * connection in this same page - real ICE, DTLS, SRTP, encode and decode - so
 * "with the call connected" is testable without a second person, and without
 * that person's presence becoming another uncontrolled variable.
 *
 * Reachable at /audio-diagnostics in `next dev`, and refuses to render in a
 * production build.
 */

import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  installMediaDiagnostics,
  mediaDebugEnabled,
  mediaTraceLog,
  describeTrack,
} from '@/services/mediaDiagnostics';
import { loadYouTubeApi, parseYouTubeId, type YTPlayer } from '@/services/youtube';

/** Anything loud, continuous and familiar enough that a drop is unmistakable. */
const DEFAULT_VIDEO = 'jNQXAC9IVRw';

/** How long to let an acquisition settle before reading the volume again. */
const SETTLE_MS = 1500;

/** The IFrame API's volume accessors, which the app's own slice doesn't use. */
type VolumeAwarePlayer = YTPlayer & {
  getVolume(): number;
  isMuted(): boolean;
  setVolume(volume: number): void;
};

// ─── The matrix ──────────────────────────────────────────────────────────────

type TestId = 'A' | 'B' | 'C' | 'D' | 'E' | 'F' | 'G' | 'H';

interface TestSpec {
  id: TestId;
  title: string;
  /** What this test adds over the one before it - the variable under test. */
  isolates: string;
}

const TESTS: TestSpec[] = [
  {
    id: 'A',
    title: 'YouTube alone',
    isolates: 'The baseline. Nothing is captured and no connection exists.',
  },
  {
    id: 'B',
    title: 'Camera only',
    isolates: 'getUserMedia({ video: true }). No microphone is opened at all.',
  },
  {
    id: 'C',
    title: 'Microphone only',
    isolates: 'getUserMedia({ audio }) on the device selected above, nothing else.',
  },
  {
    id: 'D',
    title: 'Camera + microphone',
    isolates: 'Both at once, exactly as joining a call asks for them.',
  },
  {
    id: 'E',
    title: 'Capture held, no connection',
    isolates: 'Same capture as D, deliberately with no RTCPeerConnection anywhere.',
  },
  {
    id: 'F',
    title: 'Full WebRTC call',
    isolates: 'D plus a connected peer connection carrying the audio and video.',
  },
  {
    id: 'G',
    title: 'Call connected, mic track disabled',
    isolates: 'F with track.enabled = false - muted, but the capture stays open.',
  },
  {
    id: 'H',
    title: 'Call connected, microphone released',
    isolates: 'F with the mic track stopped and replaced by null. The capture is closed.',
  },
];

type Answer = 'normal' | 'quiet' | undefined;

interface Result {
  volumeBefore: number | null;
  volumeAfter: number | null;
  mutedAfter: boolean | null;
  tracks: Record<string, unknown>[];
  note: string | null;
  youtube: Answer;
  otherApp: Answer | 'untested';
}

// ─── Small presentational helpers ────────────────────────────────────────────

function Section({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <section className="rounded-xl border border-border bg-card p-4 mb-4">
      <h2 className="text-sm font-semibold mb-3">{title}</h2>
      {children}
    </section>
  );
}

function Choice({
  value,
  onChange,
  options,
}: {
  value: string | undefined;
  onChange: (v: Answer | 'untested') => void;
  options: { value: Answer | 'untested'; label: string }[];
}) {
  return (
    <div className="flex gap-1">
      {options.map((o) => (
        <button
          key={o.label}
          onClick={() => onChange(o.value)}
          className={`px-2 py-1 rounded-md text-[11px] border transition-colors ${
            value === o.value
              ? 'bg-primary text-primary-foreground border-primary'
              : 'border-border text-muted-foreground hover:text-foreground'
          }`}
        >
          {o.label}
        </button>
      ))}
    </div>
  );
}

// ─── Page ────────────────────────────────────────────────────────────────────

export default function AudioDiagnosticsPage() {
  const isDev = process.env.NODE_ENV !== 'production';

  const mountRef = useRef<HTMLDivElement>(null);
  const playerRef = useRef<VolumeAwarePlayer | null>(null);
  const [videoInput, setVideoInput] = useState(DEFAULT_VIDEO);
  const [videoId, setVideoId] = useState(DEFAULT_VIDEO);
  const [playerReady, setPlayerReady] = useState(false);
  const [liveVolume, setLiveVolume] = useState<{ volume: number; muted: boolean } | null>(null);

  const [devices, setDevices] = useState<MediaDeviceInfo[]>([]);
  const [micChoice, setMicChoice] = useState<string>('default');

  const [running, setRunning] = useState<TestId | null>(null);
  const [active, setActive] = useState<TestId | null>(null);
  const [results, setResults] = useState<Partial<Record<TestId, Result>>>({});
  const [remoteAudible, setRemoteAudible] = useState(false);

  // Everything the tests hold open, kept outside React state so teardown never
  // races a re-render.
  const held = useRef<{
    streams: MediaStream[];
    pcs: RTCPeerConnection[];
    senders: RTCRtpSender[];
  }>({ streams: [], pcs: [], senders: [] });
  const remoteAudioRef = useRef<HTMLAudioElement>(null);
  const localVideoRef = useRef<HTMLVideoElement>(null);
  const remoteVideoRef = useRef<HTMLVideoElement>(null);

  // ─── Instrumentation ───────────────────────────────────────────────────────
  useEffect(() => {
    installMediaDiagnostics();
  }, []);

  const enableTracing = () => {
    window.localStorage.setItem('syncflix:media-debug', '1');
    window.location.reload();
  };

  // ─── YouTube player ────────────────────────────────────────────────────────
  useEffect(() => {
    if (!isDev || !mountRef.current) return;
    let cancelled = false;
    let player: YTPlayer | null = null;

    loadYouTubeApi()
      .then((YT) => {
        if (cancelled || !mountRef.current) return;
        player = new YT.Player(mountRef.current, {
          width: '100%',
          height: '100%',
          videoId,
          playerVars: { playsinline: 1, rel: 0, enablejsapi: 1, origin: window.location.origin },
          events: {
            onReady: (e) => {
              if (cancelled) return;
              playerRef.current = e.target as VolumeAwarePlayer;
              setPlayerReady(true);
            },
          },
        });
      })
      .catch(() => undefined);

    return () => {
      cancelled = true;
      setPlayerReady(false);
      try {
        player?.destroy();
      } catch {
        // already gone
      }
      playerRef.current = null;
    };
  }, [isDev, videoId]);

  /**
   * The player's own idea of how loud it is, polled rather than read once.
   * A value that never moves while the sound plainly does is the whole finding:
   * it means nothing inside the document is turning the video down.
   */
  useEffect(() => {
    if (!playerReady) return;
    const id = setInterval(() => {
      const p = playerRef.current;
      if (!p) return;
      try {
        setLiveVolume({ volume: p.getVolume(), muted: p.isMuted() });
      } catch {
        // player torn down between the guard and the call
      }
    }, 500);
    return () => clearInterval(id);
  }, [playerReady]);

  const readVolume = useCallback((): { volume: number; muted: boolean } | null => {
    const p = playerRef.current;
    if (!p) return null;
    try {
      return { volume: p.getVolume(), muted: p.isMuted() };
    } catch {
      return null;
    }
  }, []);

  // ─── Devices ───────────────────────────────────────────────────────────────
  const refreshDevices = useCallback(async () => {
    try {
      setDevices(await navigator.mediaDevices.enumerateDevices());
    } catch {
      setDevices([]);
    }
  }, []);

  useEffect(() => {
    void refreshDevices();
    navigator.mediaDevices?.addEventListener?.('devicechange', refreshDevices);
    return () => navigator.mediaDevices?.removeEventListener?.('devicechange', refreshDevices);
  }, [refreshDevices]);

  const audioInputs = useMemo(() => devices.filter((d) => d.kind === 'audioinput'), [devices]);

  /**
   * The real input Windows has nominated for phone calls, identified through the
   * `communications` pseudo-device's groupId. This is the endpoint the operating
   * system's ducking is built around, so choosing a *different* one for a test
   * is what tells us whether the endpoint is what arms it.
   */
  const communicationsGroupId = useMemo(
    () => audioInputs.find((d) => d.deviceId === 'communications')?.groupId ?? null,
    [audioInputs]
  );

  // ─── Teardown ──────────────────────────────────────────────────────────────
  const releaseAll = useCallback(() => {
    held.current.streams.forEach((s) => s.getTracks().forEach((t) => t.stop()));
    held.current.pcs.forEach((pc) => {
      try {
        pc.close();
      } catch {
        // already closed
      }
    });
    held.current = { streams: [], pcs: [], senders: [] };
    if (remoteAudioRef.current) remoteAudioRef.current.srcObject = null;
    if (localVideoRef.current) localVideoRef.current.srcObject = null;
    if (remoteVideoRef.current) remoteVideoRef.current.srcObject = null;
    setActive(null);
  }, []);

  useEffect(() => releaseAll, [releaseAll]);

  // ─── Acquisition ───────────────────────────────────────────────────────────
  const audioConstraint = useCallback((): MediaTrackConstraints => {
    const base: MediaTrackConstraints & { latency?: number } = {
      echoCancellation: false,
      noiseSuppression: false,
      autoGainControl: false,
      latency: 0.02,
      channelCount: 2,
    };
    // 'default' means "ask the way the app asks when it has no device pinned",
    // which is the case under test - not a device id to pass through.
    if (micChoice !== 'default') base.deviceId = { exact: micChoice };
    return base;
  }, [micChoice]);

  const capture = useCallback(
    async (want: { audio: boolean; video: boolean }) => {
      const stream = await navigator.mediaDevices.getUserMedia({
        audio: want.audio ? audioConstraint() : false,
        video: want.video ? { width: { ideal: 640 }, height: { ideal: 360 } } : false,
      });
      held.current.streams.push(stream);
      // Local preview is muted, as the room's own is - an unmuted preview would
      // play the microphone back through the speakers and confuse every reading
      // that follows.
      if (localVideoRef.current) localVideoRef.current.srcObject = stream;
      return stream;
    },
    [audioConstraint]
  );

  /**
   * A complete WebRTC session between two peer connections in this page.
   *
   * Not a stand-in for the real thing: the media is encoded, packetised,
   * encrypted, sent over a real ICE candidate pair and decoded again, which is
   * everything a call does to audio. What it removes is the second person, who
   * would otherwise be an uncontrolled variable in every reading.
   */
  const connectLoopback = useCallback(async (stream: MediaStream) => {
    const pc1 = new RTCPeerConnection();
    const pc2 = new RTCPeerConnection();
    held.current.pcs.push(pc1, pc2);

    pc1.onicecandidate = (e) => e.candidate && void pc2.addIceCandidate(e.candidate);
    pc2.onicecandidate = (e) => e.candidate && void pc1.addIceCandidate(e.candidate);

    const remote = new MediaStream();
    pc2.ontrack = (e) => {
      if (!remote.getTracks().includes(e.track)) remote.addTrack(e.track);
      if (remoteAudioRef.current) remoteAudioRef.current.srcObject = remote;
      if (remoteVideoRef.current) remoteVideoRef.current.srcObject = remote;
    };

    stream.getTracks().forEach((t) => held.current.senders.push(pc1.addTrack(t, stream)));

    await pc1.setLocalDescription(await pc1.createOffer());
    await pc2.setRemoteDescription(pc1.localDescription!);
    await pc2.setLocalDescription(await pc2.createAnswer());
    await pc1.setRemoteDescription(pc2.localDescription!);

    // Give ICE a moment to actually pair up, so "connected" means connected.
    await new Promise<void>((resolve) => {
      if (pc1.connectionState === 'connected') return resolve();
      const done = () => {
        if (pc1.connectionState === 'connected' || pc1.connectionState === 'failed') {
          pc1.removeEventListener('connectionstatechange', done);
          resolve();
        }
      };
      pc1.addEventListener('connectionstatechange', done);
      setTimeout(resolve, 4000);
    });
  }, []);

  // ─── Running a test ────────────────────────────────────────────────────────
  const run = useCallback(
    async (id: TestId) => {
      setRunning(id);
      releaseAll();
      const before = readVolume();
      let note: string | null = null;

      try {
        switch (id) {
          case 'A':
            note = 'Nothing acquired. This is the reading everything else is compared against.';
            break;
          case 'B':
            await capture({ audio: false, video: true });
            break;
          case 'C':
            await capture({ audio: true, video: false });
            break;
          case 'D':
          case 'E':
            await capture({ audio: true, video: true });
            if (id === 'E') note = 'Capture is open and no RTCPeerConnection has been constructed.';
            break;
          case 'F':
          case 'G':
          case 'H': {
            const stream = await capture({ audio: true, video: true });
            await connectLoopback(stream);
            const audioTrack = stream.getAudioTracks()[0];
            if (id === 'G' && audioTrack) {
              audioTrack.enabled = false;
              note = 'Muted the way the app mutes: enabled = false, capture still open.';
            }
            if (id === 'H' && audioTrack) {
              await Promise.all(
                held.current.senders
                  .filter((s) => s.track?.kind === 'audio')
                  .map((s) => s.replaceTrack(null))
              );
              stream.removeTrack(audioTrack);
              audioTrack.stop();
              note = 'Microphone released outright. The call stays connected and the video flows.';
            }
            break;
          }
        }
      } catch (err) {
        note = `Failed: ${String(err)}`;
      }

      await new Promise((r) => setTimeout(r, SETTLE_MS));
      const after = readVolume();
      const tracks = held.current.streams.flatMap((s) => s.getTracks().map(describeTrack));

      setActive(id);
      setResults((prev) => ({
        ...prev,
        [id]: {
          volumeBefore: before?.volume ?? null,
          volumeAfter: after?.volume ?? null,
          mutedAfter: after?.muted ?? null,
          tracks,
          note,
          youtube: prev[id]?.youtube,
          otherApp: prev[id]?.otherApp ?? 'untested',
        },
      }));
      setRunning(null);
    },
    [capture, connectLoopback, readVolume, releaseAll]
  );

  const answer = (id: TestId, field: 'youtube' | 'otherApp', value: Answer | 'untested') =>
    setResults((prev) => {
      const current = prev[id];
      if (!current) return prev;
      return { ...prev, [id]: { ...current, [field]: value } };
    });

  // ─── Verdict ───────────────────────────────────────────────────────────────
  /**
   * Reads the filled-in matrix back as a classification. Deliberately refuses to
   * guess: every branch below is reached only when the readings that distinguish
   * it are actually present.
   */
  const verdict = useMemo((): string[] => {
    const r = results;
    const said = (id: TestId) => r[id]?.youtube;
    const lines: string[] = [];

    const movedVolume = TESTS.some((t) => {
      const res = r[t.id];
      return (
        res?.volumeBefore != null &&
        res.volumeAfter != null &&
        Math.abs(res.volumeBefore - res.volumeAfter) > 1
      );
    });
    if (movedVolume) {
      lines.push(
        'D - the page or the embed is changing the player volume. getVolume() moved across a test. This is an application bug and is fixable here; find the writer in the trace log.'
      );
      return lines;
    }
    if (TESTS.some((t) => r[t.id]?.mutedAfter)) {
      lines.push('D - the player reported itself muted. Something called mute() on the embed.');
      return lines;
    }

    if (!said('A')) {
      lines.push('Run test A first - without a baseline nothing below means anything.');
      return lines;
    }
    if (said('A') === 'quiet') {
      lines.push(
        'The video is already quiet with nothing acquired. This is not a call problem: check the player volume, the tab volume mixer, and the system output level before going further.'
      );
      return lines;
    }

    const firstQuiet = TESTS.find((t) => said(t.id) === 'quiet');
    if (!firstQuiet) {
      lines.push(
        'No test reproduced the drop yet. Either the matrix is incomplete, or the trigger is something these tests do not cover - try it against the real room next.'
      );
      return lines;
    }

    lines.push(
      `The drop first appears at test ${firstQuiet.id} - ${firstQuiet.title}. ${firstQuiet.isolates}`
    );

    if (said('B') === 'quiet' && said('C') === 'normal') {
      lines.push('The camera, not the microphone, is the trigger - which is very unusual.');
    } else if (said('C') === 'quiet' || said('D') === 'quiet' || said('E') === 'quiet') {
      lines.push(
        'Opening the microphone is enough on its own - no peer connection, no remote audio, nobody else in the call. Nothing about WebRTC is involved, so no WebRTC setting can fix it.'
      );
    } else if (said('F') === 'quiet' && said('E') === 'normal') {
      lines.push(
        'Capture alone is fine and the connected call is not: the trigger is the peer connection or the remote audio playback, both of which are ours.'
      );
    }

    if (said('G') === 'quiet' && said('H') === 'normal') {
      lines.push(
        'Decisive: enabled = false does not lift it and releasing the capture does. Whatever is attenuating keys on the microphone being *open*, not on it sending. Releasing the track while muted is therefore a real fix and not a workaround.'
      );
    } else if (said('H') === 'quiet') {
      lines.push(
        'Releasing the microphone does not lift it either, so holding the capture is not what arms it. Look at the peer connection and the remote playback element instead.'
      );
    }

    const other = r[firstQuiet.id]?.otherApp;
    if (other === 'quiet') {
      lines.push(
        'G - audio from another application went quiet at the same moment. Chrome cannot reach another process, so the attenuation is the operating system or the audio driver: Windows communications ducking, or an OEM audio panel doing the same thing around a detected call. Nothing this page does can prevent it; the only levers are which capture endpoint is opened, and whether one is held at all.'
      );
    } else if (other === 'normal') {
      lines.push(
        'F - other applications stayed loud, so this is the browser rather than the operating system. Chrome scopes its ducking to a tab’s media session, so check whether the video and the call are in the same tab: across two tabs this is Chrome’s own background-tab ducking (chrome://flags, "Audio Ducking"), and within one tab it should not happen at all and is worth reporting upstream.'
      );
    } else {
      lines.push(
        `Now answer "other app" for test ${firstQuiet.id}: play something in Spotify or another browser, re-run it, and say whether that went quiet too. It is the single reading that separates the browser from the operating system, and it cannot be read from script.`
      );
    }

    return lines;
  }, [results]);

  const copyReport = () => {
    const report = {
      at: new Date().toISOString(),
      userAgent: navigator.userAgent,
      micChoice,
      communicationsGroupId,
      devices: devices.map((d) => ({
        kind: d.kind,
        deviceId: d.deviceId,
        groupId: d.groupId,
        label: d.label,
      })),
      results,
      verdict,
      trace: mediaTraceLog(),
    };
    void navigator.clipboard.writeText(JSON.stringify(report, null, 2));
  };

  if (!isDev) {
    return (
      <main className="p-8 text-sm text-muted-foreground">
        Audio diagnostics are only available in a development build.
      </main>
    );
  }

  return (
    <main className="max-w-4xl mx-auto p-4 sm:p-6">
      <h1 className="text-lg font-bold mb-1">Audio diagnostics</h1>
      <p className="text-xs text-muted-foreground mb-4">
        One variable per test. Put the film on, get it to a normal listening level, then work down
        the list and say what you heard.
      </p>

      <Section title="1 · The video">
        <div className="flex gap-2 mb-3">
          <input
            value={videoInput}
            onChange={(e) => setVideoInput(e.target.value)}
            placeholder="YouTube link or id"
            className="flex-1 min-w-0 px-3 py-2 rounded-lg bg-muted border border-border text-sm outline-none focus:border-primary"
          />
          <button
            onClick={() => setVideoId(parseYouTubeId(videoInput) ?? videoId)}
            className="btn-primary !px-3 !py-2 text-xs"
          >
            Load
          </button>
        </div>
        <div className="relative aspect-video rounded-lg overflow-hidden bg-black [&>div>iframe]:absolute [&>div>iframe]:inset-0 [&>div>iframe]:w-full [&>div>iframe]:h-full">
          <div className="absolute inset-0">
            <div key={videoId} ref={mountRef} />
          </div>
        </div>
        <p className="mt-2 text-xs font-mono">
          player.getVolume() ={' '}
          <span className="text-primary">{liveVolume ? liveVolume.volume : '-'}</span>
          {'  ·  '}
          player.isMuted() ={' '}
          <span className="text-primary">{liveVolume ? String(liveVolume.muted) : '-'}</span>
        </p>
        <p className="mt-1 text-[11px] text-muted-foreground">
          If this stays at one number all the way down the matrix while the sound plainly drops,
          nothing in this document is turning the video down.
        </p>
      </Section>

      <Section title="2 · Microphone endpoint">
        <select
          value={micChoice}
          onChange={(e) => setMicChoice(e.target.value)}
          className="w-full px-3 py-2 rounded-lg bg-muted border border-border text-xs outline-none focus:border-primary"
        >
          <option value="default">default - no device named (what joining a call does)</option>
          {audioInputs
            .filter((d) => d.deviceId !== 'default' && d.deviceId !== 'communications')
            .map((d) => (
              <option key={d.deviceId} value={d.deviceId}>
                {d.label || d.deviceId}
                {d.groupId && d.groupId === communicationsGroupId
                  ? '  ← communications endpoint'
                  : ''}
              </option>
            ))}
        </select>
        <p className="mt-2 text-[11px] text-muted-foreground">
          Labels are blank until a capture has been granted - run test C once, then come back. Where
          the list offers an input that is <em>not</em> the communications endpoint, running C on
          each in turn is what tells us whether the endpoint is what matters.
        </p>
        {!mediaDebugEnabled() && (
          <button onClick={enableTracing} className="mt-3 btn-primary !px-3 !py-1.5 text-[11px]">
            Enable console tracing and reload
          </button>
        )}
      </Section>

      <Section title="3 · The matrix">
        <div className="space-y-2">
          {TESTS.map((t) => {
            const res = results[t.id];
            return (
              <div
                key={t.id}
                className={`rounded-lg border p-3 ${
                  active === t.id ? 'border-primary' : 'border-border'
                }`}
              >
                <div className="flex items-start gap-3">
                  <button
                    onClick={() => void run(t.id)}
                    disabled={running !== null}
                    className="btn-primary !px-3 !py-1.5 text-xs shrink-0 disabled:opacity-50"
                  >
                    {running === t.id ? 'Running…' : `Run ${t.id}`}
                  </button>
                  <div className="min-w-0 flex-1">
                    <p className="text-xs font-semibold">{t.title}</p>
                    <p className="text-[11px] text-muted-foreground">{t.isolates}</p>
                  </div>
                </div>

                {res && (
                  <div className="mt-3 pl-1 space-y-2">
                    <p className="text-[11px] font-mono text-muted-foreground">
                      getVolume: {res.volumeBefore ?? '-'} → {res.volumeAfter ?? '-'}
                      {res.volumeBefore != null &&
                        res.volumeAfter != null &&
                        Math.abs(res.volumeBefore - res.volumeAfter) > 1 && (
                          <span className="text-[var(--status-error)]"> ← moved</span>
                        )}
                    </p>
                    {res.note && <p className="text-[11px] text-muted-foreground">{res.note}</p>}
                    {res.tracks.length > 0 && (
                      <details className="text-[10px]">
                        <summary className="cursor-pointer text-muted-foreground">
                          {res.tracks.length} live track(s)
                        </summary>
                        <pre className="mt-1 p-2 rounded bg-muted overflow-x-auto">
                          {JSON.stringify(res.tracks, null, 2)}
                        </pre>
                      </details>
                    )}
                    <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
                      <span className="text-[11px] text-muted-foreground w-20">YouTube</span>
                      <Choice
                        value={res.youtube}
                        onChange={(v) => answer(t.id, 'youtube', v)}
                        options={[
                          { value: 'normal', label: 'normal' },
                          { value: 'quiet', label: 'quiet' },
                        ]}
                      />
                    </div>
                    <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
                      <span className="text-[11px] text-muted-foreground w-20">Other app</span>
                      <Choice
                        value={res.otherApp}
                        onChange={(v) => answer(t.id, 'otherApp', v)}
                        options={[
                          { value: 'untested', label: 'not tested' },
                          { value: 'normal', label: 'normal' },
                          { value: 'quiet', label: 'quiet' },
                        ]}
                      />
                    </div>
                  </div>
                )}
              </div>
            );
          })}
        </div>

        <div className="flex items-center gap-2 mt-3">
          <button
            onClick={releaseAll}
            className="px-3 py-1.5 rounded-lg border border-border text-xs hover:bg-muted"
          >
            Release everything
          </button>
          <button
            onClick={copyReport}
            className="px-3 py-1.5 rounded-lg border border-border text-xs hover:bg-muted"
          >
            Copy full report
          </button>
        </div>

        {/* Kept mounted so the elements are stable across tests. The preview is
            muted for the same reason the room's is; the returning call audio
            starts muted too, because with echo cancellation deliberately off a
            loopback on loudspeakers howls. */}
        <div className="flex gap-2 mt-4">
          <video ref={localVideoRef} autoPlay muted playsInline className="w-32 rounded bg-muted" />
          <video
            ref={remoteVideoRef}
            autoPlay
            muted
            playsInline
            className="w-32 rounded bg-muted"
          />
        </div>
        <audio ref={remoteAudioRef} autoPlay muted={!remoteAudible} />
        <label className="flex items-center gap-2 mt-2 text-[11px] text-muted-foreground">
          <input
            type="checkbox"
            checked={remoteAudible}
            onChange={(e) => setRemoteAudible(e.target.checked)}
          />
          Play the returning call audio (headphones - this is a live loopback of your own
          microphone)
        </label>
      </Section>

      <Section title="4 · What the matrix says">
        <ul className="space-y-2">
          {verdict.map((line, i) => (
            <li key={i} className="text-xs leading-relaxed">
              {line}
            </li>
          ))}
        </ul>
      </Section>
    </main>
  );
}
