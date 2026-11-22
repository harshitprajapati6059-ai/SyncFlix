import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { imageHosts } from './image-hosts.config.mjs';

const projectRoot = path.dirname(fileURLToPath(import.meta.url));

/** @type {import('next').NextConfig} */
const nextConfig = {
  outputFileTracingRoot: projectRoot,
  // Dev-only. Watch mode docks the room into an iframe on the streaming site,
  // and Chrome 142+ refuses any request from a public page (youtube.com) to a
  // local address - so a room served from localhost can never be framed there.
  // Serving dev through a tunnel gives it a public https origin and the gate
  // stops applying; these are the hosts those tunnels hand out, which the dev
  // server must accept as cross-origin callers.
  allowedDevOrigins: [
    '*.devtunnels.ms',
    '*.trycloudflare.com',
    '*.ngrok-free.app',
    '*.ngrok.io',
    '*.loca.lt',
  ],
  devIndicators: false,
  // Apple emoji art (scripts/sync-emoji.mjs). The folder name carries the
  // dataset version, so a file at a given URL never changes: cache it forever.
  async headers() {
    return [
      {
        source: '/emoji/:path*',
        headers: [{ key: 'Cache-Control', value: 'public, max-age=31536000, immutable' }],
      },
    ];
  },
  // Off by default: generating them lengthens every production build, and the
  // maps are then served publicly. Set BROWSER_SOURCE_MAPS=1 for a build you
  // actually need to debug minified stack traces from.
  productionBrowserSourceMaps: process.env.BROWSER_SOURCE_MAPS === '1',
  distDir: process.env.DIST_DIR || '.next',
  typescript: {
    ignoreBuildErrors: true,
  },
  eslint: {
    ignoreDuringBuilds: true,
  },
  images: {
    remotePatterns: imageHosts,
    minimumCacheTTL: 60,
    qualities: [75, 85, 100],
  },
  webpack(config, { dev: dev }) {
    if (dev) {
      const ignoredPaths = (process.env.WATCH_IGNORED_PATHS || '')
        .split(',')
        .map((p) => p.trim())
        .filter(Boolean);
      config.watchOptions = {
        ignored: ignoredPaths.length
          ? ignoredPaths.map((p) => `**/${p.replace(/^\/+|\/+$/g, '')}/**`)
          : undefined,
      };
    }
    return config;
  },
};
export default nextConfig;
