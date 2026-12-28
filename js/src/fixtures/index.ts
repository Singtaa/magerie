// `make-fixture.sh <slug>` runs `node build.js --fixture <slug>`, which bundles
// this file with `__FIXTURE_NAME__` defined to the slug.
//
// A new fixture: a pure builder + spec in `<name>.ts`, an entry in
// `fixtureRegistry`, and a case in `js/tests/fixtures-roundtrip.test.tsx`
// (full recipe: ./README.md).

import { runFixture, type FixtureSpec } from "./runner"
import { dirtTextureSpec } from "./dirt-texture"
import { grassTextureSpec } from "./grass-texture"
import { groundGrassSpec } from "./ground-grass"
import { brickWallSpec } from "./brick-wall"
import { cobblestonePathSpec } from "./cobblestone-path"
import { marbleSpec } from "./marble"
import { paintedMetalRivetsSpec } from "./painted-metal-rivets"
import { glacialIceSpec } from "./glacial-ice"
import { fireSpec } from "./fire"
import { paintedImageStressSpec } from "./painted-image-stress"
import { avatarFrameSpec } from "./avatar-frame"
import { healthGlobeSpec } from "./health-globe"
import { subgraphMinSpec } from "./subgraph-min"
import { textStressSpec } from "./text-stress"
import { fantasyButtonSpec } from "./fantasy-button"
import { paintBrushTexturesSpec } from "./paint-brush-textures"
import { steamShowcaseSpec } from "./steam-showcase"
import { triangleTimelineSpec } from "./triangle-timeline"
import { castSceneSpec } from "./cast-scene"
import { BODY_FIXTURES } from "magerie-body-fixtures"
import { weaponsBoardSpec } from "./weapons-board"
import { bakePaintBrushTextures } from "./bake-paint-brush-textures"
import { verifyMalBrushes } from "./verify-mal-brushes"
import { rebuildMal } from "./rebuild-mal"
import { slimMal } from "./slim-mal"
import { stripMalSimpleState } from "./strip-mal-simple-state"
import { bakeMalThumbnails } from "./bake-mal-thumbnails"

declare const __FIXTURE_NAME__: string
declare const __FIXTURE_OUTPUT_PATH__: string

export const fixtureRegistry: Record<string, FixtureSpec> = {
    "dirt-texture": dirtTextureSpec,
    "grass-texture": grassTextureSpec,
    "ground-grass": groundGrassSpec,
    "brick-wall": brickWallSpec,
    "cobblestone-path": cobblestonePathSpec,
    "marble": marbleSpec,
    "painted-metal-rivets": paintedMetalRivetsSpec,
    "glacial-ice": glacialIceSpec,
    "fire": fireSpec,
    "painted-image-stress": paintedImageStressSpec,
    "avatar-frame": avatarFrameSpec,
    "health-globe": healthGlobeSpec,
    "subgraph-min": subgraphMinSpec,
    "text-stress": textStressSpec,
    "fantasy-button": fantasyButtonSpec,
    "paint-brush-textures": paintBrushTexturesSpec,
    "steam-showcase": steamShowcaseSpec,
    "triangle-timeline": triangleTimelineSpec,
    "cast-scene": castSceneSpec,
    "weapons-board": weaponsBoardSpec,
    ...BODY_FIXTURES,
}

// Populators EDIT an existing .mage in place and own their lifecycle through
// magerie.exitApp, so no runner and no outputPath. Dispatched before fixtures.
const populatorRegistry: Record<string, () => void> = {
    "verify-mal-brushes": verifyMalBrushes,
    "rebuild-mal": rebuildMal,
    "slim-mal": slimMal,
    "strip-mal-simple-state": stripMalSimpleState,
    "bake-mal-thumbnails": bakeMalThumbnails,
    "bake-paint-brush-textures": bakePaintBrushTextures,
}

export function listFixtures(): string[] {
    return [...Object.keys(fixtureRegistry), ...Object.keys(populatorRegistry)].sort()
}

const populator = populatorRegistry[__FIXTURE_NAME__]
const spec = fixtureRegistry[__FIXTURE_NAME__]
if (populator) {
    populator()
} else if (!spec) {
    const known = listFixtures().join(", ") || "(none registered)"
    console.error(`[fixtures] Unknown fixture "${__FIXTURE_NAME__}". Known: ${known}`)
    magerie.exitApp(1)
} else {
    // Empty string = no CLI override.
    const effective: FixtureSpec = __FIXTURE_OUTPUT_PATH__
        ? { ...spec, outputPath: __FIXTURE_OUTPUT_PATH__ }
        : spec
    // From the host's bootstrap, so the frame loop runs under it: a spec that
    // awaits (a pipeline run, a picture's decode) needs the loop to pump its
    // jobs and timers. A bundle with no bootstrap has its JS torn down once
    // it has loaded, an await in flight with it.
    ;(globalThis as unknown as Record<string, unknown>).bootstrap = () => {
        void runFixture(effective)
    }
}
