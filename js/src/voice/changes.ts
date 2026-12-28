// What changed on the board while a note was made (docs/design/voice-notes.md
// section 10): the note's "Changed while talking" lines. Pure.

import { clock } from "./join"
import type { VoiceAct, VoiceHost, VoiceNodeRef } from "./types"

/** A param value longer than this as JSON is reported as changed, not shown. */
const VALUE_SHOWN = 48

function shown(v: unknown): string {
    const s = typeof v === "number" ? String(Math.round(v * 1000) / 1000) : typeof v === "string" ? `"${v}"` : JSON.stringify(v)
    return s === undefined ? "none" : s.length > VALUE_SHOWN ? "" : s
}

/** What changed on the board while recording: the acts that made something
 *  (a wire, an add, a move, a stroke), timed, then each param that differs
 *  from the first word's, and the nodes removed. */
export function changeLines(acts: VoiceAct[], before: Record<string, Record<string, unknown>>, after: Record<string, Record<string, unknown>>, graph: ReturnType<VoiceHost["getGraph"]>): string[] {
    const byId = new Map(graph.nodes.map((n) => [n.id, n]))
    const name = (r: VoiceNodeRef | undefined) => (r ? `${r.label} \`${r.id}\`` : "the board")
    const nameOf = (id: string) => `${byId.get(id)?.label || byId.get(id)?.type || id} \`${id}\``
    const lines: string[] = []
    for (const a of acts) {
        const at = clock(a.t)
        if (a.kind === "wire") lines.push(`${at} wired ${name(a.from)} to ${name(a.to)}`)
        else if (a.kind === "add") lines.push(`${at} added ${name(a.node)}`)
        else if (a.kind === "move") lines.push(`${at} moved ${name(a.node)}`)
        else if (a.kind === "open") lines.push(`${at} went ${a.place}`)
        else if (a.kind === "paint") lines.push(`${at} painted a stroke on ${name(a.node)}`)
    }
    for (const [id, p] of Object.entries(after)) {
        const b = before[id]
        if (!b) continue
        for (const key of new Set([...Object.keys(b), ...Object.keys(p)])) {
            if (JSON.stringify(b[key]) === JSON.stringify(p[key])) continue
            const from = shown(b[key])
            const to = shown(p[key])
            lines.push(from && to ? `${nameOf(id)}: ${key} ${from} to ${to}` : `${nameOf(id)}: ${key} changed`)
        }
    }
    for (const id of Object.keys(before)) if (!after[id]) lines.push(`removed \`${id}\``)
    return lines
}
