import type { ContentPage } from './types';

const UPDATED = '2026-11-26';

/**
 * Step-by-step guides. The first `steps` block of each is also published as
 * HowTo structured data, so keep it the main procedure of the page.
 */
export const GUIDES: ContentPage[] = [
  {
    collection: 'guides',
    slug: 'host-a-watch-party',
    metaTitle: 'How to Host a Watch Party Online (Step by Step)',
    description:
      'A step-by-step guide to hosting an online watch party with SyncFlix: create a room, invite friends, pick a video and keep everyone in sync.',
    h1: 'How to host a watch party online',
    answer:
      'To host a watch party online: create a SyncFlix room, send the invite link to your friends, have everyone open the same video, and press play. Playback is synchronized for the whole room, and chat and a video call are built in. Setup takes about a minute.',
    keyFacts: [
      'About one minute to set up',
      'Free, no accounts',
      'Works for Netflix, YouTube, Prime Video and files',
      'Chat and video call included',
    ],
    sections: [
      {
        heading: 'Step-by-step: hosting your first watch party',
        blocks: [
          {
            type: 'steps',
            items: [
              {
                title: 'Create a room',
                text: 'Open [Create a room](/start), type a display name and create the room. You are now the host and have a 6-character room code.',
              },
              {
                title: 'Invite your friends',
                text: 'Use the invite button to copy the room link and send it in your group chat. Anyone who opens it lands on the join screen with the code filled in.',
              },
              {
                title: 'Choose what to watch',
                text: 'For YouTube, paste the video link into the room. For Netflix or Prime Video, open the title in another tab. For a file on your computer, pick it in the room.',
              },
              {
                title: 'Check everyone is ready',
                text: 'The user list shows each person and whether they are in sync, connecting or drifting. For Netflix and Prime Video, each viewer needs the extension and the same title open.',
              },
              {
                title: 'Start the call if you want one',
                text: 'Join the video call from the room. Cameras and microphones are optional and can be muted individually.',
              },
              {
                title: 'Press play',
                text: 'Playback starts for everyone. Pausing and seeking apply to the whole room.',
              },
            ],
          },
        ],
      },
      {
        heading: 'What does each source need?',
        blocks: [
          {
            type: 'table',
            head: ['Source', 'What viewers need', 'Works on phones'],
            rows: [
              ['YouTube link', 'Nothing', 'Yes'],
              ['Your own video file', 'Nothing', 'Yes'],
              ['Netflix', 'Extension and their own Netflix account', 'No'],
              ['Prime Video', 'Extension and their own Prime Video access', 'No'],
            ],
          },
        ],
      },
      {
        heading: 'Host settings worth knowing',
        blocks: [
          {
            type: 'list',
            items: [
              'Host controls only: switch this on if you want only your play, pause and seek to move the room. Off, anyone can control playback.',
              '[BRB](/features/brb-pause): anyone can pause for a break; as host you can resume without waiting.',
              '[Watch mode](/features/watch-mode-sidebar): move the call and chat into a sidebar beside the video.',
              '[SyncFlix AI](/features/ai-co-watcher): type @ai in chat to ask for a recommendation when nobody can decide.',
            ],
          },
        ],
      },
      {
        heading: 'A two-minute checklist before guests arrive',
        blocks: [
          {
            type: 'list',
            items: [
              'Send the [extension install guide](/guides/install-syncflix-extension) ahead of time if you are watching Netflix or Prime Video.',
              'Confirm the title is available to everyone, especially across countries.',
              'Suggest headphones to avoid echo on the call.',
              'Open the room a few minutes early so latecomers have somewhere to land.',
            ],
          },
        ],
      },
    ],
    faqs: [
      {
        q: 'How many steps does a guest have to take?',
        a: 'Two: open the invite link and type a display name. For Netflix or Prime Video they also install the extension once.',
      },
      {
        q: 'What happens if the host leaves?',
        a: 'The room carries on. Another person in the room becomes the host automatically, and a host can also hand the role to someone else before leaving.',
      },
      {
        q: 'Can someone join halfway through?',
        a: "Yes. A late joiner opens the same video and is moved to the room's current position automatically.",
      },
    ],
    related: [
      '/guides/install-syncflix-extension',
      '/guides/fix-out-of-sync-playback',
      '/solutions/long-distance-movie-night',
      '/features/real-time-sync',
    ],
    updated: UPDATED,
    card: {
      title: 'Host a watch party',
      blurb: 'From empty room to pressing play, in six steps.',
    },
  },
  {
    collection: 'guides',
    slug: 'install-syncflix-extension',
    metaTitle: 'How to Install the SyncFlix Extension (Chrome, Edge, Brave)',
    description:
      'Install the SyncFlix browser extension in Chrome, Edge or Brave in about two minutes to sync Netflix, Prime Video and YouTube tabs.',
    h1: 'How to install the SyncFlix extension',
    answer:
      'Download the SyncFlix extension zip from the SyncFlix site, unzip it, open your browser\'s extensions page, turn on Developer mode, click "Load unpacked" and choose the unzipped folder. It takes about two minutes and works in Chrome, Brave and Edge on a computer.',
    keyFacts: [
      'Chrome 114 or newer, Brave or Edge',
      'Desktop only',
      'About two minutes',
      'Needed for Netflix and Prime Video sync',
    ],
    sections: [
      {
        heading: 'Installation steps',
        blocks: [
          {
            type: 'steps',
            items: [
              {
                title: 'Download the extension',
                text: 'Download syncflix-extension.zip from the [SyncFlix home page](/#extension) or from the install prompt inside any room.',
              },
              {
                title: 'Unzip the file',
                text: 'Extract the zip and put the folder somewhere permanent such as Documents. The browser runs the extension from that folder, so deleting it removes the extension.',
              },
              {
                title: 'Open the extensions page',
                text: 'Type chrome://extensions in the address bar. In Brave it is brave://extensions and in Edge it is edge://extensions.',
              },
              {
                title: 'Turn on Developer mode',
                text: 'Use the "Developer mode" switch in the top right corner of the extensions page.',
              },
              {
                title: 'Load the extension',
                text: 'Click "Load unpacked" and select the unzipped folder, the one with manifest.json directly inside it. Pin the SyncFlix icon from the puzzle-piece menu so it stays visible.',
              },
              {
                title: 'Refresh your tabs',
                text: 'Refresh the SyncFlix room and any Netflix, Prime Video or YouTube tab that was already open. The extension only reaches tabs loaded after it was installed.',
              },
            ],
          },
        ],
      },
      {
        heading: 'How do I know it is working?',
        blocks: [
          {
            type: 'p',
            text: 'Click the SyncFlix icon in the toolbar. With a room open and a supported video tab open, it says "Connected" and names the platform it found. If it says "Waiting for video", open your video in a tab or refresh the tab that already has it.',
          },
        ],
      },
      {
        heading: 'Why does it need Developer mode?',
        blocks: [
          {
            type: 'p',
            text: 'The extension is currently distributed as a download from the SyncFlix site rather than through a browser store. Browsers only load extensions from a folder when Developer mode is on. The extension asks for a single permission, storage, and runs only on SyncFlix and on the supported video sites.',
          },
        ],
      },
      {
        heading: 'What does the extension do?',
        blocks: [
          {
            type: 'p',
            text: 'It connects your SyncFlix room to the video player in your Netflix, Prime Video or YouTube tab. When the room says play, pause or seek, it applies that to the player; when you press a control, it tells the room. It never captures or sends the video itself. More detail is on [how SyncFlix works](/how-it-works).',
          },
        ],
      },
      {
        heading: 'How do I update it?',
        blocks: [
          {
            type: 'p',
            text: 'When a newer version is available, the room tells you. Download the new zip, replace the contents of your extension folder, and press the reload icon on the SyncFlix card on the extensions page.',
          },
        ],
      },
    ],
    faqs: [
      {
        q: 'Can I install the extension on my phone?',
        a: 'No. Mobile browsers do not run desktop extensions. On a phone you can still watch YouTube and shared files in the room; see [watch parties on a phone](/solutions/watch-party-on-phone).',
      },
      {
        q: 'Do I need the extension for YouTube?',
        a: 'No. YouTube can play inside the room without it. The extension is only needed if you want to sync a normal youtube.com tab or use watch mode.',
      },
      {
        q: 'I use two browsers. Do I install it twice?',
        a: 'Yes. Extensions are installed per browser, so add it to each browser you watch in.',
      },
      {
        q: 'The browser warns me about Developer mode extensions. Is that expected?',
        a: 'Yes. Browsers show that notice for any extension loaded from a folder. You can dismiss it.',
      },
    ],
    related: [
      '/watch-together/netflix',
      '/watch-together/prime-video',
      '/features/watch-mode-sidebar',
      '/guides/fix-out-of-sync-playback',
    ],
    updated: UPDATED,
    card: {
      title: 'Install the extension',
      blurb: 'Six steps for Chrome, Brave and Edge.',
    },
  },
  {
    collection: 'guides',
    slug: 'fix-out-of-sync-playback',
    metaTitle: 'Watch Party Out of Sync? How to Fix It',
    description:
      'A quick checklist for fixing a watch party that is out of sync or not syncing at all: extension, room code, same video, and connection.',
    h1: 'Watch party out of sync? A four-point checklist',
    answer:
      'Sync needs three things to be true for every person at once: the SyncFlix extension says "Connected" (for Netflix, Prime Video or a YouTube tab), everyone is in the same room, and everyone has the same video open. Check those in order and most sync problems are solved in under a minute.',
    keyFacts: [
      'Extension shows "Connected"',
      'Same room code for everyone',
      'Same video for everyone',
      'Refresh tabs after installing',
    ],
    sections: [
      {
        heading: 'The checklist',
        blocks: [
          {
            type: 'steps',
            items: [
              {
                title: 'Check the extension says "Connected"',
                text: 'Click the SyncFlix icon in your toolbar. If it says "Waiting for video", open your video in a tab or refresh the tab that already has it.',
              },
              {
                title: 'Check everyone is in the same room',
                text: 'Compare the room code at the top of the room page. Someone in a different room will never receive your play or pause.',
              },
              {
                title: 'Check everyone has the same video open',
                text: 'Same YouTube video, same Netflix episode, same Prime Video title. On different videos, sync stays off on purpose so it does not disturb your playback.',
              },
              {
                title: 'Press play again',
                text: 'Once all three are true, play, pause and seek apply to everyone and anyone behind is caught up automatically.',
              },
            ],
          },
          {
            type: 'note',
            text: 'Not sure you are on the host\'s video? Open the extension popup. If the host is watching something else it shows an "Open host\'s video" button that takes you straight there.',
          },
        ],
      },
      {
        heading: 'One person is a few seconds behind',
        blocks: [
          {
            type: 'p',
            text: "Give it a moment. The host's position is sent every two seconds and a viewer who is behind is corrected automatically. If someone stays behind, their connection is probably buffering faster than it can recover; lowering their video quality usually settles it.",
          },
        ],
      },
      {
        heading: 'Nothing happens when the host presses play',
        blocks: [
          {
            type: 'list',
            items: [
              'The viewer installed the extension but did not refresh the video tab afterwards.',
              'The viewer has the extension in a different browser from the one they are watching in.',
              'The video tab was opened before joining the room; refresh it.',
              'An ad is playing for that viewer. Sync pauses for the ad break and resumes after it.',
            ],
          },
        ],
      },
      {
        heading: 'Viewers cannot control playback',
        blocks: [
          {
            type: 'p',
            text: 'The host has probably switched on "Host controls only". With it on, only the host\'s play, pause and seek move the room. Viewers can still pause for a break with [BRB](/features/brb-pause).',
          },
        ],
      },
      {
        heading: 'The room keeps disconnecting',
        blocks: [
          {
            type: 'p',
            text: 'The room shows a connection indicator. On an unstable network it reconnects by itself and re-syncs to the host. If it does not recover, reloading the room page rejoins you with the same name.',
          },
        ],
      },
    ],
    faqs: [
      {
        q: 'Why does sync stop when I open a different video?',
        a: 'By design. If you are not on the same video as the host, SyncFlix leaves your player alone rather than pausing or seeking something unrelated.',
      },
      {
        q: 'Do I need to refresh after installing the extension?',
        a: 'Yes. Refresh the room and any video tabs that were already open, because the extension only attaches to tabs loaded after installation.',
      },
      {
        q: 'Does everyone need the extension?',
        a: 'Everyone who wants Netflix, Prime Video or a regular YouTube tab synced does. YouTube links and video files played inside the room need no extension.',
      },
    ],
    related: [
      '/guides/install-syncflix-extension',
      '/features/real-time-sync',
      '/solutions/videos-out-of-sync',
      '/faq',
    ],
    updated: UPDATED,
    card: {
      title: 'Fix sync problems',
      blurb: 'The four checks that solve almost every out-of-sync room.',
    },
  },
];
