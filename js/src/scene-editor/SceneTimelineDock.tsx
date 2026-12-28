// The Scene editor's timeline dock (docs/design/shared-timeline.md, phase
// 3): the shared Timeline over sceneTimeline's model of the open scene.
// Shown when the scene has anything in time (keys, clips or events), or
// while a mesh or an effect is picked, so a first block has a row to land
// on (Scene editing, piece 2). A scrub or playback sets the scene's time
// natively (each body takes its pose); a key move, scale or key mark is one
// undo step.

import React, { useEffect, useMemo, useRef, useState } from "react"
import { useSharedValue } from "../animation"
import type { ActionLog } from "../actions"
import type { SceneObjectRow } from "../magerie"
import { Timeline } from "../timeline"
import type { TimelineAction } from "../timeline"
import { keyMarkOps, moveKeys, sceneTimelineModel, selectKeys } from "./sceneTimeline"
import { useSceneKey } from "./sceneKeys"
import { keyCommandForRow, runSceneOps } from "./sceneCommands"

export const SCENE_TIMELINE_HEIGHT = 260

export interface SceneTimelineDockProps {
    nodeId: string
    sceneId: string
    /** The scene's object rows, re-read on each change. */
    objects: readonly SceneObjectRow[]
    /** The editor's selection: a picked mesh or effect shows the dock. */
    selection?: readonly number[]
    getLog?: () => ActionLog | null
    /** Whether the dock shows (the scene has something in time, or a mesh
     *  or an effect is picked). */
    onDocked?: (docked: boolean) => void
    /** True while a scrub, key drag or Alt scale is under way: the Action
     *  Bar stays down over the timeline then. */
    onBusyChange?: (busy: boolean) => void
    style?: object
}

export function SceneTimelineDock({ nodeId, sceneId, objects, selection, getLog, onDocked, onBusyChange, style }: SceneTimelineDockProps) {
    const playhead = useSharedValue(0)
    const [frame, setFrame] = useState(0)
    const [open, setOpen] = useState<ReadonlySet<string>>(() => new Set())
    const [selected, setSelected] = useState<ReadonlySet<string>>(() => new Set())
    const [playing, setPlaying] = useState(false)
    const [loop, setLoop] = useState(false)
    const picked = useMemo(() => new Set(selection ?? []), [selection])
    const model = useMemo(() => sceneTimelineModel(sceneId, objects, open, selected, frame, picked), [sceneId, objects, open, selected, frame, picked])

    const docked = useMemo(() => model.timed || (selection ?? []).some(id => {
        const kind = objects.find(o => o.id === id)?.kind
        return kind === "mesh" || kind === "effect"
    }), [model.timed, selection, objects])
    useEffect(() => { onDocked?.(docked) }, [docked, onDocked])
    useSceneKey("scene.play", () => setPlaying(p => !p), { when: () => docked })

    // The latest of each, for the action handler and the playback timer.
    const live = useRef({ model, frame, selected, loop })
    live.current = { model, frame, selected, loop }

    const goTo = (f: number) => {
        playhead.value = f
        const { fps, length, endTime } = live.current.model
        magerie.scene!.setTime(sceneId, f >= length ? endTime : f / fps)
        setFrame(f)
    }
    const goToRef = useRef(goTo)
    goToRef.current = goTo

    useEffect(() => {
        if (!playing) return
        const id = setInterval(() => {
            const { model: m, frame: f } = live.current
            goToRef.current(f + 1 > m.length ? (live.current.loop ? 0 : m.length) : f + 1)
            if (!live.current.loop && f + 1 > m.length) setPlaying(false)
        }, 1000 / Math.max(1, model.fps))
        return () => clearInterval(id)
    }, [playing, model.fps])

    // A live phase is a drag under way; anything else ends it.
    const busy = useRef(false)
    const setBusy = (on: boolean) => {
        if (busy.current === on) return
        busy.current = on
        onBusyChange?.(on)
    }
    useEffect(() => () => { if (busy.current) onBusyChange?.(false) }, [onBusyChange])

    const onAction = (a: TimelineAction) => {
        const { model: m, frame: f, selected: sel } = live.current
        const log = getLog?.() ?? null
        setBusy((a.type === "move" || a.type === "scale" || a.type === "scrub") && a.phase === "live")
        switch (a.type) {
            case "select": setSelected(selectKeys(m, sel, a.keys, a.mode)); return
            case "move":
                if (a.phase !== "commit") return
                setSelected(moveKeys(log, nodeId, m, a.keys, x => x + a.by, "Move keys in Scene") ?? sel)
                return
            case "scale":
                if (a.phase !== "commit") return
                setSelected(moveKeys(log, nodeId, m, a.keys, x => Math.round(a.about + (x - a.about) * a.factor), "Scale keys in Scene") ?? sel)
                return
            case "key": runSceneOps(log, nodeId, keyMarkOps(m, a.row, f), keyCommandForRow(a.row)); return
            case "scrub": goTo(a.frame); return
            case "fold": setOpen(o => { const n = new Set(o); if (a.folded) n.delete(a.row); else n.add(a.row); return n }); return
            case "transport":
                if (a.do === "play") setPlaying(p => !p)
                else if (a.do === "start") goTo(0)
                else if (a.do === "back") goTo(Math.max(0, f - 1))
                else if (a.do === "forward") goTo(Math.min(m.length, f + 1))
                else if (a.do === "loop") setLoop(l => !l)
                return
        }
    }

    if (!docked) return null
    return (
        <Timeline testID="scene-timeline" rows={model.rows} keys={model.keys} length={model.length} fps={model.fps}
            playhead={playhead} frame={frame} playing={playing} loop={loop ? [0, model.length] : null}
            events={model.events} onAction={onAction} style={[{ height: SCENE_TIMELINE_HEIGHT }, style]} />
    )
}
