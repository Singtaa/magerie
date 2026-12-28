// Native video playback session lifecycle, for any node body with an in-place
// preview. Descriptor-gated: a session exists iff `descriptor` is set (and
// video is available); created on the first value, updated on change,
// destroyed when it goes undefined and on unmount. An always-on consumer (the
// Monitor) passes its output through; a lazy one passes `playRequested ? json
// : undefined` with `autoplay`, so Stop returns to the poster and Play starts
// fresh from 0.
//
// The session decodes on its own threads and repaints its texture every App
// tick, so <Image textureId> runs at frame rate without React. React sees only
// the status poll, which runs only while it can learn something: every fired
// timer repaints the whole board (App::Update marks the frame dirty after
// TickTimers), so an idle node must not keep one. While it plays, the poll's
// time goes to `clock`, which only the leaves that show it follow; the owner
// re-renders on play, pause and a new duration (#1056).

import { useCallback, useEffect, useMemo, useRef, useState } from "react"
import type { PlaybackStore, VideoTransportHandle } from "../../pipeline"
import { createLiveValue } from "./liveValue"
import type { LiveValue } from "./liveValue"

const STATUS_POLL_MS = 200
/** Unchanged paused polls before the poll stops (or slows, with no frame yet). */
const SETTLE_POLLS = 3
/** The slow check for a session that has not landed a frame: opening, or its
 *  media is not on this machine. The first frame can re-create the texture
 *  (a raster other than the composition's) and brings the duration. */
const NO_FRAME_POLL_MS = 1000

export interface VideoSessionStatus {
    time: number
    duration: number
    playing: boolean
}

/** The part of the status that changes on a transport action, not per poll. */
export interface VideoSessionPlayState {
    duration: number
    playing: boolean
}

export interface UseVideoPlaybackSessionOptions {
    /** Opaque; the caller applies preview-only transforms
     *  (`__previewTransparent`) first. Re-sent on identity change. */
    descriptor: string | undefined
    /** 0..1, live on change without a rebuild. Default 1. */
    volume?: number
    /** Native loop (engine Tick rewinds, so JS never races the coalesced
     *  seek). Live on change without a rebuild; never sent unless asked.
     *  Default false. */
    loop?: boolean
    /** A freshly created session starts playing (sessions open paused at 0).
     *  For lazy consumers, whose descriptor is set only while playing. Default
     *  false. */
    autoplay?: boolean
    /** Every poll, even mid-scrub (the scrub guard only holds back `status`).
     *  Read through a ref. */
    onStatus?: (st: VideoSessionStatus) => void
    /** The board's store and the node: while a session lives, the store can
     *  say what frame it shows (PlaybackStore.videoPlaybackAt). */
    board?: { store: PlaybackStore | undefined; nodeId: string }
}

export interface VideoPlaybackSession {
    /** magerie.video.isAvailable(), computed once. */
    available: boolean
    /** The session's registered output texture, undefined until first status. */
    textureId: string | undefined
    /** Playing and duration from the last poll; null while no session (or
     *  none reported yet). Changes, and re-renders the owner, only when one of
     *  them does: never per poll while it plays. */
    status: VideoSessionPlayState | null
    /** The last polled status, time included, set on every poll that changes
     *  it. Show the time from a small leaf that follows it (useLiveValue);
     *  handlers read `clock.current`. */
    clock: LiveValue<VideoSessionStatus | null>
    /** Why the engine gave up on the frame ("" while it reads, #1476). Show
     *  it over the preview (FrameFailureNote). */
    frameFailure: string
    /** Stable identity: safe to register as a PlaybackStore
     *  VideoTransportHandle. */
    transport: VideoTransportHandle
    /** At the last frame, seekAndPlay(0) rewinds and plays atomically (a
     *  seek()+play() races the coalesced seek and re-pauses at the end). */
    togglePlay(): void
    /** Scrub to a time: seeks, optimistically updates `clock`'s time, and
     *  holds the poll off the thumb until endScrub(). */
    scrub(timeSec: number): void
    endScrub(): void
}

/** The composition's fps from its descriptor JSON; 0 when it has none. */
function descriptorFps(descriptor: string | undefined): number {
    if (!descriptor) return 0
    try {
        return Number((JSON.parse(descriptor) as { fps?: unknown }).fps) || 0
    } catch {
        return 0
    }
}

