'use client';

/**
 * Layout for the docked panel: a header, three tabs, and whatever the tab
 * shows - all of it the room page's own components, sized for a column rather
 * than a window.
 *
 * What's deliberately absent: the playback panel and the event log (the video
 * itself is right there, a few hundred pixels to the left, and a log needs
 * width), the in-page player (the streaming page *is* the player), and
 * picture-in-picture (this panel is already the floating surface PiP exists to
 * provide - CallControls hides that button by itself when no PiP provider is
 * above it).
 */

import React, { useCallback, useEffect, useState } from 'react';
import { PanelRightClose, X } from 'lucide-react';
import SyncLogo from '@/components/ui/SyncLogo';
import ConnectionDot from '@/components/ui/ConnectionDot';
import ChatPanel from '@/app/room-page/components/ChatPanel';
import UsersPanel from '@/app/room-page/components/UserPanel';
import VideoCallPanel from '@/app/room-page/components/VideoCallPanel';
import { useRoom } from '@/context/RoomContext';
import { HoldBar } from '@/components/HoldBar';
import { useChatNotifications } from '@/hooks/useChatNotifications';
import {
  collapseSidebar,
  closeSidebar,
  onSidebarVisibility,
  reportSidebarUnread,
} from '@/services/sidebarFrame';
import { useKeyboardViewport } from '@/hooks/useKeyboardViewport';

type Tab = 'call' | 'chat' | 'people';

const TABS: { id: Tab; label: string }[] = [
  { id: 'call', label: 'Call' },
  { id: 'chat', label: 'Chat' },
  { id: 'people', label: 'People' },
];

export default function CompanionLayout() {
  const [tab, setTab] = useState<Tab>('call');
  const { room, connectionStatus, videoCallState, users, leaveRoom } = useRoom();
  useKeyboardViewport();

  // Whether the panel is on screen, or collapsed to its pill. Only the
  // extension knows - see onSidebarVisibility.
  const [panelVisible, setPanelVisible] = useState(true);
  useEffect(() => onSidebarVisibility(setPanelVisible), []);

  const openChat = useCallback(() => setTab('chat'), []);
  const { unreadCount, unreadMentions } = useChatNotifications({
    chatOpen: tab === 'chat',
    onOpenChat: openChat,
    surfaceVisible: panelVisible,
  });

  // The pill a collapsed panel leaves behind shows this count; it is the only
  // sign of the room on screen while the panel is away.
  useEffect(() => {
    reportSidebarUnread(unreadCount, unreadMentions);
  }, [unreadCount, unreadMentions]);

  // Closing the panel is leaving: the frame is torn down with it, so the room
  // is told on the way out rather than being left to time the presence out.
  const handleClose = useCallback(() => {
    leaveRoom();
    closeSidebar(true);
  }, [leaveRoom]);

  const peopleCount = users.length;

  const tabBadge = (id: Tab) => {
    if (id === 'call' && videoCallState.inCall) {
      return <span className="h-1.5 w-1.5 rounded-full bg-primary" />;
    }
    if (id === 'chat' && unreadCount > 0) {
      return (
        <span
          className={`min-w-[16px] h-4 px-1 rounded-full text-[9px] font-bold leading-4 text-center font-mono-data ${
            unreadMentions > 0
              ? 'bg-[var(--status-warning)] text-background'
              : 'bg-primary text-primary-foreground'
          }`}
        >
          {unreadCount > 9 ? '9+' : unreadCount}
        </span>
      );
    }
    if (id === 'people' && peopleCount > 0) {
      return (
        <span className="text-[10px] font-mono-data text-muted-foreground">{peopleCount}</span>
      );
    }
    return null;
  };

  return (
    <div
      data-companion-panel
      className="app-viewport flex flex-col bg-background text-foreground overflow-hidden"
    >
      <header className="flex items-center gap-2 px-3 py-2.5 border-b border-border bg-card shrink-0">
        <SyncLogo size={20} />
        <code className="font-mono text-xs font-semibold tracking-widest bg-muted px-1.5 py-0.5 rounded">
          {room?.code ?? '------'}
        </code>
        <ConnectionDot status={connectionStatus} />

        <div className="flex-1" />

        <button
          onClick={collapseSidebar}
          title="Hide the sidebar - you stay in the call"
          aria-label="Hide sidebar"
          className="w-7 h-7 rounded-md inline-flex items-center justify-center text-muted-foreground hover:text-foreground hover:bg-muted transition-colors"
        >
          <PanelRightClose size={14} />
        </button>
        <button
          onClick={handleClose}
          title="Leave the room and close the sidebar"
          aria-label="Leave room"
          className="w-7 h-7 rounded-md inline-flex items-center justify-center text-muted-foreground hover:text-[var(--status-error)] hover:bg-muted transition-colors"
        >
          <X size={14} />
        </button>
      </header>

      <nav className="flex border-b border-border shrink-0">
        {TABS.map((t) => (
          <button
            key={t.id}
            onClick={() => setTab(t.id)}
            className={`flex-1 inline-flex items-center justify-center gap-1.5 py-2.5 text-xs font-semibold transition-all duration-150 border-b-2 ${
              tab === t.id
                ? 'border-primary text-primary'
                : 'border-transparent text-muted-foreground hover:text-foreground'
            }`}
          >
            {t.label}
            {tabBadge(t.id)}
          </button>
        ))}
      </nav>

      {/* In the flow, under the tabs: floating, it sat on top of them for as
          long as someone was away. See HoldBar's `inline`. */}
      <HoldBar inline />

      <div className="flex-1 min-h-0 overflow-hidden">
        {tab === 'call' && <VideoCallPanel docked />}
        {tab === 'chat' && <ChatPanel />}
        {tab === 'people' && <UsersPanel />}
      </div>
    </div>
  );
}
