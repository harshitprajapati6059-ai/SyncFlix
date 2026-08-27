import * as React from "react"
import { addPropertyControls, ControlType, useIsStaticRenderer } from "framer"

// Framer code component. Paste this whole file into a new code component in Framer.
// The framer-free twin used inside the SyncFlix app lives at
// website/src/components/CursorScrubVideo.tsx.

interface CursorScrubVideoProps {
    videoFile: unknown
    axis: "horizontal" | "vertical"
    reverse: boolean
    trackingArea: "component" | "window"
    rangeStart: number
    rangeEnd: number
    smoothing: number
    objectFit: "cover" | "contain" | "fill"
    showPoster: boolean
    posterColor: string
    borderRadius: number
    debug: boolean
}

/** Below this delta a seek is not worth issuing. */
const SEEK_EPSILON = 1 / 240
/** A seek that never reports back is assumed lost after this long. */
const SEEK_TIMEOUT_MS = 500
/** Seeking to the exact duration is unreliable, so stop just short of it. */
const END_MARGIN = 0.04
/** Where the playhead sits before the cursor has ever moved. */
const REST_POSITION = 0.5

function clamp(value: number, min: number, max: number): number {
    if (value < min) return min
    if (value > max) return max
    return value
}

function clamp01(value: number): number {
    return clamp(value, 0, 1)
}

type ResolvedSource = { src: string; revoke: boolean }

function canMakeObjectUrl(): boolean {
    return (
        typeof URL !== "undefined" && typeof URL.createObjectURL === "function"
    )
}

function fromBlob(value: unknown): ResolvedSource | null {
    if (typeof Blob === "undefined" || !(value instanceof Blob)) return null
    if (!canMakeObjectUrl()) return null
    return { src: URL.createObjectURL(value), revoke: true }
}

const DIRECT_KEYS = ["src", "url", "href", "path"]
const NESTED_KEYS = ["file", "asset", "value", "video", "data"]

/**
 * Framer's File control hands back a plain URL string in most cases, but a
 * File/Blob or a wrapper object while a fresh upload is still settling.
 */
function resolveSource(value: unknown): ResolvedSource | null {
    if (!value) return null

    if (typeof value === "string") {
        return value.trim() ? { src: value, revoke: false } : null
    }

    const blob = fromBlob(value)
    if (blob) return blob

    if (typeof value !== "object") return null
    const record = value as Record<string, unknown>

    for (const key of DIRECT_KEYS) {
        const candidate = record[key]
        if (typeof candidate === "string" && candidate.trim()) {
            return { src: candidate, revoke: false }
        }
    }

    for (const key of NESTED_KEYS) {
        const candidate = record[key]
        if (typeof candidate === "string" && candidate.trim()) {
            return { src: candidate, revoke: false }
        }
        if (!candidate || typeof candidate !== "object") continue

        const nestedBlob = fromBlob(candidate)
        if (nestedBlob) return nestedBlob

        const nested = candidate as Record<string, unknown>
        for (const nestedKey of DIRECT_KEYS) {
            const nestedValue = nested[nestedKey]
            if (typeof nestedValue === "string" && nestedValue.trim()) {
                return { src: nestedValue, revoke: false }
            }
        }
    }

    return null
}

/**
 * Drives a video's playhead from cursor position.
 *
 * Getting a subject to actually follow the cursor:
 *  1. Turn on Debug and check the cursor % tracks the way you expect.
 *  2. If the subject looks away from the cursor, turn on Reverse. Your clip
 *     runs the opposite direction to the axis, which is a coin flip nothing in
 *     the code can infer.
 *  3. Trim Range start / Range end so the extremes of the axis land on the
 *     extremes of the turn. Most clips hold still for a beat at either end, and
 *     those dead frames are what make the tracking feel loose across the whole
 *     sweep.
 *  4. Raise Smoothing toward 1 for a tighter lock, lower it for more drift.
 *
 * For buttery scrubbing, encode the video with every frame as a keyframe:
 * ffmpeg -i in.mp4 -c:v libx264 -preset slow -crf 18 -g 1 -keyint_min 1 \
 *   -x264-params "scenecut=0" -profile:v high -pix_fmt yuv420p \
 *   -movflags +faststart -an out.mp4
 *
 * @framerSupportedLayoutWidth any-prefer-fixed
 * @framerSupportedLayoutHeight any-prefer-fixed
 * @framerIntrinsicWidth 600
 * @framerIntrinsicHeight 400
 */
