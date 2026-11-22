/**
 * SyncFlix AI - the room's co-watcher.
 *
 * Two jobs, both small and both about the room you are in:
 *
 * - `ask`: someone types "@ai ..." in chat. The answer is posted back into the
 *   chat for everyone, grounded in what the room is watching (platform, title,
 *   where playback is) and what was just said.
 * - `catchup`: you were away (or held the video with "BRB"). A few lines on
 *   what the chat talked about while you were gone.
 *
 * Backed by Google's Gemini API on its free tier. The key lives only here, on
 * the server: set GEMINI_API_KEY (get one free at https://aistudio.google.com/apikey)
 * in .env.local for dev and in Netlify's environment for the deployed site.
 * With no key the route answers 503 { error: 'not_configured' } and the room
 * UI says AI is not set up - nothing else depends on it.
 */

import { NextResponse } from 'next/server';
import {
  aiModels,
  isKeyRejection,
  markAnswered,
  markOutOfQuota,
  markRejected,
  poolKeys,
  usableKeys,
} from '@/lib/ai/keyPool';

export const dynamic = 'force-dynamic';

/** One attempt (one key on one model) gets this long before the next is tried... */
const ATTEMPT_TIMEOUT_MS = 7000;
const ENDPOINT = (model: string) =>
  `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent`;

// Token budget. Input is nearly all of the cost (answers are ~20-80 tokens),
// so the prompt carries only as much chat as the task needs: a question needs
// the last few exchanges, a catch-up needs what was missed.
const MAX_QUESTION = 300;
const ASK_CHAT_LINES = 12;
const CATCHUP_CHAT_LINES = 40;
const MAX_LINE = 160;
const MAX_PEOPLE = 8;
/** Room for a short answer and nothing else; the prompt asks for under 70 words. */
const MAX_OUTPUT_TOKENS = { ask: 200, catchup: 160 } as const;
/** ...and the whole answer this long, so the client's spinner never sits forever. */
const TIMEOUT_MS = 16000;

/**
 * Per-instance rate limit. Not a security boundary - a serverless function can
 * run as many instances as it likes - but it stops one chatty room from burning
 * a free tier's per-minute quota for everyone else.
 */
const WINDOW_MS = 60_000;
const MAX_PER_WINDOW = 12;
const hits = new Map<string, number[]>();
function limited(key: string): boolean {
  const now = Date.now();
  const recent = (hits.get(key) ?? []).filter((t) => now - t < WINDOW_MS);
  if (recent.length >= MAX_PER_WINDOW) {
    hits.set(key, recent);
    return true;
  }
  recent.push(now);
  hits.set(key, recent);
  if (hits.size > 5000) hits.clear();
  return false;
}

export interface AiRequest {
  task: 'ask' | 'catchup';
  question?: string;
  /** Who is asking, so the answer can address them. */
  asker?: string;
  context?: {
    platform?: string | null;
    title?: string | null;
    videoUrl?: string | null;
    /** Seconds into the video. */
    position?: number | null;
    playing?: boolean | null;
    people?: string[];
    /** Recent chat, oldest first. */
    /** Recent chat, oldest first. `ai` marks SyncFlix AI's own earlier answers. */
    chat?: { u: string; m: string; ai?: boolean }[];
  };
}

export interface AiResponse {
  text?: string;
  error?: 'not_configured' | 'rate_limited' | 'bad_request' | 'upstream';
}

const clip = (v: unknown, n: number) => (typeof v === 'string' ? v.slice(0, n) : '');

function clock(seconds: number): string {
  const s = Math.max(0, Math.floor(seconds));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const sec = s % 60;
  const mm = h ? String(m).padStart(2, '0') : String(m);
  return `${h ? `${h}:` : ''}${mm}:${String(sec).padStart(2, '0')}`;
}

/**
 * What the AI knows about the app it lives in, for "what is this?" / "how do I
 * ...?" questions. Keep it in step with the landing page's feature list. Sent
 * only when the question is about the app (see ABOUT_APP): it is a third of a
 * short prompt, and most questions are about the show.
 */
const SYNCFLIX_FACTS =
  ' About SyncFlix (the app you are in): free watch-party app, no accounts - pick a ' +
  'name, create a room, share its code or invite link. Play/pause/seek sync for ' +
  'everyone live. The browser extension drives the real player on YouTube, Netflix ' +
  'and Prime Video; without it "Watch here" plays a YouTube link or a local video ' +
  'file in the room. "Host controls only" lets one person drive. Rooms have chat ' +
  '(replies, reactions, @mentions), video calls, live sync presence, BRB (pauses for ' +
  'everyone until you are back, then 3-2-1) and you: @ai questions and "Catch me up".';
