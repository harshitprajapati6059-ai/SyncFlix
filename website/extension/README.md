# SyncFlix Extension

Chrome (MV3) extension that syncs video playback with a SyncFlix room.
The website owns the room and Supabase Realtime; this extension only bridges
the room page and the video tab, and controls the `<video>` element.

## Build

```bash
npm install
npm run build     # one-shot → dist/
npm run watch     # rebuild on change
```

## Install (unpacked)

1. Open `chrome://extensions`
2. Enable **Developer mode** (top right)
3. **Load unpacked** → select this folder's `dist/` directory

## Test end-to-end

1. Run the website (`npm run dev` in `website/`) and create a room.
   The Extension panel should switch from *waiting* to *connected* once a
   video tab is open on a supported platform.
2. Open the same video in a second browser/profile, join the room
   as a viewer (extension installed there too).
3. Play/pause/seek on either side - the other side follows. The host's
   position heartbeat corrects viewer drift automatically.

After editing extension code: rebuild, then click the reload icon on the
extension card in `chrome://extensions`, and reload the SyncFlix + video tabs.
Bump `version` in `manifest.json` when behaviour changes: the production build
writes it to `../public/downloads/syncflix-extension.json`, and the room page
tells anyone on an older install to update.

## Which sites can drive it

The bridge is injected on every `*.netlify.app` and dev-tunnel host so deploy
previews and tunnels work - but anyone can publish a page there, so injection
is not trust. Only the origins in `TRUSTED_SITE_ORIGINS` (`src/messages.ts`:
production and `localhost:4028`) are routed automatically. Any other origin
that opens a room is listed in the popup with an **Allow** button; until it is
allowed it gets a blank state, no player events, and its commands are dropped.
The docked panel is additionally only honoured as a direct frame of a streaming
tab running our sidebar host, on the room's own origin.

## Watch mode (the docked sidebar)

The room can be moved *into* the streaming tab: the page shrinks and a SyncFlix
panel takes the freed width on the right, carrying the call, chat and reactions.

Started from any of three places - **Move to sidebar** in the room page, the
launcher pill on the streaming page, or **Open sidebar** in the popup. All three
end in `background.ts`'s `openSidebar()`.

How it fits together:

- The panel is an `<iframe>` of the site's `/companion` route, so the UI inside
  it is the room page's own React components - there is no second implementation
  of the call or the chat.
- The frame is a *full room participant*, and `bridge.js` runs inside it
  (`all_frames`), so it is also the sync relay. Playback keeps syncing after the
  original room tab is closed.
- Because it is a participant, the room tab has to stand down when it docks, or
  one person is seated twice. The worker reports `sidebarActive`, and
  `RoomPageContent` unmounts `RoomProvider` on it.
- Identity travels in the frame's URL. Chrome partitions storage for a
  third-party frame, so the frame cannot read the `sessionStorage` identity its
  own origin holds in the room tab.
- The page is shrunk by narrowing `<html>` plus a transform on it, which makes
  it the containing block for the player's `position: fixed` box. The panel
  itself is a `popover`, i.e. in the top layer, so that transform and the
  accompanying `overflow-x: hidden` can't capture or clip it - and so it can be
  restacked above a fullscreen video.
- A player that sizes itself in JS rather than in CSS won't notice the narrower
  document. `PlatformAdapter.dockedCss` is where a platform pins its player back
  to the box it now has; Netflix has one.

What the panel does around the edges:

- **Collapse** slides it away and leaves a pill; the frame keeps running, so the
  call carries on. The room in the frame is told it is off screen
  (`SIDEBAR_VISIBILITY`) and reports its unread count back (`SIDEBAR_UNREAD`),
  which the pill shows. The pill fades once the pointer goes still, unless it
  has messages to show.
- **Fullscreen video** collapses the panel by itself and restores it when
  fullscreen ends. A fullscreen element cannot be fitted beside the panel - the
  browser's own stylesheet sizes it to the screen with `!important` - so the
  alternative is the panel sitting on top of the picture and the player's
  controls. Asking for the panel during fullscreen (pill or shortcut) overlays it.
- **`Alt+Shift+S`** (the `toggle-sidebar` command, rebindable at
  `chrome://extensions/shortcuts`) hides and shows the panel on the tab that
  holds it, and docks the room anywhere else.
- **Leaving from the panel** is passed on by the sidebar script itself
  (`FORGET_ROOM` on its own port). The frame is destroyed by the same click, and
  what it says through its bridge on the way out is not reliably delivered.
- **The frame is never rebuilt for the same seat** (origin + room + user). A
  re-dock request for a panel that is already up - the worker sends one whenever
  Chrome recycles it - must be a no-op, or the call drops.
- **An extension reload** orphans the content scripts in open tabs. The sidebar
  script notices and shows a "reload this page" chip on pages that have a room.

The toolbar badge mirrors the chain: `ON` while a room is driving a video, `...`
while a room is open with no video attached, empty otherwise.

## Layout

- `src/messages.ts` - message protocol (mirrored by `../src/services/extensionBridge.ts`)
- `src/background.ts` - service worker: routes messages between tabs, remembers the room
- `src/bridge.ts` - content script on the SyncFlix site (page ⇄ worker relay), in frames too
- `src/player.ts` - content script on the video site: sync engine (echo suppression, drift correction)
- `src/sidebar.ts` - content script on the video site: shrinks the page and docks the panel
- `src/adapters/` - one `PlatformAdapter` per streaming platform (YouTube, Netflix, Prime Video)
- `src/netflix-page.ts` - MAIN-world script on Netflix: drives playback via Netflix's player API
  (driving the element directly stalls its player, or gets reverted by it)
- `src/popup.ts` + `public/popup.html` - status popup (live while open), plus "Open sidebar"

## Adding a platform

1. Add `src/adapters/<name>.ts` exporting a `PlatformAdapter` - `matches()` claims
   the hostname, `findVideo()` returns the player's element (never a trailer's).
2. Register it in the `ADAPTERS` list in `src/adapters/index.ts`.
3. Add the host match patterns to `manifest.json`.

Optional hooks cover platform misbehaviour: `seek`/`play`/`pause` when the element
can't be driven directly, `canNudgeRate: false` when `playbackRate` is ignored,
`isAdPlaying()` when ads share the element (sync goes quiet for the break), and
`dockedCss` when the player crops instead of reflowing under the sidebar.