export default function CursorScrubVideo(props: Partial<CursorScrubVideoProps>) {
    const {
        videoFile,
        axis = "horizontal",
        reverse = false,
        trackingArea = "window",
        rangeStart = 0,
        rangeEnd = 1,
        smoothing = 0.3,
        objectFit = "cover",
        showPoster = true,
        posterColor = "#F5F5F5",
        borderRadius = 0,
        debug = false,
    } = props

    const isStaticRenderer = useIsStaticRenderer()

    const rootRef = React.useRef<HTMLDivElement | null>(null)
    const videoRef = React.useRef<HTMLVideoElement | null>(null)
    const debugRef = React.useRef<HTMLDivElement | null>(null)

    const rafRef = React.useRef(0)
    const lastFrameRef = React.useRef(0)
    /** Raw cursor position in client coordinates, or null before the first move. */
    const pointerRef = React.useRef<{ x: number; y: number } | null>(null)
    /** Smoothed playback position in seconds. */
    const currentTimeRef = React.useRef(0)
    const durationRef = React.useRef(0)
    const readyRef = React.useRef(false)
    const seekPendingRef = React.useRef(false)
    const seekIssuedAtRef = React.useRef(0)
    const snapNextFrameRef = React.useRef(true)

    // Read inside the rAF loop, so changing a prop never restarts it.
    const optionsRef = React.useRef({
        axis,
        reverse,
        trackingArea,
        rangeStart,
        rangeEnd,
        smoothing,
    })
    optionsRef.current = {
        axis,
        reverse,
        trackingArea,
        rangeStart,
        rangeEnd,
        smoothing,
    }

    const [videoSrc, setVideoSrc] = React.useState("")
    const [isReady, setIsReady] = React.useState(false)

    // Resolve the source and own the object URL lifetime.
    React.useEffect(() => {
        const resolved = resolveSource(videoFile)
        setVideoSrc(resolved?.src ?? "")
        setIsReady(false)

        readyRef.current = false
        durationRef.current = 0
        currentTimeRef.current = 0
        seekPendingRef.current = false
        snapNextFrameRef.current = true

        return () => {
            if (resolved?.revoke) URL.revokeObjectURL(resolved.src)
        }
    }, [videoFile])

    // Wire up the media element for the current source.
    React.useEffect(() => {
        const el = videoRef.current
        if (!el || !videoSrc) return

        let disposed = false
        let kicked = false

        const markReady = () => {
            if (disposed || readyRef.current) return
            if (!Number.isFinite(el.duration) || el.duration <= 0) return
            durationRef.current = el.duration
            readyRef.current = true
            setIsReady(true)
        }

        // Safari will not paint a frame until the element has played once.
        const kickDecoder = () => {
            if (disposed || kicked) return
            kicked = true
            const settle = () => {
                if (disposed) return
                el.pause()
                try {
                    el.currentTime = 0
                } catch {
                    // Seeking can throw while the element is tearing down.
                }
                markReady()
            }
            const played = el.play()
            if (played && typeof played.then === "function") {
                played.then(settle, settle)
            } else {
                settle()
            }
        }

        const onLoadedMetadata = () => {
            durationRef.current = Number.isFinite(el.duration) ? el.duration : 0
        }
        const onLoadedData = () => {
            onLoadedMetadata()
            kickDecoder()
        }
        const onSeeking = () => {
            seekPendingRef.current = true
        }
        const onSeeked = () => {
            seekPendingRef.current = false
        }

        el.addEventListener("loadedmetadata", onLoadedMetadata)
        el.addEventListener("loadeddata", onLoadedData)
        el.addEventListener("canplay", onLoadedData)
        el.addEventListener("canplaythrough", onLoadedData)
        el.addEventListener("seeking", onSeeking)
        el.addEventListener("seeked", onSeeked)

        el.disableRemotePlayback = true
        el.load()

        // A cached source can already be past these events by the time we attach.
        if (el.readyState >= 2) onLoadedData()
        else if (el.readyState >= 1) onLoadedMetadata()

        return () => {
            disposed = true
            el.removeEventListener("loadedmetadata", onLoadedMetadata)
            el.removeEventListener("loadeddata", onLoadedData)
            el.removeEventListener("canplay", onLoadedData)
            el.removeEventListener("canplaythrough", onLoadedData)
            el.removeEventListener("seeking", onSeeking)
            el.removeEventListener("seeked", onSeeked)
        }
    }, [videoSrc])

    // Cursor tracking. Always listens on the window, so the playhead keeps
    // tracking when the cursor is outside the component instead of freezing on a
    // stale value. The handler only records raw coordinates; the rAF loop maps
    // them, which keeps the layout read out of the event and picks up scroll and
    // resize for free.
    React.useEffect(() => {
        if (isStaticRenderer || typeof window === "undefined") return

        const onPointerMove = (event: PointerEvent) => {
            pointerRef.current = { x: event.clientX, y: event.clientY }
        }

        window.addEventListener("pointermove", onPointerMove, { passive: true })
        return () => window.removeEventListener("pointermove", onPointerMove)
    }, [isStaticRenderer])

    // The scrub loop.
    React.useEffect(() => {
        if (isStaticRenderer) return
        if (!videoSrc || typeof window === "undefined") return

        lastFrameRef.current = 0

        const tick = (now: number) => {
            rafRef.current = requestAnimationFrame(tick)

            const el = videoRef.current
            const duration = durationRef.current
            const last = lastFrameRef.current
            lastFrameRef.current = now
            if (!el || !readyRef.current || duration <= 0) return

            const opts = optionsRef.current
            const horizontal = opts.axis === "horizontal"
            const pointer = pointerRef.current

            // Cursor position along the tracked axis, 0..1.
            let cursor = REST_POSITION
            if (pointer) {
                if (opts.trackingArea === "window") {
                    const size = horizontal
                        ? window.innerWidth
                        : window.innerHeight
                    cursor = clamp01(
                        (horizontal ? pointer.x : pointer.y) / (size || 1)
                    )
                } else {
                    const rect = rootRef.current?.getBoundingClientRect()
                    if (rect) {
                        const size = horizontal ? rect.width : rect.height
                        const offset = horizontal
                            ? pointer.x - rect.left
                            : pointer.y - rect.top
                        cursor = clamp01(offset / (size || 1))
                    }
                }
            }

            // Map onto the usable slice of the clip. Swapping the bounds is a
            // second way to reverse, so normalise them rather than trusting order.
            const frame = opts.reverse ? 1 - cursor : cursor
            const lo = clamp01(Math.min(opts.rangeStart, opts.rangeEnd))
            const hi = clamp01(Math.max(opts.rangeStart, opts.rangeEnd))
            const target = clamp(
                (lo + frame * (hi - lo)) * duration,
                0,
                Math.max(0, duration - END_MARGIN)
            )

            if (snapNextFrameRef.current) {
                snapNextFrameRef.current = false
                currentTimeRef.current = target
            } else {
                // Frame-rate independent exponential easing, normalised to 60fps.
                const dt = last ? Math.min((now - last) / 1000, 0.1) : 1 / 60
                const factor = clamp01(opts.smoothing)
                const alpha =
                    factor >= 1 ? 1 : 1 - Math.pow(1 - factor, dt * 60)
                currentTimeRef.current +=
                    (target - currentTimeRef.current) * alpha
            }

            const next = currentTimeRef.current

            if (debugRef.current) {
                debugRef.current.textContent =
                    `${opts.axis}${opts.reverse ? " reversed" : ""} / ${opts.trackingArea} - ` +
                    `cursor ${Math.round(cursor * 100)}% - frame ${Math.round(frame * 100)}% - ` +
                    `${next.toFixed(2)}s of ${duration.toFixed(2)}s`
            }

            // Stacking seeks makes the browser drop them, so wait for the last
            // one to land. The timeout covers seeks that never report back.
            if (seekPendingRef.current) {
                if (now - seekIssuedAtRef.current < SEEK_TIMEOUT_MS) return
                seekPendingRef.current = false
            }

            if (Math.abs(el.currentTime - next) <= SEEK_EPSILON) return

            seekPendingRef.current = true
            seekIssuedAtRef.current = now
            try {
                el.currentTime = next
            } catch {
                seekPendingRef.current = false
            }
        }

        rafRef.current = requestAnimationFrame(tick)
        return () => {
            cancelAnimationFrame(rafRef.current)
            rafRef.current = 0
        }
    }, [isStaticRenderer, videoSrc])

    return (
        <div
            ref={rootRef}
            style={{
                position: "relative",
                width: "100%",
                height: "100%",
                overflow: "hidden",
                borderRadius,
                background: posterColor,
                display: "flex",
                alignItems: "center",
                justifyContent: "center",
            }}
        >
            {videoSrc ? (
                <>
                    <video
                        ref={videoRef}
                        src={videoSrc}
                        muted
                        playsInline
                        preload="auto"
                        style={{
                            width: "100%",
                            height: "100%",
                            objectFit,
                            display: "block",
                        }}
                    />
                    {showPoster ? (
                        <div
                            aria-hidden
                            style={{
                                position: "absolute",
                                inset: 0,
                                background: posterColor,
                                opacity: isReady ? 0 : 1,
                                transition: "opacity 220ms ease",
                                pointerEvents: "none",
                            }}
                        />
                    ) : null}
                    {debug ? (
                        <div
                            ref={debugRef}
                            style={{
                                position: "absolute",
                                left: 8,
                                bottom: 8,
                                padding: "4px 8px",
                                borderRadius: 4,
                                background: "rgba(0, 0, 0, 0.7)",
                                color: "#FFFFFF",
                                font: "11px/1.4 ui-monospace, SFMono-Regular, Menlo, monospace",
                                whiteSpace: "nowrap",
                                pointerEvents: "none",
                            }}
                        />
                    ) : null}
                </>
            ) : (
                <div
                    style={{
                        display: "flex",
                        alignItems: "center",
                        justifyContent: "center",
                        width: "100%",
                        height: "100%",
                        padding: 12,
                        color: "#000000",
                        fontSize: 14,
                        lineHeight: "1.2em",
                        letterSpacing: "-0.01em",
                        textAlign: "center",
                    }}
                >
                    Add a video file
                </div>
            )}
        </div>
    )
}

