import type { StandalonePage } from './types';

/** /how-it-works - the plain-language explanation of the whole product. */
export const HOW_IT_WORKS: StandalonePage = {
  metaTitle: 'How SyncFlix Works: Synced Watch Parties Explained',
  description:
    'How SyncFlix keeps a watch party in sync: rooms, timing signals, the browser extension and what is never sent. A plain-language explanation.',
  h1: 'How SyncFlix works',
  answer:
    "SyncFlix synchronizes playback rather than streaming video. Everyone joins a room and plays the same title in their own browser. SyncFlix passes small timing signals between them, such as play, pause, seek and current position, and each person's player follows, so the whole room stays on the same moment.",
  keyFacts: [
    'Syncs players; never streams the video',
    'Rooms joined by a 6-character code',
    'Extension controls Netflix, Prime Video and YouTube tabs',
    'YouTube and local files play inside the room',
  ],
  sections: [
    {
      heading: 'The three parts of SyncFlix',
      blocks: [
        {
          type: 'table',
          head: ['Part', 'What it does'],
          rows: [
            [
              'The room',
              'A web page that holds the people, the chat, the call and the shared playback state.',
            ],
            [
              'The realtime channel',
              'Carries small messages between everyone in the room the instant they are sent.',
            ],
            [
              'The player',
              'Whatever is actually showing the video: a streaming tab driven by the extension, or a player inside the room.',
            ],
          ],
        },
      ],
    },
    {
      heading: 'What happens when someone presses play?',
      blocks: [
        {
          type: 'steps',
          items: [
            {
              title: 'The action is noticed',
              text: 'The player reports that you pressed play, paused or jumped to a new position.',
            },
            {
              title: 'A timing message is sent',
              text: 'The room broadcasts a message saying what happened and at what position in the video. It is a few dozen bytes.',
            },
            {
              title: 'Every other player applies it',
              text: "Each viewer's own player performs the same action at the same position.",
            },
            {
              title: 'The host keeps everyone honest',
              text: "Every two seconds the host's position is sent again, and any player that has drifted corrects itself.",
            },
          ],
        },
        {
          type: 'p',
          text: 'The correction step is what separates this from pressing play at the same time. It is described in detail under [real-time sync](/features/real-time-sync).',
        },
      ],
    },
    {
      heading: 'What does the browser extension do?',
      blocks: [
        {
          type: 'p',
          text: "A web page is not allowed to control a video on another site. The SyncFlix extension is the bridge: it sits in your Netflix, Prime Video or YouTube tab, applies the room's play, pause and seek to that page's own player, and reports your actions back to the room. It can also dock the room beside the video as a [sidebar](/features/watch-mode-sidebar).",
        },
        {
          type: 'p',
          text: 'It runs in desktop Chrome, Brave and Edge. See the [install guide](/guides/install-syncflix-extension).',
        },
      ],
    },
    {
      heading: 'What works without the extension?',
      blocks: [
        {
          type: 'list',
          items: [
            '[YouTube](/watch-together/youtube): paste a link and it plays inside the room, on desktop and phones.',
            '[Your own video files](/features/local-file-streaming): the host picks a file and it is sent directly, browser to browser.',
            'Chat, the video call, BRB and SyncFlix AI.',
          ],
        },
      ],
    },
    {
      heading: 'What is sent, and what is never sent?',
      blocks: [
        {
          type: 'table',
          head: ['Sent between people in the room', 'Never sent'],
          rows: [
            [
              'Play, pause, seek and position',
              'Video or audio from Netflix, Prime Video or YouTube',
            ],
            ['Display names and who is present', 'Your streaming account or password'],
            ['Chat messages and reactions', 'Your browsing outside supported video sites'],
            ['Call audio and video, if you join the call', 'Local files to any SyncFlix server'],
          ],
        },
        {
          type: 'p',
          text: 'Because each viewer plays the title from the service itself, each viewer needs their own access to it. That is the trade-off that keeps picture quality intact and avoids the [black screen that screen sharing produces](/solutions/screen-share-black-screen).',
        },
      ],
    },
    {
      heading: 'How do calls and file streaming connect?',
      blocks: [
        {
          type: 'p',
          text: "Both use WebRTC, the browser's built-in technology for direct, encrypted connections between two devices. The call sends camera and microphone that way, and file streaming sends pieces of the host's file that way. When two networks cannot reach each other directly, a relay passes the encrypted data along.",
        },
      ],
    },
  ],
  faqs: [
    {
      q: 'Does SyncFlix host or stream movies?',
      a: "No. SyncFlix has no video library and does not relay streams. It synchronizes playback of video that each viewer plays from the original service or from the host's own file.",
    },
    {
      q: 'Why does everyone need their own subscription?',
      a: 'Because every viewer is watching through the streaming service directly. SyncFlix only tells each player when to play, pause and where to seek.',
    },
    {
      q: 'Is there a delay between viewers?',
      a: 'Timing messages arrive almost immediately, and the two-second position check corrects whatever small difference remains.',
    },
    {
      q: 'What happens if the host leaves?',
      a: 'Another person in the room becomes the host automatically, so playback keeps a single clock.',
    },
  ],
  related: [
    '/features/real-time-sync',
    '/guides/host-a-watch-party',
    '/guides/install-syncflix-extension',
    '/faq',
  ],
  updated: '2026-11-26',
  card: {
    title: 'How SyncFlix works',
    blurb: 'Rooms, timing signals and the extension, explained plainly.',
  },
};
