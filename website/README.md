# Next.js

A modern Next.js 15 application built with TypeScript and Tailwind CSS.

## 🚀 Features

- **Next.js 15** - Latest version with improved performance and features
- **React 19** - Latest React version with enhanced capabilities
- **Tailwind CSS** - Utility-first CSS framework for rapid UI development

## 🛠️ Installation

1. Install dependencies:
  ```bash
  npm install
  # or
  yarn install
  ```

2. Start the development server:
  ```bash
  npm run dev
  # or
  yarn dev
  ```
3. Open [http://localhost:4028](http://localhost:4028) with your browser to see the result.

## 🔑 Environment

Create `website/.env.local`:

```bash
# Required - Supabase dashboard → Project Settings → API
NEXT_PUBLIC_SUPABASE_URL=https://<project-ref>.supabase.co
NEXT_PUBLIC_SUPABASE_ANON_KEY=<anon-key>

# Free-tier projects are paused after ~7 idle days and eventually deleted.
# Run supabase/keepalive.sql once in the SQL Editor of every new project; the
# Netlify scheduled function netlify/functions/supabase-keepalive.mts then
# queries it daily so the project never goes idle.

# Strongly recommended - a TURN relay for video calls.
#
# STUN alone cannot get through symmetric NAT, which is what essentially every
# mobile carrier hands out (and what some routers do to guest networks). Two
# devices on different networks - a phone on mobile data and a computer at home
# is the everyday case - then have no path to each other at all: both ends sit
# on "Connecting…" indefinitely. Same-network calls work without any of this.
#
# Pick ONE of the three below. They are read server-side by /api/ice, which
# hands the browser a fresh set of servers per call, so the credentials that
# mint them never enter the client bundle and rotating them needs no rebuild.
# With none of them set, calls run on STUN only.

# 1. Any relay that issues a fixed username and password: ExpressTURN (free
#    tier, no card, generous monthly allowance) or a self-hosted coturn. Paste
#    what the provider's dashboard shows. Comma-separate multiple URLs.
TURN_URL=turn:relay1.expressturn.com:3478,turn:relay1.expressturn.com:3478?transport=tcp
TURN_USERNAME=<username>
TURN_CREDENTIAL=<credential>

# 2. Cloudflare Realtime TURN. The largest free allowance of the three, but the
#    dashboard asks for a card before it will issue a key.
CLOUDFLARE_TURN_KEY_ID=<key-id>
CLOUDFLARE_TURN_API_TOKEN=<api-token>

# 3. Metered, the successor to the withdrawn OpenRelay service. Free tier needs
#    no card but is small enough to be a testing allowance rather than a
#    running one. METERED_SUBDOMAIN is the app name from the dashboard;
#    defaults to "global".
METERED_API_KEY=<api-key>
METERED_SUBDOMAIN=<app-name>
```

On Netlify these go in Site configuration → Environment variables, and a
redeploy is only needed the first time. To check what a deployment is actually
serving, open `/api/ice`: `"relay": true` means calls have a way across
networks, `"relay": false` means they do not. The browser console logs the same
line (`[SyncFlix] ICE: provider=… relay=…`) when a call starts, and warns
explicitly if a connection has been stuck without a relay candidate.

`NEXT_PUBLIC_TURN_URL` / `_USERNAME` / `_CREDENTIAL` still work and are still
read, for deployments that already set them. Prefer the unprefixed names: the
`NEXT_PUBLIC_` ones are compiled into the JavaScript every visitor downloads.

### SyncFlix AI (optional, free)

`@ai <question>` in chat and the "Catch me up" summary use Google's Gemini API
on its free tier. Get a key at https://aistudio.google.com/apikey and add it to
`website/.env.local` (and to Netlify's environment variables for production):

```
GEMINI_API_KEY=your-key-here
# Optional backups (up to _5), used only while the keys above are out of quota.
# Each Google project has its own quota, so make them in different projects.
# GEMINI_API_KEY_2=
# GEMINI_API_KEY_3=
# Optional - tried first. Busy or retired models fall back automatically
# (gemini-flash-lite-latest, then gemini-3.5-flash-lite, then gemini-flash-latest).
# GEMINI_MODEL=gemini-flash-lite-latest
```

The key is only read server-side by `/api/ai`. Without it everything else works
and the AI tells whoever asked that it isn't switched on yet.

### Admin console (`/admin`)

A password-protected page for viewing, testing, backing up and rewriting the
app's keys (Gemini, Supabase, TURN, plus a backup vault for database secrets
the app itself never reads). It is off until `ADMIN_PASSWORD` is set (8+
characters); with it unset every admin route answers 404.

- **Local dev:** set `ADMIN_PASSWORD` in `website/.env.local`. Saves rewrite
  `.env.local` in place and the dev server reloads them.
- **Netlify:** set `ADMIN_PASSWORD` and `NETLIFY_AUTH_TOKEN` (User settings ->
  Applications -> Personal access tokens) in the site's environment variables.
  `NETLIFY_SITE_ID` is optional - Netlify's own `SITE_ID` is used otherwise.
  Saves go to the site's environment through Netlify's API and take effect on
  the next deploy, which the console can start. Without the token the console
  is read-only.

Sessions last 8 hours; changing `ADMIN_PASSWORD` signs everyone out. Five wrong
passwords lock an IP out for 15 minutes.

## 📁 Project Structure

```
nextjs/
├── public/             # Static assets
├── src/
│   ├── app/            # App router components
│   │   ├── layout.tsx  # Root layout component
│   │   └── page.tsx    # Main page component
│   ├── components/     # Reusable UI components
│   ├── styles/         # Global styles and Tailwind configuration
├── next.config.mjs     # Next.js configuration
├── package.json        # Project dependencies and scripts
├── postcss.config.js   # PostCSS configuration
└── tailwind.config.js  # Tailwind CSS configuration

```

## 🧩 Page Editing

You can start editing the page by modifying `src/app/page.tsx`. The page auto-updates as you edit the file.

## 🎨 Styling

This project uses Tailwind CSS for styling with the following features:
- Utility-first approach for rapid development
- Custom theme configuration
- Responsive design utilities
- PostCSS and Autoprefixer integration

## 📦 Available Scripts

- `npm run dev` - Start development server on port 4028 (Turbopack)
- `npm run dev:webpack` - Same, on webpack, for when a Turbopack difference needs ruling out
- `npm run build` - Build the application for production
- `npm run start` - Serve the production build on port 4028 (run `build` first)
- `npm run serve` - Serve the production build on the default port

Judge performance on `build` + `start`, never on `dev`. The dev server ships
unminified modules and compiles each route the first time it is requested, so a
room that opens instantly in production can take many seconds to open in dev.
- `npm run lint` - Run ESLint to check code quality
- `npm run lint:fix` - Fix ESLint issues automatically
- `npm run format` - Format code with Prettier

## 🖥️ Testing watch mode (the docked sidebar) locally

Watch mode puts the room in a panel docked into the streaming tab. That panel is
an iframe of `/companion` loaded **by netflix.com / youtube.com**, and Chrome
refuses any request from a public page to a local address - so it cannot be
loaded from `http://localhost:4028`. The panel comes up empty and the extension
shows a "The room panel couldn't load" card explaining why.

Everything else (playback sync, the in-room call, chat) works fine on localhost.
Only the docked panel needs a public https origin. Give it one with a tunnel:

  ```bash
  npm run dev                                  # terminal 1
  cloudflared tunnel --url http://localhost:4028   # terminal 2, prints an https URL
  ```

or forward port 4028 from the VS Code Ports panel with visibility set to
**Public**. Then open the room from the tunnel URL rather than localhost - the
extension stores the origin of whichever tab created the room, and that is the
origin the panel is loaded from.

Tunnel hosts are pre-approved in both places that need them:
`allowedDevOrigins` in `next.config.mjs` and the bridge content script's
`matches` in `extension/manifest.json` (devtunnels.ms, trycloudflare.com,
ngrok, loca.lt). A tunnel on any other host needs adding to both.

## 📱 Deployment

Build the application for production:

  ```bash
  npm run build
  ```

## 📚 Learn More

To learn more about Next.js, take a look at the following resources:

- [Next.js Documentation](https://nextjs.org/docs) - learn about Next.js features and API
- [Learn Next.js](https://nextjs.org/learn) - an interactive Next.js tutorial

You can check out the [Next.js GitHub repository](https://github.com/vercel/next.js) - your feedback and contributions are welcome!

## 🙏 Acknowledgments

- Built with [Rocket.new](https://rocket.new)
- Powered by Next.js and React
- Styled with Tailwind CSS

Built with ❤️ on Rocket.new