import { ImageResponse } from 'next/og';

/**
 * The card shown when a SyncFlix link is pasted into a chat, a post or a search
 * result. Drawn once at build time. Every page points at this one image (see
 * buildMetadata in lib/seo/site.ts).
 *
 * The renderer behind ImageResponse supports only flexbox, and requires an
 * explicit `display: flex` on any element with more than one child.
 */
export const alt = 'SyncFlix - Watch together, perfectly in sync';
export const size = { width: 1200, height: 630 };
export const contentType = 'image/png';

const PLATFORMS = ['Netflix', 'YouTube', 'Prime Video', 'Your own files'];

export default function OpengraphImage() {
  return new ImageResponse(
    <div
      style={{
        width: '100%',
        height: '100%',
        display: 'flex',
        flexDirection: 'column',
        justifyContent: 'space-between',
        padding: 72,
        backgroundColor: '#0a0a0f',
        backgroundImage:
          'radial-gradient(circle at 15% 20%, rgba(110,231,183,0.28), transparent 45%), radial-gradient(circle at 85% 25%, rgba(56,189,248,0.22), transparent 45%), radial-gradient(circle at 50% 100%, rgba(167,139,250,0.22), transparent 50%)',
        color: '#e8e8f0',
        fontFamily: 'sans-serif',
      }}
    >
      <div style={{ display: 'flex', alignItems: 'center', gap: 20 }}>
        <svg width="64" height="64" viewBox="0 0 40 40" fill="none">
          <polygon points="4,8 4,32 22,20" fill="#6ee7b7" />
          <polygon points="14,8 14,32 32,20" fill="#6ee7b7" opacity="0.35" />
        </svg>
        <div style={{ display: 'flex', fontSize: 40, fontWeight: 600 }}>SyncFlix</div>
      </div>

      <div style={{ display: 'flex', flexDirection: 'column' }}>
        <div style={{ display: 'flex', fontSize: 84, fontWeight: 700, lineHeight: 1.05 }}>
          Watch together.
        </div>
        <div
          style={{
            display: 'flex',
            fontSize: 84,
            fontWeight: 700,
            lineHeight: 1.05,
            color: '#6ee7b7',
          }}
        >
          Perfectly in sync.
        </div>
        <div style={{ display: 'flex', marginTop: 28, fontSize: 30, color: '#a0a0b8' }}>
          Free watch parties with video call and chat. No account.
        </div>
      </div>

      <div style={{ display: 'flex', gap: 14 }}>
        {PLATFORMS.map((name) => (
          <div
            key={name}
            style={{
              display: 'flex',
              padding: '12px 22px',
              borderRadius: 999,
              border: '1px solid #2a2a3a',
              backgroundColor: '#111118',
              fontSize: 24,
              color: '#e8e8f0',
            }}
          >
            {name}
          </div>
        ))}
      </div>
    </div>,
    size
  );
}
