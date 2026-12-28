// mkdirp root guard (#417) — a recursive mkdir must never try to CREATE a
// filesystem/drive root. Reproduces the Windows symptom on any platform with a
// fake fs: a bare drive root whose exists() reports false (a real Win quirk)
// used to make paths recursing up to it fail "mkdir failed for C:\: Access
// denied". Engine-agnostic (fake fs, no platform sniffing).

import { describe, test, expect } from "./framework"
import { mkdirp } from "../src/addons"
import type { FileSystemAPI } from "../src/fs"

describe("mkdirp root guard (#417 Windows drive-root)", () => {
    test("never attempts to mkdir a drive root even when exists(root) reports false", async () => {
        const created = new Set<string>()
        const mkdirCalls: string[] = []
        const winDirname = (p: string): string => {
            const m = /^([A-Za-z]:\\)(.*)$/.exec(p)
            if (!m) return p
            const rest = m[2].replace(/\\+$/, "")
            if (rest === "") return m[1]                       // already the drive root
            const idx = rest.lastIndexOf("\\")
            return idx < 0 ? m[1] : m[1] + rest.slice(0, idx)
        }
        const fs = {
            // The quirk under test: a bare drive root reports NOT existing.
            exists: async (p: string) => (p === "C:\\" ? false : created.has(p)),
            dirname: winDirname,
            mkdir: async (p: string) => {
                mkdirCalls.push(p)
                if (p === "C:\\") return { ok: false as const, error: { message: "Access denied" } }
                created.add(p)
                return { ok: true as const }
            },
        } as unknown as FileSystemAPI

        await mkdirp(fs, "C:\\a\\b")                            // must not throw
        expect(mkdirCalls.includes("C:\\")).toBe(false)        // root never attempted
        expect(created.has("C:\\a")).toBe(true)
        expect(created.has("C:\\a\\b")).toBe(true)
    })

    test("still creates a normal nested path (no regression)", async () => {
        const created = new Set<string>(["/tmp"])              // /tmp already exists
        const fs = {
            exists: async (p: string) => created.has(p),
            dirname: (p: string) => { const i = p.lastIndexOf("/"); return i <= 0 ? "/" : p.slice(0, i) },
            mkdir: async (p: string) => { created.add(p); return { ok: true as const } },
        } as unknown as FileSystemAPI

        await mkdirp(fs, "/tmp/x/y")
        expect(created.has("/tmp/x")).toBe(true)
        expect(created.has("/tmp/x/y")).toBe(true)
    })
})
