'use client';

import React, { useEffect, useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import {
  LogOut,
  Download,
  CircleHelp,
  BookOpen,
  Link2,
  MoreHorizontal,
  Copy,
  Check,
} from 'lucide-react';
import { toast } from 'sonner';
import SyncLogo from '@/components/ui/SyncLogo';
import CopyButton from '@/components/ui/CopyButton';
import InviteButton from '@/components/ui/InviteButton';
import AnchoredPopover from '@/components/AnchoredPopover';
import ConnectionDot from '@/components/ui/ConnectionDot';
import RoleBadge from '@/components/ui/RoleBadge';
import InstallExtensionModal from './InstallExtensionModal';
import HowToUseModal from './HowToUseModal';
import { useRoom } from '@/context/RoomContext';
import { useIsTouchDevice } from '@/hooks/useMediaQuery';
import { buildInviteLink } from '@/utils/roomCode';
import { AppleEmojiText } from '@/components/AppleEmoji';

/**
 * Room header.
 *
 * Two arrangements of the same controls rather than one arrangement that
 * shrinks. Every control was previously laid out in a single row that only
 * ever removed labels, which still left seven targets competing for ~360pt on
 * a phone and the room code - the one thing anyone reads off this bar - being
 * the element that gave up width first.
 *
 * Below sm the bar carries what a phone actually needs in the moment: which
 * room this is, whether it is connected, and a way to get someone else in.
 * Everything else moves into an overflow menu. From sm up the inline controls
 * come back a breakpoint at a time (invite and help at md, your name at lg, the
 * extension controls at xl): the full row needs ~1200px, and showing all of it
 * from sm let the left half slide underneath the right one.
 */
export default function RoomHeader() {
  const router = useRouter();
  const { room, currentUser, connectionStatus, leaveRoom } = useRoom();
  const isTouchDevice = useIsTouchDevice();
  const [showInstallHelp, setShowInstallHelp] = useState(false);
  const [showUsageHelp, setShowUsageHelp] = useState(false);
  const [menuOpen, setMenuOpen] = useState(false);
  const [codeCopied, setCodeCopied] = useState(false);
  const menuBtn = useRef<HTMLButtonElement | null>(null);
  const codeResetTimer = useRef<number | undefined>(undefined);

  // Built after mount - the link needs window.location.origin, which the
  // server render doesn't have.
  const [inviteLink, setInviteLink] = useState('');
  useEffect(() => setInviteLink(buildInviteLink(room?.code ?? '')), [room?.code]);

  useEffect(() => () => window.clearTimeout(codeResetTimer.current), []);

  // replace, not push: the room is not somewhere Back should return to once
  // you have left it. The room page also refuses to re-enter without a fresh
  // join (see getRoomEntry), for the paths that still leave it in history.
  const handleLeave = () => {
    leaveRoom();
    router?.replace('/');
  };

  /**
   * The room code doubles as its own copy button on phones.
   *
   * Reading a code out loud is what people do with it, and the separate 22pt
   * copy glyph beside it was the smallest target on the bar. The code is
   * already the widest element there, so making the whole thing the control
   * costs no space and is hard to miss.
   */
  const copyCode = async () => {
    const code = room?.code ?? '';
    if (!code) return;
    try {
      await navigator.clipboard.writeText(code);
      setCodeCopied(true);
      toast.success('Room code copied');
      window.clearTimeout(codeResetTimer.current);
      codeResetTimer.current = window.setTimeout(() => setCodeCopied(false), 2000);
    } catch {
      toast.error('Could not copy the room code');
    }
  };

  const menuItemClass =
    'flex items-center gap-3 w-full px-3 py-3 rounded-lg text-sm text-left text-foreground hover:bg-muted transition-colors';

  // Touch devices never get the extension controls, so everything they do get
  // is inline from lg and the menu would have nothing left to offer there.
  const menuHiddenFrom = isTouchDevice ? 'lg:hidden' : 'xl:hidden';

  return (
    <header className="pad-t-safe pad-x-safe border-b border-border bg-card shrink-0">
      <div className="flex items-center justify-between gap-2 px-3 sm:px-5 py-3">
        {/* Left: brand + room code */}
        <div className="flex items-center gap-2.5 sm:gap-4 min-w-0">
          <div className="flex items-center gap-2 shrink-0">
            <SyncLogo size={24} />
            <span className="text-sm font-semibold text-foreground hidden sm:block">SyncFlix</span>
          </div>

          <div className="h-4 w-px bg-border shrink-0" />

          {/* Phone: the code is the button. */}
          <button
            type="button"
            onClick={copyCode}
            disabled={!room?.code}
            className="sm:hidden tap-44 flex items-center gap-1.5 bg-muted rounded-md px-2.5 py-1.5 active:scale-95 transition-transform disabled:opacity-50"
            aria-label="Copy room code"
            title="Copy room code"
          >
            <code className="font-mono text-sm font-semibold text-foreground tracking-widest">
              {room?.code ?? '------'}
            </code>
            {codeCopied ? (
              <Check size={13} className="text-[var(--status-synced)] shrink-0" />
            ) : (
              <Copy size={13} className="text-muted-foreground shrink-0" />
            )}
          </button>

          {/* sm and up: the original label + code + separate copy control. */}
          <div className="hidden sm:flex items-center gap-1.5 shrink-0">
            <span className="text-xs text-muted-foreground font-medium shrink-0">Room</span>
            <code className="font-mono text-sm font-semibold text-foreground tracking-widest bg-muted px-2 py-0.5 rounded-md shrink-0">
              {room?.code ?? '------'}
            </code>
            <CopyButton value={room?.code ?? ''} label="room code" />
          </div>

          <InviteButton
            url={inviteLink}
            code={room?.code ?? ''}
            size={13}
            className="hidden md:inline-flex text-xs text-muted-foreground hover:text-foreground shrink-0"
          >
            <span className="hidden xl:inline">Copy invite link</span>
          </InviteButton>
        </div>

        {/* Right: status + actions. Whatever has not arrived on the bar yet at
            this width is in the overflow menu. */}
        <div className="flex items-center gap-1 sm:gap-3 shrink-0">
          <span className="hidden sm:inline-flex">
            <ConnectionDot status={connectionStatus} showLabel />
          </span>
          <span className="sm:hidden inline-flex px-1">
            <ConnectionDot status={connectionStatus} />
          </span>

          {/* Phone: sharing is the one action worth a place on the bar. */}
          <InviteButton
            url={inviteLink}
            code={room?.code ?? ''}
            size={17}
            className="sm:hidden text-muted-foreground"
          />

          {/* Both of these dead-end on a phone or tablet: the download is a Chrome
              unpacked bundle and the walkthrough opens with chrome://extensions,
              which no mobile browser can reach. Hidden there rather than offered
              and then failing. */}
          {!isTouchDevice && (
            <>
              <a
                href="/downloads/syncflix-extension.zip"
                download
                className="hidden xl:inline-flex btn-ghost px-2.5 py-1.5 text-xs gap-1.5 text-muted-foreground hover:text-foreground"
                title="Download the SyncFlix browser extension (load unpacked in chrome://extensions)"
              >
                <Download size={13} />
                <span>Extension</span>
              </a>

              <button
                onClick={() => setShowInstallHelp(true)}
                className="hidden xl:inline-flex btn-ghost px-2.5 py-1.5 text-xs gap-1.5 text-muted-foreground hover:text-foreground"
                title="How to install the extension"
              >
                <CircleHelp size={13} />
                <span>How to install</span>
              </button>
            </>
          )}

          <button
            onClick={() => setShowUsageHelp(true)}
            className="hidden md:inline-flex btn-ghost px-2.5 py-1.5 text-xs gap-1.5 text-muted-foreground hover:text-foreground"
            title="How to use SyncFlix"
          >
            <BookOpen size={13} />
            <span>How to use</span>
          </button>

          {currentUser && (
            <>
              <div className="h-4 w-px bg-border hidden lg:block" />
              <div className="hidden lg:flex items-center gap-2">
                <span
                  className="text-xs text-muted-foreground font-medium truncate max-w-[9rem]"
                  title={currentUser.username}
                >
                  <AppleEmojiText text={currentUser.username} size={13} />
                </span>
                <RoleBadge role={currentUser.role} size="sm" />
              </div>
            </>
          )}

          <div className="h-4 w-px bg-border hidden sm:block" />

          <button
            onClick={handleLeave}
            className="hidden sm:inline-flex btn-ghost px-2.5 py-1.5 text-xs gap-1.5 text-muted-foreground hover:text-[var(--status-error)]"
            title="Leave room"
          >
            <LogOut size={13} />
            <span>Leave</span>
          </button>

          {/* Everything that has not fit on the bar yet, one level down. */}
          <button
            ref={menuBtn}
            onClick={() => setMenuOpen((open) => !open)}
            className={`${menuHiddenFrom} btn-ghost tap-44 p-2 sm:p-1 rounded-lg text-muted-foreground`}
            aria-label="Room menu"
            aria-expanded={menuOpen}
          >
            <MoreHorizontal size={18} />
          </button>
        </div>
      </div>

      <AnchoredPopover
        anchorRef={menuBtn}
        open={menuOpen}
        onClose={() => setMenuOpen(false)}
        align="end"
        className="w-60 bg-card border border-border rounded-xl p-1.5 shadow-2xl"
      >
        {currentUser && (
          <div className="flex items-center justify-between gap-2 px-3 py-2.5 mb-1 border-b border-border">
            <span className="text-sm font-medium text-foreground truncate">
              <AppleEmojiText text={currentUser.username} size={13} />
            </span>
            <RoleBadge role={currentUser.role} size="sm" />
          </div>
        )}

        <button
          className={menuItemClass}
          onClick={() => {
            setMenuOpen(false);
            void navigator.clipboard
              .writeText(inviteLink)
              .then(() => toast.success('Invite link copied'))
              .catch(() => toast.error('Could not copy the link'));
          }}
        >
          <Link2 size={16} className="text-muted-foreground shrink-0" />
          Copy invite link
        </button>

        {!isTouchDevice && (
          <>
            <a
              href="/downloads/syncflix-extension.zip"
              download
              className={menuItemClass}
              onClick={() => setMenuOpen(false)}
            >
              <Download size={16} className="text-muted-foreground shrink-0" />
              Download extension
            </a>

            <button
              className={menuItemClass}
              onClick={() => {
                setMenuOpen(false);
                setShowInstallHelp(true);
              }}
            >
              <CircleHelp size={16} className="text-muted-foreground shrink-0" />
              How to install
            </button>
          </>
        )}

        <button
          className={menuItemClass}
          onClick={() => {
            setMenuOpen(false);
            setShowUsageHelp(true);
          }}
        >
          <BookOpen size={16} className="text-muted-foreground shrink-0" />
          How to use SyncFlix
        </button>

        <div className="h-px bg-border my-1.5" />

        <button
          className={`${menuItemClass} text-[var(--status-error)]`}
          onClick={() => {
            setMenuOpen(false);
            handleLeave();
          }}
        >
          <LogOut size={16} className="shrink-0" />
          Leave room
        </button>
      </AnchoredPopover>

      <InstallExtensionModal open={showInstallHelp} onClose={() => setShowInstallHelp(false)} />
      <HowToUseModal open={showUsageHelp} onClose={() => setShowUsageHelp(false)} />
    </header>
  );
}
