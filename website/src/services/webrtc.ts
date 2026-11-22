/**
 * WebRTC call manager - mesh video/audio calls between room participants.
 *
 * Media never touches our servers: peers connect directly (or via STUN/TURN for
 * NAT traversal), and signaling (SDP offers/answers, ICE candidates) piggybacks
 * on the room's existing Supabase Realtime channel as WEBRTC_SIGNAL broadcasts,
 * addressed to a single recipient the same way the rest of the app already
 * broadcasts room-wide events.
 *
 * The design goal is that a join *always* connects, whenever it happens and
 * however many people join at once. Five properties get us there:
 *
 *  1. Deterministic initiator. For any pair, the lower userId makes the first
 *     offer and the higher one waits. Two people joining simultaneously can no
 *     longer both offer, so the fragile glare/rollback path is never exercised
 *     during initial connect. (Perfect negotiation is still implemented as a
 *     safety net for any later renegotiation.)
 *
 *  2. Fixed transceivers. Every connection is built with exactly one audio and
 *     one video transceiver up front, in the same order, whether or not we have
 *     a camera. Tracks are swapped in with replaceTrack. Turning the camera on
 *     mid-call therefore needs no renegotiation at all - which is what used to
 *     produce "one person can see the other but not vice versa".
 *
 *  3. Nothing is dropped. Incoming signals are handled through a per-peer
 *     promise queue (so setRemote/setLocalDescription can never interleave),
 *     remote ICE candidates arriving before the answer are buffered instead of
 *     thrown away, and signals that land before our own getUserMedia resolves
 *     are replayed rather than discarded.
 *
 *  4. Nothing is sent too fast. Local ICE candidates are coalesced into batched
 *     messages, because Realtime enforces a per-client event rate limit and a
 *     dropped candidate is an unexplained connection failure.
 *
 *  5. Self-healing. A watchdog re-checks every peer on a timer: it recreates
 *     missing connections, restarts ICE on stalled ones, and rebuilds dead ones
 *     from scratch (coordinated with the far side via a `reset` signal and a
 *     generation counter). It keeps trying for as long as both people are in
 *     the call, so a transient failure recovers instead of stranding the tile
 *     on "Connecting…" forever.
 */

import { installMediaDiagnostics } from './mediaDiagnostics';
import { createBackgroundTicker, type BackgroundTicker } from './backgroundTicker';
import { fallbackIceConfig, loadIceServers, type IceConfig } from './iceServers';
import type { RealtimeChannel } from './realtimeService';
import type {
  CallMediaError,
  PeerConnectionStatus,
  ScreenShareBlocker,
  WebrtcSignalPayload,
} from '@/types/room';

/** A phone or tablet: no hovering pointer, a camera on each face. */
function hasCoarsePointer(): boolean {
  return typeof window !== 'undefined' && window.matchMedia?.('(pointer: coarse)').matches === true;
}

/**
 * How tall a frame to ask the camera for - and deliberately nothing about its
 * shape.
 *
 * The shape is the whole of the "why am I so zoomed in on my phone" problem. A
 * camera has one field of view, the one its native format covers; every other
 * ratio is that frame with the edges thrown away. `aspectRatio` is the one
 * constraint both Chrome and Safari satisfy by *cropping the sensor* rather
 * than by picking a nearer format, so asking a phone for the 9:16 its screen
 * happens to be cuts away well over half the width of what it can see. What is
 * left is a strip barely wider than a face - and it is gone before the frame
 * reaches the wire, so no amount of work at the other end can put it back.
 *
 * Constraining height alone asks for a pixel budget instead. Nothing scores
 * against width, so the browser answers with a whole native format in its own
 * shape: 4:3 or 16:9 on Android and on desktop, the same transposed on iOS,
 * which rotates capture with the handset. Full field of view either way.
 *
 * Shaping that frame to the box it lands in is then the receiving end's job,
 * where it is reversible and can be done gently - see `fitClass` in
 * VideoCallTiles, which crops only as far as it can without magnifying, and
 * fills the rest with a blurred copy rather than cutting into a face.
 *
 * 480 on a handset, 360 on a desktop webcam: a mesh call sends one copy per
 * participant over a mobile uplink, and the phone is where the frame is most
 * likely to be portrait (fewer pixels for the same height) and the screen it
 * arrives on largest relative to the tile.
 */
const captureHeight = (): number => (hasCoarsePointer() ? 480 : 360);

/**
 * `ideal` throughout, never `exact`: a device that cannot manage what is asked
 * still gets a stream rather than an OverconstrainedError.
 */
const videoConstraints = (target: {
  /** A camera picked from the device list - see switchCamera. */
  deviceId?: string | null;
  /** Which way the camera faces, the only handle a phone offers before its
   *  device list is readable (labels and ids stay blank until permission). */
  facing: 'user' | 'environment';
}): MediaTrackConstraints => ({
  // Never both: an exact device that happens to face the other way would
  // fail the facingMode constraint and take the whole request with it.
  ...(target.deviceId ? { deviceId: { exact: target.deviceId } } : { facingMode: target.facing }),
  height: { ideal: captureHeight() },
  frameRate: { ideal: 24, max: 30 },
});

/**
 * Joining a call must not touch how loud anything else on the machine is.
 *
 * Left alone, it does - dramatically. An operating system treats a *phone call*
 * as more important than whatever else is playing and quietens the rest to make
 * room for it, which is a fine instinct for a work call and exactly wrong for a
 * watch party, where the thing being quietened is the film everyone came for.
 * Three separate mechanisms do it, and none of them is a WebRTC setting, which
 * is why tuning the constraints alone never fixed it:
 *
 *  1. Windows communications ducking. Windows attenuates every other stream on
 *     the machine - by 80% under the default setting - for as long as an app
 *     holds a stream it considers a communications stream. Chrome asks for one
 *     when its voice-processing pipeline is engaged, so all three processors
 *     are off below.
 *
 *  2. The communications *endpoint*. Chrome routing capture through the
 *     `default`/`communications` pseudo-devices lands on whatever Windows has
 *     nominated for phone calls, which re-arms the same ducking even with the
 *     processors off. Naming a real device explicitly opens it as an ordinary
 *     multimedia capture instead - see pinDedicatedMic().
 *
 *  3. Bluetooth profile switching. A Bluetooth headset can play stereo (A2DP)
 *     or carry a microphone (HFP), never both. Opening its mic drags the whole
 *     device to hands-free - mono, ~16 kHz - so the film goes muffled and quiet
 *     the moment the call connects and recovers the moment it ends. The only
 *     escape is to not hold that mic open, so pinDedicatedMic() picks a
 *     different input where one exists.
 *
 * None of this is offered as a choice. Everyone in a watch party wants the film
 * at the volume they set it to, so this is simply how calls behave.
 */

/**
 * The mic we ask for, with the voice pipeline off in all three of its parts.
 *
 * Beyond the ducking, off is what a call laid over a film wants anyway. Noise
 * suppression hears the soundtrack as noise and gates it in and out around
 * whoever is speaking; auto gain rides the mic level up through quiet scenes
 * until room hiss is as loud as the voices; echo cancellation is tuned to
 * subtract a phone call, not a film, and mangles it either way.
 *
 * `latency` and `channelCount` ask for a music-grade capture rather than a
 * telephony-grade one. Both are advisory - Chrome largely ignores latency for
 * capture, and a mono mic stays mono - but they are plain values, i.e. `ideal`,
 * so neither can raise OverconstrainedError on a device that can't oblige.
 *
 * The cost, worth naming: with the film on loudspeakers, nothing now stops your
 * mic sending everyone a second copy of it a beat behind their own. Headphones
 * are the answer, and are what a watch party tends to be wearing anyway.
 */
// Neither `latency` nor `voiceIsolation` is listed by lib.dom's
// MediaTrackConstraints, so both have to be named here to be passed at all.
type AudioConstraints = MediaTrackConstraints & {
  latency?: ConstrainDouble;
  voiceIsolation?: ConstrainBoolean;
};

const AUDIO_CONSTRAINTS: AudioConstraints = {
  echoCancellation: false,
  noiseSuppression: false,
  autoGainControl: false,
  // A fourth processor, added to the platform after the three above: where the
  // OS itself can isolate a voice, Chrome will let it. Today that means
  // ChromeOS only, so on Windows this asks for nothing - it is here so that the
  // day Windows joins the list, a watch party doesn't silently acquire a
  // denoiser that treats the film as noise.
  voiceIsolation: false,
  latency: 0.02,
  channelCount: 2,
};

/**
 * Windows names a headset's hands-free endpoint distinctively enough to spot,
 * across both the device list and a live track's label: "Headset (WH-1000XM4
 * Hands-Free AG Audio)", "Headphones (Bluetooth)", and so on. Matching is
 * deliberately narrow - a wired USB headset is not a problem and shouldn't be
 * skipped over just for having "headset" in its name.
 */
const BLUETOOTH_MIC_HINTS = [
  'hands-free',
  'hands free',
  'handsfree',
  'ag audio',
  'bluetooth',
  'airpods',
];

function looksBluetooth(label: string): boolean {
  const lower = label.toLowerCase();
  return BLUETOOTH_MIC_HINTS.some((hint) => lower.includes(hint));
}

/**
 * The groupId of the input Windows has nominated for phone calls, or null where
 * the concept doesn't exist (every platform but Windows).
 *
 * Chrome surfaces that nomination as a `communications` pseudo-device sitting
 * alongside the real ones and sharing a groupId with whichever real input it
 * points at. That real input is the endpoint the OS builds its ducking around,
 * so knowing which one it is lets pinDedicatedMic pick something else.
 *
 * groupId rather than the label: the pseudo-device's label is prefixed
 * ("Communications - Microphone Array (…)") and the prefix is localised, so
 * matching on it would work in English and quietly stop working elsewhere.
 */
function communicationsGroupId(devices: MediaDeviceInfo[]): string | null {
  const pseudo = devices.find((d) => d.kind === 'audioinput' && d.deviceId === 'communications');
  return pseudo?.groupId || null;
}

/**
 * The input to open, given everything the browser will tell us about them.
 *
 * Two things are worth avoiding, worst first:
 *
 *  1. A Bluetooth headset's microphone, which drags the whole device out of
 *     stereo and into hands-free for as long as it is held open. That one is
 *     audible on its own, so it outranks the other.
 *
 *  2. The input Windows has nominated for communications - the endpoint the
 *     OS's ducking is built around. Where the machine has a second input, take
 *     it; reaching the nominated one under its own device id is not obviously
 *     different, to the OS, from reaching it through `default`.
 *
 * Returns undefined when there is nothing better to move to: either the device
 * list isn't readable yet (labels and groupIds stay blank until permission has
 * been granted) or every input on the machine is a Bluetooth one, where a
 * working call on a hands-free headset beats a silent one.
 */
function chooseMic(devices: MediaDeviceInfo[]): MediaDeviceInfo | undefined {
  const commsGroup = communicationsGroupId(devices);
  // Both pseudo-devices are the very indirection we're trying to get out of, so
  // neither is ever a candidate.
  const real = devices.filter(
    (d) =>
      d.kind === 'audioinput' &&
      d.deviceId !== 'default' &&
      d.deviceId !== 'communications' &&
      d.label
  );
  const cost = (d: MediaDeviceInfo) =>
    (looksBluetooth(d.label) ? 2 : 0) + (commsGroup && d.groupId === commsGroup ? 1 : 0);
  const best = real.reduce<MediaDeviceInfo | undefined>(
    (winner, d) => (!winner || cost(d) < cost(winner) ? d : winner),
    undefined
  );
  return best && looksBluetooth(best.label) ? undefined : best;
}

