import type { ContentPage } from './types';

const UPDATED = '2026-11-26';

/**
 * Problem pages. Each one is named for the problem as people describe it, opens
 * by explaining why it happens, and only then shows how SyncFlix removes it.
 */
export const SOLUTIONS: ContentPage[] = [
  {
    collection: 'solutions',
    slug: 'videos-out-of-sync',
    metaTitle: 'Why "3, 2, 1, Play" Never Stays in Sync (and the Fix)',
    description:
      'Counting down to press play together always drifts within minutes. Here is why it happens and how SyncFlix keeps everyone on the same frame.',
    h1: 'Why "3, 2, 1, play" never stays in sync',
    answer:
      'Pressing play at the same moment does not keep two videos together, because each player buffers, loads and resumes at its own pace. Within minutes one person is seconds ahead. The fix is a tool that links the players, so one play, pause or seek applies to everyone and drift is corrected continuously.',
    keyFacts: [
      'Manual countdowns drift within minutes',
      'Buffering and pauses make it worse',
      'SyncFlix links the players instead',
      'Position is re-checked every 2 seconds',
    ],
    sections: [
      {
        heading: 'Why do videos drift apart after a countdown?',
        blocks: [
          {
            type: 'list',
            items: [
              'Reaction time: nobody presses play at exactly the same instant, and a call adds its own delay to the countdown.',
              'Start-up time: one player begins instantly while another loads for a second first.',
              'Buffering: a brief stall on one side puts that person permanently behind.',
              'Ads and intros: a skipped intro or an ad break on one side breaks the alignment completely.',
              'Pauses: every bathroom break means another countdown, and another chance to be off.',
            ],
          },
          {
            type: 'p',
            text: 'The result is familiar: one person laughs two seconds before the joke lands for the other, or a message in chat spoils the scene.',
          },
        ],
      },
      {
        heading: 'How does SyncFlix keep everyone on the same frame?',
        blocks: [
          {
            type: 'p',
            text: "SyncFlix connects the players through a shared room. When anyone presses play, pause or seeks, the same action is applied to every player in the room. The host's position is also broadcast every two seconds, and each viewer's player compares itself against it and corrects any gap on its own.",
          },
          {
            type: 'p',
            text: 'The details are on the [real-time sync](/features/real-time-sync) page. In practice it means nobody counts down, and nobody has to say "wait, where are you?"',
          },
        ],
      },
      {
        heading: 'Manual countdown compared with SyncFlix',
        blocks: [
          {
            type: 'table',
            head: ['', 'Countdown on a call', 'SyncFlix room'],
            rows: [
              ['Starting together', 'Roughly, by ear', 'One click plays for all'],
              ['After someone buffers', 'Stays behind', 'Caught up automatically'],
              ['Pausing for a break', 'New countdown each time', 'Pauses and resumes for all'],
              ['Skipping or rewinding', 'Everyone seeks by hand', 'One seek moves the room'],
              ['Joining late', 'Guess the timestamp', 'Lands on the current position'],
            ],
          },
        ],
      },
      {
        heading: 'How do I switch to synced playback tonight?',
        blocks: [
          {
            type: 'p',
            text: '[Create a room](/start), share the code, and open the same video. For YouTube nothing needs installing. For Netflix and Prime Video each person adds the [SyncFlix extension](/guides/install-syncflix-extension) first. The full walk-through is in [how to host a watch party](/guides/host-a-watch-party).',
          },
        ],
      },
    ],
    faqs: [
      {
        q: 'Why is my friend always a few seconds ahead of me?',
        a: 'Their player started or recovered from buffering slightly sooner than yours. Without something linking the two players, that gap never closes by itself.',
      },
      {
        q: 'Can I sync videos without installing anything?',
        a: 'Yes for YouTube and for your own video files, which play inside the SyncFlix room. Netflix and Prime Video need the browser extension.',
      },
      {
        q: 'What if we are already in a room and still out of sync?',
        a: 'It is usually one of three things: different videos open, a different room, or the extension not connected. The [troubleshooting guide](/guides/fix-out-of-sync-playback) covers each.',
      },
    ],
    related: [
      '/features/real-time-sync',
      '/guides/fix-out-of-sync-playback',
      '/guides/host-a-watch-party',
      '/features/brb-pause',
    ],
    updated: UPDATED,
    card: {
      title: 'Videos keep drifting out of sync',
      blurb: 'Why countdowns fail, and how linked players fix it.',
    },
  },
  {
    collection: 'solutions',
    slug: 'screen-share-black-screen',
    metaTitle: 'Screen Sharing Netflix Shows a Black Screen? The Fix',
    description:
      'Screen sharing Netflix or Prime Video on a call shows a black screen or laggy video. Here is why, and a better way to watch together.',
    h1: 'Screen sharing Netflix shows a black screen: why, and what to do instead',
    answer:
      'Streaming services protect their video with DRM, so screen-sharing tools usually capture a black rectangle instead of the picture. Even when sharing works, viewers get a compressed, delayed copy. The reliable alternative is for everyone to play the title in their own browser and use a sync tool such as SyncFlix to keep the players together.',
    keyFacts: [
      'Black screen is caused by DRM, not your settings',
      'Shared video is compressed and delayed',
      'Synced playback keeps full quality for everyone',
      'Each viewer uses their own account',
    ],
    sections: [
      {
        heading: 'Why is the shared screen black?',
        blocks: [
          {
            type: 'p',
            text: 'Netflix, Prime Video and similar services play protected video. The browser and operating system keep that picture out of screen capture, so the people on your call see the page around the player but a black box where the film should be. It is the protection working as designed, not a fault in your call app.',
          },
        ],
      },
      {
        heading: 'Why is screen sharing poor even when it works?',
        blocks: [
          {
            type: 'list',
            items: [
              'Quality: the picture is re-encoded for a video call, so it arrives soft and blocky, especially in dark scenes.',
              'Frame rate: call software favours faces and slides, not 24 frames a second of film.',
              'Audio: sound is often mono, quiet, or out of step with the picture.',
              "Dependence on one connection: if the sharer's upload stutters, everyone's movie stutters.",
              'Control: only the sharer can pause or rewind.',
            ],
          },
        ],
      },
      {
        heading: 'What works better than screen sharing?',
        blocks: [
          {
            type: 'p',
            text: 'Have each person play the title themselves and synchronize the players. Everyone gets the full quality their own connection allows, with proper audio and subtitles in their own language. SyncFlix does this for [Netflix](/watch-together/netflix), [Prime Video](/watch-together/prime-video) and [YouTube](/watch-together/youtube), and keeps the call and chat in the same room so you still see each other.',
          },
          {
            type: 'table',
            head: ['', 'Screen sharing', 'Synced playback with SyncFlix'],
            rows: [
              ['Protected video', 'Often a black screen', 'Plays normally for each viewer'],
              ['Picture quality', 'Compressed copy', "Each viewer's own stream quality"],
              ['Subtitles and audio language', "Sharer's choice only", 'Each viewer chooses'],
              ['Who can pause', 'The sharer', 'Anyone, or host only'],
              ['Accounts needed', 'One', 'One per viewer'],
            ],
          },
          {
            type: 'note',
            text: "The trade-off is honest: with synced playback every viewer needs their own access to the title. That is what keeps it within the streaming services' terms and what keeps the quality intact.",
          },
        ],
      },
      {
        heading: 'What about videos that are not on a streaming service?',
        blocks: [
          {
            type: 'p',
            text: 'For a file on your own computer, SyncFlix can send it directly from your browser to your friends at original quality while you all watch in sync. See [watching your own video files together](/features/local-file-streaming).',
          },
        ],
      },
    ],
    faqs: [
      {
        q: 'Can I turn off hardware acceleration to share Netflix?',
        a: 'People try it, and results vary by browser and device. It also lowers playback quality for you, and viewers still receive a compressed copy. Synced playback avoids the problem rather than working around it.',
      },
      {
        q: 'Do my friends need their own Netflix account with SyncFlix?',
        a: 'Yes. Each person plays the title from their own account. SyncFlix only synchronizes the players and never transmits the video.',
      },
      {
        q: 'Can we still see each other?',
        a: 'Yes. SyncFlix rooms include a [video call and chat](/features/video-chat), and watch mode docks them beside the player.',
      },
    ],
    related: [
      '/watch-together/netflix',
      '/features/real-time-sync',
      '/features/local-file-streaming',
      '/features/video-chat',
    ],
    updated: UPDATED,
    card: {
      title: 'Screen share shows a black screen',
      blurb: 'Why sharing Netflix fails, and the approach that works.',
    },
  },
  {
    collection: 'solutions',
    slug: 'long-distance-movie-night',
    metaTitle: 'Long-Distance Movie Night: Watch Together Online',
    description:
      'How long-distance couples, friends and families can watch movies together online in sync, see each other on a call, and pause together.',
    h1: 'Long-distance movie night that feels like the same sofa',
    answer:
      'For a long-distance movie night, use a watch party tool that syncs playback and includes a call. With SyncFlix you create a free room, share a code, and both open the same title. The video stays in sync, you see and hear each other, and either of you can pause for both.',
    keyFacts: [
      'Free, no accounts to create',
      'Sync plus video call in one room',
      'Works across countries and time zones',
      'Pause together with BRB',
    ],
    sections: [
      {
        heading: 'What makes watching apart feel different from watching together?',
        blocks: [
          {
            type: 'p',
            text: 'It is rarely the film. It is hearing the other person laugh at the same moment, being able to say "wait, pause", and not having to manage three apps to make it happen. A long-distance movie night works when the technology disappears.',
          },
          {
            type: 'list',
            items: [
              'Being out of step by a few seconds ruins shared reactions.',
              'A separate call app means switching windows and balancing two volumes.',
              'Every pause turns into a negotiation about where to restart.',
              'Setting it up should not take longer than choosing what to watch.',
            ],
          },
        ],
      },
      {
        heading: 'How does SyncFlix handle each of those?',
        blocks: [
          {
            type: 'list',
            items: [
              'Same moment: [real-time sync](/features/real-time-sync) keeps both players together and corrects drift automatically.',
              'Seeing each other: the [video call and chat](/features/video-chat) live in the room, and [watch mode](/features/watch-mode-sidebar) docks them beside the video.',
              'Pausing: [BRB](/features/brb-pause) pauses for both of you and restarts on a shared 3-2-1.',
              'Setup: one person creates a room and sends a link. There is no account to make.',
            ],
          },
        ],
      },
      {
        heading: 'How do we set up our first movie night?',
        blocks: [
          {
            type: 'steps',
            items: [
              {
                title: 'Pick what to watch and where',
                text: 'Choose a title you can both play: on [Netflix](/watch-together/netflix), [Prime Video](/watch-together/prime-video), [YouTube](/watch-together/youtube), or a [video file one of you has](/features/local-file-streaming).',
              },
              {
                title: 'Create a room and send the link',
                text: '[Create a room](/start) and share the invite link. It works like a meeting link: opening it lands on the join screen.',
              },
              {
                title: 'Join the call, then press play',
                text: 'Turn on cameras if you like, open the title, and press play once. From here either of you can pause or rewind for both.',
              },
            ],
          },
          {
            type: 'p',
            text: 'If one of you is on a phone, YouTube and shared video files still work there. See [watch parties on a phone](/solutions/watch-party-on-phone).',
          },
        ],
      },
      {
        heading: 'Tips for different time zones',
        blocks: [
          {
            type: 'list',
            items: [
              'Agree a start time in one time zone and write it down for both.',
              'Split long films across two evenings; the room will pick up wherever you seek to.',
              'Use headphones so the film audio does not feed back into the call.',
              'Test the room for two minutes before the planned time, especially the first time.',
            ],
          },
        ],
      },
    ],
    faqs: [
      {
        q: 'What is the best way for long-distance couples to watch movies together?',
        a: 'Use a tool that syncs both players and includes a call, so you react at the same moment and can see each other. SyncFlix does both for free in one room.',
      },
      {
        q: 'Do we both need a subscription to the streaming service?',
        a: 'For Netflix and Prime Video, yes: each person plays the title from their own account. YouTube and your own video files need no subscription.',
      },
      {
        q: 'Can more than two people join?',
        a: 'Yes. A room is shared by code, so friends or family can join the same room and the same call.',
      },
    ],
    related: [
      '/features/video-chat',
      '/features/brb-pause',
      '/guides/host-a-watch-party',
      '/watch-together/netflix',
    ],
    updated: UPDATED,
    card: {
      title: 'Long-distance movie night',
      blurb: 'Watch in sync, see each other, and pause together from anywhere.',
    },
  },
  {
    collection: 'solutions',
    slug: 'watch-party-without-sign-up',
    metaTitle: 'Watch Party with No Sign-Up or Account',
    description:
      'Start a watch party in seconds with no account, email or password. SyncFlix rooms need only a display name and a 6-character code.',
    h1: 'A watch party with no sign-up',
    answer:
      'SyncFlix lets you start a watch party without creating an account. You type a display name, get a 6-character room code, and share it. Friends join with the code and a name of their own. There is no email, password or verification step for anyone.',
    keyFacts: [
      'No email, password or profile',
      'Room code is the only invite',
      'Guests join in one step',
      'Free',
    ],
    sections: [
      {
        heading: 'Why does sign-up kill a watch party?',
        blocks: [
          {
            type: 'p',
            text: 'A watch party is a group activity, so every extra step is multiplied by the number of guests. If each person has to register, confirm an email and choose a password, someone gives up, and the plan stalls on the least patient person in the group.',
          },
        ],
      },
      {
        heading: 'What does joining a SyncFlix room involve?',
        blocks: [
          {
            type: 'steps',
            items: [
              {
                title: 'Open the invite link',
                text: 'The host sends a link. Opening it shows the join screen with the room code already filled in.',
              },
              {
                title: 'Type a display name',
                text: 'Any name. It is what others see in the room, chat and call.',
              },
              {
                title: 'You are in',
                text: 'Chat and the call are available immediately. For Netflix or Prime Video sync you also need the browser extension.',
              },
            ],
          },
        ],
      },
      {
        heading: 'What do I still need an account for?',
        blocks: [
          {
            type: 'p',
            text: 'Only the streaming service itself. Netflix and Prime Video require each viewer to be signed in to their own subscription, because every viewer plays the title in their own browser. YouTube videos and your own video files need no account at all.',
          },
        ],
      },
      {
        heading: 'How is a room kept private without accounts?',
        blocks: [
          {
            type: 'p',
            text: 'A room is reached by its 6-character code. Share it only with the people you want there, the same way you would a meeting link. The room shows everyone who is present, so there are no unseen viewers.',
          },
        ],
      },
    ],
    faqs: [
      {
        q: 'Is SyncFlix really free?',
        a: 'Yes. Creating and joining rooms, sync, chat, video calls and SyncFlix AI are free.',
      },
      {
        q: 'Do guests have to install anything?',
        a: 'Not for YouTube or shared video files, which play inside the room. Netflix and Prime Video sync needs the SyncFlix extension on a desktop browser.',
      },
      {
        q: 'Can I reuse a room?',
        a: 'Create a fresh room whenever you want to watch. It takes one click, and a new code keeps old invites from wandering in.',
      },
    ],
    related: [
      '/watch-together/youtube',
      '/guides/host-a-watch-party',
      '/solutions/watch-party-on-phone',
      '/faq',
    ],
    updated: UPDATED,
    card: {
      title: 'Nobody wants to sign up',
      blurb: 'Rooms that need a name and a code, and nothing else.',
    },
  },
  {
    collection: 'solutions',
    slug: 'watch-party-on-phone',
    metaTitle: 'Watch Party on a Phone: Sync Videos on Mobile',
    description:
      'Join a watch party from an iPhone or Android browser. SyncFlix syncs YouTube and shared video files on mobile, with chat and video call.',
    h1: 'Watch parties that work on a phone',
    answer:
      'Most watch party tools are desktop browser extensions, which phones cannot run. SyncFlix rooms open in any mobile browser: on a phone you can join with a code, chat, join the video call, and watch YouTube or a shared video file in sync, with no app to install.',
    keyFacts: [
      'Runs in the phone browser, no app',
      'YouTube and shared files sync on mobile',
      'Chat and video call on mobile',
      'Netflix and Prime Video sync is desktop only',
    ],
    sections: [
      {
        heading: 'Why do most watch party tools not work on phones?',
        blocks: [
          {
            type: 'p',
            text: 'They work by adding an extension to a desktop browser that controls the video player on the page. Mobile browsers do not support those extensions, and streaming apps on phones cannot be controlled from outside. So the one friend on a phone is usually left out.',
          },
        ],
      },
      {
        heading: 'What works on a phone in SyncFlix?',
        blocks: [
          {
            type: 'table',
            head: ['', 'Phone or tablet', 'Desktop browser'],
            rows: [
              ['Join a room, chat', 'Yes', 'Yes'],
              ['Video call', 'Yes', 'Yes'],
              ['YouTube in sync', 'Yes, in the room', 'Yes'],
              ['Shared video file in sync', 'Yes, in the room', 'Yes'],
              ['Netflix and Prime Video sync', 'No', 'Yes, with the extension'],
              ['Watch mode sidebar', 'No', 'Yes, with the extension'],
            ],
          },
          {
            type: 'p',
            text: 'YouTube and shared files work on mobile because SyncFlix plays them inside the room page itself, so there is nothing for an extension to do.',
          },
        ],
      },
      {
        heading: 'How do I join from my phone?',
        blocks: [
          {
            type: 'steps',
            items: [
              {
                title: 'Open the invite link',
                text: 'Tap the link the host sent, or go to [Join a room](/join-room) and type the 6-character code.',
              },
              {
                title: 'Choose a display name',
                text: 'That is the whole sign-in.',
              },
              {
                title: 'Open "Watch here"',
                text: "The host's YouTube video or shared file plays in the room, in step with everyone else.",
              },
            ],
          },
        ],
      },
      {
        heading: 'What if the group wants Netflix and I only have a phone?',
        blocks: [
          {
            type: 'p',
            text: 'You can still be in the room for the chat and the call, but SyncFlix cannot control the Netflix or Prime Video app on a phone. For those services, use a laptop or desktop with the [extension](/guides/install-syncflix-extension).',
          },
        ],
      },
    ],
    faqs: [
      {
        q: 'Is there a SyncFlix app for iPhone or Android?',
        a: "No app is needed. SyncFlix runs in the phone's browser.",
      },
      {
        q: 'Can I host from my phone?',
        a: 'Yes. You can create a room on a phone and play a YouTube link for everyone.',
      },
      {
        q: 'Does it work on a tablet?',
        a: 'Yes. Tablets behave like phones here: YouTube and shared files sync in the room, while Netflix and Prime Video need a desktop browser.',
      },
    ],
    related: [
      '/watch-together/youtube',
      '/features/local-file-streaming',
      '/solutions/watch-party-without-sign-up',
      '/features/video-chat',
    ],
    updated: UPDATED,
    card: {
      title: 'Someone only has a phone',
      blurb: 'What syncs on mobile, and how to join from a phone browser.',
    },
  },
];
