import type { MetadataRoute } from 'next';
import { SITE_DESCRIPTION, SITE_NAME } from '@/lib/seo/site';

/** /manifest.webmanifest - name, colours and icon for "add to home screen". */
export default function manifest(): MetadataRoute.Manifest {
  return {
    name: `${SITE_NAME} - Watch Together in Sync`,
    short_name: SITE_NAME,
    description: SITE_DESCRIPTION,
    start_url: '/start',
    display: 'standalone',
    background_color: '#0a0a0f',
    theme_color: '#0a0a0f',
    icons: [
      { src: '/icon.png', sizes: '256x256', type: 'image/png' },
      { src: '/icon.svg', sizes: 'any', type: 'image/svg+xml' },
    ],
  };
}
