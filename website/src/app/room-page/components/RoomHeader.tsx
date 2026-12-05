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
  ChevronDown,
  CheckCircle2,
  Clock,
  XCircle,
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
  const { room, currentUser, connectionStatus, leaveRoom, extensionState } = useRoom();
  const [helpOpen, setHelpOpen] = useState(false);
  const helpBtn = useRef<HTMLButtonElement | null>(null);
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

  // From lg everything the menu holds is on the bar, or one click away in Help.
  const menuHiddenFrom = 'lg:hidden';

  // The extension's half of the status pill. A phone or tablet has no extension
  // to report on - it is impossible there, not missing - so it gets no segment
  // rather than a red one blaming the user for a platform limit.
  const extension =
    isTouchDevice && extensionState.status !== 'connected'
      ? null
      : {
          connected: {
            Icon: CheckCircle2,
            label: 'Extension',
            className: 'text-[var(--status-synced)]',
            detail:
              [
                extensionState.platform,
                extensionState.version ? `v${extensionState.version}` : null,
              ]
                .filter(Boolean)
                .join(' · ') || null,
          },
          waiting: {
            Icon: Clock,
            label: 'Waiting for extension',
            className: 'text-[var(--status-warning)]',
            detail: null,
          },
          disconnected: {
            Icon: XCircle,
            label: 'Extension not detected',
            className: 'text-[var(--status-error)]',
            detail: null,
          },
        }[extensionState.status];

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

          {/* Getting someone else in is the one thing this bar is for besides
              telling you where you are, so it is the one control on it that
              looks like a button. */}
          <InviteButton
            url={inviteLink}
            code={room?.code ?? ''}
            size={13}
            className="hidden md:inline-flex shrink-0 border border-[var(--status-synced)]/20 bg-[var(--status-synced-bg)] text-xs !font-semibold !text-primary hover:brightness-125"
          >
            <span>Invite</span>
          </InviteButton>
        </div>

        {/* Right: status, help, who you are, the way out. Whatever has not
            arrived on the bar yet at this width is in the overflow menu. */}
        <div className="flex items-center gap-1 sm:gap-3 shrink-0">
          {/* Both statuses in one place: the room's connection and, where an
              extension is possible at all, the extension's. The second used to
              be a strip pinned under the playback column, a screen away from
              the first. */}
          <div className="hidden sm:flex items-center rounded-full border border-border divide-x divide-border">
            <span className="inline-flex px-3 py-1">
              <ConnectionDot status={connectionStatus} showLabel />
            </span>
            {extension && (
              <button
                type="button"
                onClick={() => setHelpOpen(true)}
                title={`${extension.label}${extension.detail ? ` - ${extension.detail}` : ''}`}
                className="hidden md:inline-flex items-center gap-1.5 px-3 py-1 rounded-r-full text-xs font-medium hover:bg-muted transition-colors"
              >
                <extension.Icon size={13} className={`shrink-0 ${extension.className}`} />
                <span className={`lg:hidden ${extension.className}`}>Extension</span>
                <span className={`hidden lg:inline ${extension.className}`}>{extension.label}</span>
                {extension.detail && (
                  <span className="hidden xl:inline text-muted-foreground">{extension.detail}</span>
                )}
              </button>
            )}
          </div>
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

          {/* One door for everything that explains rather than does: the
              extension download, how to install it, how to use the room. They
              were three separate buttons, and the row read as a list. */}
          <button
            ref={helpBtn}
            onClick={() => setHelpOpen((open) => !open)}
            aria-haspopup="menu"
            aria-expanded={helpOpen}
            className="hidden md:inline-flex btn-ghost px-2.5 py-1.5 text-xs gap-1.5 text-muted-foreground hover:text-foreground"
          >
            <CircleHelp size={13} />
            <span>Help</span>
            <ChevronDown size={12} />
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

      <AnchoredPopover
        anchorRef={helpBtn}
        open={helpOpen}
        onClose={() => setHelpOpen(false)}
        align="end"
        className="w-72 bg-card border border-border rounded-xl p-1.5 shadow-2xl"
      >
        {/* Both of these dead-end on a phone or tablet: the download is a
            Chrome unpacked bundle and the walkthrough opens with
            chrome://extensions, which no mobile browser can reach. Left out
            there rather than offered and then failing. */}
        {!isTouchDevice && (
          <>
            <a
              href="/downloads/syncflix-extension.zip"
              download
              className={menuItemClass}
              onClick={() => setHelpOpen(false)}
            >
              <Download size={16} className="text-muted-foreground shrink-0" />
              <span>
                Download extension
                <span className="block text-[11px] text-muted-foreground">
                  For Netflix, Prime Video and other sites
                </span>
              </span>
            </a>
            <button
              className={menuItemClass}
              onClick={() => {
                setHelpOpen(false);
                setShowInstallHelp(true);
              }}
            >
              <CircleHelp size={16} className="text-muted-foreground shrink-0" />
              How to install
            </button>
            <div className="h-px bg-border my-1.5" />
          </>
        )}
        <button
          className={menuItemClass}
          onClick={() => {
            setHelpOpen(false);
            setShowUsageHelp(true);
          }}
        >
          <BookOpen size={16} className="text-muted-foreground shrink-0" />
          How to use SyncFlix
        </button>
      </AnchoredPopover>

      <InstallExtensionModal open={showInstallHelp} onClose={() => setShowInstallHelp(false)} />
      <HowToUseModal open={showUsageHelp} onClose={() => setShowUsageHelp(false)} />
    </header>
  );
}