export function useVideoPlaybackSession({ descriptor, volume = 1, loop = false, autoplay = false, onStatus, board }: UseVideoPlaybackSessionOptions): VideoPlaybackSession {
    const available = useMemo(() => magerie.video.isAvailable(), [])
    const sessionRef = useRef<string>("")
    const [textureId, setTextureId] = useState<string | undefined>(undefined)
    const [status, setStatus] = useState<VideoSessionPlayState | null>(null)
    const [frameFailure, setFrameFailure] = useState("")
    const clock = useMemo(() => createLiveValue<VideoSessionStatus | null>(null), [])
    // Every status goes to the clock; the owner's state follows only a change
    // of playing or duration.
    const publish = useCallback((next: VideoSessionStatus | null) => {
        const prev = clock.current
        clock.set(next)
        if (!next) setStatus(null)
        else if (!prev || prev.playing !== next.playing || prev.duration !== next.duration) {
            setStatus({ duration: next.duration, playing: next.playing })
        }
    }, [clock])
    // While the user drags the scrub slider, the poll must not fight the thumb.
    const scrubbingRef = useRef(false)
    // The loop value the live session was last given (false = never asked).
    const appliedLoopRef = useRef(false)
    const onStatusRef = useRef(onStatus)
    useEffect(() => { onStatusRef.current = onStatus }, [onStatus])
    // The poll's own bookkeeping: the last texture and frame failure it handed
    // React (the last status is `clock.current`), a status fingerprint and how
    // many polls it has held still, and the pending timer. `wakeRef` restarts
    // it at the fast rate.
    const textureIdRef = useRef<string | undefined>(undefined)
    const frameFailureRef = useRef("")
    const pollRef = useRef<{ timer: ReturnType<typeof setTimeout> | null; key: string; still: number }>({ timer: null, key: "", still: 0 })
    const wakeRef = useRef<() => void>(() => {})
    // The board's store hears each play, pause and seek as it is asked (Voice
    // Notes' track): read through a ref, so the transport keeps one identity.
    const boardRef = useRef(board)
    boardRef.current = board
    const told = useCallback((kind: "play" | "pause" | "seek", time: number) => {
        const b = boardRef.current
        b?.store?.noteVideoAction({ node: b.nodeId, kind, time })
    }, [])

    useEffect(() => {
        if (!available) return
        if (!descriptor) {
            if (sessionRef.current) {
                magerie.video.destroySession(sessionRef.current)
                sessionRef.current = ""
                textureIdRef.current = undefined
                setTextureId(undefined)
                frameFailureRef.current = ""
                setFrameFailure("")
                publish(null)
            }
            return
        }
        if (sessionRef.current) {
            magerie.video.setDescriptor(sessionRef.current, descriptor)
        } else {
            sessionRef.current = magerie.video.createSession(descriptor)
            // Fresh sessions inherit the current volume.
            if (sessionRef.current) magerie.video.setSessionVolume(sessionRef.current, volume)
            if (sessionRef.current && loop) magerie.video.setLooping(sessionRef.current, true)
            appliedLoopRef.current = loop
            if (sessionRef.current && autoplay) magerie.video.play(sessionRef.current)
        }
        const st = sessionRef.current ? magerie.video.getStatus(sessionRef.current) : null
        if (st) {
            textureIdRef.current = st.textureId || undefined
            setTextureId(textureIdRef.current)
            publish({ time: st.time, duration: st.duration, playing: st.playing })
        }
        wakeRef.current()
        // volume/loop/autoplay are NOT deps: volume and loop have their own
        // effects, autoplay matters only at create, and this closure is fresh
        // whenever the effect runs.
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [available, descriptor])

    // Apply loop changes to the live session without recreating it. A fresh
    // session takes the value in the create branch above (appliedLoopRef).
    useEffect(() => {
        if (!sessionRef.current || appliedLoopRef.current === loop) return
        magerie.video.setLooping(sessionRef.current, loop)
        appliedLoopRef.current = loop
        wakeRef.current()
    }, [loop])

    // Live volume, no rebuild.
    useEffect(() => {
        if (sessionRef.current) magerie.video.setSessionVolume(sessionRef.current, volume)
    }, [volume])

    // Destroy on unmount.
    useEffect(() => () => {
        if (sessionRef.current) {
            magerie.video.destroySession(sessionRef.current)
            sessionRef.current = ""
        }
    }, [])

    // Status poll: a setTimeout chain, so the rate can change and the chain
    // can end. SETTLE_POLLS unchanged polls while paused stop it (a frame has
    // landed) or slow it to NO_FRAME_POLL_MS (none yet). Status reaches React
    // only on change, so a settled Monitor never re-renders itself.
    useEffect(() => {
        if (!available) return
        const poll = pollRef.current
        const schedule = (ms: number) => {
            if (poll.timer !== null) clearTimeout(poll.timer)
            poll.timer = setTimeout(tick, ms)
        }
        const tick = () => {
            poll.timer = null
            if (!sessionRef.current) return
            const st = magerie.video.getStatus(sessionRef.current)
            if (!st) return
            const tex = st.textureId || undefined
            if (tex && tex !== textureIdRef.current) {
                textureIdRef.current = tex
                setTextureId(tex)
            }
            const prev = clock.current
            const changed = !prev || prev.time !== st.time || prev.duration !== st.duration || prev.playing !== st.playing
            if (changed && !scrubbingRef.current) publish({ time: st.time, duration: st.duration, playing: st.playing })
            onStatusRef.current?.({ time: st.time, duration: st.duration, playing: st.playing })
            const frames = st.composeCount ?? 0
            const failure = st.frameFailure ?? ""
            if (failure !== frameFailureRef.current) {
                frameFailureRef.current = failure
                setFrameFailure(failure)
            }
            const key = `${st.time}|${st.duration}|${st.playing}|${st.textureId}|${frames}|${failure}`
            poll.still = key === poll.key ? poll.still + 1 : 0
            poll.key = key
            if (st.playing || scrubbingRef.current || poll.still < SETTLE_POLLS) schedule(STATUS_POLL_MS)
            // A frame still being read can yet land, or fail (#1476).
            else if (frames <= 0 || st.reading) schedule(NO_FRAME_POLL_MS)
            // else: settled. The next transport call or descriptor change wakes it.
        }
        wakeRef.current = () => {
            if (!sessionRef.current) return
            poll.still = 0
            schedule(STATUS_POLL_MS)
        }
        wakeRef.current()
        return () => {
            if (poll.timer !== null) clearTimeout(poll.timer)
            poll.timer = null
            wakeRef.current = () => {}
        }
    }, [available, clock, publish])

    // Wraps the live sessionRef, so the identity registers once and survives
    // session rebuilds.
    const transport = useMemo<VideoTransportHandle>(() => ({
        seek: (t: number) => { if (sessionRef.current) { magerie.video.seek(sessionRef.current, t); wakeRef.current(); told("seek", t) } },
        play: () => { if (sessionRef.current) { magerie.video.play(sessionRef.current); wakeRef.current(); told("play", clock.current?.time ?? 0) } },
        pause: () => { if (sessionRef.current) { magerie.video.pause(sessionRef.current); wakeRef.current(); told("pause", clock.current?.time ?? 0) } },
        getStatus: () => {
            const st = sessionRef.current ? magerie.video.getStatus(sessionRef.current) : null
            return st ? { time: st.time, duration: st.duration, playing: st.playing, ...(st.soundFailure ? { soundFailure: st.soundFailure } : {}), ...(st.frameFailure ? { frameFailure: st.frameFailure } : {}) } : null
        },
    }), [clock, told])

    const togglePlay = () => {
        const current = clock.current
        if (!sessionRef.current || !current) return
        wakeRef.current()
        // Optimistic, through publish(): the poll compares against the clock.
        if (current.playing) {
            magerie.video.pause(sessionRef.current)
            publish({ ...current, playing: false })
            told("pause", current.time)
        } else if (current.duration > 0 && current.time >= current.duration - 0.05) {
            // seek() is coalesced into the engine Tick while play() runs now, so
            // play resumed AT the end and the engine re-paused. seekAndPlay plays from
            // the seek completion.
            magerie.video.seekAndPlay(sessionRef.current, 0)
            publish({ ...current, playing: true })
            told("seek", 0)
            told("play", 0)
        } else {
            magerie.video.play(sessionRef.current)
            publish({ ...current, playing: true })
            told("play", current.time)
        }
    }

    const scrub = (timeSec: number) => {
        if (!sessionRef.current) return
        scrubbingRef.current = true
        magerie.video.seek(sessionRef.current, timeSec)
        wakeRef.current()
        if (clock.current) publish({ ...clock.current, time: timeSec })
        told("seek", timeSec)
    }

    const endScrub = () => { scrubbingRef.current = false; wakeRef.current() }

    // After the session effect above: the store knows the live session.
    const fps = useMemo(() => descriptorFps(descriptor), [descriptor])
    const store = board?.store
    const nodeId = board?.nodeId
    const live = available && !!descriptor
    useEffect(() => {
        if (!store || !nodeId || !live || !sessionRef.current) return
        return store.registerVideoSession(nodeId, transport, fps, descriptor)
    }, [store, nodeId, live, transport, fps, descriptor])

    return { available, textureId, status, clock, frameFailure, transport, togglePlay, scrub, endScrub }
}
