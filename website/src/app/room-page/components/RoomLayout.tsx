'use client';

import React, { useCallback, useEffect, useState } from 'react';
import {
  MonitorPlay,
  ChevronDown,
  ChevronUp,
  Play,
  Users as UsersIcon,
  Video,
  MessageSquare,
  ScrollText,
} from 'lucide-react';
import type { LucideIcon } from 'lucide-react';
import SmoothTabs, { type SmoothTabItem } from '@/components/ui/SmoothTabs';
import PlaybackPanel from './PlaybackPanel';
import UsersPanel from './UserPanel';
import EventLogPanel from './EventLogPanel';
import ChatPanel from './ChatPanel';
import { HoldBar } from '@/components/HoldBar';
import ExtensionPanel from './ExtensionPanel';
import InPagePlayer from './InPagePlayer';
import LocalFilePlayer from './LocalFilePlayer';
import VideoCallPanel from './VideoCallPanel';
import { usePiP } from './VideoCallPiP';
import { useRoom } from '@/context/RoomContext';
import { useChatNotifications } from '@/hooks/useChatNotifications';
import { useMediaQuery } from '@/hooks/useMediaQuery';
import { isLocalVideoId } from '@/services/localMedia';

type Tab = 'playback' | 'users' | 'chat' | 'events' | 'video';
type RightTab = Exclude<Tab, 'playback'>;

/**
 * Tab order, and it is load-bearing rather than cosmetic: a panel is placed by
 * where it sits here relative to the open one, which is what makes a switch
 * slide the way you moved through the bar.
 *
 * The two bars differ by exactly one entry. Playback is the left column, which
 * from md is simply always on screen beside the right one and needs no tab of
 * its own; below md it is a destination like any other.
 */
const RIGHT_ORDER: RightTab[] = ['users', 'video', 'chat', 'events'];
const MOBILE_ORDER: Tab[] = ['playback', ...RIGHT_ORDER];

const TAB_LABEL: Record<Tab, string> = {
  playback: 'Playback',
  users: 'Users',
  video: 'Video',
  chat: 'Chat',
  events: 'Events',
};

// Icons only exist for the phone bar. At the bottom of a screen a label alone
// reads as a word to parse; the glyph is what makes a destination recognisable
// at a glance, and it is what lets the label drop to a size that fits five
// across ~360pt without the text truncating.
const TAB_ICON: Record<Tab, LucideIcon> = {
  playback: Play,
  users: UsersIcon,
  video: Video,
  chat: MessageSquare,
  events: ScrollText,
};

/** Defined with the rest of the palette; see the `--tab-*` tokens. */
const TAB_COLOR: Record<Tab, string> = {
  playback: 'var(--tab-playback)',
  users: 'var(--tab-users)',
  video: 'var(--tab-video)',
  chat: 'var(--tab-chat)',
  events: 'var(--tab-events)',
};

const panelId = (id: Tab) => `room-panel-${id}`;

/** Where a pane sits relative to the open one, which is what the CSS animates. */
const panePos = (index: number, activeIndex: number) =>
  index === activeIndex ? 'active' : index < activeIndex ? 'before' : 'after';

