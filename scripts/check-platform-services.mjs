#!/usr/bin/env node
// check-platform-services.mjs: one way in for the process's platform
// services (#926 A13, runtime/PlatformServices.h).
//   - InstallPlatformServices: the entry points only (macOS main.mm,
//     Windows WinMain.cpp).
//   - HasPlatform: the update-feed token only (Sparkle asks before install).
//   - Platform(): only the three views read it, so each service has one
//     spelling: GetFileSystem(), GetUpdater(), GetDialogs(), GetInference(), GetClipboard(),
//     GetWebpageRenderer(), GetSpeech(), GetVoiceWindow(),
//     the engine factories CreateVideoEngine(), CreateTerminalEngine(),
//     and the headless-export flag's BackgroundTakeExport::Available().
//   - SetPlatformHiddenForTests: the test bindings that pin the fallbacks.
// Comments and strings are not counted.
//
//   node scripts/check-platform-services.mjs --check

import { execFileSync } from "node:child_process"
import { dirname, join, resolve } from "node:path"
import { fileURLToPath } from "node:url"
import { existsSync } from "node:fs"
import { readText } from "./read-text.mjs"

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..")
const HOME = ["src/core/runtime/PlatformServices.h", "src/core/runtime/PlatformServices.cpp"]
const RULES = [
    { re: /\bInstallPlatformServices\s*\(/, allowed: ["src/platform/apple/macos/main.mm", "src/platform/windows/WinMain.cpp"],
      fix: "only an entry point installs the services, once, before any App" },
    { re: /\bHasPlatform\s*\(/, allowed: ["src/core/updater/FeedToken.cpp"],
      fix: "call the service's view (GetFileSystem() etc.): before install it fails loudly, which is the point" },
    { re: /(?<![\w:.>])Platform\s*\(\s*\)/, allowed: ["src/core/fs/FileSystem.cpp", "src/core/updater/Updater.cpp", "src/core/dialogs/DialogProvider.cpp", "src/core/inference/InferenceRuntime.cpp", "src/core/clipboard/Clipboard.cpp",
        "src/core/video/VideoEngineFactory.cpp", "src/core/terminal/TerminalEngine.cpp", "src/core/webpage/WebpageRenderer.cpp", "src/core/voice/SpeechEngine.cpp", "src/core/voice/VoiceWindow.cpp",
        "src/core/record/BackgroundTakeExport.cpp"],
      fix: "reach a service through its one view: GetFileSystem(), GetUpdater(), GetDialogs(), GetInference(), GetClipboard(), GetWebpageRenderer(), GetSpeech(), GetVoiceWindow(), CreateVideoEngine(), CreateTerminalEngine() or BackgroundTakeExport::Available()" },
    { re: /\bSetPlatformHiddenForTests\s*\(/, allowed: ["src/core/scripting/bindings/UpdaterBindings.cpp"],
      fix: "only the test bindings that pin the before-install fallbacks hide the services" },
]

const strip = t => t.replace(/\/\*[\s\S]*?\*\//g, m => m.replace(/[^\n]/g, " ")).replace(/\/\/[^\n]*/g, "")
    .replace(/"(?:\\.|[^"\\\n])*"/g, '""')
const files = execFileSync("git", ["ls-files", "--cached", "--others", "--exclude-standard", "src"], { cwd: ROOT, encoding: "utf8" })
    .split("\n").filter(f => /\.(cpp|h|hpp|mm|m|inl)$/.test(f) && !HOME.includes(f) && existsSync(join(ROOT, f)))
    .filter(f => !/^src\/core\/(layout\/yoga\/|scripting\/quickjs\/|storage\/sqlite3|path\/libtess2\/|terminal\/libvterm\/|renderer\/libdeflate\/|crypto\/tweetnacl)/.test(f))

const failures = []
for (const f of files) {
    const lines = strip(readText(join(ROOT, f))).split("\n")
    lines.forEach((line, i) => {
        for (const r of RULES) {
            if (r.re.test(line) && !r.allowed.includes(f)) failures.push(`${f}:${i + 1} ${line.trim()}\n    Fix: ${r.fix}.`)
        }
    })
}
if (failures.length) {
    for (const f of failures) console.error(`✗ ${f}`)
    process.exit(1)
}
console.log("✓ platform services: one install, one probe, one view per service")
