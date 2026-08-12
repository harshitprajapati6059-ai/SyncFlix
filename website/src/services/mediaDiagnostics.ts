/**
 * Development-only tracing for everything that can make audio quiet.
 *
 * Written for one specific investigation - "joining the call makes the film
 * almost inaudible" - where the symptom is subjective and the possible causes
 * (a second microphone stream nobody meant to open, the same remote track
 * playing through two elements, an element's volume being written, the OS
 * quietening everything around a call it thinks is a phone call) look identical
 * from the outside. Tracing separates them: if the page is doing something, it
 * shows up here, and if nothing shows up the cause is below the page.
 *
 * Silent unless switched on, so it can live in the tree without being noise:
 *
 *   localStorage.setItem('syncflix:media-debug', '1'); location.reload();
 *
 * Stripped from production builds entirely - every entry point returns before
 * touching anything when NODE_ENV is 'production'.
 */

const FLAG = 'syncflix:media-debug';
const TAG = '[SyncFlix media]';

export interface MediaEvent {
  at: number;
  kind: string;
  detail: Record<string, unknown>;
}

const log: MediaEvent[] = [];
let installed = false;

/** True when tracing has been switched on for this browser profile. */
export function mediaDebugEnabled(): boolean {
  if (process.env.NODE_ENV === 'production') return false;
  if (typeof window === 'undefined') return false;
  try {
    return window.localStorage.getItem(FLAG) === '1';
  } catch {
    return false; // storage blocked (private mode / third-party frame)
  }
}

/** Record one event and print it. Cheap no-op when tracing is off. */
export function trace(kind: string, detail: Record<string, unknown> = {}): void {
  if (!mediaDebugEnabled()) return;
  const event: MediaEvent = { at: Date.now(), kind, detail };
  log.push(event);
  if (log.length > 500) log.shift();
  console.info(`${TAG} ${kind}`, detail);
}

/** Everything traced so far, for copying out of the console. */
export function mediaTraceLog(): MediaEvent[] {
  return log.slice();
}

/**
 * The fields that decide whether a track is the problem: whether it is live,
 * whether it is actually sending, and - the part a constraint cannot promise -
 * which of the three voice processors the browser turned on regardless of being
 * asked not to.
 */
export function describeTrack(track: MediaStreamTrack): Record<string, unknown> {
  const settings = track.getSettings() as MediaTrackSettings & { latency?: number };
  return {
    kind: track.kind,
    id: track.id,
    label: track.label,
    enabled: track.enabled,
    /** Browser-set: true means the source is producing silence/black right now. */
    muted: track.muted,
    readyState: track.readyState,
    deviceId: settings.deviceId,
    groupId: settings.groupId,
    ...(track.kind === 'audio'
      ? {
          echoCancellation: settings.echoCancellation,
          noiseSuppression: settings.noiseSuppression,
          autoGainControl: settings.autoGainControl,
          channelCount: settings.channelCount,
          sampleRate: settings.sampleRate,
          latency: settings.latency,
        }
      : {
          width: settings.width,
          height: settings.height,
          frameRate: settings.frameRate,
        }),
  };
}

export function describeStream(stream: MediaStream): Record<string, unknown> {
  return { streamId: stream.id, tracks: stream.getTracks().map(describeTrack) };
}

/** Where the call came from, trimmed to the frames that identify the caller. */
function callSite(): string {
  const stack = new Error().stack ?? '';
  return stack
    .split('\n')
    .slice(3, 6)
    .map((line) => line.trim())
    .join(' ← ');
}

/**
 * Wrap the media APIs so every acquisition, every peer connection and every
 * assignment to an element's srcObject/volume/muted is recorded.
 *
 * Idempotent, and installs nothing unless tracing is on - a wrapped
 * getUserMedia that is never read is still a wrapped getUserMedia, and this
 * runs on the same page as the thing it is measuring.
 */
