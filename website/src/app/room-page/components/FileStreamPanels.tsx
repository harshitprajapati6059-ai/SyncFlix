'use client';

/**
 * What a file stream looks like from each end.
 *
 * One idea carries all three panels: the reel. The file is drawn as a strip of
 * cells that light as their part of it arrives, so "how much is here" and
 * "which part" are the same picture - a seek shows up as a second lit run
 * further along, and the playhead is visibly chasing, or being chased by, the
 * edge of what has landed. A percentage alone says none of that.
 */

import React from 'react';
import { AppleEmojiText } from '@/components/AppleEmoji';
import { formatSize } from '@/services/localMedia';
import {
  formatEta,
  formatRate,
  type IncomingStream,
  type OutgoingPeer,
  type OutgoingStream,
} from '@/services/fileShare';

// ─── The reel ────────────────────────────────────────────────────────────────

interface TransferReelProps {
  /** One digit 0-9 per cell: how much of that stretch of the file is here. */
  map: string;
  /** 0-1 position of playback along the file, when something is playing. */
  playhead?: number | null;
  /** Nothing has arrived yet and we are still reaching for it. */
  seeking?: boolean;
  /** Taller cells, for when the reel is the main thing on screen. */
  tall?: boolean;
  label: string;
}

export function TransferReel({ map, playhead, seeking, tall, label }: TransferReelProps) {
  return (
    <div
      role="img"
      aria-label={label}
      className={`relative flex gap-px ${tall ? 'h-2.5' : 'h-1.5'} ${seeking ? 'reel-seeking' : ''}`}
    >
      {Array.from(map, (digit, i) => {
        const level = digit.charCodeAt(0) - 48;
        return (
          <span
            key={i}
            className="reel-cell flex-1 min-w-0 rounded-[1px]"
            style={
              {
                '--i': i,
                backgroundColor: level > 0 ? 'var(--primary)' : 'var(--border)',
                opacity: level > 0 ? 0.3 + (level / 9) * 0.7 : undefined,
              } as React.CSSProperties
            }
          />
        );
      })}
      {typeof playhead === 'number' && playhead >= 0 && (
        <span
          aria-hidden
          className="absolute -top-1 -bottom-1 w-0.5 -ml-px rounded-full bg-foreground shadow-[0_0_0_1px_var(--background)]"
          style={{ left: `${Math.min(1, playhead) * 100}%` }}
        />
      )}
    </div>
  );
}

function percent(part: number, whole: number): number {
  if (whole <= 0) return 0;
  return Math.min(100, Math.floor((part / whole) * 100));
}

// ─── Viewer, before playback: collecting the head start ──────────────────────

interface ReceivePanelProps {
  incoming: IncomingStream;
  /** The viewer would rather play a copy they already have. */
  onOwnCopy: () => void;
}

