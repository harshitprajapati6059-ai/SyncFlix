'use client';

import * as React from 'react';
import CursorScrubVideo, {
  type FilmstripFrame,
  type ScrubAxis,
  type ScrubMode,
  type ScrubObjectFit,
  type ScrubTrackingArea,
} from '@/components/CursorScrubVideo';

const FIELD =
  'w-full rounded-md border border-white/15 bg-white/5 px-3 py-2 text-sm text-white outline-none focus:border-white/40';
const CHIP =
  'rounded border border-white/15 px-1.5 py-0.5 text-[10px] text-white/60 hover:border-white/40 hover:text-white';

export default function CursorScrubPage() {
  const [source, setSource] = React.useState<string | File | null>(
    '/videos/cursor-scrub-hero.mp4'
  );
  const [urlInput, setUrlInput] = React.useState('/videos/cursor-scrub-hero.mp4');
  const [mode, setMode] = React.useState<ScrubMode>('auto');
  const [axis, setAxis] = React.useState<ScrubAxis>('horizontal');
  const [trackingArea, setTrackingArea] = React.useState<ScrubTrackingArea>('window');
  const [objectFit, setObjectFit] = React.useState<ScrubObjectFit>('cover');
  const [smoothing, setSmoothing] = React.useState(0.65);
  const [rangeStart, setRangeStart] = React.useState(0);
  const [rangeEnd, setRangeEnd] = React.useState(1);
  const [reverse, setReverse] = React.useState(false);
  const [showPoster, setShowPoster] = React.useState(true);
  const [debug, setDebug] = React.useState(true);
  const [borderRadius, setBorderRadius] = React.useState(16);
  const [filmstrip, setFilmstrip] = React.useState<FilmstripFrame[]>([]);
  const [duration, setDuration] = React.useState(0);

  const onFilmstrip = React.useCallback((frames: FilmstripFrame[]) => {
    setFilmstrip(frames);
    setDuration(frames.length ? frames[frames.length - 1].time : 0);
  }, []);

  const setSourceAndReset = (next: string | File | null) => {
    setFilmstrip([]);
    setSource(next);
  };

  return (
    <main className="min-h-dvh bg-neutral-950 px-6 py-10 text-white">
      <div className="mx-auto flex max-w-5xl flex-col gap-8">
        <header className="flex flex-col gap-2">
          <h1 className="text-2xl font-semibold tracking-tight">Cursor scrub video</h1>
          <p className="text-sm text-white/60">
            Load a clip, then read the filmstrip below: it shows the clip in order, first frame on
            the left. If the left end of the filmstrip is not the pose you want under a far-left
            cursor, turn on <strong className="text-white/80">Reverse</strong>. Use the start and
            end chips to trim the sweep to just the part where the subject actually turns.
          </p>
        </header>

        <div className="grid gap-6 md:grid-cols-[1fr_260px]">
          <div className="flex flex-col gap-4">
            <div className="aspect-video w-full">
              <CursorScrubVideo
                video={source}
                mode={mode}
                axis={axis}
                reverse={reverse}
                trackingArea={trackingArea}
                rangeStart={rangeStart}
                rangeEnd={rangeEnd}
                smoothing={smoothing}
                objectFit={objectFit}
                showPoster={showPoster}
                posterColor="#171717"
                borderRadius={borderRadius}
                debug={debug}
                onFilmstrip={onFilmstrip}
                placeholder={
                  <span className="text-white/50">Pick a video file or paste a URL</span>
                }
              />
            </div>

            {filmstrip.length ? (
              <div className="flex flex-col gap-2">
                <div className="flex items-baseline justify-between text-xs text-white/50">
                  <span>Clip order, first frame on the left</span>
                  <span>{duration.toFixed(2)}s</span>
                </div>
                <div className="grid grid-cols-5 gap-1.5 sm:grid-cols-10">
                  {filmstrip.map((frame) => {
                    const fraction = duration ? frame.time / duration : 0;
                    const inRange =
                      fraction >= Math.min(rangeStart, rangeEnd) &&
                      fraction <= Math.max(rangeStart, rangeEnd);
                    return (
                      <div key={frame.time} className="flex flex-col gap-1">
                        {/* eslint-disable-next-line @next/next/no-img-element */}
                        <img
                          src={frame.src}
                          alt={`Frame at ${frame.time.toFixed(2)} seconds`}
                          className={`w-full rounded border ${
                            inRange ? 'border-white/40' : 'border-transparent opacity-35'
                          }`}
                        />
                        <div className="flex justify-between gap-1">
                          <button
                            type="button"
                            className={CHIP}
                            onClick={() => setRangeStart(fraction)}
                          >
                            start
                          </button>
                          <button
                            type="button"
                            className={CHIP}
                            onClick={() => setRangeEnd(fraction)}
                          >
                            end
                          </button>
                        </div>
                      </div>
                    );
                  })}
                </div>
              </div>
            ) : null}
          </div>

          <aside className="flex flex-col gap-4 text-sm">
            <label className="flex flex-col gap-1.5">
              <span className="text-white/60">Local file</span>
              <input
                type="file"
                accept="video/*"
                className={FIELD}
                onChange={(event) => {
                  const file = event.target.files?.[0];
                  if (file) setSourceAndReset(file);
                }}
              />
            </label>

            <label className="flex flex-col gap-1.5">
              <span className="text-white/60">Or a URL</span>
              <input
                type="text"
                value={urlInput}
                placeholder="/my-clip.mp4"
                className={FIELD}
                onChange={(event) => setUrlInput(event.target.value)}
                onKeyDown={(event) => {
                  if (event.key === 'Enter') setSourceAndReset(urlInput.trim() || null);
                }}
                onBlur={() => setSourceAndReset(urlInput.trim() || null)}
              />
            </label>

            <label className="flex items-center gap-2 rounded-md border border-white/15 bg-white/5 px-3 py-2">
              <input
                type="checkbox"
                checked={reverse}
                onChange={(event) => setReverse(event.target.checked)}
              />
              <span className="font-medium text-white/80">Reverse direction</span>
            </label>

            <label className="flex flex-col gap-1.5">
              <span className="text-white/60">Mode</span>
              <select
                value={mode}
                className={FIELD}
                onChange={(event) => setMode(event.target.value as ScrubMode)}
              >
                <option value="auto">Auto</option>
                <option value="prerender">Prerender frames</option>
                <option value="seek">Seek (needs all-keyframe file)</option>
              </select>
            </label>

            <label className="flex flex-col gap-1.5">
              <span className="text-white/60">Axis</span>
              <select
                value={axis}
                className={FIELD}
                onChange={(event) => setAxis(event.target.value as ScrubAxis)}
              >
                <option value="horizontal">Horizontal</option>
                <option value="vertical">Vertical</option>
              </select>
            </label>

            <label className="flex flex-col gap-1.5">
              <span className="text-white/60">Track</span>
              <select
                value={trackingArea}
                className={FIELD}
                onChange={(event) => setTrackingArea(event.target.value as ScrubTrackingArea)}
              >
                <option value="window">Window</option>
                <option value="component">Component</option>
              </select>
            </label>

            <label className="flex flex-col gap-1.5">
              <span className="text-white/60">Fit</span>
              <select
                value={objectFit}
                className={FIELD}
                onChange={(event) => setObjectFit(event.target.value as ScrubObjectFit)}
              >
                <option value="cover">Cover</option>
                <option value="contain">Contain</option>
                <option value="fill">Fill</option>
              </select>
            </label>

            <label className="flex flex-col gap-1.5">
              <span className="text-white/60">Range start {rangeStart.toFixed(2)}</span>
              <input
                type="range"
                min={0}
                max={1}
                step={0.01}
                value={rangeStart}
                onChange={(event) => setRangeStart(Number(event.target.value))}
              />
            </label>

            <label className="flex flex-col gap-1.5">
              <span className="text-white/60">Range end {rangeEnd.toFixed(2)}</span>
              <input
                type="range"
                min={0}
                max={1}
                step={0.01}
                value={rangeEnd}
                onChange={(event) => setRangeEnd(Number(event.target.value))}
              />
            </label>

            <label className="flex flex-col gap-1.5">
              <span className="text-white/60">Smoothing {smoothing.toFixed(2)}</span>
              <input
                type="range"
                min={0.02}
                max={1}
                step={0.01}
                value={smoothing}
                onChange={(event) => setSmoothing(Number(event.target.value))}
              />
            </label>

            <label className="flex flex-col gap-1.5">
              <span className="text-white/60">Radius {borderRadius}px</span>
              <input
                type="range"
                min={0}
                max={64}
                step={1}
                value={borderRadius}
                onChange={(event) => setBorderRadius(Number(event.target.value))}
              />
            </label>

            <label className="flex items-center gap-2">
              <input
                type="checkbox"
                checked={debug}
                onChange={(event) => setDebug(event.target.checked)}
              />
              <span className="text-white/60">Debug readout</span>
            </label>

            <label className="flex items-center gap-2">
              <input
                type="checkbox"
                checked={showPoster}
                onChange={(event) => setShowPoster(event.target.checked)}
              />
              <span className="text-white/60">Poster until ready</span>
            </label>
          </aside>
        </div>
      </div>
    </main>
  );
}
