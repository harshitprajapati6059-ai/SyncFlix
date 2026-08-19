import React from 'react';
import RoomConnecting from './components/RoomConnecting';

/**
 * The room page is the heaviest screen in the app - realtime, WebRTC, chat and
 * the extension bridge all mount with it - so it is the one where the gap
 * between the click and the first paint is longest.
 *
 * This is the same panel the page itself shows while the realtime channel comes
 * up, so the wait for the route and the wait for the connection read as one
 * continuous "connecting" rather than as a stall followed by a screen change.
 */
export default function RoomPageLoading() {
  return <RoomConnecting />;
}