export function ReceivePanel({ incoming, onOwnCopy }: ReceivePanelProps) {
  const { offer, phase, ahead, target, rate, have, map, unreachable } = incoming;
  const host = offer.fromName || 'the host';
  const headStart = percent(ahead, target);
  const eta = formatEta(target - ahead, rate);
  const speed = formatRate(rate);

  let headline: React.ReactNode;
  let detail: React.ReactNode;

  if (phase === 'unsupported') {
    headline = 'One reload needed';
    detail =
      'This tab was opened in a way that keeps it from playing a stream. Reload it once and the video starts arriving by itself.';
  } else if (phase === 'connecting') {
    headline = unreachable ? 'Still trying to connect' : 'Connecting';
    detail = unreachable ? (
      <>
        A direct connection to <AppleEmojiText text={host} size={12} /> is not getting through -
        usually a network on one side that blocks peer-to-peer traffic. It keeps retrying; a
        different network, or your own copy of the file, will get you watching sooner.
      </>
    ) : (
      <>
        Opening a direct line to <AppleEmojiText text={host} size={12} />. The video comes straight
        from their device to yours.
      </>
    );
  } else {
    headline = (
      <>
        <span className="tabular-nums">{headStart}</span>
        <span className="text-muted-foreground text-xl sm:text-2xl font-medium">%</span>
      </>
    );
    detail = eta
      ? `Getting a head start so it plays without stopping. About ${eta} to go.`
      : 'Getting a head start so it plays without stopping.';
  }

  return (
    <div className="px-4 sm:px-5 pt-2 shrink-0">
      <div
        className="relative rounded-xl overflow-hidden border border-border bg-black aspect-video flex flex-col justify-between gap-3 p-4 sm:p-6"
        aria-live="polite"
      >
        <div className="min-w-0">
          <p className="font-mono text-[10px] uppercase tracking-[0.14em] text-muted-foreground truncate">
            From <AppleEmojiText text={host} size={11} />
          </p>
          <p className="mt-1 text-sm sm:text-base font-semibold truncate" title={offer.fileName}>
            <AppleEmojiText text={offer.title || offer.fileName} size={16} />
          </p>
        </div>

        <div className="min-w-0">
          <p
            className={`font-semibold tracking-tight leading-none ${
              phase === 'buffering' ? 'text-3xl sm:text-5xl' : 'text-lg sm:text-2xl'
            }`}
          >
            {headline}
          </p>
          <p className="mt-2 max-w-md text-[11px] sm:text-xs leading-snug text-muted-foreground">
            {detail}
          </p>

          {phase === 'unsupported' ? (
            <button
              type="button"
              onClick={() => window.location.reload()}
              className="mt-3 inline-flex items-center px-3.5 py-2 rounded-lg bg-primary text-primary-foreground text-xs font-semibold hover:opacity-90 transition-opacity"
            >
              Reload this tab
            </button>
          ) : (
            <>
              <div className="mt-3 sm:mt-4">
                <TransferReel
                  map={map}
                  tall
                  seeking={phase === 'connecting'}
                  label={`${percent(have, offer.size)}% of the file received`}
                />
              </div>
              <div className="mt-2 flex items-center justify-between gap-3 font-mono text-[10px] text-muted-foreground tabular-nums">
                <span className="truncate">
                  {formatSize(have)} of {formatSize(offer.size)}
                </span>
                <span className="shrink-0">
                  {speed || (phase === 'connecting' ? '' : 'waiting')}
                </span>
              </div>
            </>
          )}
        </div>
      </div>

      <p className="mt-2 text-[11px] text-muted-foreground">
        Already have this file?{' '}
        <button
          type="button"
          onClick={onOwnCopy}
          className="font-semibold text-foreground hover:text-primary transition-colors underline underline-offset-2 decoration-border"
        >
          Play your own copy
        </button>
      </p>
    </div>
  );
}

// ─── Viewer, during playback ─────────────────────────────────────────────────

interface StreamReadoutProps {
  incoming: IncomingStream;
  /** 0-1 position of playback along the file. */
  playhead: number | null;
}

export function StreamReadout({ incoming, playhead }: StreamReadoutProps) {
  const { offer, phase, have, rate, map, connected, unreachable } = incoming;
  const host = offer.fromName || 'the host';
  const done = phase === 'complete';
  const speed = formatRate(rate);

  return (
    <div className="mt-2.5">
      <TransferReel
        map={map}
        playhead={playhead}
        label={`${percent(have, offer.size)}% of the file received`}
      />
      <p className="mt-1.5 flex items-center justify-between gap-3 font-mono text-[10px] text-muted-foreground tabular-nums">
        <span className="truncate">
          {done ? (
            'All of it is on this device now'
          ) : connected ? (
            <>
              Arriving from <AppleEmojiText text={host} size={11} />
            </>
          ) : (
            <span className="text-[var(--status-warning)]">
              {unreachable ? 'Lost the connection to ' : 'Reconnecting to '}
              <AppleEmojiText text={host} size={11} />
              {unreachable ? ' - still retrying' : '…'}
            </span>
          )}
        </span>
        <span className="shrink-0">
          {done
            ? formatSize(offer.size)
            : `${percent(have, offer.size)}%${speed ? ` · ${speed}` : ''}`}
        </span>
      </p>
    </div>
  );
}

