'use client';

/**
 * The call as a phone should show it - the chrome around the stage, and nothing
 * else. The layout itself (who is spotlit, where the grid goes, where your own
 * camera floats) belongs to CallStage, which every other surface shares.
 *
 * What is specific to a phone is here: the whole screen is the video, so the
 * controls float over it and get out of the way when they are not being used, a
 * tap anywhere brings them back, and everything that isn't wanted often enough
 * to spend a button on lives in a sheet.
 */

import React, { useMemo, useRef, useState } from 'react';
import {
  Mic,
  MicOff,
  MonitorUp,
  MoreVertical,
  PictureInPicture2,
  PinOff,
  RefreshCw,
  SmilePlus,
  Video,
  VideoOff,
  Zap,
} from 'lucide-react';
import { toast } from 'sonner';
import { useRoom } from '@/context/RoomContext';
import { useElementSize } from '@/hooks/useElementSize';
import { useIdleChrome } from '@/hooks/useIdleChrome';
import { usePiP } from './VideoCallPiP';
import CallStage from './CallStage';
import { HangUpIcon, ReactionBar, SCREEN_SHARE_BLOCKED_TEXT } from './VideoCallTiles';

/** How long the controls stay up after you last touched anything. */
const CHROME_IDLE_MS = 5000;
/**
 * What the bottom bar claims before it has been measured.
 *
 * It is measured rather than assumed because its real height is not knowable
 * from here: `env(safe-area-inset-bottom)` adds 34px of home indicator on some
 * handsets and nothing on others, and a hardcoded number is either wrong on the
 * notched ones - self-view sitting under the home bar - or wastes a strip of a
 * screen that hasn't got one.
 */
const BOTTOM_BAR_FALLBACK = 88;

/** A round control over the video. `alert` is the muted look: Meet's pale red, on either theme. */
function StageButton({
  onClick,
  title,
  alert,
  active,
  children,
}: {
  onClick: () => void;
  title: string;
  alert?: boolean;
  active?: boolean;
  children: React.ReactNode;
}) {
  return (
    <button
      onClick={onClick}
      title={title}
      aria-label={title}
      className={`w-11 h-11 rounded-full flex items-center justify-center transition-colors ${
        alert
          ? 'bg-[#F9DEDC] text-[#8C1D18]'
          : active
            ? 'bg-primary text-primary-foreground'
            : 'bg-white/15 text-white hover:bg-white/25'
      }`}
    >
      {children}
    </button>
  );
}

/**
 * A row in the overflow sheet.
 *
 * `checked` turns it into a setting rather than an action: it grows a switch,
 * and - since the sheet is closed by whoever handles the tap - the caller keeps
 * the sheet up so the flip is visible.
 */
function SheetRow({
  onClick,
  icon,
  label,
  hint,
  checked,
}: {
  onClick: () => void;
  icon: React.ReactNode;
  label: string;
  hint?: string;
  checked?: boolean;
}) {
  return (
    <button
      onClick={onClick}
      role={checked === undefined ? undefined : 'switch'}
      aria-checked={checked}
      className="w-full flex items-center gap-3 px-4 py-3 rounded-xl text-left hover:bg-muted transition-colors"
    >
      <span className="text-muted-foreground shrink-0">{icon}</span>
      <span className="min-w-0">
        <span className="block text-sm font-medium text-foreground">{label}</span>
        {hint && <span className="block text-[11px] text-muted-foreground">{hint}</span>}
      </span>
      {checked !== undefined && (
        <span
          className={`ml-auto shrink-0 w-9 h-5 rounded-full p-0.5 transition-colors ${
            checked ? 'bg-primary' : 'bg-border'
          }`}
        >
          <span
            className={`block w-4 h-4 rounded-full bg-white shadow-sm transition-transform ${
              checked ? 'translate-x-4' : ''
            }`}
          />
        </span>
      )}
    </button>
  );
}