/**
 * Why getUserMedia can't even be attempted, or null if it can.
 *
 * getUserMedia is gated on a secure context, so `navigator.mediaDevices` is
 * simply absent over plain http. Phones hit this constantly - opening a dev
 * server at http://192.168.x.x has no camera or mic - and the failure otherwise
 * surfaces as a bare TypeError that reads exactly like a denied permission.
 */
function mediaUnavailableReason(): CallMediaError | null {
  if (typeof navigator === 'undefined') return 'unavailable';
  // Typed as always present, but genuinely absent outside a secure context -
  // which is exactly the case this function exists to detect.
  const devices: MediaDevices | undefined = navigator.mediaDevices;
  if (typeof devices?.getUserMedia === 'function') return null;
  const secure = typeof window !== 'undefined' && window.isSecureContext;
  return secure ? 'unavailable' : 'insecure';
}

/**
 * How long a join waits for the ICE servers before going ahead without them.
 *
 * The fetch is started when the call manager is created, so by the time anyone
 * has pressed Join and been through the camera prompt it has almost always
 * landed already and this waits for nothing. The bound is for the case where it
 * has not: a relay makes a call across two networks possible, but waiting on a
 * slow endpoint to say so must never be the reason a join feels broken. The
 * servers are applied to any connection already built as soon as they arrive -
 * see adoptIceConfig.
 */
const ICE_CONFIG_WAIT_MS = 2500;

/**
 * How often a call re-asks for its ICE servers while it is running.
 *
 * The servers used to be fetched once, when the manager was created, and kept
 * for the life of the page. Two things go wrong with that over the length of a
 * film. TURN credentials are minted with a lifetime, and every connection built
 * after it - a late joiner, a rebuild after a network change - would be built
 * with credentials the relay no longer accepts. And a fetch that failed at page
 * load (a flaky network is exactly when people reload) left the call on STUN
 * for good, which for a phone on mobile data means never connecting. The
 * second case is retried far sooner, since nothing is working until it lands.
 */
const ICE_REFRESH_MS = 10 * 60_000;
const ICE_RETRY_AFTER_FALLBACK_MS = 30_000;

/**
 * How long a connection may sit unconnected before the console says why it
 * probably is. Past the first ICE restart and the first rebuild, so a call that
 * was only ever going to take a few seconds never trips it.
 */
const RELAY_DIAGNOSTIC_AFTER_MS = 20000;

/** Total in-call participants (including the joiner) above which a new join defaults to audio-only. */
const VIDEO_PARTICIPANT_THRESHOLD = 5;

/** How often the watchdog re-checks every peer connection. */
const WATCHDOG_INTERVAL_MS = 2000;
/** How long a failed capture recovery waits before the device is asked for again. */
const RECOVERY_COOLDOWN_MS = 5000;
/** No progress for this long → restart ICE (initiator side drives this). */
const ICE_RESTART_AFTER_MS = 8000;
/** Still no progress for this long → tear the connection down and rebuild it. */
const REBUILD_AFTER_MS = 16000;
/** The waiting side holds off this much longer, so the two sides don't both rebuild. */
const RESPONDER_PATIENCE = 1.6;
/** Local ICE candidates are coalesced for this long before being sent as one message. */
const ICE_BATCH_MS = 120;
/** Signals that arrive before we're in the call are replayed for this long, then dropped. */
const PREJOIN_BUFFER_MS = 20000;
/**
 * A peer who greeted us directly is treated as in-call for this long even if the
 * presence roster hasn't caught up. Without it, a `hello` that beats presence
 * would build a connection that the next presence sync immediately tears down.
 */
const HELLO_GRACE_MS = 15000;
/**
 * How long someone may be missing from the presence roster before we tear their
 * connection down.
 *
 * Presence is carried over the same websocket as everything else, and on a
 * phone that websocket is not stable: a lift doorway, a handover between cell
 * towers, the screen locking for a moment - each one can drop the connection
 * and bring it back with a roster that momentarily doesn't list everybody.
 * Acting on the first such frame killed live, healthy peer connections and made
 * the call look like it was dropping people at random. A departure only counts
 * once it has held for this long; an explicit `bye` still closes immediately, so
 * the ordinary case of somebody leaving is unaffected.
 */
const DEPARTURE_GRACE_MS = 10000;
/**
 * What one outgoing video stream is allowed to cost.
 *
 * This is a mesh: every participant gets their own copy of your camera, so a
 * phone on mobile upload is sending the same picture two or three times over.
 * Left uncapped the encoder bids for whatever the link looked like it could
 * carry a moment ago, overshoots on a link whose capacity moves around, and the
 * result is the stutter-and-freeze that congestion produces rather than the
 * graceful softening you want. Capping it, and telling the encoder to trade
 * resolution for smoothness, keeps a talking head fluid on a weak connection.
 *
 * A shared screen gets far more, and spends it the other way: text has to stay
 * readable, and a mostly-static screen doesn't need the frames.
 */
const CAMERA_MAX_BITRATE = 500_000;
const SCREEN_MAX_BITRATE = 1_800_000;

/**
 * Screen share is captured far above the camera cap - a 640×360 spreadsheet is
 * unreadable. Frame rate goes the other way: screen content is mostly static,
 * so spending the bitrate on resolution rather than motion is the right trade.
 */
const SCREEN_CONSTRAINTS: DisplayMediaStreamOptions = {
  video: {
    width: { ideal: 1920, max: 1920 },
    height: { ideal: 1080, max: 1080 },
    frameRate: { ideal: 15, max: 30 },
  },
  audio: false,
};

/**
 * Why a screen can't be captured here, or null if it can.
 *
 * Worth telling apart, because one of the two is fixable and the other is not.
 * Over plain http `navigator.mediaDevices` is absent entirely, so a desktop
 * browser that shares screens perfectly well fails this test - and being told
 * "open the room on a computer" while sitting at one is no help at all. The
 * other case is real and permanent: no mobile browser implements
 * getDisplayMedia, on Android or iOS, so there is nothing for the user to turn
 * on. (Android Chrome does expose the method on some builds and then rejects
 * the call, which startScreenShare handles where it lands.)
 */
function screenCaptureBlocker(): ScreenShareBlocker | null {
  if (typeof navigator === 'undefined') return 'unsupported';
  const devices: MediaDevices | undefined = navigator.mediaDevices;
  if (typeof devices?.getDisplayMedia === 'function') return null;
  const secure = typeof window !== 'undefined' && window.isSecureContext;
  return secure ? 'unsupported' : 'insecure';
}

export interface LocalCallState {
  inCall: boolean;
  cameraOn: boolean;
  micOn: boolean;
  /** null = not yet requested, false = the user denied camera/mic permission. */
  hasMediaPermission: boolean | null;
  /** Set when we're in the call without local media - see CallMediaError. */
  mediaError: CallMediaError | null;
  screenSharing: boolean;
  canScreenShare: boolean;
  screenShareBlocked: ScreenShareBlocker | null;
  /** Bumped whenever the outgoing video track is swapped - see VideoCallState. */
  mediaEpoch: number;
  /**
   * True only where there is a second camera to switch to.
   *
   * A capability, not a screen size. The control bar is drawn in a 380px
   * picture-in-picture window as well as in the room, and a CSS breakpoint -
   * which is what used to hide this - reads that window as a phone and offered
   * a desktop with one webcam a button that could not do anything.
   */
  canSwitchCamera: boolean;
  /**
   * Which way the camera we're capturing from points, as the track reports it.
   *
   * Only the self-view cares, and only about one thing: a front camera is shown
   * mirrored because that is how you expect to see yourself move, and a back
   * camera must not be - it is pointed at the world, where mirroring reverses
   * every sign and every face in the room. Stays 'user' on a desktop, whose
   * webcams report no facing at all and are all pointed at you.
   */
  cameraFacing: 'user' | 'environment';
}

type RemoteStreamHandler = (userId: string, stream: MediaStream | null) => void;
type PeerStatusHandler = (userId: string, status: PeerConnectionStatus) => void;
type LocalStateHandler = (state: LocalCallState) => void;
type BandwidthSafeguardHandler = () => void;

interface PeerEntry {
  peerId: string;
  pc: RTCPeerConnection;
  /** Connection generation - see WebrtcSignalPayload.gen. */
  gen: number;
  /** Perfect-negotiation role: the polite peer yields on an offer collision. */
  polite: boolean;
  /** True when we make the opening offer for this pair (the lower userId does). */
  initiator: boolean;
  makingOffer: boolean;
  ignoreOffer: boolean;
  isSettingRemoteAnswerPending: boolean;
  /** Remote candidates that arrived before setRemoteDescription - applied on flush. */
  pendingCandidates: RTCIceCandidateInit[];
  /** Local candidates waiting to be sent as one batched message. */
  outboundCandidates: RTCIceCandidateInit[];
  iceFlushTimer: ReturnType<typeof setTimeout> | null;
  audioSender: RTCRtpSender | null;
  videoSender: RTCRtpSender | null;
  /** Last time this connection did something encouraging - drives the watchdog. */
  lastProgressAt: number;
  /** An ICE restart has already been tried on this stall - don't loop on it. */
  iceRestarted: boolean;
  /** True once we've announced ourselves, so `hello` can't ping-pong forever. */
  greeted: boolean;
  /**
   * The far side's call-session id, as carried on their last `hello`. A `hello`
   * bearing a different id means they have started a fresh call session under
   * the same userId (the sidebar handover is the usual cause) and this
   * connection is talking to a session that no longer exists - see the hello
   * handler.
   */
  peerSession: string | null;
}

/**
 * The camera and mic to come back on with, when a call is being resumed rather
 * than started.
 *
 * Only the sidebar handover passes it: moving the room into the docked panel
 * has to close the call in the tab and open it again in the frame - media
 * cannot cross documents - and arriving with the camera on, or unmuted, when
 * you were neither would make that plumbing everyone else's problem. Both
 * default to on, which is exactly what a fresh join has always done.
 */
export interface JoinPreferences {
  camera?: boolean;
  mic?: boolean;
}

export interface CallManager {
  join: (prefs?: JoinPreferences) => Promise<void>;
  /**
   * Hang up.
   *
   * `silent` is the sidebar handover and nothing else: the call is being closed
   * here so that it can be opened in the docked frame under the same userId,
   * which is a move rather than a departure. The ordinary goodbye would tell
   * everyone else to drop a seat that is about to be - or already is - live
   * again, and their `bye` handling closes the connection for good.
   */
  leave: (opts?: { silent?: boolean }) => void;
  toggleCamera: () => void;
  toggleMic: () => void;
  /** Switch between front/back camera. No-op on desktop or when the camera is off. */
  switchCamera: () => Promise<void>;
  /** Start or stop sending the screen in place of the camera. */
  toggleScreenShare: () => Promise<void>;
  /** The display capture, for rendering our own tile while sharing. */
  getScreenStream: () => MediaStream | null;
  /** Tell the manager who else is currently in the call (drives peer connection lifecycle). */
  syncPeers: (peerIds: string[]) => void;
  getLocalStream: () => MediaStream | null;
  onRemoteStream: (handler: RemoteStreamHandler) => () => void;
  onPeerStatusChange: (handler: PeerStatusHandler) => () => void;
  onLocalStateChange: (handler: LocalStateHandler) => () => void;
  onBandwidthSafeguard: (handler: BandwidthSafeguardHandler) => () => void;
  /** Tear everything down - call on room disconnect. `silent` as for leave(). */
  destroy: (opts?: { silent?: boolean }) => void;
}

