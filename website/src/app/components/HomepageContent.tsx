'use client';

import React, { useEffect, useState, useTransition } from 'react';
import { useRouter } from 'next/navigation';
import { Plus, Hash, ArrowRight, Loader2, User, RefreshCw } from 'lucide-react';
import { toast } from 'sonner';
import SyncLogo from '@/components/ui/SyncLogo';
import { createRoom } from '@/services/roomService';
import { generateUserId, generateUsername } from '@/utils/username';
import { grantRoomEntry, setSessionIdentity } from '@/utils/session';
import AppleEmojiInput from '@/components/AppleEmojiInput';

export default function HomepageContent() {
  const router = useRouter();
  const [isCreating, setIsCreating] = useState(false);
  const [isLeaving, startLeaving] = useTransition();
  // Prefilled with a random suggestion; the user can edit or re-roll it.
  const [username, setUsername] = useState(() => generateUsername());

  /**
   * Both buttons here navigate with router.push, which - unlike <Link> - does
   * no prefetching of its own. Without this the click is where the destination
   * route is first discovered, downloaded and evaluated, and the room page in
   * particular is the heaviest screen in the app. Warming both here means the
   * click has nothing left to fetch.
   *
   * Deferred to an idle callback so it competes with nothing: this screen is a
   * name field and two buttons, and the reader has to type before either does
   * anything, which is far more time than the fetches need.
   */
  useEffect(() => {
    const warm = () => {
      router.prefetch('/room-page');
      router.prefetch('/join-room');
    };
    const hasIdle = typeof window.requestIdleCallback === 'function';
    const handle = hasIdle
      ? window.requestIdleCallback(warm, { timeout: 2000 })
      : window.setTimeout(warm, 300);
    return () => {
      if (hasIdle) window.cancelIdleCallback(handle as number);
      else clearTimeout(handle);
    };
  }, [router]);

  const handleCreateRoom = async () => {
    if (isCreating) return;
    const name = username.trim();
    if (!name) {
      toast.error('Pick a display name first');
      return;
    }
    setIsCreating(true);

    try {
      const userId = generateUserId();

      // Anonymous, per-tab identity (no auth). Presence tracking uses this.
      setSessionIdentity({ userId, username: name, role: 'host' });

      const room = await createRoom(userId);
      grantRoomEntry(room.code, 'host');

      toast.success(`Room ${room.code} created`);
      router.push(`/room-page?code=${room.code}&role=host`);
    } catch {
      toast.error('Failed to create room - please try again');
      setIsCreating(false);
    }
  };

  // In a transition so the button can say it is working. A bare router.push
  // leaves the old screen on display, unchanged, until the next one is ready -
  // which reads as a dead click rather than as a page that is loading.
  const handleJoinRoom = () => {
    startLeaving(() => router.push('/join-room'));
  };

  return (
    <div className="min-h-screen supports-[min-height:100dvh]:min-h-dvh flex flex-col items-center justify-between bg-background px-6">
      {/* Main centered content */}
      <div className="flex-1 flex flex-col items-center justify-center w-full max-w-sm mx-auto">
        {/* Logo + Brand */}
        <div className="flex flex-col items-center gap-6 mb-12">
          <div className="flex items-center gap-3">
            <SyncLogo size={48} />
            <span className="text-2xl font-semibold tracking-tight text-foreground">SyncFlix</span>
          </div>

          {/* Tagline */}
          <div className="text-center space-y-1">
            <p className="text-muted-foreground text-sm font-medium tracking-wide">Minimal UI.</p>
            <p className="text-muted-foreground text-sm font-medium tracking-wide">
              Maximum Synchronization.
            </p>
          </div>
        </div>

        {/* Display name */}
        <div className="w-full mb-3">
          <label
            htmlFor="display-name"
            className="text-xs font-medium text-muted-foreground uppercase tracking-wider"
          >
            Your name
          </label>
          <div className="relative mt-1.5">
            <div className="absolute inset-y-0 left-3.5 z-10 flex items-center pointer-events-none">
              <User size={15} className="text-muted-foreground" />
            </div>
            <AppleEmojiInput
              id="display-name"
              type="text"
              value={username}
              onChange={(e) => setUsername(e.target.value.slice(0, 20))}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && !e.nativeEvent.isComposing) void handleCreateRoom();
              }}
              placeholder="Your name"
              maxLength={20}
              autoComplete="off"
              disabled={isCreating}
              className="input-field pl-9 pr-10 text-sm font-medium"
            />
            <button
              type="button"
              onClick={() => setUsername(generateUsername())}
              disabled={isCreating}
              title="Suggest another name"
              aria-label="Suggest another name"
              className="absolute inset-y-0 right-2 z-10 flex items-center text-muted-foreground hover:text-primary transition-colors duration-150 disabled:opacity-40"
            >
              <RefreshCw size={14} />
            </button>
          </div>
        </div>

        {/* CTAs */}
        <div className="w-full space-y-3">
          <button
            onClick={handleCreateRoom}
            disabled={isCreating || !username.trim()}
            className="btn-primary w-full py-3.5 text-sm font-semibold"
          >
            {isCreating ? (
              <>
                <Loader2 size={16} className="animate-spin" />
                Creating room...
              </>
            ) : (
              <>
                <Plus size={16} />
                Create Room
              </>
            )}
          </button>

          <button
            onClick={handleJoinRoom}
            disabled={isCreating || isLeaving}
            className="btn-secondary w-full py-3.5 text-sm font-semibold"
          >
            {isLeaving ? (
              <>
                <Loader2 size={16} className="animate-spin" />
                Opening...
              </>
            ) : (
              <>
                <Hash size={16} />
                Join Room
                <ArrowRight size={14} className="ml-auto opacity-50" />
              </>
            )}
          </button>
        </div>

        {/* Extension hint */}
        <p className="mt-8 text-center text-xs text-muted-foreground leading-relaxed max-w-xs">
          Works with the SyncFlix browser extension.
          <br />
          Supports YouTube, Netflix and Prime Video, with more platforms coming.
        </p>
      </div>
    </div>
  );
}
