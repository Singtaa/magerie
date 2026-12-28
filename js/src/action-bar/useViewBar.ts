// An editor's Action Bar (Action Bar 2, docs/design/action-bar-2.md
// section 4): the 3D and Skeleton editors' bars, one per kind of editor per
// document (`createViewBarStore`). The keys are the board's, in every view:
// a digit recalls, Cmd+digit binds what is selected, Shift+digit adds to it,
// Cmd+Alt+digit binds the view's last command (after a stroke, the tool in
// hand). The editor hands the keys to the app (`onKeys`), which runs the
// Action Bar's commands on them while the editor is up.

import { useCallback, useEffect, useMemo, useRef, useState } from "react"
import { createEmptyActionBar } from "./slots"
import { bindRefusal, commandMemoryFor, lastStepWasStroke } from "./commandMemory"
import { slotKeyLabel } from "./slots"
import { formatShortcutForDisplay } from "../keybindings"
import type { ActionBarData, ActionBarSlot, ActionBarTrigger, UseViewBarOptions, ViewBar, ViewBarKeys } from "./types"

export function useViewBar(options: UseViewBarOptions): ViewBar {
    const { store } = options
    const optionsRef = useRef(options)
    optionsRef.current = options
    const [data, setData] = useState<ActionBarData>(() => store?.get() ?? createEmptyActionBar())
    useEffect(() => {
        if (!store) return
        setData(store.get())
        return store.subscribe(setData)
    }, [store])
    const [triggered, setTriggered] = useState<ActionBarTrigger | null>(null)
    const [assigned, setAssigned] = useState<{ index: number; token: number } | null>(null)

    const trigger = useCallback((index: number, refusal?: string) => {
        setTriggered(prev => ({ index, token: (prev?.token ?? 0) + 1, ...(refusal ? { refusal } : {}) }))
    }, [])
    const put = useCallback((index: number, value: ActionBarSlot | null, label: string) => {
        const s = optionsRef.current.store
        if (!s) return
        s.setSlot(index, value, label)
        if (value) setAssigned(prev => ({ index, token: (prev?.token ?? 0) + 1 }))
    }, [])

    const keys = useMemo<ViewBarKeys>(() => ({
        live: () => optionsRef.current.live?.() ?? true,
        recall(index) {
            const o = optionsRef.current
            const stored = o.store?.slot(index)
            if (!stored) return
            if (stored.kind === "command") {
                if (stored.command.view !== o.store?.view) return
                const out = o.replay(stored.command)
                trigger(index, out.ok ? undefined : out.refusal)
                return
            }
            trigger(index)
            // A tool goes to the view's tool host, or with none (the Skeleton
            // editor binds no stroke tool) to recallOther like any other kind.
            if (stored.kind === "tool" && o.toolSlots) o.toolSlots.recall(stored)
            else o.recallOther?.(stored)
        },
        assign(index) {
            const captured = optionsRef.current.capture?.()
            if (captured) put(index, captured, `Assign Slot ${index + 1}`)
            else trigger(-1, optionsRef.current.nothingToKeep ?? `Nothing to keep here. Pick a tool, then ${formatShortcutForDisplay(`Cmd+${slotKeyLabel(index)}`)}.`)
        },
        add(index) {
            const captured = optionsRef.current.capture?.()
            if (captured) put(index, captured, `Add to Slot ${index + 1}`)
        },
        bind(index) {
            const o = optionsRef.current
            const log = o.getLog ? o.getLog() : o.store?.log() ?? null
            if (!log || !o.store) return
            const tool = o.toolSlots && lastStepWasStroke(log) ? o.toolSlots.capture() : null
            if (tool) {
                put(index, tool, `Bind ${tool.label} to Slot ${index + 1}`)
                return
            }
            const command = commandMemoryFor(log).last(o.store.view)
            if (command) {
                put(index, { kind: "command", command }, `Bind ${command.label} to Slot ${index + 1}`)
                return
            }
            trigger(-1, o.example
                ? bindRefusal(log, index, o.example, !!o.toolSlots)
                : `${o.name} has no commands to bind yet. ${formatShortcutForDisplay(`Cmd+${slotKeyLabel(index)}`)} keeps the tool in hand.`)
        },
    }), [put, trigger])

    useEffect(() => {
        const onKeys = optionsRef.current.onKeys
        onKeys?.(keys)
        return () => onKeys?.(null)
    }, [keys])

    const clear = useCallback((index: number) => put(index, null, `Clear Slot ${index + 1}`), [put])
    return { data, triggered, assigned, keys, clear }
}