const ABOUT_APP =
  /\b(syncflix|this (app|site|website|platform|room)|the (app|site|website|platform)|extension|features?|how (do|can|to)|invite|host|brb|sync|video call|room code|join)\b/i;

type Turn = { role: 'user' | 'model'; parts: { text: string }[] };

function buildPrompt(req: AiRequest): { system: string; contents: Turn[] } | null {
  const ctx = req.context ?? {};
  const lines = (Array.isArray(ctx.chat) ? ctx.chat : []).slice(
    req.task === 'catchup' ? -CATCHUP_CHAT_LINES : -ASK_CHAT_LINES
  );
  const asker = clip(req.asker, 40) || 'Someone';
  const watching = [
    ctx.platform ? `Platform: ${clip(ctx.platform, 60)}` : null,
    ctx.title ? `Title: ${clip(ctx.title, 200)}` : null,
    typeof ctx.position === 'number'
      ? `Playback: ${clock(ctx.position)} (${ctx.playing ? 'playing' : 'paused'})`
      : null,
    Array.isArray(ctx.people) && ctx.people.length
      ? `In the room: ${ctx.people
          .slice(0, MAX_PEOPLE)
          .map((p) => clip(p, 40))
          .join(', ')}`
      : null,
  ]
    .filter(Boolean)
    .join('\n');

  const base =
    'You are SyncFlix AI, a friendly co-watcher in a watch-party chat. Reply in 1-3 ' +
    'casual sentences, under 70 words, plain text, no markdown or lists. No spoilers ' +
    'unless asked. You only know the title, playback position and chat, not the ' +
    'video itself; if unsure of a fact, say so briefly.';

  if (req.task === 'ask') {
    const q = clip(req.question, MAX_QUESTION).trim();
    if (!q) return null;
    const system =
      base +
      ' Chat lines are "name: message"; your past replies are your turns. Read new ' +
      'messages as follow-ups to what you said and act on them. For recommendations, ' +
      'name 2-3 real titles with a few words why, choosing yourself if they have no ' +
      'preference. Never repeat a question.' +
      (ABOUT_APP.test(q) ? SYNCFLIX_FACTS : '');

    // Room chat as alternating turns: the AI's lines are its own (model) turns,
    // everything people said between them is folded into one user turn.
    const contents: Turn[] = [];
    const push = (role: Turn['role'], text: string) => {
      const last = contents[contents.length - 1];
      if (last?.role === role) last.parts[0].text += `\n${text}`;
      else contents.push({ role, parts: [{ text }] });
    };
    push('user', `[Room]\n${watching || 'Nothing is playing yet.'}\n\n[Chat]`);
    for (const l of lines) {
      const m = clip(l?.m, MAX_LINE);
      if (!m) continue;
      if (l?.ai) push('model', m);
      else push('user', `${clip(l?.u, 40) || 'someone'}: ${m}`);
    }
    push('user', `${asker} (to you): ${q}`);
    return { system, contents };
  }
  if (req.task === 'catchup') {
    const chat = lines
      .map((l) => `${l?.ai ? 'SyncFlix AI' : clip(l?.u, 40) || 'someone'}: ${clip(l?.m, MAX_LINE)}`)
      .join('\n');
    if (!chat) return null;
    return {
      system:
        base +
        ' Catch up someone who stepped away: summarise the chat in 2-3 short sentences, ' +
        'naming who said notable things. Never invent messages.',
      contents: [
        {
          role: 'user',
          parts: [{ text: `${watching}\n\nChat while ${asker} was away:\n${chat}` }],
        },
      ],
    };
  }
  return null;
}

/**
 * The title of a YouTube video, from its public oEmbed endpoint (no key). The
 * room only knows the video id, and "what are we watching?" is the first thing
 * the co-watcher needs. Cached per instance; a miss just means no title.
 */