export default function MobileCallStage() {
  const {
    users,
    currentUser,
    videoCallState,
    pinnedUserId,
    togglePinnedUser,
    toggleCamera,
    toggleMic,
    switchCamera,
    leaveCall,
    toggleScreenShare,
    sendCallReaction,
  } = useRoom();
  const {
    isSupported: pipSupported,
    isActive: pipActive,
    toggle: togglePip,
    autoEnabled: autoPip,
    setAutoEnabled: setAutoPip,
  } = usePiP();

  const [reactionsOpen, setReactionsOpen] = useState(false);
  const [menuOpen, setMenuOpen] = useState(false);

  // The controls take themselves away after a while - but not while something
  // they opened is still up. Shared with the desktop theatre, which wants the
  // same timing and a different gesture; see useIdleChrome.
  const {
    visible: chromeVisible,
    reveal: keepChromeUp,
    toggle: flipChrome,
  } = useIdleChrome(CHROME_IDLE_MS, reactionsOpen || menuOpen);

  const barRef = useRef<HTMLDivElement>(null);
  const bar = useElementSize(barRef);
  const bottomInset = Math.round(bar.height) || BOTTOM_BAR_FALLBACK;

  const remotes = useMemo(
    () => users.filter((u) => u.inCall && u.userId !== currentUser?.userId),
    [users, currentUser?.userId]
  );
  // Only for the sheet's unpin row - the stage decides for itself who it shows.
  const pinnedUser = pinnedUserId ? remotes.find((u) => u.userId === pinnedUserId) : undefined;
  const screenShareBlocked =
    SCREEN_SHARE_BLOCKED_TEXT[videoCallState.screenShareBlocked ?? 'unsupported'];

  // A tap on the video is the way to bring the controls back, or dismiss them
  // early - except while the reaction bar is up, where the first tap outside it
  // is the way to put that away and nothing else.
  const toggleChrome = () => {
    if (reactionsOpen) {
      setReactionsOpen(false);
      return;
    }
    flipChrome();
  };

  const withChrome = (fn: () => void) => () => {
    keepChromeUp();
    fn();
  };

  return (
    <div onClick={toggleChrome} className="relative h-full w-full bg-black overflow-hidden">
      <CallStage
        immersive
        bottomInset={bottomInset}
        chromeVisible={chromeVisible}
        showFlipOnSelf
        onInteract={keepChromeUp}
      />

      {/* Scrims. White controls and white labels over a bright frame are
          illegible without them, and a gradient is the only way to get that
          contrast back without dimming the video everyone came to look at.
          They fade with the chrome they exist to make readable. */}
      <div
        aria-hidden
        className={`absolute inset-x-0 top-0 h-28 z-10 pointer-events-none bg-gradient-to-b from-black/50 to-transparent transition-opacity duration-300 ${
          chromeVisible ? 'opacity-100' : 'opacity-0'
        }`}
      />
      <div
        aria-hidden
        className={`absolute inset-x-0 bottom-0 h-40 z-10 pointer-events-none bg-gradient-to-t from-black/60 to-transparent transition-opacity duration-300 ${
          chromeVisible ? 'opacity-100' : 'opacity-0'
        }`}
      />

      {/* Bottom bar. Transparent to taps except on the controls themselves, so
          the video underneath stays tappable.
          The home indicator is cleared by adding to the bar's own padding rather
          than by the pad-b-safe utility, which sets padding-bottom outright and
          would take the bar's breathing room away with it on a phone that has no
          indicator to clear. The stage is then told how tall the bar ended up,
          so the number lives in one place. */}
      <div
        ref={barRef}
        style={{ paddingBottom: 'calc(0.75rem + env(safe-area-inset-bottom))' }}
        className={`absolute inset-x-0 bottom-0 z-30 flex flex-col gap-2 px-3 pointer-events-none transition-all duration-300 ease-out ${
          chromeVisible ? 'opacity-100 translate-y-0' : 'opacity-0 translate-y-4'
        }`}
      >
        <div
          onClick={(e) => e.stopPropagation()}
          className={`relative self-center flex items-center gap-2 px-2.5 py-2 rounded-full bg-black/55 backdrop-blur-md ${
            chromeVisible ? 'pointer-events-auto' : 'pointer-events-none'
          }`}
        >
          {/* Left open on purpose, so reactions can be thrown in a burst. The
              react button toggles it shut, and so does a tap on the video
              behind it. */}
          {reactionsOpen && (
            <ReactionBar
              onPick={(emoji) => {
                sendCallReaction(emoji);
                keepChromeUp();
              }}
              showPicker
              onPickerOpenChange={keepChromeUp}
            />
          )}

          <StageButton
            onClick={withChrome(toggleCamera)}
            title={videoCallState.cameraOn ? 'Turn camera off' : 'Turn camera on'}
            alert={!videoCallState.cameraOn}
          >
            {videoCallState.cameraOn ? <Video size={19} /> : <VideoOff size={19} />}
          </StageButton>

          <StageButton
            onClick={withChrome(toggleMic)}
            title={videoCallState.micOn ? 'Mute mic' : 'Unmute mic'}
            alert={!videoCallState.micOn}
          >
            {videoCallState.micOn ? <Mic size={19} /> : <MicOff size={19} />}
          </StageButton>

          <StageButton
            onClick={withChrome(() => setReactionsOpen((open) => !open))}
            title="React"
            active={reactionsOpen}
          >
            <SmilePlus size={19} />
          </StageButton>

          <StageButton
            onClick={withChrome(() => setMenuOpen(true))}
            title="More options"
            active={menuOpen}
          >
            <MoreVertical size={19} />
          </StageButton>

          <button
            onClick={leaveCall}
            title="Leave call"
            aria-label="Leave call"
            className="w-16 h-11 rounded-full flex items-center justify-center bg-[#D32F2F] text-white hover:opacity-90 transition-opacity"
          >
            <HangUpIcon size={19} />
          </button>
        </div>
      </div>

      {/* Everything that isn't wanted often enough to spend a control on. */}
      {menuOpen && (
        <div
          className="absolute inset-0 z-30 flex items-end bg-black/50"
          onClick={(e) => {
            e.stopPropagation();
            setMenuOpen(false);
          }}
        >
          <div
            onClick={(e) => e.stopPropagation()}
            style={{ paddingBottom: 'calc(1rem + env(safe-area-inset-bottom))' }}
            className="w-full rounded-t-2xl border-t border-border bg-card p-2 fade-in-up"
          >
            <div className="mx-auto mb-2 h-1 w-10 rounded-full bg-border" />
            {pinnedUser && (
              <SheetRow
                onClick={() => {
                  togglePinnedUser(pinnedUser.userId);
                  setMenuOpen(false);
                }}
                icon={<PinOff size={17} />}
                label={`Unpin ${pinnedUser.username}`}
                hint="Go back to everyone"
              />
            )}
            <SheetRow
              onClick={() => {
                switchCamera();
                setMenuOpen(false);
              }}
              icon={<RefreshCw size={17} />}
              label="Switch camera"
              hint={videoCallState.cameraOn ? undefined : 'Turn the camera on first'}
            />
            <SheetRow
              onClick={() => {
                if (videoCallState.canScreenShare) toggleScreenShare();
                else toast.info(screenShareBlocked.full);
                setMenuOpen(false);
              }}
              icon={<MonitorUp size={17} />}
              label={videoCallState.screenSharing ? 'Stop sharing screen' : 'Share screen'}
              hint={videoCallState.canScreenShare ? undefined : screenShareBlocked.short}
            />
            {pipSupported && (
              <>
                <SheetRow
                  onClick={() => {
                    togglePip();
                    setMenuOpen(false);
                  }}
                  icon={<PictureInPicture2 size={17} />}
                  label={pipActive ? 'Exit picture-in-picture' : 'Picture-in-picture'}
                  hint={pipActive ? undefined : 'Keep the call up while you use other apps'}
                />
                {/* Stays open on tap - the switch moving is the confirmation. */}
                <SheetRow
                  onClick={() => setAutoPip(!autoPip)}
                  icon={<Zap size={17} />}
                  label="Pop out automatically"
                  hint="Float the call when you leave the app"
                  checked={autoPip}
                />
              </>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
