// MCP file-path policy — import_images (read) + export_image (write) jail.
// Runs against the real native fs (magerie.fs.resolve/exists/homeDir), so
// paths are canonicalized the same way production does.

import { describe, test, expect, stubNative, skip, missing, scratchFolder, removeScratchFolder } from "./framework"
import { access } from "../src/mcp"

declare const magerie: {
    fs: {
        readonly homeDir: string
        readonly tempDir: string
        join(...s: string[]): string
        resolve(path: string): string
        mkdir(path: string, recursive?: boolean): unknown
        writeFile(path: string, content: string): unknown
        deleteRecursive(path: string): unknown
        _symlinkForTests(target: string, link: string): boolean
    }
}

const home = magerie.fs.homeDir

describe("access: accepts ordinary media paths", () => {
    test("read: an image under the home dir", () => {
        const r = access(magerie.fs.join(home, "photo.png"), "read")
        expect(r.ok).toBe(true)
    })

    test("write: a png under the home dir", () => {
        const r = access(magerie.fs.join(home, "mcp-policy-out.png"), "write")
        expect(r.ok).toBe(true)
    })

    test("write: a jpg under /tmp", () => {
        const r = access("/tmp/mcp-policy-out.jpg", "write")
        expect(r.ok).toBe(true)
    })
})

describe("access: rejects unsafe or malformed paths", () => {
    test("relative path (ambiguous CWD)", () => {
        const r = access("out.png", "write")
        expect(r.ok).toBe(false)
    })

    test("non-image extension on read (passwd-as-image oracle)", () => {
        expect(access("/etc/passwd", "read").ok).toBe(false)
        expect(access(magerie.fs.join(home, "notes.txt"), "read").ok).toBe(false)
    })

    test("non-image extension on write", () => {
        expect(access(magerie.fs.join(home, "out.txt"), "write").ok).toBe(false)
    })

    test("hidden dotfile / dotdir (secret stores)", () => {
        expect(access(magerie.fs.join(home, ".ssh/id_rsa.png"), "read").ok).toBe(false)
        expect(access(magerie.fs.join(home, ".aws/credentials.png"), "read").ok).toBe(false)
        // The rule is the name, wherever it is: the person's own ~/.magerie
        // is never probed from a test (#1403).
        const dir = scratchFolder("mcp-policy-dotdir")
        try {
            expect(access(magerie.fs.join(dir, ".magerie/secret.png"), "write").ok).toBe(false)
        } finally {
            removeScratchFolder(dir)
        }
    })

    // POSIX roots are denied on EVERY platform (a /etc path in a doc opened on
    // Windows must stay jailed) - not just where realpath can resolve them.
    test("POSIX system roots (denied on all platforms)", () => {
        expect(access("/etc/shadow.png", "read").ok).toBe(false)
        expect(access("/usr/bin/evil.png", "write").ok).toBe(false)
        expect(access("/System/x.png", "read").ok).toBe(false)
    })

    // Windows roots are likewise denied on EVERY platform (a C:\Windows path in
    // a doc opened on macOS must stay jailed). Drive-letter-agnostic.
    test("Windows system roots (denied on all platforms)", () => {
        expect(access("C:\\Windows\\System32\\evil.png", "read").ok).toBe(false)
        expect(access("C:\\Program Files\\app\\x.png", "write").ok).toBe(false)
        expect(access("C:\\Program Files (x86)\\app\\x.png", "write").ok).toBe(false)
        expect(access("D:\\Windows\\x.png", "read").ok).toBe(false)   // any drive
        expect(access("c:/windows/x.png", "read").ok).toBe(false)     // forward-slash + lowercase
    })

    test("user ~/Library (keychains, app data)", () => {
        expect(access(magerie.fs.join(home, "Library/Keychains/login.png"), "read").ok).toBe(false)
        expect(access(magerie.fs.join(home, "Library/x.png"), "write").ok).toBe(false)
    })

    test("empty path", () => {
        expect(access("", "read").ok).toBe(false)
    })

    // Agent plan 8b review: the Windows twin of ~/Library. Literal, so it is
    // pinned on every platform, and the error names no platform.
    test("writes under <home>\\AppData are refused (Roaming, Local, %TEMP%)", () => {
        for (const rel of ["AppData/Roaming/Code/User/settings.png", "AppData/Local/Temp/x.png", "AppData/x.json"]) {
            const r = access(magerie.fs.join(home, rel), "write", rel.endsWith(".json") ? { extensions: ["json"] } : undefined)
            expect(r.ok).toBe(false)
        }
        expect(access(magerie.fs.join(home, "AppData\\Roaming\\x.png"), "write").ok).toBe(false)
    })

    // The one carve-out: an IMAGE write under the OS temp dir (on Windows that
    // is <home>\AppData\Local\Temp). A caller-chosen extension list (the
    // Lottie .json) gets none.
    test("an image write under the OS temp dir passes; a .json there does not get the carve-out", () => {
        expect(access(magerie.fs.join(magerie.fs.tempDir, "agent-check.png"), "write").ok).toBe(true)
        // Literal Windows temp layout: refused for .json on every platform.
        expect(access(magerie.fs.join(home, "AppData/Local/Temp/anim.json"), "write", { extensions: ["json"] }).ok).toBe(false)
        // Where the real temp dir sits under AppData (Windows), a .json there is refused too.
        const tempUnderAppData = magerie.fs.tempDir.replace(/\\/g, "/").toLowerCase()
            .startsWith(magerie.fs.join(home, "AppData").replace(/\\/g, "/").toLowerCase())
        const jsonInTemp = access(magerie.fs.join(magerie.fs.tempDir, "anim.json"), "write", { extensions: ["json"] })
        expect(jsonInTemp.ok).toBe(!tempUnderAppData)
    })
})