function mapConnectionState(state: RTCPeerConnectionState): PeerConnectionStatus {
  switch (state) {
    case 'connected':
      return 'connected';
    case 'failed':
      return 'failed';
    case 'closed':
      return 'closed';
    default:
      // 'disconnected' is reported as connecting, not closed: it's usually a
      // transient blip that ICE recovers from on its own, and the watchdog is
      // what decides when it has gone on too long.
      return 'connecting';
  }
}

export function createCallManager(channel: RealtimeChannel, localUserId: string): CallManager {
  // No-op unless someone has switched tracing on in this browser profile, and
  // compiled out of production entirely - see mediaDiagnostics.
  installMediaDiagnostics();
  /**
   * The servers connections are built with. Starts as the local fallback and is
   * replaced the moment the endpoint answers - which is asked for right here,
   * on manager creation, rather than at join time, so that the first offer of
   * the call already carries relay candidates.
   */
  let iceConfig: IceConfig = fallbackIceConfig();
  let iceConfigLoaded = false;
  /** When the servers in `iceConfig` were last asked for - see ICE_REFRESH_MS. */
  let iceConfigAt = Date.now();
  let iceRefreshing = false;
  const iceReady = loadIceServers()
    .then((config) => {
      const changed = JSON.stringify(config.servers) !== JSON.stringify(iceConfig.servers);
      iceConfig = config;
      iceConfigLoaded = true;
      iceConfigAt = Date.now();
      if (changed) adoptIceConfig({ restart: true });
    })
    .catch(() => {
      // loadIceServers already falls back rather than rejecting; this is only
      // here so an unexpected throw can't leave the promise unhandled.
      iceConfigLoaded = true;
    });

  /** Re-ask for the servers when they are due - see ICE_REFRESH_MS. Watchdog-driven. */
  const refreshIceConfig = () => {
    if (iceRefreshing || !iceConfigLoaded) return;
    const due = iceConfig.fallback ? ICE_RETRY_AFTER_FALLBACK_MS : ICE_REFRESH_MS;
    if (Date.now() - iceConfigAt < due) return;
    iceRefreshing = true;
    iceConfigAt = Date.now();
    void loadIceServers()
      .then((config) => {
        // A failed refresh answers with the local stand-in. Never trade a
        // working relay for it: stale credentials may still be accepted, and
        // STUN alone certainly won't get a phone through.
        if (config.fallback && !iceConfig.fallback) return;
        if (JSON.stringify(config.servers) === JSON.stringify(iceConfig.servers)) return;
        const gainedRelay = config.relay && !iceConfig.relay;
        iceConfig = config;
        adoptIceConfig({ restart: gainedRelay });
      })
      .finally(() => {
        iceRefreshing = false;
      });
  };
  const peers = new Map<string, PeerEntry>();
  const remoteStreams = new Map<string, MediaStream>();
  /** Serializes signal handling per peer - see handleSignal. */
  const signalQueues = new Map<string, Promise<void>>();
  /** Highest generation we've used for a peer, kept across rebuilds. */
  const generations = new Map<string, number>();
  /** Signals that arrived before we finished joining, replayed once we're in. */
  let prejoinBuffer: { senderId: string; signal: WebrtcSignalPayload; at: number }[] = [];
  /** peerId → when they last announced themselves, for the presence-lag grace period. */
  const helloPeers = new Map<string, number>();
  /** peerId → when the roster stopped listing them - see DEPARTURE_GRACE_MS. */
  const departingPeers = new Map<string, number>();
  /** Everyone we believe is in the call: the presence roster plus recent greeters. */
  let currentPeerIds = new Set<string>();
  /** Latest presence-derived roster, kept so the grace period can be re-applied. */
  let presencePeerIds = new Set<string>();
  let watchdog: BackgroundTicker | null = null;
  /** True once any connection has gathered a candidate through the relay. */
  let relayCandidateSeen = false;
  /** So the relay diagnostic below is logged once per call, not every tick. */
  let relayDiagnosticLogged = false;

  /**
   * A fresh id for each local call session, minted in join() and sent on every
   * `hello`. It lets the far side tell "you rejoined" (new id, rebuild) apart
   * from "your greeting crossed mine on the way in" (first id we've seen for
   * you, just record it) - the distinction the sidebar handover turns on, since
   * the rejoin happens under an unchanged userId.
   */
  let callSession = '';
  const newCallSession = (): string =>
    `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;

  let localStream: MediaStream | null = null;
  let screenStream: MediaStream | null = null;
  let screenSharing = false;
  let facingMode: 'user' | 'environment' = 'user';
  let inCall = false;
  let cameraOn = false;
  let micOn = false;
  let hasMediaPermission: boolean | null = null;
  let mediaError: CallMediaError | null = null;
  /**
   * The real capture device we settled on, so that every later re-acquire -
   * recovering from a backgrounded phone, say - opens the same endpoint rather
   * than drifting back to whichever one Windows nominates for phone calls.
   */
  let micDeviceId: string | null = null;
  /**
   * The camera we were last asked to use, once one has been picked off the
   * device list. Null until then, which leaves capture on facingMode - the only
   * thing a phone can be asked for before permission makes its list readable.
   */
  let videoDeviceId: string | null = null;
  /** Every camera on this machine, in the order switchCamera cycles them. */
  let videoInputIds: string[] = [];
  let canSwitchCamera = false;
  /** See LocalCallState.mediaEpoch - every outgoing-video swap bumps it. */
  let mediaEpoch = 0;

  const audioConstraints = (): AudioConstraints => ({
    ...AUDIO_CONSTRAINTS,
    ...(micDeviceId ? { deviceId: { exact: micDeviceId } } : {}),
  });

  const cameraConstraints = (): MediaTrackConstraints =>
    videoConstraints({ deviceId: videoDeviceId, facing: facingMode });

  /**
   * Record which way the camera we just opened actually points.
   *
   * The track is asked rather than the request, because the two differ in both
   * directions: a phone told `facingMode: 'environment'` may hand back a lens it
   * labels differently, and a camera opened by device id reports its facing
   * without ever having been asked for one. Where nothing is reported - every
   * desktop webcam - a request by device id leaves the facing alone, since
   * "the next camera in the list" says nothing about which way it points.
   */
  const adoptFacing = (
    track: MediaStreamTrack,
    target: { deviceId?: string | null; facing: 'user' | 'environment' }
  ) => {
    const reported = track.getSettings().facingMode;
    if (reported === 'user' || reported === 'environment') facingMode = reported;
    else if (!target.deviceId) facingMode = target.facing;
  };

  const remoteStreamHandlers = new Set<RemoteStreamHandler>();
  const peerStatusHandlers = new Set<PeerStatusHandler>();
  const localStateHandlers = new Set<LocalStateHandler>();
  const bandwidthSafeguardHandlers = new Set<BandwidthSafeguardHandler>();

  /**
   * `publish: false` keeps this local. Used by a silent leave: the seat we would
   * be writing to is the sidebar's by then, and `inCall: false` on it is a lie
   * that outlives us - see CallManager.leave.
   */
  const emitLocalState = (opts?: { publish?: boolean }) => {
    // Mirrors the same updatePresence() mechanism already used for username/role,
    // so UsersPanel and a video tile grid both read from one presence roster.
    if (opts?.publish !== false) channel.updatePresence({ inCall, cameraOn, micOn, screenSharing });
    const blocker = screenCaptureBlocker();
    const state: LocalCallState = {
      inCall,
      cameraOn,
      micOn,
      hasMediaPermission,
      mediaError,
      screenSharing,
      canScreenShare: blocker === null,
      screenShareBlocked: blocker,
      mediaEpoch,
      canSwitchCamera,
      cameraFacing: facingMode,
    };
    localStateHandlers.forEach((h) => h(state));
  };

  /**
   * Re-read how many cameras this machine has.
   *
   * Deliberately run *after* the first capture: enumerateDevices() returns one
   * blank entry per device until permission has been granted, so counting
   * before that would decide the question on placeholders. Re-run on
   * devicechange, since plugging in a webcam mid-call is the case where the
   * answer changes.
   */
  const refreshVideoInputs = async () => {
    if (mediaUnavailableReason()) return;
    try {
      const devices = await navigator.mediaDevices.enumerateDevices();
      videoInputIds = devices
        .filter((d) => d.kind === 'videoinput' && d.deviceId && d.deviceId !== 'default')
        .map((d) => d.deviceId);
      // Same for the microphone, and for the same reason: a USB headset pulled
      // out mid-call ends its track, and recovery would otherwise go on asking
      // for that exact device - and being refused - for the rest of the call,
      // with the mic button still showing live. Only when the list is readable
      // (labels present), or a blank list would unpin a mic that is still there.
      const audioIds = devices
        .filter((d) => d.kind === 'audioinput' && d.label)
        .map((d) => d.deviceId);
      if (micDeviceId && audioIds.length > 0 && !audioIds.includes(micDeviceId)) {
        micDeviceId = null;
      }
    } catch {
      return; // Enumeration refused - leave the button hidden rather than guess.
    }
    // The camera we pinned has been unplugged. Forget it now, while the only
    // cost is going back to the default one: left in place it would fail every
    // later capture outright, `exact` being the whole point of pinning it.
    if (videoDeviceId && !videoInputIds.includes(videoDeviceId)) videoDeviceId = null;
    // A handset always has a camera on each face, whatever its device list says
    // - and it routinely says one nameless entry until permission lands, or
    // five once it does. See switchCamera: there, the flip is a direction.
    const next = videoInputIds.length > 1 || hasCoarsePointer();
    if (next === canSwitchCamera) return;
    canSwitchCamera = next;
    emitLocalState();
  };

  const onDeviceChange = () => void refreshVideoInputs();
  if (typeof navigator !== 'undefined') {
    navigator.mediaDevices?.addEventListener?.('devicechange', onDeviceChange);
  }

  // Turning the phone sideways used to need the live track reshaped, back when
  // capture was asked for in the screen's shape. It no longer is - see
  // captureHeight - so the camera simply carries on sending its own frame and
  // the tiles re-fit it from the <video> element's `resize` event.

  const emitStatus = (peerId: string, status: PeerConnectionStatus) => {
    peerStatusHandlers.forEach((h) => h(peerId, status));
  };

  const sendSignal = (
    to: string,
    kind: WebrtcSignalPayload['kind'],
    data: unknown,
    gen?: number
  ) => {
    const payload: WebrtcSignalPayload = { to, kind, data, gen };
    channel.broadcast('WEBRTC_SIGNAL', payload as unknown as Record<string, unknown>);
  };

  // ─── Peer lifecycle ────────────────────────────────────────────────────────

  /** Sends whatever local candidates have accumulated as a single message. */
  const flushOutboundCandidates = (entry: PeerEntry) => {
    if (entry.iceFlushTimer) {
      clearTimeout(entry.iceFlushTimer);
      entry.iceFlushTimer = null;
    }
    if (entry.outboundCandidates.length === 0) return;
    const batch = entry.outboundCandidates;
    entry.outboundCandidates = [];
    sendSignal(entry.peerId, 'ice', batch, entry.gen);
  };

  /** Applies remote candidates that had to wait for setRemoteDescription. */
  const flushPendingCandidates = async (entry: PeerEntry) => {
    if (!entry.pc.remoteDescription) return;
    const queued = entry.pendingCandidates;
    entry.pendingCandidates = [];
    for (const candidate of queued) {
      try {
        await entry.pc.addIceCandidate(candidate);
      } catch (err) {
        if (!entry.ignoreOffer) console.warn('[SyncFlix] Failed to add ICE candidate:', err);
      }
    }
  };

  /** Removes a peer's connection without telling the UI the participant is gone. */
  const teardownPeer = (peerId: string, opts: { keepStream: boolean }) => {
    const entry = peers.get(peerId);
    if (!entry) return;
    if (entry.iceFlushTimer) clearTimeout(entry.iceFlushTimer);
    entry.pc.onnegotiationneeded = null;
    entry.pc.onicecandidate = null;
    entry.pc.ontrack = null;
    entry.pc.onconnectionstatechange = null;
    entry.pc.oniceconnectionstatechange = null;
    try {
      entry.pc.close();
    } catch {
      // already closed - nothing to do
    }
    peers.delete(peerId);
    if (!opts.keepStream) {
      remoteStreams.delete(peerId);
      remoteStreamHandlers.forEach((h) => h(peerId, null));
    }
  };

  /** The participant left the call - drop the connection and their tile state. */
  const closePeer = (peerId: string) => {
    departingPeers.delete(peerId);
    if (!peers.has(peerId) && !remoteStreams.has(peerId)) return;
    teardownPeer(peerId, { keepStream: false });
    signalQueues.delete(peerId);
    generations.delete(peerId);
    emitStatus(peerId, 'closed');
  };

  /**
   * Hold one video sender to the budget above.
   *
   * Applied on every track swap and again once the connection comes up: before
   * the first negotiation completes the sender has no encodings to modify, and
   * setParameters refuses a list of a different length than the one it handed
   * out, so the early attempts are expected to find nothing and do nothing.
   */
  const applyVideoEncoding = (sender: RTCRtpSender | null) => {
    if (!sender) return;
    let params: RTCRtpSendParameters;
    try {
      params = sender.getParameters();
    } catch {
      return;
    }
    const [encoding] = params.encodings ?? [];
    if (!encoding) return;
    encoding.maxBitrate = screenSharing ? SCREEN_MAX_BITRATE : CAMERA_MAX_BITRATE;
    encoding.maxFramerate = screenSharing ? 15 : 24;
    // Not in lib.dom's RTCRtpSendParameters, but implemented everywhere that
    // matters - and it is the half of this that decides *how* a starved encoder
    // gives up: a face should go soft and stay moving, a screen should stay
    // readable and drop frames.
    (params as RTCRtpSendParameters & { degradationPreference?: string }).degradationPreference =
      screenSharing ? 'maintain-resolution' : 'balanced';
    void sender.setParameters(params).catch((err) => {
      console.warn('[SyncFlix] Could not cap outgoing video:', err);
    });
  };

  const attachLocalTracks = (entry: PeerEntry) => {
    const audioTrack = localStream?.getAudioTracks()[0];
    if (audioTrack && entry.audioSender) void entry.audioSender.replaceTrack(audioTrack);
    // Someone joining mid-share must receive the screen, not the camera.
    const videoTrack = screenSharing
      ? screenStream?.getVideoTracks()[0]
      : localStream?.getVideoTracks()[0];
    if (videoTrack && entry.videoSender) void entry.videoSender.replaceTrack(videoTrack);
    applyVideoEncoding(entry.videoSender);
  };

  const createPeerEntry = (peerId: string, gen: number): PeerEntry => {
    // max-bundle puts audio and video on one transport instead of two, which
    // halves the candidate pairs to gather, check and keep alive. On a mobile
    // network - where every extra pair is another thing to lose when the radio
    // changes state - that is the difference between one connection to nurse
    // through a blip and two.
    const pc = new RTCPeerConnection({
      iceServers: iceConfig.servers,
      iceCandidatePoolSize: 4,
      bundlePolicy: 'max-bundle',
      rtcpMuxPolicy: 'require',
    });
    const entry: PeerEntry = {
      peerId,
      pc,
      gen,
      // Opposite on the two sides, as perfect negotiation requires.
      polite: localUserId > peerId,
      initiator: localUserId < peerId,
      makingOffer: false,
      ignoreOffer: false,
      isSettingRemoteAnswerPending: false,
      pendingCandidates: [],
      outboundCandidates: [],
      iceFlushTimer: null,
      audioSender: null,
      videoSender: null,
      lastProgressAt: Date.now(),
      iceRestarted: false,
      greeted: false,
      peerSession: null,
    };

    // Both sides build the same m-line layout up front - one audio, one video,
    // in that order - regardless of what media either of us actually has. Every
    // later media change is a replaceTrack into these fixed slots, so the call
    // never has to renegotiate and can never end up with mismatched sections.
    const streams = localStream ? [localStream] : [];
    try {
      entry.audioSender = pc.addTransceiver('audio', { direction: 'sendrecv', streams }).sender;
      entry.videoSender = pc.addTransceiver('video', { direction: 'sendrecv', streams }).sender;
    } catch (err) {
      console.warn('[SyncFlix] Failed to set up transceivers:', err);
    }
    attachLocalTracks(entry);

    pc.onnegotiationneeded = () => {
      // The responder stays quiet until the opening offer/answer round has
      // completed; otherwise adding our transceivers above would make both
      // sides offer at once, which is the collision we're avoiding entirely.
      if (!entry.initiator && !pc.currentRemoteDescription) return;
      queueSignalWork(peerId, () => makeOffer(entry));
    };

    pc.onicecandidate = ({ candidate }) => {
      // Whether the relay is actually working, as opposed to merely configured:
      // a TURN server that is unreachable, or whose credentials are stale,
      // yields no relay candidate and produces exactly the same symptom as
      // having no relay at all. See the watchdog's diagnostic.
      if (candidate?.type === 'relay') relayCandidateSeen = true;
      if (!candidate) {
        // End of gathering - send whatever is left immediately.
        flushOutboundCandidates(entry);
        return;
      }
      entry.outboundCandidates.push(candidate.toJSON());
      if (!entry.iceFlushTimer) {
        entry.iceFlushTimer = setTimeout(() => {
          entry.iceFlushTimer = null;
          flushOutboundCandidates(entry);
        }, ICE_BATCH_MS);
      }
    };

    pc.ontrack = (event) => {
      // With fixed transceivers a track can arrive before the far side has any
      // media attached, and some browsers hand us no stream in that case - fall
      // back to a per-peer stream so the track is never silently dropped.
      let stream = event.streams[0] ?? remoteStreams.get(peerId);
      if (!stream) stream = new MediaStream();
      if (!stream.getTracks().includes(event.track)) stream.addTrack(event.track);
      remoteStreams.set(peerId, stream);
      const publish = () => {
        const current = remoteStreams.get(peerId);
        if (current) remoteStreamHandlers.forEach((h) => h(peerId, current));
      };
      publish();
      // A track that starts muted (camera off at connect time) unmutes later
      // without any further signaling - re-publish so the tile picks it up.
      event.track.onunmute = publish;
    };

    pc.oniceconnectionstatechange = () => {
      if (pc.iceConnectionState === 'connected' || pc.iceConnectionState === 'completed') {
        entry.lastProgressAt = Date.now();
      }
    };

    pc.onconnectionstatechange = () => {
      if (pc.connectionState === 'connected') {
        entry.lastProgressAt = Date.now();
        // Recovered - the next stall is a new one and gets its own restart.
        entry.iceRestarted = false;
        // The first moment the sender has encodings to cap - see applyVideoEncoding.
        applyVideoEncoding(entry.videoSender);
      }
      emitStatus(peerId, mapConnectionState(pc.connectionState));
    };

    return entry;
  };

  /**
   * Returns the connection for a peer, creating it if needed. A `remoteGen`
   * newer than ours means the far side rebuilt - we rebuild to match, so both
   * ends are always talking through the same generation of connection.
   */
  const ensurePeer = (peerId: string, remoteGen = 0): PeerEntry => {
    const existing = peers.get(peerId);
    if (existing && remoteGen > existing.gen) {
      teardownPeer(peerId, { keepStream: true });
    } else if (existing) {
      return existing;
    }

    const gen = Math.max(remoteGen, generations.get(peerId) ?? 0);
    generations.set(peerId, gen);
    const entry = createPeerEntry(peerId, gen);
    peers.set(peerId, entry);
    emitStatus(peerId, 'connecting');
    // The lower userId opens the conversation; the higher one waits for it.
    if (entry.initiator) queueSignalWork(peerId, () => makeOffer(entry));
    return entry;
  };

  /**
   * Put newly arrived ICE servers on the connections that were built without
   * them.
   *
   * Joining before the endpoint answers is entirely normal - it is one fetch
   * against a permission prompt - and those connections would otherwise spend
   * the whole call with STUN only, which for a phone on mobile data means never
   * connecting. setConfiguration swaps the servers in place; the gathering that
   * has already happened is not redone by itself, so the initiator restarts ICE
   * to gather again through the relay. The responder leaves it alone: the
   * restart is one side's job, and its own offer would collide.
   *
   * `restart: false` is a credential rotation on a call that already had its
   * relay: the new servers are only needed by the next gathering, whenever that
   * comes, so nothing is restarted just to use them.
   */
  const adoptIceConfig = (opts: { restart: boolean }) => {
    if (peers.size === 0) return;
    peers.forEach((entry) => {
      try {
        entry.pc.setConfiguration({
          iceServers: iceConfig.servers,
          iceCandidatePoolSize: 4,
          bundlePolicy: 'max-bundle',
          rtcpMuxPolicy: 'require',
        });
      } catch (err) {
        console.warn('[SyncFlix] Could not apply ICE servers to a live connection:', err);
        return;
      }
      if (!opts.restart || entry.pc.connectionState === 'connected') return;
      if (!entry.initiator) return;
      try {
        entry.pc.restartIce(); // fires onnegotiationneeded → fresh offer
        entry.lastProgressAt = Date.now();
      } catch {
        // Nothing to do: the watchdog will come round to this connection.
      }
    });
  };

  /** Give up on a wedged connection and build a fresh one on both sides. */
  const rebuildPeer = (peerId: string) => {
    const gen = (generations.get(peerId) ?? 0) + 1;
    generations.set(peerId, gen);
    teardownPeer(peerId, { keepStream: true });
    emitStatus(peerId, 'connecting');
    sendSignal(peerId, 'reset', null, gen);
    ensurePeer(peerId, gen);
  };

  const makeOffer = async (entry: PeerEntry) => {
    const { pc } = entry;
    if (pc.signalingState === 'closed' || peers.get(entry.peerId) !== entry) return;
    try {
      entry.makingOffer = true;
      await pc.setLocalDescription();
      if (peers.get(entry.peerId) !== entry) return; // rebuilt while we awaited
      sendSignal(entry.peerId, 'offer', pc.localDescription, entry.gen);
    } catch (err) {
      console.warn('[SyncFlix] WebRTC negotiation failed:', err);
    } finally {
      entry.makingOffer = false;
    }
  };

  // ─── Signal handling ───────────────────────────────────────────────────────

  /**
   * Runs peer work one item at a time. setLocalDescription/setRemoteDescription
   * are async, and letting two signals interleave leaves the connection in a
   * signaling state the next call rejects - which used to wedge a peer for good.
   */
  const queueSignalWork = (peerId: string, work: () => Promise<void>) => {
    const previous = signalQueues.get(peerId) ?? Promise.resolve();
    const next = previous.then(work).catch((err) => {
      console.warn('[SyncFlix] WebRTC signal handling failed:', err);
    });
    signalQueues.set(peerId, next);
    return next;
  };

  const applyDescription = async (entry: PeerEntry, description: RTCSessionDescriptionInit) => {
    const { pc } = entry;

    if (description.type === 'answer') {
      // An answer is only meaningful against an offer we still have outstanding.
      // Applying one in any other state throws and breaks the connection.
      if (pc.signalingState !== 'have-local-offer') return;
      entry.isSettingRemoteAnswerPending = true;
      try {
        await pc.setRemoteDescription(description);
      } finally {
        entry.isSettingRemoteAnswerPending = false;
      }
      await flushPendingCandidates(entry);
      return;
    }

    // Perfect negotiation - only reachable via renegotiation, since the opening
    // exchange has a single designated offerer.
    // https://developer.mozilla.org/docs/Web/API/WebRTC_API/Perfect_negotiation
    const readyForOffer =
      !entry.makingOffer && (pc.signalingState === 'stable' || entry.isSettingRemoteAnswerPending);
    entry.ignoreOffer = !entry.polite && !readyForOffer;
    if (entry.ignoreOffer) return;

    await pc.setRemoteDescription(description); // implicit rollback when polite
    if (peers.get(entry.peerId) !== entry) return;
    await flushPendingCandidates(entry);
    await pc.setLocalDescription();
    if (peers.get(entry.peerId) !== entry) return;
    sendSignal(entry.peerId, 'answer', pc.localDescription, entry.gen);
  };

  const processSignal = async (peerId: string, signal: WebrtcSignalPayload) => {
    const remoteGen = typeof signal.gen === 'number' ? signal.gen : 0;

    if (signal.kind === 'bye') {
      helloPeers.delete(peerId);
      presencePeerIds.delete(peerId);
      currentPeerIds.delete(peerId);
      closePeer(peerId);
      return;
    }

    if (signal.kind === 'hello') {
      helloPeers.set(peerId, Date.now());
      currentPeerIds.add(peerId);
      const remoteSession =
        signal.data && typeof (signal.data as { session?: unknown }).session === 'string'
          ? (signal.data as { session: string }).session
          : null;
      const existing = peers.get(peerId);

      if (
        existing &&
        existing.peerSession &&
        remoteSession &&
        existing.peerSession !== remoteSession
      ) {
        // Same userId, different call session: the far side has torn its call
        // down and started a new one - almost always the sidebar handover,
        // where the room moves between the tab and the docked frame under one
        // identity. Whatever we hold is bound to the session that just ended
        // and its `bye` may never arrive (a broadcast is best-effort). Rebuild
        // now instead of leaving the watchdog to notice the dead media in
        // 15-30s, which is the "everyone had to re-join" delay.
        rebuildPeer(peerId);
        const rebuilt = peers.get(peerId);
        if (rebuilt) rebuilt.peerSession = remoteSession;
        return;
      }

      const entry = ensurePeer(peerId);
      // First greeting from this session (a new peer, or our hellos crossing on
      // the way in): record it and answer once so they learn about us even if
      // presence hasn't propagated. Replying to replies would loop, so the
      // reply is gated on not having greeted yet.
      if (!entry.peerSession && remoteSession) entry.peerSession = remoteSession;
      if (!entry.greeted) {
        entry.greeted = true;
        sendSignal(peerId, 'hello', { session: callSession });
      }
      return;
    }

    if (signal.kind === 'reset') {
      generations.set(peerId, Math.max(remoteGen, generations.get(peerId) ?? 0));
      const existing = peers.get(peerId);
      if (existing && remoteGen > existing.gen) teardownPeer(peerId, { keepStream: true });
      ensurePeer(peerId, remoteGen);
      return;
    }

    const entry = ensurePeer(peerId, remoteGen);
    // A straggler from a connection we've already replaced - applying it would
    // corrupt the live one.
    if (remoteGen < entry.gen) return;

    if (signal.kind === 'offer' || signal.kind === 'answer') {
      await applyDescription(entry, signal.data as RTCSessionDescriptionInit);
      return;
    }

    if (signal.kind === 'ice') {
      // Batched by the sender; tolerate a bare candidate too.
      const raw = signal.data;
      const candidates = (Array.isArray(raw) ? raw : [raw]) as RTCIceCandidateInit[];
      for (const candidate of candidates) {
        if (!candidate) continue;
        if (!entry.pc.remoteDescription) {
          // Candidates routinely beat the description they belong to. Holding
          // them until it lands is the difference between a connection and a
          // silent failure - addIceCandidate would just throw them away.
          entry.pendingCandidates.push(candidate);
          continue;
        }
        try {
          await entry.pc.addIceCandidate(candidate);
        } catch (err) {
          if (!entry.ignoreOffer) console.warn('[SyncFlix] Failed to add ICE candidate:', err);
        }
      }
    }
  };

  channel.subscribe('WEBRTC_SIGNAL', (payload, senderId) => {
    if (!senderId || senderId === localUserId) return;
    const signal = payload as unknown as WebrtcSignalPayload;
    if (!signal || (signal.to !== localUserId && signal.to !== '*')) return;
    if (!inCall) {
      // We may still be inside getUserMedia while a peer is already offering.
      // Hold the signal briefly and replay it rather than losing the whole
      // negotiation to a few hundred milliseconds of timing.
      const now = Date.now();
      prejoinBuffer = prejoinBuffer.filter((item) => now - item.at < PREJOIN_BUFFER_MS).slice(-100);
      prejoinBuffer.push({ senderId, signal, at: now });
      return;
    }
    queueSignalWork(senderId, () => processSignal(senderId, signal));
  });

  // ─── Watchdog ──────────────────────────────────────────────────────────────

  /**
   * Re-checks every expected peer on a timer and escalates: create what's
   * missing → restart ICE on what's stalled → rebuild what's dead. It never
   * stops trying while both people are in the call, so a connection that fails
   * for any reason gets another chance a few seconds later.
   */
  const runWatchdog = () => {
    if (!inCall) return;
    const now = Date.now();

    // Re-derives the peer set and opens/closes connections to match, so a
    // dropped presence event self-corrects within a tick.
    reconcilePeers();

    // Capture that the OS took away is repaired here rather than only when the
    // tab comes back to the front. Coming back to the front is exactly what
    // somebody using the floating window is not doing - they are on the call
    // from picture-in-picture, with this document hidden - so a camera or mic
    // that died while they were away used to stay dead for the rest of the
    // call, with no way back but a reload. See recoverLocalMedia.
    void recoverLocalMedia();

    // Fresh credentials before the old ones lapse, and another go at the
    // endpoint if all we have is the local stand-in - see ICE_REFRESH_MS.
    refreshIceConfig();

    // Snapshot: rebuildPeer() replaces entries in `peers`, and a Map visits
    // anything added mid-iteration - which would rebuild the same peer twice.
    Array.from(peers.keys()).forEach((peerId) => {
      const entry = peers.get(peerId);
      if (!entry || !currentPeerIds.has(peerId)) return;
      const state = entry.pc.connectionState;
      if (state === 'connected') {
        entry.lastProgressAt = now;
        return;
      }

      const stalledFor = now - entry.lastProgressAt;

      // A connection that has been trying this long, with no relay candidate to
      // try it through, is not going to come good on its own: the two devices
      // are on networks with no direct path between them, which is the ordinary
      // case for a phone on mobile data. Said once, plainly, because the tile
      // gives no hint of it and the alternative is reading a WebRTC dump.
      if (!relayDiagnosticLogged && !relayCandidateSeen && stalledFor > RELAY_DIAGNOSTIC_AFTER_MS) {
        relayDiagnosticLogged = true;
        console.warn(
          '[SyncFlix] A call has been connecting for ' +
            `${Math.round(stalledFor / 1000)}s with no relay candidate. ` +
            (iceConfig.relay
              ? 'A TURN relay is configured but unreachable - check the credentials at /api/ice.'
              : 'No TURN relay is configured, so two devices on different networks ' +
                '(a phone on mobile data and a computer, say) cannot connect. ' +
                'See website/README.md → Environment.')
        );
      }

      // The responder waits longer before acting so the two sides don't both
      // tear the connection down and chase each other's rebuilds.
      const patience = entry.initiator ? 1 : RESPONDER_PATIENCE;

      // One ICE restart before anything heavier - including straight away on
      // `failed`, which used to go directly to a rebuild.
      //
      // A phone changing address under a live connection (walking off Wi-Fi
      // onto mobile data, the radio re-associating) is the commonest way a call
      // fails, and re-gathering candidates is the exact remedy: the media path
      // survives and so does the tile. A rebuild - new connection, fresh
      // offer/answer, a black tile for a couple of seconds - is a poor first
      // answer to that. Once per stall only, so a connection that genuinely
      // cannot come back is still rebuilt a few seconds later.
      if (
        entry.initiator &&
        !entry.iceRestarted &&
        (state === 'failed' || stalledFor > ICE_RESTART_AFTER_MS)
      ) {
        try {
          entry.pc.restartIce(); // fires onnegotiationneeded → fresh offer
          entry.iceRestarted = true;
          entry.lastProgressAt = now;
          return;
        } catch (err) {
          console.warn('[SyncFlix] ICE restart failed:', err);
        }
      }

      if (
        stalledFor > REBUILD_AFTER_MS * patience ||
        (state === 'failed' && stalledFor > ICE_RESTART_AFTER_MS * patience)
      ) {
        rebuildPeer(peerId);
      }
    });
  };

  /**
   * Deliberately not setInterval.
   *
   * Everything above only happens if this timer actually fires, and the one
   * situation the call most needs repairing in is the one where a page timer
   * stops: the room tab in the background. That is not an edge case here - it
   * is picture-in-picture, which exists precisely so the call can be used while
   * the tab is behind something else, and it is a locked phone, and it is the
   * streaming tab in front for the length of a film. A hidden page's timers are
   * cut to roughly one wake-up a minute and a backgrounded phone's stop
   * altogether, so a connection that blinked while the call was floating was
   * never re-checked, never had its ICE restarted and never got rebuilt: it sat
   * frozen until both people reloaded the page and joined again.
   *
   * A worker timer is outside that budget. The room channel's own watchdog was
   * moved onto one for the same reason - see backgroundTicker.
   */
  const startWatchdog = () => {
    if (watchdog) return;
    watchdog = createBackgroundTicker(WATCHDOG_INTERVAL_MS, runWatchdog);
  };

  const stopWatchdog = () => {
    if (!watchdog) return;
    watchdog.stop();
    watchdog = null;
  };

  // ─── Public API ────────────────────────────────────────────────────────────

  /**
   * Reconciles the peer set against the presence roster plus anyone who greeted
   * us inside the grace window, then opens what's missing and closes what's
   * gone. Called on every presence change and on every watchdog tick, so a
   * missed presence event can't leave a participant permanently unconnected.
   */
  const reconcilePeers = () => {
    const next = new Set(presencePeerIds);
    const cutoff = Date.now() - HELLO_GRACE_MS;
    helloPeers.forEach((at, id) => {
      if (at > cutoff) next.add(id);
      else helloPeers.delete(id);
    });
    currentPeerIds = next;
    if (!inCall) return;

    next.forEach((peerId) => {
      const isNew = !peers.has(peerId);
      const entry = ensurePeer(peerId);
      if (isNew && !entry.greeted) {
        entry.greeted = true;
        sendSignal(peerId, 'hello', { session: callSession });
      }
    });

    // A peer missing from the roster is on notice, not gone - see
    // DEPARTURE_GRACE_MS. Their connection stays up in the meantime, so a roster
    // that flickers costs nothing at all rather than costing the call.
    const now = Date.now();
    Array.from(peers.keys()).forEach((id) => {
      if (next.has(id)) {
        departingPeers.delete(id);
        return;
      }
      const since = departingPeers.get(id);
      if (since === undefined) {
        departingPeers.set(id, now);
        return;
      }
      if (now - since < DEPARTURE_GRACE_MS) return;
      closePeer(id);
    });
  };

  const syncPeers = (peerIds: string[]) => {
    presencePeerIds = new Set(peerIds.filter((id) => id !== localUserId));
    reconcilePeers();
  };

  /**
   * Put a freshly captured mic track on the wire in place of the current one.
   *
   * The audio transceiver already exists on every connection, so this is a
   * replaceTrack throughout and nothing renegotiates. Being muted is carried
   * over deliberately: swapping devices shouldn't un-mute you - and since mute
   * now means the microphone is closed rather than silenced (see toggleMic),
   * carrying it over means throwing the new capture away rather than holding it
   * open with `enabled = false`. Reachable in the moment between joining and
   * pinDedicatedMic landing, which is short but is exactly long enough to press
   * the mute button in.
   */
  const swapAudioTrack = (track: MediaStreamTrack) => {
    if (!localStream || !micOn) {
      track.stop();
      return;
    }
    // Every audio track, not just the first: unmuting, pinning and recovery can
    // each land a capture, and one left behind would hold a mic open (and the
    // OS ducking with it) that nothing is sending and nothing will ever stop.
    localStream.getAudioTracks().forEach((stale) => {
      localStream!.removeTrack(stale);
      stale.stop();
    });
    localStream.addTrack(track);
    peers.forEach((entry) => void entry.audioSender?.replaceTrack(track));
  };

  /** One microphone capture on whatever `micDeviceId` currently says. Null if it fails. */
  const openMic = async (): Promise<MediaStreamTrack | null> => {
    if (mediaUnavailableReason()) return null;
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: audioConstraints() });
      const [track] = stream.getAudioTracks();
      if (!track) {
        stream.getTracks().forEach((t) => t.stop());
        return null;
      }
      return track;
    } catch (err) {
      console.warn('[SyncFlix] Failed to capture microphone:', err);
      return null;
    }
  };

  /**
   * The endpoint to open, decided without capturing anything first.
   *
   * Answerable only once this origin has been granted the microphone at some
   * point: before that, enumerateDevices() returns one blank placeholder per
   * device and there is nothing to tell them apart by. Null then, and the
   * capture goes ahead unpinned with pinDedicatedMic to follow it.
   */
  const preferredMicDeviceId = async (): Promise<string | null> => {
    if (mediaUnavailableReason()) return null;
    try {
      return chooseMic(await navigator.mediaDevices.enumerateDevices())?.deviceId ?? null;
    } catch {
      return null; // enumeration refused - carry on unpinned
    }
  };

  /**
   * Open the microphone the way join() does: endpoint first, capture second.
   *
   * The resolution step is the point of this wrapper. Without it a re-acquire
   * issues a bare `audio: {...}` request, which is served from the `default`
   * pseudo-device - the endpoint the OS builds its ducking around and the one
   * that drags a Bluetooth headset into hands-free. Joining has always resolved
   * the endpoint up front, so it opened a named device and the film stayed put;
   * unmuting did not, so unmuting mid-call reopened `default` and quietened the
   * film for the rest of the call. That asymmetry is the whole bug: it was
   * audible on unmute and never on join, for no reason other than which path
   * asked the question first.
   *
   * The pinned attempt falls back to unpinned rather than failing: an `exact`
   * device id is a hard constraint, so a headset unplugged since it was
   * enumerated would otherwise leave the mic stuck off with nothing to say why.
   * pinDedicatedMic then follows the capture and swaps back off `default` as
   * soon as the live capture makes the device list readable again.
   */
  const captureAudio = async (): Promise<MediaStreamTrack | null> => {
    if (mediaUnavailableReason()) return null;
    if (!micDeviceId) micDeviceId = await preferredMicDeviceId();
    const track = await openMic();
    if (track || !micDeviceId) return track;
    micDeviceId = null;
    return openMic();
  };

  /**
   * Re-open the microphone as a named, ordinary device rather than "whichever
   * one is for phone calls".
   *
   * A bare `audio: {...}` request is served from the `default` pseudo-device,
   * which on Windows resolves through the communications endpoint - the thing
   * the OS ducks everything else around, and the thing that pulls a Bluetooth
   * headset into hands-free mode. Naming a real device instead opens a plain
   * multimedia capture, so the ducking never arms and the headset keeps its
   * stereo profile.
   *
   * See chooseMic for which device and why.
   *
   * This is the fallback path, and on a machine that has been here before it
   * does nothing: every capture resolves the endpoint before it opens anything
   * (see captureAudio), so `default` is never opened in the first place. What's
   * left for this to cover is the one case where that's impossible - the very
   * first visit, where labels and groupIds are blank until a capture has
   * granted permission, so the endpoint can only be chosen after the fact and
   * swapped in. Every path that opens the mic - joining, unmuting, recovering
   * from a backgrounded phone - runs this afterwards for exactly that case.
   */
  const pinDedicatedMic = async () => {
    if (!inCall || !localStream || micDeviceId) return;
    if (!localStream.getAudioTracks()[0]) return;

    let chosen: MediaDeviceInfo | undefined;
    try {
      chosen = chooseMic(await navigator.mediaDevices.enumerateDevices());
    } catch {
      return;
    }
    // Nothing enumerable to move to.
    if (!chosen) return;

    micDeviceId = chosen.deviceId;
    // openMic rather than captureAudio: the endpoint is already decided here,
    // and captureAudio's unpinned retry would answer a failed pin by swapping
    // in a fresh `default` capture - undoing the pin and interrupting the
    // outgoing audio to arrive back where we started.
    const track = await openMic();
    if (!track) {
      micDeviceId = null;
      return;
    }
    if (!inCall) {
      track.stop();
      return;
    }
    swapAudioTrack(track);
    reportMicSettings(track, chosen.label);
  };

  /**
   * What the browser actually gave us, as opposed to what we asked for.
   *
   * Every constraint here is a request the browser may decline, and it declines
   * silently. If the OS is still quietening other apps during a call, this line
   * is what separates "Chrome ignored us and enabled echo cancellation anyway"
   * from "Chrome did as it was told and the ducking is coming from somewhere
   * this page cannot reach" - which are two completely different problems.
   */
  const reportMicSettings = (track: MediaStreamTrack, label: string) => {
    const s = track.getSettings() as MediaTrackSettings & { latency?: number };
    console.info(
      // `pinned` is the line that says whether this capture can arm the OS's
      // ducking at all: `no` means it went out through the `default`
      // pseudo-device. Reported per capture rather than per call, because
      // joining and unmuting are separate captures and used to disagree.
      `[SyncFlix] mic: ${label} | pinned=${micDeviceId ? 'yes' : 'no (default endpoint)'} ` +
        `echoCancellation=${s.echoCancellation} ` +
        `noiseSuppression=${s.noiseSuppression} autoGainControl=${s.autoGainControl} ` +
        `channels=${s.channelCount} sampleRate=${s.sampleRate}`
    );
  };

  /**
   * Which join is the current one, and whether one is still on its way in.
   *
   * Joining spans several awaits - the device list, getUserMedia with whatever
   * prompt it brings, the ICE servers - and `inCall` only goes true at the end
   * of them. Before this, nothing stood between those awaits and the rest of
   * the world: a second press of Join (or the sidebar's resume landing on top
   * of a click) opened a second camera and mic and orphaned the first, still
   * lit; and hanging up, or the room disconnecting, while the prompt was open
   * was a no-op that the join then overrode - arriving in a call the user had
   * already left, on a manager that had already been destroyed, with the camera
   * held for the life of the tab. leave() now bumps the counter, and a join that
   * finds itself superseded lets go of whatever it captured.
   */
  let joinAttempt = 0;
  let joining = false;

  const join = async (prefs?: JoinPreferences) => {
    if (inCall || joining) return;
    joining = true;
    const attempt = ++joinAttempt;
    try {
      await joinCall(prefs, () => attempt !== joinAttempt);
    } finally {
      if (attempt === joinAttempt) joining = false;
    }
  };

  const joinCall = async (prefs: JoinPreferences | undefined, abandoned: () => boolean) => {
    const wantCamera = prefs?.camera ?? true;
    const wantMic = prefs?.mic ?? true;
    // +1 for the joiner themself: joining as e.g. the 6th participant defaults
    // to audio-only so a rare big group call doesn't choke everyone's upload.
    const wantVideo = wantCamera && currentPeerIds.size + 1 <= VIDEO_PARTICIPANT_THRESHOLD;

    // Held locally until the join is known to still be wanted - see joinAttempt.
    // A superseded join must not write over the stream of the one that won.
    let stream: MediaStream | null = null;
    const blocked = mediaUnavailableReason();
    if (!wantVideo && !wantMic) {
      // Resuming a call that was already both muted and camera-off. There is
      // nothing to capture, so nothing is opened - no device is touched, no
      // permission prompt appears, and hasMediaPermission stays unanswered so
      // either button can still go and get one later.
      stream = new MediaStream();
    } else if (blocked) {
      // Nothing to ask for - getUserMedia doesn't exist here. Join receive-only
      // so the room is still usable, and let the UI explain the real reason.
      stream = new MediaStream();
      hasMediaPermission = false;
      mediaError = blocked;
    } else {
      // Choose the endpoint *before* opening anything.
      //
      // pinDedicatedMic swaps onto a dedicated input a moment after joining,
      // which leaves a second or so where capture is still running on whatever
      // Windows nominates for phone calls - long enough to arm the OS's ducking
      // on every single join, and the attenuation doesn't necessarily let go
      // the instant the stream does. Permission persists per origin, so on
      // every visit after the first the device list is already readable here
      // and the whole window disappears: the nominated endpoint is simply never
      // opened. On a first-ever visit the list is blank, this resolves to null,
      // and pinDedicatedMic covers it afterwards exactly as before.
      micDeviceId = wantMic ? await preferredMicDeviceId() : null;
      if (abandoned()) return;

      // Each fallback drops one requirement, most valuable last: the camera
      // first, since a call without video is still a call; then the pinned
      // endpoint, since an `exact` device id is a hard constraint and a mic
      // unplugged between enumerating and capturing fails the request outright
      // - but only *after* the camera has been ruled out, or a denied camera
      // would send us back to the endpoint we just went to trouble to avoid.
      const attempts: { video: boolean; pinned: boolean }[] = wantMic
        ? [
            { video: wantVideo, pinned: true },
            { video: false, pinned: true },
            { video: false, pinned: false },
          ]
        : // Camera only, so there is no endpoint to pin and no fallback worth
          // making: a request for video alone either works or leaves us
          // receive-only, and dropping to `{ video: false }` would capture
          // nothing at all.
          [{ video: true, pinned: true }];
      let failure: unknown = null;
      for (const attempt of attempts) {
        if (!attempt.pinned) {
          if (!micDeviceId) break; // identical to the attempt that just failed
          micDeviceId = null;
        }
        try {
          stream = await navigator.mediaDevices.getUserMedia({
            video: attempt.video ? cameraConstraints() : false,
            audio: wantMic ? audioConstraints() : false,
          });
          if (abandoned()) {
            stream.getTracks().forEach((t) => t.stop());
            return;
          }
          hasMediaPermission = true;
          mediaError = null;
          failure = null;
          break;
        } catch (err) {
          failure = err;
          if (abandoned()) return;
        }
      }

      if (failure || !stream) {
        // No devices at all. Join anyway, receive-only: being able to see and
        // hear everyone else is far better than being locked out of the call.
        console.warn('[SyncFlix] Camera/mic unavailable, joining receive-only:', failure);
        stream = new MediaStream();
        micDeviceId = null;
        // Only a request that included the microphone can answer the question
        // the mute button asks. A camera-only attempt failing says nothing
        // about the mic, and recording it as a refusal would leave someone
        // resuming a muted call unable to ever unmute.
        if (wantMic) {
          hasMediaPermission = false;
          mediaError =
            failure instanceof DOMException && failure.name === 'NotFoundError'
              ? 'unavailable'
              : 'denied';
        }
      }
    }

    // Nothing is built until the servers are in hand, or the bound expires.
    // Ordinarily this waits for nothing at all: the fetch was started when the
    // manager was created and has had the whole of getUserMedia to finish in.
    if (!iceConfigLoaded) {
      await Promise.race([
        iceReady,
        new Promise((resolve) => setTimeout(resolve, ICE_CONFIG_WAIT_MS)),
      ]);
    }
    if (abandoned()) {
      stream.getTracks().forEach((t) => t.stop());
      return;
    }

    localStream = stream;
    inCall = true;
    callSession = newCallSession();
    cameraOn = localStream.getVideoTracks().length > 0;
    micOn = localStream.getAudioTracks().length > 0;
    // A returning visitor can land straight on the back camera, videoDeviceId
    // having been remembered - so the opening capture is asked which way it
    // points too, not only the ones switchCamera opens.
    const openingCamera = localStream.getVideoTracks()[0];
    if (openingCamera) adoptFacing(openingCamera, { deviceId: videoDeviceId, facing: facingMode });
    // Reported for the opening capture as well as the pinned one, because
    // pinning is skipped on plenty of machines and this is the line that says
    // whether the browser honoured the constraints at all.
    const opening = localStream.getAudioTracks()[0];
    if (opening) reportMicSettings(opening, `${opening.label} (join)`);
    // Only when the safeguard is what turned it off. Someone who asked to
    // arrive camera-off already knows why their camera is off.
    if (wantCamera && !wantVideo && currentPeerIds.size > 0) {
      bandwidthSafeguardHandlers.forEach((h) => h());
    }
    emitLocalState();

    // Announce once to the whole room rather than per peer - presence may not
    // have told us about everyone yet, and this is one message either way.
    sendSignal('*', 'hello', { session: callSession });
    currentPeerIds.forEach((peerId) => {
      const entry = ensurePeer(peerId);
      entry.greeted = true;
    });

    // Replay anything that arrived while getUserMedia was still resolving.
    const buffered = prejoinBuffer;
    prejoinBuffer = [];
    const now = Date.now();
    buffered
      .filter((item) => now - item.at < PREJOIN_BUFFER_MS)
      .forEach(({ senderId, signal }) => {
        queueSignalWork(senderId, () => processSignal(senderId, signal));
      });

    startWatchdog();

    // Deliberately not awaited: connecting shouldn't wait on a second capture,
    // and the swap is a replaceTrack that lands cleanly whenever it finishes.
    void pinDedicatedMic();
    // Same reasoning, and it can only be answered now: the device list only
    // becomes readable once the capture above has granted permission.
    void refreshVideoInputs();
  };

  /** When the last recovery was attempted, so a device that is gone isn't hammered. */
  let lastRecoveryAt = 0;
  /** Set while a recovery capture is in flight, so two ticks can't overlap. */
  let recoveringMedia = false;

  /**
   * Re-acquire capture tracks the OS took away from us.
   *
   * Locking a phone or switching apps ends the camera and mic tracks outright -
   * they don't resume when you come back, so without this you'd return to the
   * call still "on" but publishing nothing, and everyone would be staring at a
   * frozen frame. Recovered tracks go into the existing transceivers via
   * replaceTrack, so nothing has to renegotiate.
   */
  const recoverLocalMedia = async () => {
    if (!inCall || !localStream || mediaUnavailableReason() || recoveringMedia) return;

    // A device that is mid-way through being opened on purpose is not dead, it
    // is arriving: unmuting, turning the camera on and flipping it all leave a
    // moment with the intent set and no track yet. Recovering into that moment
    // opened a second capture alongside the first - a mic held open that
    // nothing would ever stop, or on a phone a camera request refused outright
    // because the other one was already in use.
    const videoDead =
      cameraOn &&
      !cameraBusy &&
      !switchingCamera &&
      (localStream.getVideoTracks()[0]?.readyState ?? 'ended') === 'ended';
    const audioDead =
      micOn && !micBusy && (localStream.getAudioTracks()[0]?.readyState ?? 'ended') === 'ended';
    if (!videoDead && !audioDead) return;
    // Now that this runs on a timer as well as on tab focus, a device that is
    // simply not coming back - held by another app, unplugged - would otherwise
    // be asked for every two seconds for the rest of the call.
    if (Date.now() - lastRecoveryAt < RECOVERY_COOLDOWN_MS) return;
    lastRecoveryAt = Date.now();
    recoveringMedia = true;

    // An `exact` device id that can no longer be satisfied - the headset or
    // webcam was unplugged - fails every request that names it. Forget the pin
    // so the next attempt goes to whatever is still connected, rather than
    // asking for the missing device every five seconds for the rest of the call.
    const unpinnable = (err: unknown) =>
      err instanceof DOMException &&
      (err.name === 'OverconstrainedError' || err.name === 'NotFoundError');

    try {
      // One kind at a time. Asked for together, a camera that another app has
      // taken failed the request for the mic too, and someone whose webcam was
      // grabbed by a second app went silent with it.
      if (audioDead) {
        // Same endpoint discipline as every other capture: without it a
        // recovery reopens the mic through `default` and re-arms the OS ducking
        // that the rest of this file exists to avoid. See captureAudio.
        const track = await captureAudio();
        if (track) {
          // swapAudioTrack re-checks micOn: muted while this was resolving
          // means the capture is closed again rather than put on the wire.
          swapAudioTrack(track);
          // Covers the recovery that had to go out unpinned, exactly as join()
          // and reacquireMic() do.
          void pinDedicatedMic();
        }
      }

      if (videoDead) {
        try {
          const fresh = await navigator.mediaDevices.getUserMedia({ video: cameraConstraints() });
          const [track] = fresh.getVideoTracks();
          // Hung up, or the camera turned off, while the request was resolving.
          if (!track || !inCall || !localStream || !cameraOn || cameraBusy || switchingCamera) {
            fresh.getTracks().forEach((t) => t.stop());
          } else {
            localStream.getVideoTracks().forEach((stale) => {
              localStream!.removeTrack(stale);
              stale.stop();
            });
            localStream.addTrack(track);
            // Video goes through publishVideoTrack so a recovery mid-share
            // doesn't replace the screen with the camera.
            publishVideoTrack();
          }
        } catch (err) {
          if (unpinnable(err)) videoDeviceId = null;
          throw err;
        }
      }
      emitLocalState();
    } catch (err) {
      console.warn('[SyncFlix] Failed to recover camera/mic after backgrounding:', err);
    } finally {
      recoveringMedia = false;
    }
  };

  const onVisibilityChange = () => {
    if (document.visibilityState === 'visible') void recoverLocalMedia();
  };
  if (typeof document !== 'undefined') {
    document.addEventListener('visibilitychange', onVisibilityChange);
  }

  const leave = (opts?: { silent?: boolean }) => {
    if (!inCall) {
      // Hung up (or the room went away) before the join finished: call it off,
      // and it releases whatever it captured when its await returns.
      if (joining) {
        joinAttempt += 1;
        joining = false;
      }
      return;
    }
    stopScreenShare();
    stopWatchdog();
    if (!opts?.silent) sendSignal('*', 'bye', null);
    Array.from(peers.keys()).forEach((id) => closePeer(id));
    signalQueues.clear();
    generations.clear();
    helloPeers.clear();
    prejoinBuffer = [];
    // Per call: the next one may be on a different network entirely, and its
    // diagnostic is its own.
    relayCandidateSeen = false;
    relayDiagnosticLogged = false;
    localStream?.getTracks().forEach((track) => track.stop());
    localStream = null;
    inCall = false;
    cameraOn = false;
    micOn = false;
    mediaError = null;
    // Both re-decided per call: the headset - and the camera - connected last
    // time may not be the one connected now, and an `exact` deviceId naming a
    // device that has since been unplugged fails the whole capture.
    micDeviceId = null;
    videoDeviceId = null;
    emitLocalState({ publish: !opts?.silent });
  };

  /**
   * Muting closes the microphone rather than silencing it.
   *
   * `track.enabled = false` is the conventional mute and is the wrong one here.
   * It stops the track sending while leaving the capture open, and an open
   * capture is precisely what the operating system reacts to: on Windows the
   * ducking that quietens everything else is armed by a microphone being
   * *held*, not by anything being said into it. Muting the usual way therefore
   * left the film exactly as quiet as before - which is what made this worth
   * changing, and is a demonstrated reason rather than a preference.
   *
   * It costs a getUserMedia on unmute. That is affordable because permission is
   * already granted (no prompt, no picker) and the device is already chosen, so
   * it resolves in a few hundred milliseconds; and because the transceivers are
   * fixed, the returning track goes in with replaceTrack and nothing
   * renegotiates. The side benefit is that the browser's recording indicator
   * now means what people assume it means.
   */
  /** Set while a re-acquire is in flight, so the button can't be double-fired. */
  let micBusy = false;

  const releaseMic = () => {
    if (!localStream) return;
    localStream.getAudioTracks().forEach((track) => {
      localStream!.removeTrack(track);
      track.stop();
    });
    // Emptying the sender rather than leaving a dead track in it: a stopped
    // track left on the wire is indistinguishable, to the far side, from one
    // that has simply gone silent.
    peers.forEach((entry) => void entry.audioSender?.replaceTrack(null));
  };

  const reacquireMic = async () => {
    const track = await captureAudio();
    if (!track) return false;
    // Hung up, or muted again, while the capture was resolving.
    if (!inCall || !micOn || !localStream) {
      track.stop();
      return false;
    }
    // Through swapAudioTrack rather than a bare addTrack, so a pinDedicatedMic
    // that landed while this was resolving can't leave two captures open.
    swapAudioTrack(track);
    // Asking again succeeded, so whatever stopped the join getting a mic - a
    // refused prompt since reversed in site settings, a mic plugged in since -
    // no longer applies.
    hasMediaPermission = true;
    mediaError = null;
    reportMicSettings(track, `${track.label} (unmute)`);
    // The same follow-up join() does, and for the same reason: where the device
    // list wasn't readable in time, this is what moves the capture off `default`
    // once it is. Not awaited - unmuting shouldn't wait on a second capture, and
    // the swap is a replaceTrack that lands cleanly whenever it finishes.
    void pinDedicatedMic();
    return true;
  };

  const toggleMic = () => {
    if (!inCall || !localStream) return;

    // Muting always works, including while an unmute is still opening the
    // device. It used to be ignored then, which is exactly what push-to-talk
    // does with a quick tap of Space: the key went down (unmute, capture in
    // flight), came up a few hundred milliseconds later (ignored as busy), and
    // the mic was left open on everyone's speakers. The capture in flight sees
    // micOn gone false when it lands and closes itself - see reacquireMic.
    if (micOn) {
      micOn = false;
      releaseMic();
      emitLocalState();
      return;
    }

    // Nothing to ask for on a page that cannot capture at all. A join that was
    // refused the mic is allowed to ask again, though: permission can be
    // granted in site settings mid-call, or a mic plugged in, and the button
    // silently doing nothing gave no way to find out. If it is still refused,
    // the capture fails and the button falls back to muted, below.
    if (mediaUnavailableReason()) return;

    micOn = true;
    emitLocalState(); // the button responds now, not when the device opens
    // Already opening: it will honour micOn being back on when it lands.
    if (micBusy) return;
    micBusy = true;
    void reacquireMic()
      .then((ok) => {
        if (ok || !inCall) return;
        // The device didn't come back - someone else has it, or it's gone.
        // Say so by falling back to muted rather than showing a live mic.
        micOn = false;
        emitLocalState();
      })
      .finally(() => {
        micBusy = false;
      });
  };

  /**
   * Turning the camera off closes it, for the same reason muting closes the mic.
   *
   * It used to set `enabled = false` and keep the capture open, so the camera's
   * light stayed on for the whole of a call in which the button said it was off
   * - the one thing a camera indicator exists to be trusted about - and a phone
   * kept its camera powered through a two-hour film. Closing it costs a
   * getUserMedia to turn it back on, which with permission already granted is a
   * few hundred milliseconds, and the fixed transceivers mean the returning
   * track goes in with replaceTrack and nothing renegotiates.
   */
  /** Set while the camera is being opened, so a double press can't open two. */
  let cameraBusy = false;

  const releaseCamera = () => {
    if (!localStream) return;
    localStream.getVideoTracks().forEach((track) => {
      localStream!.removeTrack(track);
      track.stop();
    });
    // Empties the senders - or, mid-share, leaves the screen where it is.
    publishVideoTrack();
  };

  const toggleCamera = async () => {
    if (!inCall || !localStream || cameraBusy || switchingCamera) return;
    if (cameraOn) {
      cameraOn = false;
      releaseCamera();
      emitLocalState();
      return;
    }
    // The video transceiver already exists on every connection, so dropping
    // the track into it needs no renegotiation - and nothing can collide.
    if (mediaUnavailableReason()) return;
    cameraBusy = true;
    try {
      const videoStream = await navigator.mediaDevices.getUserMedia({
        video: cameraConstraints(),
      });
      const [track] = videoStream.getVideoTracks();
      if (!track) {
        videoStream.getTracks().forEach((t) => t.stop());
        return;
      }
      // Hung up while the camera was opening. Left running, this capture would
      // keep the camera lit with nothing on the call to show it or stop it.
      if (!inCall || !localStream) {
        track.stop();
        return;
      }
      localStream.getVideoTracks().forEach((stale) => {
        localStream!.removeTrack(stale);
        stale.stop();
      });
      localStream.addTrack(track);
      adoptFacing(track, { deviceId: videoDeviceId, facing: facingMode });
      // Goes through publishVideoTrack so enabling the camera mid-share stages
      // it behind the screen rather than yanking the screen off the wire.
      publishVideoTrack();
      cameraOn = true;
      if (hasMediaPermission === false) hasMediaPermission = true;
      mediaError = null;
      emitLocalState();
    } catch (err) {
      console.warn('[SyncFlix] Failed to enable camera:', err);
      // A remembered camera that has since been unplugged fails `exact`
      // outright; forget it so the next press opens whichever one is there.
      if (err instanceof DOMException && err.name === 'OverconstrainedError') {
        videoDeviceId = null;
      }
    } finally {
      cameraBusy = false;
    }
  };

  /**
   * Puts whatever the video transceivers should currently be sending into them.
   * Screen capture wins over the camera while it's running; when it stops the
   * camera slides back into the same senders. The transceivers are fixed, so
   * every one of these swaps is a replaceTrack and none of them renegotiate.
   */
  const publishVideoTrack = () => {
    const track = screenSharing
      ? (screenStream?.getVideoTracks()[0] ?? null)
      : (localStream?.getVideoTracks()[0] ?? null);
    peers.forEach((entry) => {
      void entry.videoSender?.replaceTrack(track);
      // The budget differs between a camera and a screen, so it is re-applied
      // with the track rather than once at connect time.
      applyVideoEncoding(entry.videoSender);
    });
    // Whatever the local preview is showing is now the wrong track - see
    // LocalCallState.mediaEpoch. Every path that changes outgoing video comes
    // through here, so this is the one place that has to say so.
    mediaEpoch += 1;
  };

  const stopScreenShare = () => {
    if (!screenSharing) return;
    screenStream?.getTracks().forEach((track) => {
      track.onended = null;
      track.stop();
    });
    screenStream = null;
    screenSharing = false;
    publishVideoTrack();
    emitLocalState();
  };

  /**
   * Set while the share picker is open. A second press used to open a second
   * picker, and the capture that resolved first was overwritten by the other -
   * still running, with the browser's "sharing your screen" bar up for good and
   * nothing left holding the track to stop it.
   */
  let pickingScreen = false;

  const startScreenShare = async () => {
    if (!inCall || screenSharing || pickingScreen || screenCaptureBlocker()) return;
    pickingScreen = true;
    try {
      const captured = await navigator.mediaDevices.getDisplayMedia(SCREEN_CONSTRAINTS);
      const [track] = captured.getVideoTracks();
      if (!track) {
        captured.getTracks().forEach((t) => t.stop());
        return;
      }
      if (!inCall || screenSharing) {
        // Hung up while the picker was open.
        captured.getTracks().forEach((t) => t.stop());
        return;
      }
      // The browser's own "Stop sharing" bar bypasses our button entirely, so
      // the track ending is the authoritative signal to put the camera back.
      track.onended = () => stopScreenShare();
      screenStream = captured;
      screenSharing = true;
      publishVideoTrack();
      emitLocalState();
    } catch (err) {
      // Cancelling the picker rejects - that's a normal outcome, not a failure.
      if (!(err instanceof DOMException && err.name === 'NotAllowedError')) {
        console.warn('[SyncFlix] Screen share failed:', err);
      }
    } finally {
      pickingScreen = false;
    }
  };

  const toggleScreenShare = async () => {
    if (screenSharing) stopScreenShare();
    else await startScreenShare();
  };

  /**
   * Move capture to the next camera on the device.
   *
   * Named devices, not a facingMode flip: on a laptop with a webcam and a
   * capture card, or a phone whose list runs to four lenses, "the other one"
   * isn't a direction. The chosen device is remembered (see videoDeviceId) so a
   * later re-acquire - recovering from a backgrounded phone, turning the camera
   * back on - comes back on the camera you picked rather than the default one.
   * facingMode remains the fallback for a device whose list we can't read.
   */
  /** Set while a switch is in flight, so a double-tap can't open three cameras. */
  let switchingCamera = false;

  const switchCamera = async () => {
    if (!inCall || !cameraOn || !localStream || switchingCamera || cameraBusy) return;
    if (mediaUnavailableReason()) return;

    // Ask the track itself where it came from: after a recovery or a device
    // being unplugged, videoDeviceId can name a camera we're no longer on.
    const [oldTrack] = localStream.getVideoTracks();
    const currentId = oldTrack?.getSettings().deviceId ?? videoDeviceId;
    const at = currentId ? videoInputIds.indexOf(currentId) : -1;
    const nextFacing: typeof facingMode = facingMode === 'user' ? 'environment' : 'user';

    // On a handset, "the other camera" is a direction and the device list is a
    // trap: a modern phone enumerates four or five lenses - wide, ultra-wide,
    // telephoto, depth - so stepping to the next entry lands on a second front
    // camera, or on a sensor that isn't a camera at all, and the flip appears
    // not to work. facingMode asks the platform for the rear camera and lets it
    // choose which lens that means. A desktop keeps the list, where entries are
    // genuinely separate devices (a webcam, a capture card) and a direction
    // would mean nothing.
    const flipByFacing = hasCoarsePointer();
    const nextId =
      !flipByFacing && videoInputIds.length > 1
        ? videoInputIds[(at + 1) % videoInputIds.length]
        : null;
    // What to go back to if the new camera won't open - which is the whole
    // reason the old one is closed first, below.
    const previous = { deviceId: videoDeviceId, facing: facingMode };

    /** Open a camera, put it on the wire, and report whether it worked. */
    const capture = async (target: {
      deviceId?: string | null;
      facing: 'user' | 'environment';
    }) => {
      const stream = await navigator.mediaDevices.getUserMedia({ video: videoConstraints(target) });
      const [track] = stream.getVideoTracks();
      if (!track) {
        stream.getTracks().forEach((t) => t.stop());
        return false;
      }
      if (!inCall || !localStream) {
        track.stop();
        return false;
      }
      localStream.getVideoTracks().forEach((t) => {
        localStream!.removeTrack(t);
        t.stop();
      });
      localStream.addTrack(track);
      // Which way we now point, from the track rather than from the request -
      // this is what stops the self-view mirroring the back camera.
      adoptFacing(track, target);
      // replaceTrack keeps the existing transceiver - no renegotiation needed.
      publishVideoTrack();
      return true;
    };

    switchingCamera = true;
    try {
      // Close the camera we're on *before* asking for the other one.
      //
      // A phone can only have one camera open at a time. Requesting the back
      // lens while the front one is still streaming is refused outright -
      // NotReadableError, or a stream with no track - which is why the button
      // did nothing at all on a handset while working fine on a laptop, where
      // two webcams can be open together. The cost is a moment of no picture
      // and the need to put the old camera back by hand if the new one fails.
      if (oldTrack) {
        localStream.removeTrack(oldTrack);
        oldTrack.stop();
        publishVideoTrack();
      }

      if (await capture({ deviceId: nextId, facing: nextFacing })) {
        // Only recorded once the capture succeeded: a rejected request must not
        // leave every later re-acquire pointed at a camera we never opened.
        // The facing is recorded by capture() itself, off the track.
        videoDeviceId = nextId;
      } else {
        throw new Error('no video track from the requested camera');
      }
    } catch (err) {
      console.warn('[SyncFlix] Failed to switch camera:', err);
      // The other lens wouldn't open and we've already let go of the one that
      // did. Take it back rather than leaving the call with no picture.
      try {
        await capture(previous);
      } catch (restoreErr) {
        console.warn('[SyncFlix] Could not reopen the previous camera:', restoreErr);
        cameraOn = false;
      }
    } finally {
      switchingCamera = false;
      emitLocalState();
    }
  };

  return {
    join,
    leave,
    toggleCamera,
    toggleMic,
    switchCamera,
    toggleScreenShare,
    getScreenStream: () => screenStream,
    syncPeers,
    getLocalStream: () => localStream,
    onRemoteStream: (handler) => {
      remoteStreamHandlers.add(handler);
      return () => remoteStreamHandlers.delete(handler);
    },
    onPeerStatusChange: (handler) => {
      peerStatusHandlers.add(handler);
      return () => peerStatusHandlers.delete(handler);
    },
    onLocalStateChange: (handler) => {
      localStateHandlers.add(handler);
      return () => localStateHandlers.delete(handler);
    },
    onBandwidthSafeguard: (handler) => {
      bandwidthSafeguardHandlers.add(handler);
      return () => bandwidthSafeguardHandlers.delete(handler);
    },
    destroy: (opts) => {
      leave(opts);
      stopWatchdog();
      if (typeof document !== 'undefined') {
        document.removeEventListener('visibilitychange', onVisibilityChange);
      }
      if (typeof navigator !== 'undefined') {
        navigator.mediaDevices?.removeEventListener?.('devicechange', onDeviceChange);
      }
      remoteStreamHandlers.clear();
      peerStatusHandlers.clear();
      localStateHandlers.clear();
      bandwidthSafeguardHandlers.clear();
    },
  };
}