export function installMediaDiagnostics(): void {
  if (installed || !mediaDebugEnabled()) return;
  installed = true;

  // ─── Capture ───────────────────────────────────────────────────────────────
  const devices = navigator.mediaDevices;
  if (devices?.getUserMedia) {
    const original = devices.getUserMedia.bind(devices);
    devices.getUserMedia = async (constraints?: MediaStreamConstraints) => {
      const from = callSite();
      trace('getUserMedia:request', { constraints, from });
      try {
        const stream = await original(constraints);
        trace('getUserMedia:granted', { ...describeStream(stream), from });
        return stream;
      } catch (err) {
        trace('getUserMedia:failed', { error: String(err), from });
        throw err;
      }
    };
  }

  if (devices?.getDisplayMedia) {
    const original = devices.getDisplayMedia.bind(devices);
    devices.getDisplayMedia = async (constraints?: DisplayMediaStreamOptions) => {
      trace('getDisplayMedia:request', { constraints, from: callSite() });
      const stream = await original(constraints);
      trace('getDisplayMedia:granted', describeStream(stream));
      return stream;
    };
  }

  // ─── Track lifetime ────────────────────────────────────────────────────────
  // stop() is the counterpart to every acquisition above: a capture that is
  // never stopped is a capture the OS still considers live.
  const stop = MediaStreamTrack.prototype.stop;
  MediaStreamTrack.prototype.stop = function patchedStop(this: MediaStreamTrack) {
    trace('track:stop', { kind: this.kind, id: this.id, label: this.label, from: callSite() });
    return stop.call(this);
  };

  // ─── Peer connections ──────────────────────────────────────────────────────
  const NativePC = window.RTCPeerConnection;
  if (NativePC) {
    const Patched = function (this: RTCPeerConnection, config?: RTCConfiguration) {
      const pc = new NativePC(config);
      trace('pc:new', { from: callSite() });

      (['addTrack', 'removeTrack', 'close'] as const).forEach((name) => {
        const method = pc[name].bind(pc) as (...args: unknown[]) => unknown;
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        (pc as any)[name] = (...args: unknown[]) => {
          const track = args[0];
          trace(`pc:${name}`, {
            track: track instanceof MediaStreamTrack ? describeTrack(track) : undefined,
          });
          return method(...args);
        };
      });

      pc.addEventListener('connectionstatechange', () =>
        trace('pc:connectionState', { state: pc.connectionState })
      );
      pc.addEventListener('iceconnectionstatechange', () =>
        trace('pc:iceConnectionState', { state: pc.iceConnectionState })
      );
      pc.addEventListener('signalingstatechange', () =>
        trace('pc:signalingState', { state: pc.signalingState })
      );
      pc.addEventListener('track', (event) =>
        trace('pc:ontrack', {
          track: describeTrack(event.track),
          streams: event.streams.map((s) => s.id),
        })
      );
      return pc;
    } as unknown as typeof RTCPeerConnection;
    Patched.prototype = NativePC.prototype;
    window.RTCPeerConnection = Patched;

    // replaceTrack is how this app swaps media without renegotiating, so it is
    // the only place an outgoing track ever changes after the initial setup.
    const replaceTrack = RTCRtpSender.prototype.replaceTrack;
    RTCRtpSender.prototype.replaceTrack = function patchedReplace(
      this: RTCRtpSender,
      track: MediaStreamTrack | null
    ) {
      trace('sender:replaceTrack', { track: track ? describeTrack(track) : null });
      return replaceTrack.call(this, track);
    };
  }

  // ─── Playback elements ─────────────────────────────────────────────────────
  // Which element got which stream, and anything that writes a volume. If the
  // page were quietening the film itself, it would have to appear here.
  const media = HTMLMediaElement.prototype;
  (['srcObject', 'volume', 'muted'] as const).forEach((prop) => {
    const descriptor = Object.getOwnPropertyDescriptor(media, prop);
    if (!descriptor?.set || !descriptor.get) return;
    const { get, set } = descriptor;
    Object.defineProperty(media, prop, {
      ...descriptor,
      get,
      set(this: HTMLMediaElement, value: unknown) {
        trace(`element:${prop}`, {
          tag: this.tagName,
          id: this.id || undefined,
          className: this.className || undefined,
          value:
            value instanceof MediaStream
              ? { streamId: value.id, tracks: value.getTracks().map((t) => `${t.kind}:${t.id}`) }
              : value,
          from: callSite(),
        });
        set.call(this, value);
      },
    });
  });

  trace('diagnostics:installed', {
    userAgent: navigator.userAgent,
    origin: window.location.origin,
  });
}