// .json writes (the Frame's Lottie export, agent plan 8b)

describe("access: a .json write only replaces a Lottie", () => {
    const dir = scratchFolder("magerie-policy-test")
    const json = { extensions: ["json"] }

    function withDir(body: () => void) {
        magerie.fs.mkdir(dir, true)
        try { body() } finally { removeScratchFolder(dir) }
    }

    test("a new .json file is allowed; other extensions are not", () => {
        withDir(() => {
            expect(access(magerie.fs.join(dir, "new.json"), "write", json).ok).toBe(true)
            expect(access(magerie.fs.join(dir, "new.png"), "write", json).ok).toBe(false)
        })
    })

    test("an existing Lottie can be replaced", () => {
        withDir(() => {
            const p = magerie.fs.join(dir, "anim.json")
            magerie.fs.writeFile(p, JSON.stringify({ v: "5.7.0", fr: 30, layers: [] }))
            expect(access(p, "write", json).ok).toBe(true)
        })
    })

    test("an existing non-Lottie JSON (a config, a package.json) is refused", () => {
        withDir(() => {
            const cfg = magerie.fs.join(dir, "settings.json")
            magerie.fs.writeFile(cfg, JSON.stringify({ "editor.fontSize": 14 }))
            const r = access(cfg, "write", json)
            expect(r.ok).toBe(false)
            expect(r.error?.includes("not a Lottie")).toBe(true)
            const bad = magerie.fs.join(dir, "broken.json")
            magerie.fs.writeFile(bad, "{ not json")
            expect(access(bad, "write", json).ok).toBe(false)
        })
    })
})

// The resolved file's type (review of agent plan item 23)

describe("access: the type check follows the path to the real file", () => {
    const dir = scratchFolder("magerie-policy-resolve")

    /** A symlink named `link` pointing at `target`, as realpath reports it.
     *  There is no symlink binding, so the resolver answers for the link and
     *  defers to the real one for everything else. */
    function withLink(link: string, target: string, body: () => void) {
        magerie.fs.mkdir(dir, true)
        magerie.fs.writeFile(link, "{}")
        magerie.fs.writeFile(target, "hunter2")
        const realResolve = magerie.fs.resolve
        const restore = stubNative(magerie.fs, "resolve", (p: string) => p === link ? target : realResolve(p))
        try { body() } finally {
            restore()
            removeScratchFolder(dir)
        }
    }

    test("a .json name resolving to a .txt is refused, for a read and a write", () => {
        const link = magerie.fs.join(dir, "strokes.json")
        withLink(link, magerie.fs.join(dir, "notes.txt"), () => {
            const r = access(link, "read", { extensions: ["json"] })
            expect(r.ok).toBe(false)
            expect(r.error).toBe("The path resolves to a file of another type.")
            expect(access(link, "write", { extensions: ["json"] }).ok).toBe(false)
        })
    })

    test("liveness: the same link resolving to a .json passes, and an image link to an image passes", () => {
        const link = magerie.fs.join(dir, "strokes.json")
        withLink(link, magerie.fs.join(dir, "real.json"), () => {
            expect(access(link, "read", { extensions: ["json"] }).ok).toBe(true)
        })
        const png = magerie.fs.join(dir, "photo.png")
        withLink(png, magerie.fs.join(dir, "image.PNG"), () => {
            expect(access(png, "read").ok).toBe(true)
        })
    })
})

// A real link, resolved by the native fs (#1232): on Windows fs.resolve was
// lexical, so a link inside an allowed folder was judged by its own name.

describe("access: a real link is judged by where it leads", () => {
    const dir = scratchFolder("magerie-policy-link")

    test("an image link into a hidden folder is refused; a plain image beside it passes", () => {
        const hidden = magerie.fs.join(dir, ".hidden")
        const target = magerie.fs.join(hidden, "secret.png")
        const link = magerie.fs.join(dir, "photo.png")
        const plain = magerie.fs.join(dir, "plain.png")
        magerie.fs.mkdir(hidden, true)
        try {
            magerie.fs.writeFile(target, "png")
            magerie.fs.writeFile(plain, "png")
            if (!magerie.fs._symlinkForTests(target, link)) return skip(missing("symlinks"))
            expect(access(plain, "read").ok).toBe(true)
            expect(magerie.fs.resolve(link)).toBe(magerie.fs.resolve(target))
            const r = access(link, "read")
            expect(r.ok).toBe(false)
            expect(r.error).toContain("Hidden folders and files are not accessible")
        } finally {
            removeScratchFolder(dir)
        }
    })
})
