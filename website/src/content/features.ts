import type { ContentPage } from './types';

const UPDATED = '2026-11-26';

export const FEATURES: ContentPage[] = [
  {
    collection: 'features',
    slug: 'real-time-sync',
    metaTitle: 'Real-Time Video Sync for Watch Parties',
    description:
      'How SyncFlix keeps every viewer on the same frame: play, pause and seek are mirrored instantly and drift is corrected automatically.',
    h1: 'Real-time playback sync that corrects itself',
    answer:
      'SyncFlix mirrors every play, pause and seek to everyone in the room the moment it happens. The host also sends its playback position every two seconds, so anyone who buffers or falls behind is quietly brought back in line without touching anything.',
    keyFacts: [
      'Play, pause and seek mirrored for the whole room',
      'Host position check every 2 seconds',
      'Drift corrected automatically',
      'Optional host-only control lock',
    ],
    sections: [
      {
        heading: 'What does "in sync" actually mean here?',
        blocks: [
          {
            type: 'p',
            text: "Everyone in a SyncFlix room plays the same video in their own browser. SyncFlix does not send the video; it sends small timing messages over a realtime channel: play, pause, seek, playback speed and the current position. Each viewer's player applies them, so the whole room moves as one.",
          },
          {
            type: 'p',
            text: "Because only timing travels, sync does not depend on anyone's upload speed and picture quality stays whatever each person's own connection gives them.",
          },
        ],
      },
      {
        heading: 'How does SyncFlix fix drift?',
        blocks: [
          {
            type: 'p',
            text: 'Two players started at the same instant still drift apart: one buffers, one tab is throttled, one laptop wakes from sleep. SyncFlix treats the host as the clock. Every two seconds the host reports where it is, and each viewer compares that with its own position.',
          },
          {
            type: 'list',
            items: [
              'A small gap is closed by nudging playback speed by a few percent, which you will not notice.',
              'A large gap is closed with a single seek to the right spot.',
              "Someone who joins late or reloads lands on the room's current position straight away.",
            ],
          },
        ],
      },
      {
        heading: 'Who controls playback?',
        blocks: [
          {
            type: 'p',
            text: 'By default anyone in the room can play, pause or seek for everyone, which suits a small group of friends. The host can switch on "Host controls only" so that only the host\'s actions move the room. Either way the room shows who is in sync, who is connecting and who is drifting.',
          },
        ],
      },
      {
        heading: 'What happens during ads or buffering?',
        blocks: [
          {
            type: 'p',
            text: 'If a streaming service plays an ad break for one viewer, SyncFlix stops correcting that viewer until the break ends, then catches them up. Buffering is handled the same way as any other drift: once the player recovers, the next position check brings it level with the host.',
          },
        ],
      },
    ],
    faqs: [
      {
        q: 'How accurate is SyncFlix sync?',
        a: 'Viewers are held close enough to the host that reactions line up in chat and on a call. The host position is checked every two seconds and any gap is corrected automatically.',
      },
      {
        q: 'Do I need to count down "3, 2, 1, play"?',
        a: 'No. One person presses play and it plays for everyone. See [why manual countdowns fall out of sync](/solutions/videos-out-of-sync).',
      },
      {
        q: 'Does sync use a lot of data?',
        a: 'No. Sync messages are a few dozen bytes each. Your data use is the video you stream from the service itself, exactly as if you watched alone.',
      },
    ],
    related: [
      '/solutions/videos-out-of-sync',
      '/guides/fix-out-of-sync-playback',
      '/how-it-works',
      '/features/brb-pause',
    ],
    updated: UPDATED,
    card: {
      title: 'Real-time sync',
      blurb: 'Play, pause and seek mirrored for everyone, with automatic drift correction.',
    },
  },
  {
    collection: 'features',
    slug: 'video-chat',
    metaTitle: 'Watch Party with Video Call and Chat',
    description:
      'SyncFlix rooms include a video call and text chat, so you can see and hear friends while you watch Netflix, YouTube or Prime Video together.',
    h1: 'Video calls and chat, built into the room',
    answer:
      'Every SyncFlix room has a video call and a text chat built in. You can see and hear each other while the video plays, without running a second app. The call can float in picture-in-picture or dock beside the video.',
    keyFacts: [
      'Video and voice call in every room',
      'Text chat with replies, mentions and emoji reactions',
      'Picture-in-picture for the call',
      'Works on desktop and phone browsers',
    ],
    sections: [
      {
        heading: 'Why have the call inside the watch party?',
        blocks: [
          {
            type: 'p',
            text: 'The usual setup is a streaming tab plus a separate calling app. That means juggling two windows, two volume levels and an invite for each. In SyncFlix the room code is the only invite: whoever joins the room can join the call and the chat in the same place.',
          },
        ],
      },
      {
        heading: 'What can the call do?',
        blocks: [
          {
            type: 'list',
            items: [
              'Camera and microphone, each with its own mute control.',
              'Picture-in-picture, so faces float above the video you are watching.',
              'Emoji reactions that drift across the call tiles.',
              'Keyboard shortcuts for muting and camera on desktop.',
              'A phone layout, so someone on mobile can join the same call.',
            ],
          },
          {
            type: 'p',
            text: 'Calls connect browser to browser. If you have no camera or mic you can still join to see and hear everyone else.',
          },
        ],
      },
      {
        heading: 'What can the chat do?',
        blocks: [
          {
            type: 'list',
            items: [
              'Replies that quote the message you are answering.',
              "Mentions to get one person's attention.",
              'Emoji reactions on any message, and a full emoji picker.',
              'A notification when a message arrives while you are looking at the video.',
              'Ask [SyncFlix AI](/features/ai-co-watcher) a question by typing @ai.',
            ],
          },
        ],
      },
      {
        heading: 'How do I keep faces next to the video?',
        blocks: [
          {
            type: 'p',
            text: 'Use [watch mode](/features/watch-mode-sidebar). It moves the call, chat and reactions into a panel docked beside the Netflix, YouTube or Prime Video player, so you never have to switch tabs to see who laughed.',
          },
        ],
      },
    ],
    faqs: [
      {
        q: 'Do I have to turn my camera on?',
        a: 'No. Joining the call is optional, and camera and microphone are separate switches. You can stay in text chat only.',
      },
      {
        q: 'Will the call echo the movie audio?',
        a: 'Each person hears the movie from their own player, not through the call. Using headphones is the simplest way to stop your speakers feeding your microphone.',
      },
      {
        q: 'Does the video call work on a phone?',
        a: 'Yes. Open the room link in your phone browser and join the call from the room. See [watch parties on a phone](/solutions/watch-party-on-phone).',
      },
    ],
    related: [
      '/features/watch-mode-sidebar',
      '/solutions/long-distance-movie-night',
      '/features/ai-co-watcher',
      '/guides/host-a-watch-party',
    ],
    updated: UPDATED,
    card: {
      title: 'Video calls and chat',
      blurb: 'See and hear each other while you watch, with no second app.',
    },
  },
  {
    collection: 'features',
    slug: 'watch-mode-sidebar',
    metaTitle: 'Watch Mode: Chat Sidebar Beside Netflix & YouTube',
    description:
      'Watch mode docks the SyncFlix call, chat and reactions in a sidebar beside the Netflix, YouTube or Prime Video player, in the same tab.',
    h1: 'Watch mode: your room, docked beside the video',
    answer:
      'Watch mode moves your SyncFlix room into a panel docked on the right of the streaming tab. The video shrinks to make space and the call, chat and reactions sit next to it, so you watch and talk in one tab instead of switching between two.',
    keyFacts: [
      'Sidebar inside the Netflix, YouTube or Prime Video tab',
      'Carries the call, chat and reactions',
      'Sync keeps working with the room tab closed',
      'Needs the desktop browser extension',
    ],
    sections: [
      {
        heading: 'What problem does watch mode solve?',
        blocks: [
          {
            type: 'p',
            text: "A watch party normally lives in two tabs: the video in one, the room in another. You are always looking at the video, so the chat and your friends' faces sit in a tab nobody sees. Watch mode puts them beside the picture.",
          },
        ],
      },
      {
        heading: 'How do I turn on watch mode?',
        blocks: [
          {
            type: 'steps',
            items: [
              {
                title: 'Install the extension',
                text: 'Watch mode is done by the SyncFlix extension. Follow the [install guide](/guides/install-syncflix-extension) if you have not yet.',
              },
              {
                title: 'Open your video',
                text: 'Open the title on Netflix, YouTube or Prime Video in a tab, with your SyncFlix room open in another.',
              },
              {
                title: 'Move the room to the sidebar',
                text: 'Click "Move to sidebar" in the room, use the SyncFlix pill on the streaming page, or choose "Open sidebar" from the extension popup.',
              },
            ],
          },
        ],
      },
      {
        heading: 'What happens to my room tab?',
        blocks: [
          {
            type: 'p',
            text: 'The sidebar becomes your seat in the room, call included, and the original room tab stands down so you are not counted twice. You can close that tab; playback keeps syncing through the sidebar.',
          },
        ],
      },
      {
        heading: 'Where does watch mode work?',
        blocks: [
          {
            type: 'p',
            text: 'On desktop Chrome, Brave and Edge with the extension installed, on Netflix, YouTube and Prime Video. Phone browsers cannot run extensions, so on a phone the room stays in its own tab.',
          },
        ],
      },
    ],
    faqs: [
      {
        q: 'Does the sidebar cover part of the video?',
        a: 'No. The page is narrowed so the player and the panel sit side by side. In fullscreen the panel can be shown over the video.',
      },
      {
        q: 'Can I go back to the normal room page?',
        a: 'Yes. Close the sidebar and the room tab takes over again.',
      },
    ],
    related: [
      '/features/video-chat',
      '/guides/install-syncflix-extension',
      '/watch-together/netflix',
      '/features/real-time-sync',
    ],
    updated: UPDATED,
    card: {
      title: 'Watch mode sidebar',
      blurb: 'Call, chat and reactions docked right beside the player.',
    },
  },
  {
    collection: 'features',
    slug: 'brb-pause',
    metaTitle: 'BRB: Pause a Watch Party for Everyone',
    description:
      'Tap BRB and SyncFlix pauses the video for the whole room, shows who it is waiting for, and resumes with a 3-2-1 countdown when you are back.',
    h1: 'BRB: the room waits for you',
    answer:
      'Tap BRB in a SyncFlix room and the video pauses for everyone. The room shows who it is waiting for. When the last person taps "I\'m back", everyone gets the same 3-2-1 countdown and playback resumes from exactly where it stopped.',
    keyFacts: [
      'Anyone in the room can call a break',
      'Shows who the room is waiting for',
      'Shared 3-2-1 countdown on resume',
      'Host can resume without waiting',
    ],
    sections: [
      {
        heading: 'Why not just press pause?',
        blocks: [
          {
            type: 'p',
            text: 'A plain pause does not say why the video stopped or who should start it again. Someone types "wait!!" in chat, someone else unpauses by mistake, and the person who stepped away comes back to find they missed five minutes. BRB makes the reason visible and the restart automatic.',
          },
        ],
      },
      {
        heading: 'How does BRB work?',
        blocks: [
          {
            type: 'steps',
            items: [
              {
                title: 'Tap BRB',
                text: 'The video pauses for the whole room and a banner names you as away.',
              },
              {
                title: 'Others can join the break',
                text: 'If two people are away, the room waits for both.',
              },
              {
                title: 'Tap "I\'m back"',
                text: 'When nobody is away any more, everyone sees a 3-2-1 countdown and the video resumes at the exact position it paused.',
              },
            ],
          },
        ],
      },
      {
        heading: 'What if someone never comes back?',
        blocks: [
          {
            type: 'p',
            text: 'The host can choose to resume anyway, which clears every hold. A hold also lapses on its own if the person holding has been gone from the room for about a minute, so a closed laptop does not freeze the movie for good.',
          },
        ],
      },
    ],
    faqs: [
      {
        q: 'Can viewers use BRB when host-only controls are on?',
        a: 'Yes. BRB is a request the room honours for anyone, even when only the host can otherwise play, pause or seek.',
      },
      {
        q: 'Does BRB rewind the video?',
        a: 'No. It resumes from the exact position where the room paused.',
      },
    ],
    related: [
      '/features/real-time-sync',
      '/features/ai-co-watcher',
      '/solutions/long-distance-movie-night',
      '/guides/host-a-watch-party',
    ],
    updated: UPDATED,
    card: {
      title: 'BRB pause',
      blurb: 'Pause for everyone, then resume together on a 3-2-1.',
    },
  },
  {
    collection: 'features',
    slug: 'ai-co-watcher',
    metaTitle: 'SyncFlix AI: An AI Co-Watcher in Your Watch Party',
    description:
      'Type @ai in a SyncFlix room to ask about what you are watching, get a recommendation, or have the chat you missed summarized.',
    h1: 'SyncFlix AI: a co-watcher you can ask anything',
    answer:
      'SyncFlix AI is an assistant that sits in the room chat. Type @ai followed by a question and the answer is posted for everyone. It knows what the room is watching and what was said recently, and it can privately summarize the chat you missed.',
    keyFacts: [
      'Ask with @ai in the room chat',
      'Knows the title and position you are at',
      'Private "catch me up" summaries',
      'Included free',
    ],
    sections: [
      {
        heading: 'What can I ask SyncFlix AI?',
        blocks: [
          {
            type: 'list',
            items: [
              '"@ai who is this actor and what else are they in?"',
              '"@ai suggest a comedy under two hours for four people"',
              '"@ai explain what just happened without spoiling the ending"',
              '"@ai settle this: was that filmed on location?"',
            ],
          },
          {
            type: 'p',
            text: 'The question and answer appear in the chat for the whole room, so it works like asking a well-read friend on the sofa.',
          },
        ],
      },
      {
        heading: 'What does the AI know about my room?',
        blocks: [
          {
            type: 'p',
            text: 'When you ask, SyncFlix sends the question together with the platform and title being watched, the current position, the display names in the room and the last few chat messages. That context is what lets it answer "who is that?" without you naming the film. Nothing is sent unless someone addresses the AI.',
          },
        ],
      },
      {
        heading: 'How does "catch me up" work?',
        blocks: [
          {
            type: 'p',
            text: 'If you step away, for example with [BRB](/features/brb-pause), you can ask for a summary of the chat you missed. That summary is shown only to you; the rest of the room does not see that you asked.',
          },
        ],
      },
      {
        heading: 'Do follow-up questions need @ai again?',
        blocks: [
          {
            type: 'p',
            text: 'No. If the AI just answered you and nobody else has spoken since, your next message is treated as a follow-up. Replying directly to an AI message also reaches it. Ordinary conversation between people is left alone.',
          },
        ],
      },
    ],
    faqs: [
      {
        q: 'Is SyncFlix AI free?',
        a: 'Yes. It is part of every room. To keep it available for everyone there is a limit on how many questions can be asked in a short period.',
      },
      {
        q: 'Can the AI see or hear the video?',
        a: 'No. It is told the title and the playback position, and it reads recent chat. It does not see the picture or hear the audio or the call.',
      },
      {
        q: 'Which AI model does it use?',
        a: "SyncFlix AI runs on Google's Gemini models.",
      },
    ],
    related: [
      '/features/video-chat',
      '/features/brb-pause',
      '/guides/host-a-watch-party',
      '/how-it-works',
    ],
    updated: UPDATED,
    card: {
      title: 'SyncFlix AI',
      blurb: 'Ask @ai mid-movie, or get caught up on the chat you missed.',
    },
  },
  {
    collection: 'features',
    slug: 'local-file-streaming',
    metaTitle: 'Watch Your Own Video Files Together Online',
    description:
      'Pick a video file on your computer and SyncFlix streams it directly to your friends while you watch in sync. No upload, no cloud storage.',
    h1: 'Watch your own video files together, without uploading them',
    answer:
      "In a SyncFlix room the host can pick a video file from their computer and everyone watches it in sync. The file travels directly from the host's browser to each viewer while it plays. Nothing is uploaded to SyncFlix or stored on a server.",
    keyFacts: [
      'Direct browser-to-browser transfer',
      'Starts playing before the file has fully arrived',
      'Original quality, no re-encoding',
      'No extension required',
    ],
    sections: [
      {
        heading: 'When is this useful?',
        blocks: [
          {
            type: 'list',
            items: [
              'Home videos and holiday footage you want to watch with family abroad.',
              'A film or recording you own as a file rather than on a streaming service.',
              'Your own edit, short film or lecture recording you want feedback on in real time.',
            ],
          },
        ],
      },
      {
        heading: 'How does the file reach my friends?',
        blocks: [
          {
            type: 'p',
            text: 'The host plays the file straight from disk at full quality. For everyone else, the file is cut into small pieces that are sent over an encrypted peer-to-peer connection between the two browsers. Each viewer first collects a short head start, then plays while the rest keeps arriving.',
          },
          {
            type: 'p',
            text: 'If a viewer seeks ahead, the pieces they need jump the queue, so skipping forward costs one short wait rather than a wait for everything in between.',
          },
        ],
      },
      {
        heading: 'What if a viewer already has the same file?',
        blocks: [
          {
            type: 'p',
            text: 'They can choose to play their own copy and skip the transfer. Sync works the same either way, because what keeps the room together is still the same play, pause, seek and position messages described in [real-time sync](/features/real-time-sync).',
          },
        ],
      },
      {
        heading: 'What are the limits?',
        blocks: [
          {
            type: 'list',
            items: [
              'The file has to be in a format the browser can play, such as MP4 or WebM.',
              "How fast viewers receive it depends on the host's upload speed.",
              'The host needs to keep the room open while others are still receiving the file.',
            ],
          },
          {
            type: 'note',
            text: 'Only share files you have the right to share. SyncFlix does not host, store or inspect the file.',
          },
        ],
      },
    ],
    faqs: [
      {
        q: 'Is my file uploaded to SyncFlix?',
        a: "No. The bytes go directly from the host's browser to each viewer's browser and exist only on those devices.",
      },
      {
        q: 'Is there a file size limit?',
        a: 'SyncFlix does not set a size cap. Larger files simply take longer to arrive, and viewers can start watching well before the transfer finishes.',
      },
      {
        q: 'Do viewers need the extension for file playback?',
        a: 'No. File playback happens inside the room page, so it also works for people who have not installed anything.',
      },
    ],
    related: [
      '/features/real-time-sync',
      '/solutions/watch-party-on-phone',
      '/solutions/long-distance-movie-night',
      '/how-it-works',
    ],
    updated: UPDATED,
    card: {
      title: 'Your own video files',
      blurb: 'Stream a file from your computer straight to the room, no upload.',
    },
  },
];