addPropertyControls(CursorScrubVideo, {
    videoFile: {
        type: ControlType.File,
        title: "Video",
        allowedFileTypes: ["mp4", "webm", "mov", "m4v", "ogv"],
    },
    axis: {
        type: ControlType.Enum,
        title: "Axis",
        options: ["horizontal", "vertical"],
        optionTitles: ["Horizontal", "Vertical"],
        defaultValue: "horizontal",
        displaySegmentedControl: true,
    },
    reverse: {
        type: ControlType.Boolean,
        title: "Reverse",
        description:
            "Flip if the subject turns away from the cursor instead of toward it.",
        defaultValue: false,
        enabledTitle: "Yes",
        disabledTitle: "No",
    },
    trackingArea: {
        type: ControlType.Enum,
        title: "Track",
        options: ["window", "component"],
        optionTitles: ["Window", "Component"],
        defaultValue: "window",
        displaySegmentedControl: true,
    },
    rangeStart: {
        type: ControlType.Number,
        title: "Range start",
        description: "Trim dead frames off the head of the clip.",
        min: 0,
        max: 1,
        step: 0.01,
        defaultValue: 0,
        displayStepper: false,
    },
    rangeEnd: {
        type: ControlType.Number,
        title: "Range end",
        min: 0,
        max: 1,
        step: 0.01,
        defaultValue: 1,
        displayStepper: false,
    },
    smoothing: {
        type: ControlType.Number,
        title: "Smoothing",
        description: "Higher locks tighter to the cursor, lower drifts more.",
        min: 0.02,
        max: 1,
        step: 0.01,
        defaultValue: 0.3,
    },
    objectFit: {
        type: ControlType.Enum,
        title: "Fit",
        options: ["cover", "contain", "fill"],
        optionTitles: ["Cover", "Contain", "Fill"],
        defaultValue: "cover",
        displaySegmentedControl: true,
    },
    showPoster: {
        type: ControlType.Boolean,
        title: "Poster",
        defaultValue: true,
        enabledTitle: "Show",
        disabledTitle: "Hide",
    },
    posterColor: {
        type: ControlType.Color,
        title: "Poster color",
        defaultValue: "#F5F5F5",
        hidden: (props) => !props.showPoster,
    },
    borderRadius: {
        type: ControlType.Number,
        title: "Radius",
        min: 0,
        max: 200,
        step: 1,
        unit: "px",
        defaultValue: 0,
    },
    debug: {
        type: ControlType.Boolean,
        title: "Debug",
        description: "Overlay the live cursor and playhead readout while tuning.",
        defaultValue: false,
        enabledTitle: "On",
        disabledTitle: "Off",
    },
})