export default function RoomLayout() {
  const [tab, setTab] = useState<Tab>('playback');
  // The in-page player is opt-in: mounting it is what claims the room's video
  // slot, so it stays closed until someone asks for it rather than being the
  // default surface for every mobile visitor.
  const [watchHereOpen, setWatchHereOpen] = useState(false);
  /**
   * Which in-page source the user picked.
   *
   * Held here rather than in RoomContext because it is a preference about this
   * screen, not part of the room's shared state: two people in the same room
   * can perfectly well be on different sources - one streaming a YouTube link,
   * another playing their own file - and the sync engine does not care which.
   */
  const [watchSource, setWatchSource] = useState<'youtube' | 'local'>('youtube');
  // The call taking over the whole room area, for when the point of the session
  // is the call rather than the video being watched alongside it.
  const [callMaximized, setCallMaximized] = useState(false);
  const { extensionState, hostVideo, videoCallState, users } = useRoom();

  // A viewer's source follows the host's. Each source can only ever play what
  // it was built for, so a viewer left on the other one sees nothing at all
  // and has to work out for themselves which switch to flip. Keyed on the
  // host's *kind* of source changing, so a viewer who deliberately picks the
  // other one is not dragged back on every heartbeat. The host follows it too:
  // only their own player ever changes it, except straight after a reload,
  // when the room's source is learned from the room and is the one to open on.
  const hostSource: 'youtube' | 'local' | null = hostVideo.videoId
    ? isLocalVideoId(hostVideo.videoId)
      ? 'local'
      : 'youtube'
    : null;
  useEffect(() => {
    if (!hostSource) return;
    setWatchSource(hostSource);
  }, [hostSource]);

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

  // Esc is the expected way out of anything that has taken over the screen -
  // but the maximised call can also be in real full screen, where the browser
  // is already spending this Esc on leaving it. Handling it here as well would
  // undo two things with one press and drop the user all the way back to the
  // room when they meant to leave full screen.
  useEffect(() => {
    if (!callMaximized) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !document.fullscreenElement) setCallMaximized(false);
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

  // Any tab but Video slides the call off screen. Telling the picture-in-picture
  // layer that is what lets the call follow you into a floating window instead
  // of vanishing until you come back - the call itself never stops either way.
  // This is about what is on screen rather than what exists: the panel stays
  // mounted once you have opened it, and off screen is still off screen.
  const { setCallSurfaceVisible } = usePiP();
  const callOnScreen = callMaximized || rightTab === 'video';
  useEffect(() => {
    setCallSurfaceVisible(callOnScreen);
  }, [callOnScreen, setCallSurfaceVisible]);

  // A panel arriving from off screen needs the one it is replacing to still be
  // there to slide out, so the right column can no longer mount a single panel
  // at a time. Instead each is mounted the first time you open it and kept from
  // then on: a tab nobody visits still costs nothing - which matters most for
  // the call, the one panel that is expensive to build - and every switch after
  // the first is a transform on something already laid out.
  const [visited, setVisited] = useState<Set<RightTab>>(() => new Set<RightTab>(['users']));

  const selectTab = useCallback((next: Tab) => {
    setTab(next);
    if (next !== 'playback') {
      setVisited((seen) => (seen.has(next) ? seen : new Set(seen).add(next)));
    }
  }, []);

  // Chat counts as seen when its tab is the open one. That test has not changed,
  // but it is no longer the same statement as the panel being mounted, so it is
  // worth being explicit: unread is measured against what is on screen.
  const openChat = useCallback(() => selectTab('chat'), [selectTab]);
  const { unreadCount, unreadMentions } = useChatNotifications({
    chatOpen: tab === 'chat',
    onOpenChat: openChat,
  });

  /**
   * The marker on a tab that wants attention. Chat carries a count so you can
   * tell one stray message from a conversation you've missed; a mention turns it
   * amber, since a ping is a different kind of ask than ordinary chatter.
   */
  /**
   * @param onIcon Position against the glyph rather than the row. The phone bar
   *               stacks an icon over a label, so a badge placed by the row's
   *               centre - correct for the desktop bar, which is text only -
   *               lands on top of the word instead of the icon's shoulder.
   * @param active The tab is the open one, so the badge is sitting on a filled
   *               pill. Its usual colours are the ones the pill is now wearing,
   *               which would leave it invisible; it inverts to keep its edge.
   */
  const tabBadge = (id: Tab, onIcon = false, active = false) => {
    if (id === 'video' && videoCallState.inCall) {
      return (
        <span
          className={`absolute h-1.5 w-1.5 rounded-full ${active ? 'bg-background' : 'bg-primary'} ${
            onIcon ? 'top-1 left-1/2 translate-x-2' : 'top-1.5 right-1/2 translate-x-4'
          }`}
        />
      );
    }
    if (id === 'chat' && unreadCount > 0) {
      return (
        <span
          className={`absolute min-w-[16px] h-4 px-1 rounded-full text-[10px] font-bold leading-4 text-center font-mono-data ${
            onIcon ? 'top-0.5 left-1/2 translate-x-1' : 'top-1 right-1/2 translate-x-5'
          } ${
            active
              ? 'bg-background'
              : unreadMentions > 0
                ? 'bg-[var(--status-warning)] text-background'
                : 'bg-primary text-primary-foreground'
          }`}
          style={active ? { color: TAB_COLOR.chat } : undefined}
        >
          {unreadCount > 9 ? '9+' : unreadCount}
        </span>
      );
    }
    return null;
  };

  const mobileTabs: SmoothTabItem<Tab>[] = MOBILE_ORDER.map((id) => ({
    id,
    label: TAB_LABEL[id],
    Icon: TAB_ICON[id],
    color: TAB_COLOR[id],
    badge: tabBadge(id, true, tab === id),
  }));

  const desktopTabs: SmoothTabItem<RightTab>[] = RIGHT_ORDER.map((id) => ({
    id,
    label: TAB_LABEL[id],
    color: TAB_COLOR[id],
    // How many are here, on the tab itself: it is the one fact about the list
    // worth knowing without opening it, and it used to cost the panel a
    // heading row of its own.
    count: id === 'users' ? users.filter((u) => u.connected).length : undefined,
    badge: tabBadge(id, false, rightTab === id),
  }));

  // Which of the two columns a phone is looking at. From md the question does
  // not arise: both are on screen and the CSS ignores these entirely.
  const columnIndex = tab === 'playback' ? 0 : 1;
  const rightIndex = RIGHT_ORDER.indexOf(rightTab);

  // Maximised: the call replaces the room body outright rather than overlaying
  // it, so there is no second scroll container and the controls keep their
  // place at the bottom. RoomHeader stays above, so leaving the room is still
  // one click away.
  if (callMaximized) {
    return (
      <div className="flex-1 min-h-0 overflow-hidden">
        <HoldBar topClassName="top-[4.75rem] md:top-16" />
        <VideoCallPanel maximized onToggleMaximize={() => setCallMaximized(false)} />
      </div>
    );
  }

  return (
    // Below md the tab bar is pinned to the bottom of the column rather than
    // the top, so the whole layout is a column with the bar as its last child.
    // Reaching the top of a phone means shifting your grip; the destinations
    // you switch between constantly belong under the thumb that is already
    // there. From md up this is the original row and the bar is not rendered.
    <div className="flex-1 flex flex-col md:flex-row min-h-0 overflow-hidden">
      <HoldBar topClassName="top-[4.75rem] md:top-16" />
      {/* Below md the two columns are themselves stops on the tab bar, so they
          stack and slide the way the panels inside the right one do, and this
          holds them. From md they belong side by side in the row above, so it
          steps out of the layout entirely (`md:contents`) and hands its
          children back - rather than becoming a wrapper the row has to be
          taught about. */}
      <div className="pane-track flex flex-1 min-h-0 overflow-clip md:contents">
        {/* Left column - playback + extension.
            The cards above playback are fixed-height by nature (a 16:9 player
            most of all), so they can outgrow the column on their own. The scroll
            lives here, around all of them, rather than inside PlaybackPanel:
            scrolling only the bottom card left everything the player pushed past
            the fold unreachable. The extension status stays outside it, pinned. */}
        <div
          id={panelId('playback')}
          aria-label={TAB_LABEL.playback}
          data-pos={panePos(0, columnIndex)}
          // Off screen on a phone, this column is still laid out and still
          // playing - which is the point, since leaving it is not the same as
          // closing it. It does have to stop taking focus and stop being read
          // out while it is away.
          inert={isPhoneWidth && tab !== 'playback'}
          className="pane-mobile flex flex-col flex-1 min-w-0 min-h-0 overflow-hidden md:border-r border-border"
        >
          {/* `relative` so anything absolutely positioned inside the column is
              laid out against it and clipped by its scroll, rather than
              escaping to the page and making the document itself scroll. */}
          <div className="relative flex-1 min-h-0 overflow-y-auto scrollbar-thin">
            {/* Desktop: the extension's status is in the header, so all that is
                left to say here is what needs doing about it, if anything. */}
            {!isPhoneWidth && <ExtensionPanel variant="notices" />}

            {canWatchHere && (
              <div className="px-4 sm:px-5 pt-4">
                {/* One row for opening the player and choosing its source. The
                    toggle and the switch are siblings rather than one inside
                    the other - a button cannot hold buttons - and the row is
                    what carries the card's border. */}
                <div
                  className={`flex flex-wrap items-center gap-x-3 gap-y-2 px-4 py-2.5 rounded-xl border transition-colors ${
                    watchHereOpen
                      ? 'border-[var(--status-synced)]/20 bg-[var(--status-synced-bg)]'
                      : 'border-border bg-card hover:border-muted-foreground'
                  }`}
                >
                  <button
                    type="button"
                    onClick={() => setWatchHereOpen((open) => !open)}
                    aria-expanded={watchHereOpen}
                    className="flex flex-1 min-w-0 items-center gap-3 py-0.5 text-left"
                  >
                    <MonitorPlay size={16} className="text-primary shrink-0" />
                    <span className="flex-1 min-w-0">
                      <span className="block text-sm font-semibold">Watch here</span>
                      <span className="block text-[11px] leading-snug text-muted-foreground">
                        {watchHereOpen
                          ? 'Playing inside this room. Close it to watch elsewhere.'
                          : hostIsPlaying
                            ? 'A video is playing in this room. Open the player to join in.'
                            : 'Play a YouTube link or a file from your device, no extension needed.'}
                      </span>
                    </span>
                    {!watchHereOpen && hostIsPlaying && (
                      <span className="h-2 w-2 rounded-full bg-primary shrink-0 animate-pulse" />
                    )}
                  </button>

                  {/* Source switch. Two equal choices, so a segmented control
                      rather than a menu. Beside the title where there is room,
                      on a line of its own on a phone. */}
                  {showInPagePlayer && (
                    <div
                      role="group"
                      aria-label="Where to play from"
                      className="order-last sm:order-none flex w-full sm:w-auto p-1 gap-1 rounded-lg border border-border bg-background"
                    >
                      {[
                        { id: 'youtube' as const, label: 'YouTube link' },
                        { id: 'local' as const, label: 'Video file' },
                      ].map((option) => (
                        // Toggle buttons rather than ARIA tabs: a tablist promises
                        // arrow-key movement and a tabpanel, and this has neither.
                        <button
                          key={option.id}
                          type="button"
                          aria-pressed={watchSource === option.id}
                          onClick={() => setWatchSource(option.id)}
                          className={`flex-1 sm:flex-none min-w-0 px-3 py-2 sm:py-1.5 rounded-md text-xs font-semibold truncate transition-colors ${
                            watchSource === option.id
                              ? 'bg-primary text-primary-foreground'
                              : 'text-muted-foreground hover:text-foreground'
                          }`}
                        >
                          {option.label}
                        </button>
                      ))}
                    </div>
                  )}

                  {/* The same toggle as the title, for the pointer only: the
                      title button already says it to a keyboard or a reader. */}
                  <button
                    type="button"
                    tabIndex={-1}
                    aria-hidden="true"
                    onClick={() => setWatchHereOpen((open) => !open)}
                    className="tap-44 p-1 rounded-md text-muted-foreground hover:text-foreground shrink-0"
                  >
                    {watchHereOpen ? <ChevronUp size={16} /> : <ChevronDown size={16} />}
                  </button>
                </div>
              </div>
            )}

            {/* Only ever one of them is mounted. Both claim the room's local
                playback clock, and two live players would fight over it - the
                position sampler is a single slot. */}
            {showInPagePlayer &&
              (watchSource === 'youtube' ? (
                <InPagePlayer onUseFile={() => setWatchSource('local')} />
              ) : (
                <LocalFilePlayer onUseYouTube={() => setWatchSource('youtube')} />
              ))}
            <PlaybackPanel playerOpen={showInPagePlayer} />
          </div>

          {/* Phone: no room for it in the header, so the status keeps its strip. */}
          {isPhoneWidth && <ExtensionPanel />}
        </div>

        {/* Right column: tabbed panel.
            Width is a share of the window rather than a fixed 320px, so a
            half-screen browser gives chat a proportional slice instead of the
            same absolute column it would get on a full-width monitor. The clamps
            keep it readable at the narrow end and stop it eating the video at the
            wide end. */}
        <div
          data-pos={panePos(1, columnIndex)}
          inert={isPhoneWidth && tab === 'playback'}
          className="pane-mobile flex w-full md:w-[34%] md:min-w-[19rem] md:max-w-[26rem] flex-col flex-1 md:flex-none min-w-0 min-h-0 overflow-hidden"
        >
          {/* Desktop tab bar. Sits at the top of the column, where it has always
              been - the bar moves to the bottom only on a phone, where the reach
              argument applies and the room's other bar already lives. */}
          <SmoothTabs
            items={desktopTabs}
            value={rightTab}
            onChange={selectTab}
            idPrefix="room-tab-desktop"
            panelId={panelId}
            label="Room sections"
            className="hidden md:block m-2.5"
          />

          {/* Tab content */}
          <div className="pane-track flex-1 min-h-0 overflow-clip">
            {RIGHT_ORDER.map((id, index) => (
              <div
                key={`panel-${id}`}
                id={panelId(id)}
                role="tabpanel"
                aria-label={TAB_LABEL[id]}
                data-pos={panePos(index, rightIndex)}
                inert={id !== rightTab}
                className="pane overflow-hidden"
              >
                {visited.has(id) && (
                  <>
                    {id === 'users' && <UsersPanel />}
                    {id === 'video' && (
                      <VideoCallPanel onToggleMaximize={() => setCallMaximized(true)} />
                    )}
                    {id === 'chat' && <ChatPanel />}
                    {id === 'events' && <EventLogPanel />}
                  </>
                )}
              </div>
            ))}
          </div>
        </div>
      </div>

      {/* Phone tab bar. pad-b-safe sits under the row's own padding so the bar
          keeps its height and merely clears the home indicator underneath.
          data-phone-tabbar lifts toasts clear of it - see tailwind.css. */}
      <div data-phone-tabbar className="md:hidden shrink-0 px-2 pb-2 pad-b-safe pad-x-safe">
        <SmoothTabs
          items={mobileTabs}
          value={tab}
          onChange={selectTab}
          layout="stacked"
          idPrefix="room-tab-mobile"
          panelId={panelId}
          label="Room sections"
        />
      </div>
    </div>
  );
}