// ─── Host: who is receiving, and how far along ───────────────────────────────

function peerStatus(peer: OutgoingPeer, size: number): { text: string; tone: string } {
  if (!peer.connected) return { text: 'Connecting…', tone: 'text-muted-foreground' };
  if (peer.complete) return { text: 'Has all of it', tone: 'text-primary' };
  const pct = `${percent(peer.have, size)}%`;
  if (peer.stalled)
    return { text: `Waiting on you · ${pct}`, tone: 'text-[var(--status-warning)]' };
  if (peer.ready) return { text: `Ready · ${pct}`, tone: 'text-primary' };
  return { text: `Buffering · ${pct}`, tone: 'text-muted-foreground' };
}

interface ShareStripProps {
  outgoing: OutgoingStream;
  /** The room is playing right now. */
  playing: boolean;
}

export function ShareStrip({ outgoing, playing }: ShareStripProps) {
  const { peers, offer, rate, unreadable } = outgoing;
  const ready = peers.filter((p) => p.ready || p.complete).length;
  const speed = formatRate(rate);
  const waiting = peers.length > 0 && ready < peers.length;

  return (
    <div className="mt-2.5 rounded-lg border border-border bg-card">
      <div className="flex items-center justify-between gap-3 px-3 py-2">
        <p className="min-w-0 flex items-center gap-2 text-[11px] font-semibold">
          <span
            aria-hidden
            className={`h-1.5 w-1.5 shrink-0 rounded-full ${
              unreadable ? 'bg-[var(--status-error)]' : 'bg-primary pulse-dot'
            }`}
          />
          <span className="truncate">Streaming to the room</span>
        </p>
        <p className="shrink-0 font-mono text-[10px] text-muted-foreground tabular-nums">
          {peers.length > 0 && `${ready} of ${peers.length} ready`}
          {peers.length > 0 && speed && ' · '}
          {speed && `${speed} up`}
        </p>
      </div>

      {unreadable && (
        <p role="alert" className="px-3 pb-2 text-[11px] leading-snug text-[var(--status-error)]">
          This file can no longer be read from your disk, so nothing more can be sent. If it was
          moved or its drive disconnected, use &ldquo;Change video&rdquo; and pick it again.
        </p>
      )}

      {peers.length === 0 ? (
        <p className="px-3 pb-2.5 text-[11px] leading-snug text-muted-foreground">
          Nobody needs the file - it stays on your device and goes straight to each viewer as they
          open the player. Keep this tab open while you watch.
        </p>
      ) : (
        <ul className="border-t border-border">
          {peers.map((peer) => {
            const status = peerStatus(peer, offer.size);
            return (
              <li
                key={peer.userId}
                className="grid grid-cols-[minmax(0,6.5rem)_minmax(0,1fr)] sm:grid-cols-[minmax(0,8rem)_minmax(0,1fr)_auto] items-center gap-x-3 gap-y-1 px-3 py-2 border-b border-border last:border-b-0"
              >
                <span className="truncate text-[11px] text-foreground">
                  <AppleEmojiText text={peer.username || 'Viewer'} size={12} />
                </span>
                <TransferReel
                  map={peer.map}
                  seeking={!peer.connected}
                  label={`${percent(peer.have, offer.size)}% sent`}
                />
                <span
                  className={`col-span-2 sm:col-span-1 font-mono text-[10px] tabular-nums sm:text-right sm:min-w-[7.5rem] ${status.tone}`}
                >
                  {status.text}
                </span>
              </li>
            );
          })}
        </ul>
      )}

      {waiting && !playing && !unreadable && (
        <p className="px-3 py-2 text-[11px] leading-snug text-muted-foreground">
          You can press play now - anyone still buffering joins in at the right moment - or wait
          until everyone is ready to start together.
        </p>
      )}
    </div>
  );
}
