'use client';

import React, { useCallback, useEffect, useState } from 'react';
import { MonitorPlay, ChevronDown, ChevronUp } from 'lucide-react';
import PlaybackPanel from './PlaybackPanel';
import UsersPanel from './UserPanel';
import EventLogPanel from './EventLogPanel';
import ChatPanel from './ChatPanel';
import ExtensionPanel from './ExtensionPanel';
import WatchModePanel from './WatchModePanel';
import InPagePlayer from './InPagePlayer';
import VideoCallPanel from './VideoCallPanel';
import { usePiP } from './VideoCallPiP';
import { useRoom } from '@/context/RoomContext';
import { useChatNotifications } from '@/hooks/useChatNotifications';
import { useMediaQuery } from '@/hooks/useMediaQuery';

type Tab = 'playback' | 'users' | 'chat' | 'events' | 'video';
type RightTab = Exclude<Tab, 'playback'>;

export default function RoomLayout() {
  const [tab, setTab] = useState<Tab>('playback');
  // The in-page player is opt-in: mounting it is what claims the room's video
  // slot, so it stays closed until someone asks for it rather than being the
  // default surface for every mobile visitor.
  const [watchHereOpen, setWatchHereOpen] = useState(false);
  // The call taking over the whole room area, for when the point of the session
  // is the call rather than the video being watched alongside it.
  const [callMaximized, setCallMaximized] = useState(false);
  const { extensionState, hostVideo, videoCallState } = useRoom();

  // Hanging up leaves nothing to be maximised into.
  useEffect(() => {
    if (!videoCallState.inCall) setCallMaximized(false);
  }, [videoCallState.inCall]);

  // A phone has nothing to maximise *from* - the video tab is already the whole
  // screen, and the phone call surface has no way back out of a maximised state
  // it can't enter in the first place. Dropped on the way down so a window
  // dragged narrow doesn't strand the call in it.
  const isPhoneWidth = useMediaQuery('(max-width: 767px)');
  useEffect(() => {
    if (isPhoneWidth) setCallMaximized(false);
  }, [isPhoneWidth]);

  // Esc is the expected way out of anything that has taken over the screen.
  useEffect(() => {
    if (!callMaximized) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setCallMaximized(false);
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [callMaximized]);

  // Only one thing may drive playback. When the extension is attached it owns a
  // real video tab and the in-page player would be a second, competing source;
  // otherwise (always, on mobile) the in-page player is the way to watch.
  const canWatchHere = extensionState.status !== 'connected';
  const showInPagePlayer = canWatchHere && watchHereOpen;
  // Closed player + a video already running in the room: the entry point is the
  // only thing telling a viewer there is something to open.
  const hostIsPlaying = Boolean(hostVideo.videoId);

  // On md+ the playback column is always visible, so the right panel
  // falls back to 'users' while the mobile-only 'playback' tab is active.
  const rightTab: RightTab = tab === 'playback' ? 'users' : tab;

  // Only one panel is mounted at a time, so any tab but Video takes the call
  // off screen. Telling the picture-in-picture layer that is what lets the call
  // follow you into a floating window instead of vanishing until you come back
  // - the call itself never stops either way.
  const { setCallSurfaceVisible } = usePiP();
  const callOnScreen = callMaximized || rightTab === 'video';
  useEffect(() => {
    setCallSurfaceVisible(callOnScreen);
  }, [callOnScreen, setCallSurfaceVisible]);

  // The chat panel is mounted only while its tab is selected, on desktop too,
  // since the right column shows one panel at a time. So this single test is
  // what "the user can see the chat" means on every screen size.
  const openChat = useCallback(() => setTab('chat'), []);
  const { unreadCount, unreadMentions } = useChatNotifications({
    chatOpen: tab === 'chat',
    onOpenChat: openChat,
  });

  const mobileTabs: { id: Tab; label: string }[] = [
    { id: 'playback', label: 'Playback' },
    { id: 'users', label: 'Users' },
    { id: 'video', label: 'Video' },
    { id: 'chat', label: 'Chat' },
    { id: 'events', label: 'Events' },
  ];

  const rightTabs: { id: RightTab; label: string }[] = [
    { id: 'users', label: 'Users' },
    { id: 'video', label: 'Video' },
    { id: 'chat', label: 'Chat' },
    { id: 'events', label: 'Events' },
  ];

  /**
   * The marker on a tab that wants attention. Chat carries a count so you can
   * tell one stray message from a conversation you've missed; a mention turns it
   * amber, since a ping is a different kind of ask than ordinary chatter.
   */
  const tabBadge = (id: Tab) => {
    if (id === 'video' && videoCallState.inCall) {
      return (
        <span className="absolute top-1.5 right-1/2 translate-x-4 h-1.5 w-1.5 rounded-full bg-primary" />
      );
    }
    if (id === 'chat' && unreadCount > 0) {
      return (
        <span
          className={`absolute top-1 right-1/2 translate-x-5 min-w-[16px] h-4 px-1 rounded-full text-[9px] font-bold leading-4 text-center font-mono-data ${
            unreadMentions > 0
              ? 'bg-[var(--status-warning)] text-background'
              : 'bg-primary text-primary-foreground'
          }`}
        >
          {unreadCount > 9 ? '9+' : unreadCount}
        </span>
      );
    }
    return null;
  };

  const tabButtonClass = (active: boolean) =>
    `flex-1 py-2.5 text-xs font-semibold transition-all duration-150 border-b-2 ${
      active
        ? 'border-primary text-primary'
        : 'border-transparent text-muted-foreground hover:text-foreground'
    }`;

  // Maximised: the call replaces the room body outright rather than overlaying
  // it, so there is no second scroll container and the controls keep their
  // place at the bottom. RoomHeader stays above, so leaving the room is still
  // one click away.
  if (callMaximized) {
    return (
      <div className="flex-1 min-h-0 overflow-hidden">
        <VideoCallPanel maximized onToggleMaximize={() => setCallMaximized(false)} />
      </div>
    );
  }

  return (
    <div className="flex-1 flex flex-col md:flex-row min-h-0 overflow-hidden">
      {/* Mobile tab bar - playback included as a tab below md */}
      <div className="flex md:hidden border-b border-border shrink-0">
        {mobileTabs.map((t) => (
          <button
            key={`mtab-${t.id}`}
            onClick={() => setTab(t.id)}
            className={`${tabButtonClass(tab === t.id)} relative`}
          >
            {t.label}
            {tabBadge(t.id)}
          </button>
        ))}
      </div>

      {/* Left column - playback + extension.
          The cards above playback are fixed-height by nature (a 16:9 player
          most of all), so they can outgrow the column on their own. The scroll
          lives here, around all of them, rather than inside PlaybackPanel:
          scrolling only the bottom card left everything the player pushed past
          the fold unreachable. The extension status stays outside it, pinned. */}
      <div
        className={`${
          tab === 'playback' ? 'flex' : 'hidden'
        } md:flex flex-col flex-1 min-w-0 min-h-0 overflow-hidden md:border-r border-border`}
      >
        <div className="flex-1 min-h-0 overflow-y-auto scrollbar-thin">
          {canWatchHere && (
            <div className="px-4 sm:px-5 pt-4">
              <button
                type="button"
                onClick={() => setWatchHereOpen((open) => !open)}
                aria-expanded={watchHereOpen}
                className={`w-full flex items-center gap-3 px-4 py-3 rounded-xl border text-left transition-colors ${
                  watchHereOpen
                    ? 'border-primary/40 bg-primary/5'
                    : 'border-border bg-card hover:border-primary/40'
                }`}
              >
                <MonitorPlay size={16} className="text-primary shrink-0" />
                <span className="flex-1 min-w-0">
                  <span className="block text-sm font-semibold">Watch here</span>
                  <span className="block text-[11px] leading-snug text-muted-foreground">
                    {watchHereOpen
                      ? 'Playing inside this room. Close it to watch elsewhere.'
                      : hostIsPlaying
                        ? 'A video is playing in this room. Open the player to join in.'
                        : 'Play a YouTube link right here, no extension needed.'}
                  </span>
                </span>
                {!watchHereOpen && hostIsPlaying && (
                  <span className="h-2 w-2 rounded-full bg-primary shrink-0 animate-pulse" />
                )}
                {watchHereOpen ? (
                  <ChevronUp size={16} className="text-muted-foreground shrink-0" />
                ) : (
                  <ChevronDown size={16} className="text-muted-foreground shrink-0" />
                )}
              </button>
            </div>
          )}

          <WatchModePanel />
          {showInPagePlayer && <InPagePlayer />}
          <PlaybackPanel />
        </div>

        <ExtensionPanel />
      </div>

      {/* Right column: tabbed panel.
          Width is a share of the window rather than a fixed 320px, so a
          half-screen browser gives chat a proportional slice instead of the
          same absolute column it would get on a full-width monitor. The clamps
          keep it readable at the narrow end and stop it eating the video at the
          wide end. */}
      <div
        className={`${
          tab === 'playback' ? 'hidden' : 'flex'
        } md:flex w-full md:w-[34%] md:min-w-[19rem] md:max-w-[26rem] flex-col flex-1 md:flex-none min-w-0 min-h-0 overflow-hidden`}
      >
        {/* Desktop tab bar */}
        <div className="hidden md:flex border-b border-border shrink-0">
          {rightTabs.map((t) => (
            <button
              key={`tab-${t.id}`}
              onClick={() => setTab(t.id)}
              className={`${tabButtonClass(rightTab === t.id)} relative`}
            >
              {t.label}
              {tabBadge(t.id)}
            </button>
          ))}
        </div>

        {/* Tab content */}
        <div className="flex-1 min-h-0 overflow-hidden">
          {rightTab === 'users' && <UsersPanel />}
          {rightTab === 'video' && (
            <VideoCallPanel onToggleMaximize={() => setCallMaximized(true)} />
          )}
          {rightTab === 'chat' && <ChatPanel />}
          {rightTab === 'events' && <EventLogPanel />}
        </div>
      </div>
    </div>
  );
}
