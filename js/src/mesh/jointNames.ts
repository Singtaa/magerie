// A joint's name as a person reads it on screen ("hand.L.end" reads
// as code): its side first in words, then the rest as words, the first one
// capitalised. "hand.L.end" is "Left hand end", "upperArm_R" "Right upper
// arm", "LeftForeArm" "Left fore arm", "spine01" "Spine 01". The side
// tokens are the native side rule's (src/core/mesh/MeshSides: a separated
// L or R, or Left / Right, at either end or inside). The file and every op
// keep the name as it is; this is only what a card or a label shows.

const SIDE_WORD: Record<string, string> = { l: "Left", left: "Left", r: "Right", right: "Right" }

/** The words of a name: split at separators, at a lower-to-upper change,
 *  and between letters and digits. */
function words(name: string): string[] {
    return name
        .replace(/([a-z])([A-Z])/g, "$1 $2")
        .replace(/([A-Z])([A-Z][a-z])/g, "$1 $2")
        .replace(/([A-Za-z])([0-9])/g, "$1 $2")
        .split(/[\s._\-:|]+/)
        .filter(w => w.length > 0)
}

export function plainJointName(name: string): string {
    const parts = words(name)
    let side = ""
    const rest: string[] = []
    for (const w of parts) {
        const s = SIDE_WORD[w.toLowerCase()]
        // A side word counts once: a lone L or R, or Left / Right.
        if (!side && s) side = s
        else rest.push(w.toLowerCase())
    }
    const all = side ? [side, ...rest] : rest
    if (all.length === 0) return name
    const text = all.join(" ")
    return text.charAt(0).toUpperCase() + text.slice(1)
}

/** Names for a list on a card: "Left hand", "Left hand and Right hand",
 *  "Left hand, Right hand and 3 more". */
export function plainJointList(names: readonly string[], most = 2): string {
    const shown = names.slice(0, most).map(plainJointName)
    const more = names.length - shown.length
    if (more > 0) return `${shown.join(", ")} and ${more} more`
    if (shown.length <= 1) return shown.join("")
    return `${shown.slice(0, -1).join(", ")} and ${shown[shown.length - 1]}`
}
