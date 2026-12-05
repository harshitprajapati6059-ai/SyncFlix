import type { Faq } from './types';

/**
 * The /faq page. Grouped so a reader can scan, and so each group can be linked
 * to. Every answer leads with the answer itself: the first sentence must stand
 * alone, because that is the sentence that gets quoted.
 */
export const FAQ_UPDATED = '2026-11-26';

export const FAQ_GROUPS: { id: string; title: string; faqs: Faq[] }[] = [
  {
    id: 'basics',
    title: 'The basics',
    faqs: [
      {
        q: 'What is SyncFlix?',
        a: 'SyncFlix is a free watch party app that keeps video playback in sync for a group of people in different places. When one person plays, pauses or seeks, it happens for everyone in the room. Rooms also include text chat, a video call and an AI assistant.',
      },
      {
        q: 'How does SyncFlix work?',
        a: "Everyone joins the same room and opens the same video in their own browser. SyncFlix sends only timing signals between them, such as play, pause, seek and the current position, and each person's player follows those signals. [How SyncFlix works](/how-it-works) explains it in full.",
      },
      {
        q: 'Is SyncFlix free?',
        a: 'Yes. Rooms, sync, chat, video calls, file streaming and SyncFlix AI are all free.',
      },
      {
        q: 'Do I need to create an account?',
        a: 'No. You choose a display name and either create a room or join one with a 6-character code. There is no email, password or profile.',
      },
      {
        q: 'How many people can join a room?',
        a: 'A room is open to anyone with its code, so a group of friends or a family can all join the same room. Rooms are designed for small groups watching together rather than large public audiences.',
      },
    ],
  },
  {
    id: 'platforms',
    title: 'Platforms and devices',
    faqs: [
      {
        q: 'Which streaming services does SyncFlix support?',
        a: 'SyncFlix supports [Netflix](/watch-together/netflix), [YouTube](/watch-together/youtube) and [Prime Video](/watch-together/prime-video), plus [video files from your own computer](/features/local-file-streaming).',
      },
      {
        q: 'Which browsers does SyncFlix work in?',
        a: 'The room works in any modern browser, including on phones. The SyncFlix extension, which is needed for Netflix and Prime Video, works in desktop Chrome (version 114 or newer), Brave and Edge.',
      },
      {
        q: 'Does SyncFlix work on iPhone and Android?',
        a: "Yes, in the phone's browser with no app. On mobile you can chat, join the call, and watch YouTube or a shared video file in sync. Netflix and Prime Video sync needs a desktop browser. See [watch parties on a phone](/solutions/watch-party-on-phone).",
      },
      {
        q: 'Does SyncFlix work on a smart TV?',
        a: 'Not directly. SyncFlix runs in a web browser, so the usual approach is to use a laptop and connect it to the TV with a cable or screen mirroring.',
      },
      {
        q: 'Does everyone need their own Netflix or Prime Video subscription?',
        a: 'Yes. Each viewer plays the title from their own account in their own browser. SyncFlix never streams or shares the video; it only synchronizes the players.',
      },
    ],
  },
  {
    id: 'extension',
    title: 'The browser extension',
    faqs: [
      {
        q: 'Do I need the SyncFlix extension?',
        a: 'Only for Netflix, Prime Video, or syncing a regular youtube.com tab. YouTube links and your own video files play inside the room with nothing installed.',
      },
      {
        q: 'How do I install the extension?',
        a: 'Download the zip from the SyncFlix site, unzip it, open your browser\'s extensions page, turn on Developer mode and choose "Load unpacked". The [install guide](/guides/install-syncflix-extension) has every step.',
      },
      {
        q: 'What permissions does the extension need?',
        a: 'One permission, storage, which it uses to remember your room. It runs only on SyncFlix and on the supported video sites, and it does not capture or transmit video.',
      },
      {
        q: 'What is watch mode?',
        a: "Watch mode docks your room's call, chat and reactions in a sidebar beside the video player, so you do not switch tabs. See [watch mode](/features/watch-mode-sidebar).",
      },
    ],
  },
  {
    id: 'sync',
    title: 'Sync and playback',
    faqs: [
      {
        q: 'Who controls playback in a room?',
        a: 'By default anyone can play, pause or seek for everyone. The host can turn on "Host controls only" so that only the host moves the room.',
      },
      {
        q: 'What happens if someone buffers or falls behind?',
        a: "They are caught up automatically. The host's position is checked every two seconds and each viewer's player corrects any gap. See [real-time sync](/features/real-time-sync).",
      },
      {
        q: 'Can I pause for a break without stopping everyone by surprise?',
        a: 'Yes. Tap BRB and the room pauses and shows that it is waiting for you; when you return everyone gets a 3-2-1 countdown. See [BRB](/features/brb-pause).',
      },
      {
        q: 'Why is my room not syncing?',
        a: 'Usually the extension is not connected, someone is in a different room, or people have different videos open. The [troubleshooting checklist](/guides/fix-out-of-sync-playback) covers each case.',
      },
      {
        q: 'Can people join after the video has started?',
        a: "Yes. A late joiner is moved to the room's current position as soon as they open the same video.",
      },
    ],
  },
  {
    id: 'privacy',
    title: 'Privacy and safety',
    faqs: [
      {
        q: 'Does SyncFlix stream, store or redistribute video?',
        a: "No. For streaming services each viewer plays the video from the service itself. For local files, the file goes directly from the host's browser to each viewer's browser and is not uploaded to or stored by SyncFlix.",
      },
      {
        q: 'Is using SyncFlix with Netflix allowed?',
        a: 'SyncFlix does not share accounts or video: every viewer watches through their own subscription and only playback timing is synchronized. You remain responsible for following the terms of the services you use.',
      },
      {
        q: 'Who can join my room?',
        a: 'Anyone who has the room code or invite link. Share it only with the people you want in the room; the user list always shows who is present.',
      },
      {
        q: 'What does SyncFlix AI see?',
        a: 'Only what is sent when someone asks it something: the question, the title and position being watched, display names in the room and the last few chat messages. It cannot see the video or hear the call. See [SyncFlix AI](/features/ai-co-watcher).',
      },
    ],
  },
];