const titleCache = new Map<string, string | null>();
async function youTubeTitle(url: string | null | undefined): Promise<string | null> {
  if (!url || !/^https:\/\/(www\.|m\.)?(youtube\.com|youtu\.be)\//.test(url)) return null;
  if (titleCache.has(url)) return titleCache.get(url)!;
  try {
    const res = await fetch(
      `https://www.youtube.com/oembed?format=json&url=${encodeURIComponent(url)}`,
      { signal: AbortSignal.timeout(3000) }
    );
    const title = res.ok ? (((await res.json()) as { title?: string }).title ?? null) : null;
    if (titleCache.size > 500) titleCache.clear();
    titleCache.set(url, title);
    return title;
  } catch {
    return null;
  }
}

export async function POST(request: Request) {
  if (!poolKeys().length) {
    return NextResponse.json<AiResponse>({ error: 'not_configured' }, { status: 503 });
  }

  const ip =
    request.headers.get('x-nf-client-connection-ip') ??
    request.headers.get('x-forwarded-for')?.split(',')[0]?.trim() ??
    'local';
  if (limited(ip)) {
    return NextResponse.json<AiResponse>({ error: 'rate_limited' }, { status: 429 });
  }

  let body: AiRequest;
  try {
    body = (await request.json()) as AiRequest;
  } catch {
    return NextResponse.json<AiResponse>({ error: 'bad_request' }, { status: 400 });
  }
  if (body?.context && !body.context.title) {
    body.context.title = await youTubeTitle(body.context.videoUrl);
  }
  const prompt = buildPrompt(body);
  if (!prompt) return NextResponse.json<AiResponse>({ error: 'bad_request' }, { status: 400 });

  const payload = JSON.stringify({
    systemInstruction: { parts: [{ text: prompt.system }] },
    contents: prompt.contents,
    generationConfig: {
      temperature: 0.7,
      maxOutputTokens: MAX_OUTPUT_TOKENS[body.task === 'catchup' ? 'catchup' : 'ask'],
    },
  });
  const deadline = Date.now() + TIMEOUT_MS;
  let sawRateLimit = false;

  // Models outside, keys inside: a 429 is about a key's quota, so the next key
  // gets the same model; a busy or missing model is Google's problem with that
  // model, so every key would hit it - move on to the next model instead.
  models: for (const model of aiModels()) {
    const keys = usableKeys(model);
    if (!keys.length) {
      sawRateLimit = true;
      continue;
    }
    for (const { slot, key } of keys) {
      const budget = Math.min(ATTEMPT_TIMEOUT_MS, deadline - Date.now());
      if (budget < 1000) break models;
      let res: Response;
      try {
        res = await fetch(ENDPOINT(model), {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'x-goog-api-key': key },
          body: payload,
          signal: AbortSignal.timeout(budget),
        });
      } catch (err) {
        console.warn('[ai] request failed', model, slot, err instanceof Error ? err.message : err);
        continue models;
      }
      if (!res.ok) {
        const detail = await res.text().catch(() => '');
        if (res.status === 429) {
          const bench = markOutOfQuota(key, model, detail);
          sawRateLimit = true;
          console.warn(
            `[ai] ${slot} out of quota on ${model} (${bench.reason}) until ${new Date(bench.until).toISOString()}`
          );
          continue; // next key, same model
        }
        if (isKeyRejection(res.status, detail)) {
          markRejected(key);
          console.warn(`[ai] ${slot} rejected by Google (${res.status})`);
          continue; // next key
        }
        console.warn('[ai] upstream', model, slot, res.status, detail.slice(0, 200));
        if (res.status === 400) break models; // our request, not the key or model
        continue models;
      }
      const data = (await res.json()) as {
        candidates?: { content?: { parts?: { text?: string; thought?: boolean }[] } }[];
        usageMetadata?: { promptTokenCount?: number; totalTokenCount?: number };
      };
      if (process.env.NODE_ENV === 'development') {
        const u = data.usageMetadata;
        console.info(
          `[ai] ${body.task} via ${model} (${slot}): ${u?.promptTokenCount ?? '?'} in, ${u?.totalTokenCount ?? '?'} total`
        );
      }
      const text = (data.candidates?.[0]?.content?.parts ?? [])
        .filter((p) => !p.thought)
        .map((p) => p.text ?? '')
        .join('')
        .replace(/\*\*|__|^#+\s*/gm, '')
        .trim()
        .slice(0, 1200);
      if (text) {
        markAnswered(key);
        return NextResponse.json<AiResponse>({ text });
      }
      console.warn('[ai] empty answer from', model, slot);
      continue models;
    }
  }

  return sawRateLimit
    ? NextResponse.json<AiResponse>({ error: 'rate_limited' }, { status: 429 })
    : NextResponse.json<AiResponse>({ error: 'upstream' }, { status: 502 });
}
