import type { ContentPage } from './types';

const UPDATED = '2026-11-26';

export const PLATFORMS: ContentPage[] = [
  {
    collection: 'watch-together',
    slug: 'netflix',
    metaTitle: 'Watch Netflix Together Online in Sync',
    description:
      'Host a free Netflix watch party with SyncFlix: playback stays in sync for everyone, with video call and chat beside the show. No SyncFlix account.',
    h1: 'Watch Netflix together, in sync, from anywhere',
    answer:
      'To watch Netflix together online, create a free SyncFlix room, share the 6-character code, and have everyone open the same Netflix title in their own browser with the SyncFlix extension installed. Play, pause and seek then happen for the whole room at once.',
    keyFacts: [
      'Free, no SyncFlix account',
      'Each person uses their own Netflix subscription',
      'Desktop Chrome, Brave or Edge with the extension',
      'Video call and chat included',
    ],
    sections: [
      {
        heading: 'How do I start a Netflix watch party?',
        blocks: [
          {
            type: 'steps',
            items: [
              {
                title: 'Install the SyncFlix extension',
                text: 'Everyone who wants Netflix synced installs it once. The [install guide](/guides/install-syncflix-extension) takes about two minutes.',
              },
              {
                title: 'Create a room',
                text: 'Go to [Create a room](/start), pick a display name, and you get a 6-character room code and an invite link.',
              },
              {
                title: 'Share the code',
                text: 'Send the link or the code to your friends. They join from their own browser; nobody signs up for anything.',
              },
              {
                title: 'Open the same title on Netflix',
                text: 'Each person opens the same film or episode on netflix.com in another tab. The extension popup should say "Connected".',
              },
              {
                title: 'Press play',
                text: 'Playback now follows the room. Pause to grab a drink and it pauses for everyone.',
              },
            ],
          },
        ],
      },
      {
        heading: 'Does everyone need a Netflix account?',
        blocks: [
          {
            type: 'p',
            text: "Yes. Every viewer plays the title from Netflix in their own browser, signed in to a Netflix account that can play it. SyncFlix does not stream, record or share Netflix video. It only synchronizes when each person's own player plays, pauses and seeks.",
          },
          {
            type: 'p',
            text: 'This is also why the picture stays sharp. Screen sharing Netflix usually shows a black rectangle or a blurry, stuttering copy; see [why screen sharing fails](/solutions/screen-share-black-screen).',
          },
        ],
      },
      {
        heading: 'What do we get besides sync?',
        blocks: [
          {
            type: 'list',
            items: [
              '[Video calls and chat](/features/video-chat) in the same room.',
              '[Watch mode](/features/watch-mode-sidebar), which docks the call and chat beside the Netflix player.',
              '[BRB](/features/brb-pause), which pauses for everyone and resumes on a shared countdown.',
              '[SyncFlix AI](/features/ai-co-watcher) for "who is that actor?" questions.',
            ],
          },
        ],
      },
      {
        heading: 'What should I know before movie night?',
        blocks: [
          {
            type: 'list',
            items: [
              'Netflix sync needs a desktop browser: Chrome, Brave or Edge. Phones can join the room, chat and call, but cannot sync the Netflix app.',
              "A title has to be available in each viewer's Netflix region for them to play it.",
              'If Netflix shows an ad break to one viewer, SyncFlix waits for it to finish and then catches that viewer up.',
            ],
          },
        ],
      },
    ],
    faqs: [
      {
        q: 'Is a SyncFlix Netflix watch party free?',
        a: 'Yes. SyncFlix is free and needs no account. You only need your normal Netflix subscription.',
      },
      {
        q: 'Can we watch Netflix together if we live in different countries?',
        a: "Yes, as long as the title is available on Netflix in each person's country. Sync works across any distance.",
      },
      {
        q: 'Does SyncFlix work with the Netflix mobile or TV app?',
        a: 'No. Netflix sync works in a desktop browser with the SyncFlix extension. A phone can still join the room for chat and the call.',
      },
      {
        q: 'Can I share my Netflix screen instead?',
        a: "Screen sharing protected video usually produces a black screen, and when it does work the quality and timing are poor. Syncing each person's own player avoids both problems.",
      },
    ],
    related: [
      '/guides/install-syncflix-extension',
      '/solutions/screen-share-black-screen',
      '/watch-together/prime-video',
      '/solutions/long-distance-movie-night',
    ],
    updated: UPDATED,
    card: {
      title: 'Netflix',
      blurb: "Sync Netflix films and series across everyone's own account.",
    },
  },
  {
    collection: 'watch-together',
    slug: 'youtube',
    metaTitle: 'Watch YouTube Together in Sync, Free',
    description:
      'Watch YouTube videos together in real time with SyncFlix. Works on desktop and phones, with chat and video call. No account, no install needed.',
    h1: 'Watch YouTube together, on desktop or phone',
    answer:
      'To watch YouTube together, create a free SyncFlix room, share the code, and paste a YouTube link. The video plays inside the room for everyone in sync, on desktop and on phones, with nothing to install. With the extension you can also sync a regular youtube.com tab.',
    keyFacts: [
      'Works without installing anything',
      'Works on phone browsers',
      'No account or sign-up',
      'Chat and video call included',
    ],
    sections: [
      {
        heading: 'How do I start a YouTube watch party?',
        blocks: [
          {
            type: 'steps',
            items: [
              {
                title: 'Create a room',
                text: 'Open [Create a room](/start), choose a display name and you are in.',
              },
              {
                title: 'Invite people',
                text: 'Share the invite link or the 6-character code. Friends can join from a laptop, phone or tablet.',
              },
              {
                title: 'Add a YouTube video',
                text: 'Paste the YouTube link in the room. It loads for everyone.',
              },
              {
                title: 'Press play',
                text: 'Play, pause and seek are mirrored to the whole room, and anyone who buffers is caught up automatically.',
              },
            ],
          },
        ],
      },
      {
        heading: 'Two ways to play YouTube in SyncFlix',
        blocks: [
          {
            type: 'table',
            head: ['', 'In-room player', 'Extension on youtube.com'],
            rows: [
              ['Install needed', 'None', 'SyncFlix extension'],
              ['Works on phones', 'Yes', 'No'],
              ['Where the video plays', 'Inside the SyncFlix room', 'Your normal YouTube tab'],
              ['Watch mode sidebar', 'Not needed', 'Yes'],
            ],
          },
          {
            type: 'p',
            text: 'Most groups use the in-room player because nobody has to install anything. The extension route suits people who prefer the full YouTube page with the [watch mode sidebar](/features/watch-mode-sidebar) beside it.',
          },
        ],
      },
      {
        heading: 'What is it good for?',
        blocks: [
          {
            type: 'list',
            items: [
              'Music videos and listening sessions with friends.',
              'Following a tutorial, lecture or study video as a group.',
              'Watching a premiere, trailer or match highlights and reacting at the same moment.',
              'Showing family a video while you are all on the built-in call.',
            ],
          },
        ],
      },
    ],
    faqs: [
      {
        q: 'Can I watch YouTube together on my phone?',
        a: 'Yes. Open the room link in your phone browser and the YouTube video plays in sync inside the room. No app or extension is needed.',
      },
      {
        q: 'Do we need YouTube Premium?',
        a: 'No. Any video you can normally play on YouTube works. Ads, if any, are shown by YouTube as usual.',
      },
      {
        q: 'Do we need a Google or SyncFlix account?',
        a: 'No. SyncFlix has no accounts, and public YouTube videos play without signing in.',
      },
    ],
    related: [
      '/solutions/watch-party-on-phone',
      '/solutions/watch-party-without-sign-up',
      '/features/video-chat',
      '/watch-together/netflix',
    ],
    updated: UPDATED,
    card: {
      title: 'YouTube',
      blurb: 'Paste a link and watch in sync, even on a phone, with no install.',
    },
  },
  {
    collection: 'watch-together',
    slug: 'prime-video',
    metaTitle: 'Watch Prime Video Together Online in Sync',
    description:
      "Host a free Prime Video watch party with SyncFlix. Playback stays in sync across everyone's own account, with chat and video call built in.",
    h1: 'Watch Prime Video together, perfectly in sync',
    answer:
      'To watch Prime Video together, create a free SyncFlix room, share the code, and have each person open the same title on Prime Video in a desktop browser with the SyncFlix extension. Play, pause and seek are then mirrored for everyone in the room.',
    keyFacts: [
      'Free, no SyncFlix account',
      'Each person uses their own Prime Video access',
      'Works on primevideo.com and Amazon video pages',
      'Video call and chat included',
    ],
    sections: [
      {
        heading: 'How do I start a Prime Video watch party?',
        blocks: [
          {
            type: 'steps',
            items: [
              {
                title: 'Install the SyncFlix extension',
                text: 'Each viewer installs it once using the [install guide](/guides/install-syncflix-extension).',
              },
              {
                title: 'Create and share a room',
                text: '[Create a room](/start) and send the invite link or 6-character code to your group.',
              },
              {
                title: 'Open the same title',
                text: 'Everyone opens the same film or episode on Prime Video in another tab and checks the extension says "Connected".',
              },
              {
                title: 'Press play',
                text: 'The room now moves together. Anyone who falls behind is brought back automatically.',
              },
            ],
          },
        ],
      },
      {
        heading: 'Which Prime Video sites are supported?',
        blocks: [
          {
            type: 'p',
            text: "SyncFlix works on primevideo.com and on the video section of Amazon's regional sites, including the United States, United Kingdom, Canada, India, Germany, France, Italy, Spain, Japan, Australia, Brazil and Mexico.",
          },
        ],
      },
      {
        heading: 'Does everyone need Prime?',
        blocks: [
          {
            type: 'p',
            text: "Each viewer needs their own access to the title, whether through a Prime membership, a rental or a purchase. SyncFlix never streams or redistributes the video; it only keeps everyone's own players on the same moment.",
          },
        ],
      },
      {
        heading: 'What else comes with the room?',
        blocks: [
          {
            type: 'list',
            items: [
              '[Video calls and chat](/features/video-chat) without a second app.',
              '[Watch mode](/features/watch-mode-sidebar) to dock the call beside the Prime Video player.',
              '[BRB](/features/brb-pause) to pause for everyone and resume together.',
            ],
          },
        ],
      },
    ],
    faqs: [
      {
        q: 'Is this free?',
        a: 'Yes. SyncFlix is free and has no accounts. You only need your usual access to Prime Video.',
      },
      {
        q: 'Does it work with the Prime Video phone or TV app?',
        a: 'No. Prime Video sync works in desktop Chrome, Brave or Edge with the extension. A phone can still join the room for chat and the call.',
      },
      {
        q: 'Can friends in another country join?',
        a: 'Yes, provided the title is available to them on Prime Video where they live.',
      },
    ],
    related: [
      '/guides/install-syncflix-extension',
      '/watch-together/netflix',
      '/features/real-time-sync',
      '/solutions/long-distance-movie-night',
    ],
    updated: UPDATED,
    card: {
      title: 'Prime Video',
      blurb: 'Sync Prime Video titles on primevideo.com and Amazon video pages.',
    },
  },
];
