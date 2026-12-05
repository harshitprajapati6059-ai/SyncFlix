'use client';

import React from 'react';
import {
  Play,
  Pause,
  MonitorPlay,
  ExternalLink,
  AlertTriangle,
  Lock,
  LockOpen,
} from 'lucide-react';
import { useRoom } from '@/context/RoomContext';
import type { SyncStatus } from '@/types/room';
import { formatPlaybackTime, relativeTime } from '@/utils/time';
import WatchModePanel from './WatchModePanel';

const SYNC_LABEL: Record<SyncStatus, { label: string; className: string }> = {
  synced: { label: 'In sync', className: 'text-[var(--status-synced)]' },
  syncing: { label: 'Syncing', className: 'text-[var(--status-warning)]' },
  desynced: { label: 'Out of sync', className: 'text-[var(--status-error)]' },
  unknown: { label: 'Unknown', className: 'text-muted-foreground' },
};

const sectionLabel = 'text-xs font-semibold text-muted-foreground uppercase tracking-wider';
const statLabel = 'text-[10px] text-muted-foreground font-semibold uppercase tracking-wider';
const statValue = 'mt-0.5 text-sm font-semibold font-mono-data text-foreground';

interface PlaybackPanelProps {
  /**
   * The in-page player is open above this panel. It has a scrubber of its own,
   * so the timeline here would be a second, smaller copy of the same thing.
   */
  playerOpen?: boolean;
}

