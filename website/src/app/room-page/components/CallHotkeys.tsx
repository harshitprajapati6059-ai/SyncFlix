'use client';

/**
 * The call's keyboard, mounted once at room level.
 *
 * Room level rather than on the call panel because the panel is unmounted the
 * moment you open Users or Chat, and "I switched to the chat and now Ctrl+D
 * does nothing" is exactly the case the shortcut exists for. The call does not
 * stop when you look away from it, so neither does its keyboard.
 *
 * Touch devices get nothing: they have no keyboard attached most of the time,
 * and holding Space to talk is not a gesture a phone has.
 */

import { useRoom } from '@/context/RoomContext';
import { useCallHotkeys } from '@/hooks/useCallHotkeys';
import { useIsTouchDevice } from '@/hooks/useMediaQuery';

export default function CallHotkeys({
  /** See useCallHotkeys - the docked sidebar declines Space, which the player under it owns. */
  pushToTalk = true,
}: {
  pushToTalk?: boolean;
} = {}) {
  const { videoCallState, toggleMic, toggleCamera } = useRoom();
  const isTouchDevice = useIsTouchDevice();

  useCallHotkeys({
    enabled: videoCallState.inCall && !isTouchDevice,
    micOn: videoCallState.micOn,
    toggleMic,
    toggleCamera,
    pushToTalk,
  });

  return null;
}
