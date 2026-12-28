// Loads assets/mal/library.mage through the REAL app path (the loader and
// brush adapter the picker uses) and prints each brush's resolved definition,
// rather than byte-scraping the SQLite manifest.

import { loadMal } from "../mal/loader"
import { getMalBrushPresets } from "../brush-library"
import { getNodeRegistry } from "../nodes"

declare const magerie: { exitApp(code: number): void }

export function verifyMalBrushes(): void {
    void getNodeRegistry()
    const result = loadMal({ candidatePaths: ["assets/mal/library.mage"] })
    if (!result.ok) {
        console.error(`[verify-mal] loadMal failed: ${result.error}`)
        magerie.exitApp(1)
        return
    }
    const reg = result.registry
    try {
        const presets = getMalBrushPresets(reg)
        console.log(`[verify-mal] MAL exposes ${presets.length} brush preset(s):`)
        let proceduralCount = 0
        for (const p of presets) {
            const d = p.definition
            if (!d.shapeAssetPath) proceduralCount++
            console.log(
                `[verify-mal]   "${p.name}" ${d.shapeAssetPath ? "shape:OK" : "shape:procedural"} ` +
                `${d.grainAssetPath ? `grain:OK(d=${d.grainDepth},s=${d.grainScale})` : "grain:none"} ` +
                `size=${d.sizeMin}..${d.sizeMax} op=${d.opacityMin}..${d.opacityMax} ` +
                `taperLen(S/E)=${d.taperStartLength ?? 0}/${d.taperEndLength ?? 0} taper(Sz/Op/Pr/Tip)=${d.taperSize ?? 0}/${d.taperOpacity ?? 0}/${d.taperPressure ?? 0}/${d.taperTip ?? 0} ` +
                `smoothing=${d.smoothing} spacing=${d.spacing}`,
            )
        }
        // Zero presets would ship an empty, disabled brush picker
        // (NO_BRUSHES_DISABLED_TOOLS) to every new user: exit non-zero.
        if (presets.length === 0) {
            console.error("[verify-mal] FAIL: MAL exposes zero brush presets, so the picker would be empty")
            magerie.exitApp(1)
            return
        }
        // A shapeless preset is a valid procedural round brush (e.g. Pen).
        if (proceduralCount > 0) {
            console.log(`[verify-mal] note: ${proceduralCount} procedural (shapeless) brush(es) - expected for round nibs`)
        }
        magerie.exitApp(0)
    } catch (err) {
        console.error(`[verify-mal] ${err instanceof Error ? err.message : String(err)}`)
        magerie.exitApp(1)
    } finally {
        reg.close()
    }
}
