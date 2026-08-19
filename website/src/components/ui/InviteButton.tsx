'use client';

/**
 * Invite control - shares the room the way the device actually shares things.
 *
 * On a phone the clipboard is the long way round: you copy a link, leave the
 * app, find the person, paste. Every mobile OS already has a picker that does
 * all of that in one gesture, and navigator.share() is how a web page reaches
 * it. Where it exists, that is the whole interaction.
 *
 * Desktop browsers largely do not implement it (and Firefox does not on any
 * platform), so the clipboard remains the fallback rather than the exception -
 * it is what runs wherever the share sheet is missing.
 */

import React, { useEffect, useRef, useState } from 'react';
import { Check, Share2, Link2 } from 'lucide-react';
import { toast } from 'sonner';

interface InviteButtonProps {
  /** The invite URL. Empty until the browser origin resolves after mount. */
  url: string;
  /** Room code, used to write a message worth sending. */
  code: string;
  className?: string;
  size?: number;
  children?: React.ReactNode;
}

export default function InviteButton({
  url,
  code,
  className = '',
  size = 14,
  children,
}: InviteButtonProps) {
  const [copied, setCopied] = useState(false);
  // Which affordance this device gets. Resolved after mount rather than during
  // render: the server has no navigator, and committing a guess here would be
  // markup that disagrees with the server's.
  const [canShare, setCanShare] = useState(false);
  const resetTimer = useRef<number | undefined>(undefined);

  useEffect(() => {
    setCanShare(typeof navigator !== 'undefined' && typeof navigator.share === 'function');
    return () => window.clearTimeout(resetTimer.current);
  }, []);

  const handle = async () => {
    if (!url) return;

    if (canShare) {
      try {
        await navigator.share({
          title: 'Join my SyncFlix room',
          text: `Watch with me on SyncFlix. Room ${code}.`,
          url,
        });
        return;
      } catch (err) {
        // Dismissing the sheet rejects with AbortError. That is the user
        // deciding not to send it, not a failure worth reporting or falling
        // back from - doing either would put a link on their clipboard they
        // just declined to share.
        if (err instanceof Error && err.name === 'AbortError') return;
        // Anything else (no permission, no handler) still has the clipboard.
      }
    }

    try {
      await navigator.clipboard.writeText(url);
      setCopied(true);
      toast.success('Invite link copied');
      window.clearTimeout(resetTimer.current);
      resetTimer.current = window.setTimeout(() => setCopied(false), 2000);
    } catch {
      toast.error('Could not copy the link - long-press the room code to copy it instead');
    }
  };

  const Icon = copied ? Check : canShare ? Share2 : Link2;

  return (
    <button
      onClick={handle}
      disabled={!url}
      className={`btn-ghost tap-44 ${children ? 'px-2.5 py-1.5' : 'p-1.5'} rounded-lg ${className}`}
      aria-label={canShare ? 'Share invite link' : 'Copy invite link'}
      title={
        url
          ? canShare
            ? `Share invite link - ${url}`
            : `Copy invite link - ${url}`
          : 'Invite link'
      }
    >
      <Icon size={size} className={copied ? 'text-[var(--status-synced)]' : ''} />
      {children}
    </button>
  );
}
