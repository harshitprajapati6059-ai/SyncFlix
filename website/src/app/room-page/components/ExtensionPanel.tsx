'use client';

import React, { useEffect, useState } from 'react';
import { Puzzle, CheckCircle2, XCircle, Clock, Smartphone } from 'lucide-react';
import { useRoom } from '@/context/RoomContext';
import { useIsTouchDevice } from '@/hooks/useMediaQuery';
import { fetchLatestExtensionVersion, isOlderVersion } from '@/services/extensionBridge';

interface ExtensionPanelProps {
  /**
   * `bar` is the phone's status strip, pinned under the playback column.
   * `notices` is the desktop form: the status itself lives in the room header
   * there, so only what needs acting on is shown - and nothing at all when
   * there is nothing to act on.
   */
  variant?: 'bar' | 'notices';
}

export default function ExtensionPanel({ variant = 'bar' }: ExtensionPanelProps) {
  const { extensionState } = useRoom();
  const isTouchDevice = useIsTouchDevice();

  // An unpacked extension never updates itself, so an install from weeks ago
  // quietly runs old sync code against a newer site. Compare against the
  // version the site is offering and say so.
  const [latestVersion, setLatestVersion] = useState<string | null>(null);
  const installedVersion = extensionState?.version ?? null;
  useEffect(() => {
    if (!installedVersion) return;
    let cancelled = false;
    void fetchLatestExtensionVersion().then((v) => {
      if (!cancelled) setLatestVersion(v);
    });
    return () => {
      cancelled = true;
    };
  }, [installedVersion]);
  const outdated =
    installedVersion !== null &&
    latestVersion !== null &&
    isOlderVersion(installedVersion, latestVersion);

  const statusConfig = {
    connected: {
      icon: <CheckCircle2 size={14} className="text-[var(--status-synced)]" />,
      label: 'Extension connected',
      labelClass: 'text-[var(--status-synced)]',
      bg: 'bg-[var(--status-synced-bg)] border-[var(--status-synced)]/20',
    },
    disconnected: {
      icon: <XCircle size={14} className="text-[var(--status-error)]" />,
      label: 'Extension not detected',
      labelClass: 'text-[var(--status-error)]',
      bg: 'bg-[var(--status-error-bg)] border-[var(--status-error)]/20',
    },
    waiting: {
      icon: <Clock size={14} className="text-[var(--status-warning)]" />,
      label: 'Waiting for extension',
      labelClass: 'text-[var(--status-warning)]',
      bg: 'bg-[var(--status-warning-bg)] border-[var(--status-warning)]/20',
    },
  };

  // On a phone or tablet the extension is not missing - it's impossible. iOS
  // only permits Safari extensions shipped inside a native App Store app, and
  // Chrome on Android supports none at all. Showing a red "not detected" error
  // there blames the user for a platform limit and points them at an install
  // flow that starts with chrome://extensions, which they cannot open.
  const config =
    isTouchDevice && extensionState?.status !== 'connected'
      ? {
          icon: <Smartphone size={14} className="text-muted-foreground" />,
          label: 'Watching on mobile',
          labelClass: 'text-muted-foreground',
          bg: 'bg-muted/50 border-border',
        }
      : statusConfig?.[extensionState?.status];

  if (variant === 'notices') {
    const touchNote = isTouchDevice && extensionState?.status !== 'connected';
    if (!outdated && !extensionState?.needsApproval && !touchNote) return null;
    const notice =
      'px-4 py-2.5 rounded-xl border text-[11px] leading-relaxed bg-[var(--status-warning-bg)] border-[var(--status-warning)]/20 text-[var(--status-warning)]';
    return (
      <div className="px-4 sm:px-5 pt-4 space-y-2">
        {outdated && (
          <p className={notice}>
            Your extension (v{installedVersion}) is older than the current one (v{latestVersion}).{' '}
            <a
              href="/downloads/syncflix-extension.zip"
              download
              className="underline font-semibold"
            >
              Download the update
            </a>
            , unzip it over your old SyncFlix folder, click the reload icon on the SyncFlix card in
            chrome://extensions, then refresh this tab and your video tab.
          </p>
        )}
        {extensionState?.needsApproval && (
          <p className={notice}>
            Allow this site in the SyncFlix extension popup so it can sync your video.
          </p>
        )}
        {touchNote && (
          <p className="px-4 py-2.5 rounded-xl border border-border bg-card text-[11px] leading-relaxed text-muted-foreground">
            Mobile browsers can’t run extensions. Open “Watch here” to play a YouTube link or a
            video file from this device. For Netflix and Prime Video, join from a computer with the
            extension installed.
          </p>
        )}
      </div>
    );
  }

  return (
    <div className="px-4 sm:px-5 pb-4 shrink-0">
      <div
        className={`flex items-center justify-between flex-wrap gap-2 px-4 py-3 rounded-xl border ${config?.bg}`}
      >
        <div className="flex items-center gap-2.5 min-w-0">
          <Puzzle size={14} className="text-muted-foreground shrink-0" />
          <div className="flex items-center gap-2 min-w-0">
            {config?.icon}
            <span className={`text-xs font-semibold ${config?.labelClass}`}>{config?.label}</span>
          </div>
        </div>

        {extensionState?.platform && (
          <span className="text-[10px] font-mono-data text-muted-foreground bg-muted px-2 py-0.5 rounded">
            {extensionState?.platform}
          </span>
        )}

        {extensionState?.version && (
          <span className="text-[10px] text-muted-foreground">v{extensionState?.version}</span>
        )}
      </div>

      {outdated && (
        <p className="mt-2 px-1 text-[11px] leading-relaxed text-[var(--status-warning)]">
          Your extension (v{installedVersion}) is older than the current one (v{latestVersion}).{' '}
          <a href="/downloads/syncflix-extension.zip" download className="underline font-semibold">
            Download the update
          </a>
          , unzip it over your old SyncFlix folder, click the reload icon on the SyncFlix card in
          chrome://extensions, then refresh this tab and your video tab.
        </p>
      )}

      {extensionState?.needsApproval && (
        <p className="mt-2 px-1 text-[11px] leading-relaxed text-[var(--status-warning)]">
          Allow this site in the SyncFlix extension popup so it can sync your video.
        </p>
      )}

      {isTouchDevice && extensionState?.status !== 'connected' && (
        <p className="mt-2 px-1 text-[11px] leading-relaxed text-muted-foreground">
          Mobile browsers can’t run extensions. Open “Watch here” above to play a YouTube link or a
          video file from this device. For Netflix and Prime Video, join from a computer with the
          extension installed.
        </p>
      )}
    </div>
  );
}
