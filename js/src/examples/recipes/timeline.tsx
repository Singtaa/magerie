// Timeline Recipe
//
// The shared timeline (js/src/timeline/, docs/design/shared-timeline.md)
// over a small demo adapter shaped like the Scene's: objects as groups,
// fields as tracks, clips as blocks, the cast's events as flags. Click,
// Shift-click, box and drag keys (Alt scales about the playhead), fold a
// group, press a key mark, scrub the ruler, play.
//
// Run: ./run.sh timeline
// Paired test: js/tests/timeline-component.test.tsx

import React, { useEffect, useRef, useState } from "react"
import { createApp, View } from "magerie-react"
import { registerUiIcons } from "../../components"
import { ThemeProvider, carbonTheme, useColors, useSpacing } from "../../theme"
import { useSharedValue } from "../../animation"
import { Timeline, KeyFlag } from "../../timeline"
import type { TimelineAction, TimelineRow, TimelineRowKeys } from "../../timeline"

const LENGTH = 72
const FPS = 30

function keys(frames: number[], eases: number[]): TimelineRowKeys {
    return { frames: Float32Array.from(frames), eases: Uint8Array.from(eases), flags: new Uint8Array(frames.length) }
}

const START_ROWS: TimelineRow[] = [
    { id: "mage", label: "Mage", depth: 0, kind: "group" },
    { id: "mage.clips", label: "Clips", depth: 1, kind: "blocks", blocks: [
        { from: 0, to: 12, label: "Idle", kind: "clip" },
        { from: 12, to: 48, label: "Cast", kind: "clip", marks: [32] },
        { from: 48, to: 72, label: "Idle", kind: "clip" },
    ] },
    { id: "mage.position", label: "Position", depth: 1, kind: "track", keyMark: "off" },
    { id: "mage.turn", label: "Turn", depth: 1, kind: "track", keyMark: "off" },
    { id: "fireball", label: "Fireball", depth: 0, kind: "group", folded: true },
    { id: "fireball.blocks", label: "Effect", depth: 1, kind: "blocks", blocks: [{ from: 32, to: 51, label: "Fireball", kind: "effect" }] },
    { id: "fireball.position", label: "Position", depth: 1, kind: "track", keyMark: "off" },
    { id: "fireball.shown", label: "Shown", depth: 1, kind: "track", keyMark: "off" },
]

function TimelineRecipe() {
    const colors = useColors()
    const spacing = useSpacing()
    const playhead = useSharedValue(0)
    const [frame, setFrame] = useState(0)
    const [playing, setPlaying] = useState(false)
    const [loop, setLoop] = useState<[number, number] | null>([12, 60])
    const [rows, setRows] = useState(START_ROWS)
    const [data, setData] = useState<Record<string, TimelineRowKeys>>(() => ({
        "mage.position": keys([0, 24, 48], [1, 1, 0]),
        "mage.turn": keys([12, 36], [0, 2]),
        "fireball.position": keys([32, 51], [1, 0]),
        "fireball.shown": keys([0, 32, 51], [2, 2, 2]),
    }))
    const frameRef = useRef(0)

    const goTo = (f: number) => {
        frameRef.current = f
        playhead.value = f
        setFrame(f)
    }
    const goToRef = useRef(goTo)
    goToRef.current = goTo

    useEffect(() => {
        if (!playing) return
        const id = setInterval(() => {
            let f = frameRef.current + 1
            if (loop && f > loop[1]) f = loop[0]
            if (f > LENGTH) f = 0
            goToRef.current(f)
        }, 1000 / FPS)
        return () => clearInterval(id)
    }, [playing, loop])

    const onAction = (a: TimelineAction) => {
        if (a.type === "scrub") { frameRef.current = a.frame; setFrame(a.frame); return }
        if (a.type === "fold") { setRows(rs => rs.map(r => (r.id === a.row ? { ...r, folded: a.folded } : r))); return }
        if (a.type === "transport") {
            if (a.do === "play") setPlaying(p => !p)
            else if (a.do === "start") goTo(0)
            else if (a.do === "back") goTo(Math.max(0, frameRef.current - 1))
            else if (a.do === "forward") goTo(Math.min(LENGTH, frameRef.current + 1))
            else if (a.do === "loop") setLoop(l => (l ? null : [12, 60]))
            return
        }
        setData(old => applyKeyAction(old, a, frameRef.current))
    }

    return (
        <View style={{ flex: 1, backgroundColor: colors.background, padding: spacing.md }}>
            <Timeline rows={rows} keys={data} length={LENGTH} fps={FPS} playhead={playhead} frame={frame} playing={playing} loop={loop}
                events={[{ name: "release", frame: 32 }, { name: "hit", frame: 51 }]} marks={[{ name: "cast.release", frame: 32 }]}
                onAction={onAction} style={{ height: 300 }} />
        </View>
    )
}

/** Select, the drags' commits and the key mark on a copy of the keys, as an adapter would. */
function applyKeyAction(old: Record<string, TimelineRowKeys>, a: TimelineAction, frame: number): Record<string, TimelineRowKeys> {
    const next = { ...old }
    const touch = (row: string) => {
        if (next[row] === old[row]) next[row] = { frames: old[row]!.frames.slice(), eases: old[row]!.eases.slice(), flags: old[row]!.flags.slice() }
        return next[row]!
    }
    if (a.type === "select") {
        if (a.mode === "set") for (const row of Object.keys(old)) if (old[row]!.flags.some(f => f & KeyFlag.Selected)) touch(row).flags.forEach((f, i, arr) => { arr[i] = f & ~KeyFlag.Selected })
        for (const ref of a.keys) {
            const k = touch(ref.row)
            k.flags[ref.index] = a.mode === "toggle" ? k.flags[ref.index]! ^ KeyFlag.Selected : k.flags[ref.index]! | KeyFlag.Selected
        }
    } else if ((a.type === "move" || a.type === "scale") && a.phase === "commit") {
        for (const ref of a.keys) {
            const k = touch(ref.row)
            const f = k.frames[ref.index]!
            k.frames[ref.index] = a.type === "move" ? f + a.by : Math.round(a.about + (f - a.about) * a.factor)
        }
    } else if (a.type === "key" && old[a.row]) {
        const k = old[a.row]!
        if (!k.frames.includes(frame)) {
            next[a.row] = { frames: Float32Array.from([...k.frames, frame]), eases: Uint8Array.from([...k.eases, 1]), flags: Uint8Array.from([...k.flags, 0]) }
        }
    } else {
        return old
    }
    // Sorted again on the commit, as the band expects.
    for (const row of Object.keys(next)) {
        if (next[row] === old[row]) continue
        const k = next[row]!
        const order = [...k.frames.keys()].sort((p, q) => k.frames[p]! - k.frames[q]!)
        next[row] = { frames: Float32Array.from(order, i => k.frames[i]!), eases: Uint8Array.from(order, i => k.eases[i]!), flags: Uint8Array.from(order, i => k.flags[i]!) }
    }
    return next
}

registerUiIcons()
createApp(
    <ThemeProvider theme={carbonTheme}>
        <TimelineRecipe />
    </ThemeProvider>,
    { nativeTitlebar: true },
)
