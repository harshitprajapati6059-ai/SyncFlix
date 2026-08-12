'use client';

/**
 * Every remote participant's audio, in one place that never unmounts.
 *
 * The call tiles used to carry the sound: each <video> played its peer's stream,
 * so hearing the room depended on the video tab being the one currently open.
 * Clicking Users or Chat unmounted the whole grid and the call went silent -
 * still connected on the wire, but indistinguishable from having been hung up
 * on. Picture-in-picture had the mirror-image problem: two surfaces rendering
 * the same stream meant every voice played twice.
 *
 * Mounting the audio once at room level (see RoomPageContent.tsx) settles both.
 * Tiles are muted everywhere and are purely a picture; these elements are the
 * single output for the call and stay alive for as long as you're in it, no
 * matter which tab is open or where the video is being drawn.
 */

import React, { useEffect, useRef } from 'react';
import { useRoom } from '@/context/RoomContext';

function RemoteAudio({ stream, muted }: { stream: MediaStream; muted: boolean }) {
  const ref = useRef<HTMLAudioElement>(null);

  // Same shape as the tiles' attach helper: a srcObject assigned from script is
  // routinely left paused despite `autoPlay`, and the first play() can land
  // before there is anything to play - so try again once metadata arrives.
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    el.srcObject = stream;
    const play = () => {
      void el.play().catch(() => {});
    };
    play();
    el.addEventListener('loadedmetadata', play);
    return () => el.removeEventListener('loadedmetadata', play);
  }, [stream]);

  // Muting one person is a decision about your own speakers, so it's applied to
  // the element rather than their track - which is shared with every surface
  // rendering them and would silence them for real.
  useEffect(() => {
    if (ref.current) ref.current.muted = muted;
  }, [muted]);

  return <audio ref={ref} autoPlay />;
}

export default function CallAudio() {
  const { users, currentUser, remoteStreams, mutedUserIds, videoCallState } = useRoom();

  if (!videoCallState.inCall) return null;

  return (
    <>
      {users
        .filter((u) => u.inCall && u.userId !== currentUser?.userId && remoteStreams[u.userId])
        .map((u) => (
          <RemoteAudio
            key={`call-audio-${u.userId}`}
            stream={remoteStreams[u.userId]}
            muted={mutedUserIds.includes(u.userId)}
          />
        ))}
    </>
  );
}
