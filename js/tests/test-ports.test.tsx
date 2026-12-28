// js/tests/ports.ts is the one table of ports test suites bind. Parallel
// shards run suites at the same time, so two entries on one port fail
// whichever suite binds second (#725), and an entry inside a walking
// describe's fallback block is taken when that describe walks (#726).

import { describe, test, expect } from "./framework"
import { TEST_PORTS, TEST_PORT_BASES, TEST_PORT_FALLBACK, TEST_PORT_WALKERS, TEST_PORT_OFFSET, TEST_PORT_SLOTS, TEST_PORT_SLOT_STRIDE, testPortOffset } from "./ports"

// Where a running Magerie's servers start: a window's boards (transport.ts) and
// a headless one's (src/tools/route/run.cpp). Each walks TEST_PORT_FALLBACK ports.
const APP_FIRST_PORTS = [7896, 7970]

describe("test port table", () => {
    test("every suite binds its own port", () => {
        const entries: Array<[string, number]> = Object.entries(TEST_PORTS)
        const owners = new Map<number, string[]>()
        for (const [name, port] of entries) owners.set(port, [...(owners.get(port) ?? []), name])
        const shared = [...owners].filter(([, names]) => names.length > 1).map(([port, names]) => `${port}: ${names.join(", ")}`)
        expect(shared.join("; ")).toBe("")
    })

    test("no slot's ports are ones an open Magerie takes, however many boards it has", () => {
        const taken: string[] = []
        for (let slot = 0; slot < TEST_PORT_SLOTS; slot++) {
            for (const [name, base] of Object.entries(TEST_PORT_BASES)) {
                const first = base + slot * TEST_PORT_SLOT_STRIDE
                const last = first + ((TEST_PORT_WALKERS as readonly string[]).includes(name) ? TEST_PORT_FALLBACK - 1 : 0)
                for (const app of APP_FIRST_PORTS) {
                    if (last >= app && first < app + TEST_PORT_FALLBACK) taken.push(`${name} (${first}-${last}) in ${app}-${app + TEST_PORT_FALLBACK - 1}`)
                }
            }
        }
        expect(taken.join("; ")).toBe("")
    })

    test("a walking entry's whole fallback block is its own", () => {
        // Liveness: the walkers are real entries, so the loop below checks something.
        expect(TEST_PORT_WALKERS.filter(w => !(w in TEST_PORTS)).join(", ")).toBe("")
        expect(TEST_PORT_WALKERS.length >= 5).toBe(true)
        const entries: Array<[string, number]> = Object.entries(TEST_PORTS)
        const intruders: string[] = []
        for (const walker of TEST_PORT_WALKERS) {
            const first = TEST_PORTS[walker]
            const inBlock = (p: number) => p >= first && p < first + TEST_PORT_FALLBACK
            for (const [name, port] of entries) {
                if (name !== walker && inBlock(port)) intruders.push(`${name} (${port}) in ${walker}'s ${first}-${first + TEST_PORT_FALLBACK - 1}`)
                // Two walkers' blocks overlap when either starts inside the other.
                if (name !== walker && (TEST_PORT_WALKERS as readonly string[]).includes(name) && inBlock(port + TEST_PORT_FALLBACK - 1) && !inBlock(port)) {
                    intruders.push(`${name}'s block ${port}-${port + TEST_PORT_FALLBACK - 1} overlaps ${walker}'s`)
                }
            }
        }
        expect(intruders.join("; ")).toBe("")
    })
})

// Two runs on one machine take two slots (test.sh), so their tables never
// share a port: the run's offset moves every entry, and the highest slot stays
// under the ephemeral range.
describe("test port slots", () => {
    test("every port is the table's plus this run's offset", () => {
        const moved = Object.entries(TEST_PORT_BASES).filter(([name, port]) => TEST_PORTS[name as keyof typeof TEST_PORTS] !== port + TEST_PORT_OFFSET)
        expect(`${Object.keys(TEST_PORTS).length} entries, off: ${moved.map(([n]) => n).join(", ") || "none"}`).toBe(`${Object.keys(TEST_PORT_BASES).length} entries, off: none`)
        const top = Math.max(...Object.values(TEST_PORT_BASES)) + TEST_PORT_FALLBACK + (TEST_PORT_SLOTS - 1) * TEST_PORT_SLOT_STRIDE
        expect(`highest slot's last port ${top < 49152 ? "under 49152" : top}`).toBe("highest slot's last port under 49152")
    })

    test("only a whole slot's offset counts; anything else is slot 0", () => {
        const read = ["", "0", "10000", "40000", "50000", "12345", "-10000", "abc", "1e4"].map(r => `${r || "(unset)"}=${testPortOffset(r)}`)
        expect(read.join(" ")).toBe("(unset)=0 0=0 10000=10000 40000=40000 50000=0 12345=0 -10000=0 abc=0 1e4=10000")
        expect(testPortOffset(undefined)).toBe(0)
    })
})