export default function PlaybackPanel({ playerOpen = false }: PlaybackPanelProps) {
  const {
    playbackState,
    syncState,
    room,
    users,
    hostVideo,
    videoMismatch,
    amHost,
    hostOnlyControl,
    setHostOnlyControl,
  } = useRoom();

  // The in-page player reports a real duration; the extension never has, so
  // treat 0 as "unknown" and show an indeterminate bar rather than inventing a
  // total. (This used to be a hardcoded 1h30m, which read as a real number.)
  const duration = playbackState?.duration ?? 0;
  const hasDuration = duration > 0;
  const progressPct = hasDuration
    ? Math.min(100, ((playbackState?.currentTime ?? 0) / duration) * 100)
    : 0;

  const sync = SYNC_LABEL[syncState?.status ?? 'unknown'] ?? SYNC_LABEL.unknown;
  const drift = syncState?.drift ?? 0;

  return (
    // Deliberately not a scroll container: the room's left column scrolls as a
    // whole, so that the player and the cards above it scroll with these rather
    // than pinning them off screen. See RoomLayout.
    <div className="flex flex-col p-4 sm:p-5 gap-4">
      {/* Different-video warning: sync is suspended until the viewer opens the
          host's video, so make the one-click fix impossible to miss. */}
      {videoMismatch && (
        <div className="flex items-center justify-between flex-wrap gap-2 px-4 py-3 rounded-xl border bg-[var(--status-warning-bg)] border-[var(--status-warning)]/20">
          <div className="flex items-center gap-2 text-xs font-semibold text-[var(--status-warning)]">
            <AlertTriangle size={14} className="shrink-0" />
            You&apos;re watching a different video than the host - sync is paused
          </div>
          {hostVideo?.videoUrl && (
            <a
              href={hostVideo.videoUrl}
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex items-center gap-1.5 text-xs font-semibold text-primary hover:underline shrink-0"
            >
              <ExternalLink size={12} />
              Open host&apos;s video
            </a>
          )}
        </div>
      )}

      {/* Now playing. One card for what used to be three: every number about
          the room's playback and how closely this tab is following it, each
          said once. */}
      <section className="space-y-2">
        <h2 className={sectionLabel}>Now playing</h2>
        <div className="card overflow-hidden">
          <div className="flex items-center justify-between flex-wrap gap-2 px-4 sm:px-5 pt-4 pb-3">
            <div className="flex items-center gap-3 min-w-0">
              <div className="w-9 h-9 rounded-lg bg-muted flex items-center justify-center shrink-0">
                <MonitorPlay size={16} className="text-muted-foreground" />
              </div>
              <div className="min-w-0">
                <p className="text-sm font-semibold text-foreground truncate">
                  {playbackState?.platform ?? 'Nothing playing yet'}
                </p>
                {hostVideo?.videoUrl && (
                  <a
                    href={hostVideo.videoUrl}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="inline-flex items-center gap-1 text-xs text-primary hover:underline truncate max-w-full"
                  >
                    <ExternalLink size={11} className="shrink-0" />
                    Open host&apos;s video
                  </a>
                )}
              </div>
            </div>

            <div
              className={`flex items-center gap-2 px-3 py-1.5 rounded-lg text-sm font-semibold shrink-0 ${
                playbackState?.playing
                  ? 'bg-[var(--status-synced-bg)] text-[var(--status-synced)]'
                  : 'bg-[var(--status-warning-bg)] text-[var(--status-warning)]'
              }`}
            >
              {playbackState?.playing ? (
                <>
                  <Play size={13} fill="currentColor" /> Playing
                </>
              ) : (
                <>
                  <Pause size={13} fill="currentColor" /> Paused
                </>
              )}
            </div>
          </div>

          {!playerOpen && (
            <div className="flex items-center gap-3 px-4 sm:px-5 pb-4">
              <span className="font-mono-data text-lg font-semibold text-foreground">
                {formatPlaybackTime(playbackState?.currentTime)}
              </span>
              <div className="flex-1 h-1.5 bg-muted rounded-full overflow-hidden">
                <div
                  className="h-full bg-primary rounded-full transition-all duration-1000"
                  style={{ width: `${progressPct}%` }}
                />
              </div>
              <span className="font-mono-data text-xs text-muted-foreground">
                {hasDuration ? formatPlaybackTime(duration) : '--:--'}
              </span>
            </div>
          )}

          <dl
            className="grid grid-cols-2 sm:grid-cols-4 gap-px bg-border border-t border-border m-0"
            title={`Last checked ${relativeTime(syncState?.lastChecked)}`}
          >
            <div className="px-4 sm:px-5 py-2.5 bg-card">
              <dt className={statLabel}>Sync</dt>
              <dd className={`m-0 mt-0.5 text-sm font-semibold ${sync.className}`}>{sync.label}</dd>
            </div>
            <div className="px-4 sm:px-5 py-2.5 bg-card">
              <dt className={statLabel}>Drift</dt>
              <dd
                className={`m-0 ${statValue} ${
                  Math.abs(drift) < 0.5
                    ? '!text-[var(--status-synced)]'
                    : '!text-[var(--status-warning)]'
                }`}
              >
                {drift > 0 ? '+' : ''}
                {drift.toFixed(1)}s
              </dd>
            </div>
            <div className="px-4 sm:px-5 py-2.5 bg-card">
              <dt className={statLabel}>Latency</dt>
              <dd className={`m-0 ${statValue}`}>{syncState?.latencyMs ?? 0}ms</dd>
            </div>
            <div className="px-4 sm:px-5 py-2.5 bg-card">
              <dt className={statLabel}>Speed</dt>
              <dd className={`m-0 ${statValue}`}>
                {(playbackState?.playbackRate ?? 1).toFixed(2)}×
              </dd>
            </div>
          </dl>
        </div>
      </section>

      {/* Room settings: the two things you set once and leave. */}
      <section className="space-y-2">
        <h2 className={sectionLabel}>Room settings</h2>
        <div className="card overflow-hidden divide-y divide-border">
          <WatchModePanel />

          {/* Host-only control lock. The host toggles it; everyone else sees
              where it stands, so a viewer whose pause went nowhere knows why. */}
          <div className="px-4 sm:px-5 py-3 flex items-center justify-between gap-3">
            <div className="flex items-center gap-3 min-w-0">
              <div className="w-9 h-9 rounded-lg bg-muted flex items-center justify-center shrink-0">
                {hostOnlyControl ? (
                  <Lock size={15} className="text-[var(--status-host)]" />
                ) : (
                  <LockOpen size={15} className="text-muted-foreground" />
                )}
              </div>
              <div className="min-w-0">
                <p className="text-sm font-semibold text-foreground">Host controls only</p>
                <p className="text-[11px] leading-snug text-muted-foreground">
                  {hostOnlyControl
                    ? 'Only the host’s play, pause and seek move the room.'
                    : 'Anyone can play, pause or seek for everyone.'}
                </p>
              </div>
            </div>

            {amHost ? (
              <button
                type="button"
                role="switch"
                aria-checked={hostOnlyControl}
                aria-label="Host controls only"
                onClick={() => setHostOnlyControl(!hostOnlyControl)}
                className={`relative w-11 h-6 rounded-full shrink-0 transition-colors duration-150 ${
                  hostOnlyControl ? 'bg-[var(--status-host)]' : 'bg-muted border border-border'
                }`}
              >
                <span
                  className={`absolute top-0.5 w-5 h-5 rounded-full bg-white shadow transition-all duration-150 ${
                    hostOnlyControl ? 'left-[22px]' : 'left-0.5'
                  }`}
                />
              </button>
            ) : (
              <span
                className={`text-[10px] font-semibold uppercase tracking-wider px-2 py-1 rounded-full shrink-0 ${
                  hostOnlyControl
                    ? 'bg-[var(--status-host-bg)] text-[var(--status-host)]'
                    : 'bg-muted text-muted-foreground'
                }`}
              >
                {hostOnlyControl ? 'On' : 'Off'}
              </span>
            )}
          </div>
        </div>
      </section>

      {/* What is left of the old Room Info card: the room's code is in the
          header and "active" is the connection dot, so only its age was news.
          The earliest arrival still here, not this tab's own join time - which
          is all room.createdAt is, and reset on every reload. */}
      <p className="text-[11px] text-muted-foreground">
        Room opened{' '}
        {relativeTime(users[0]?.joinedAt ?? room?.createdAt ?? new Date().toISOString())}
      </p>
    </div>
  );
}
