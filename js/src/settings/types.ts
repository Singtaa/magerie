/**
 * Settings Module - Type Definitions
 */

import type { UserKeybinding } from "../keybindings"
import type { RecentDocument } from "../document"
import type { CACHE_PRESETS } from "./storage"

// The recents record is the document module's (#926 A3); settings persists it.
export type { RecentDocument } from "../document"

/** Per-brush size/opacity overrides stored by preset ID */
export interface BrushOverride {
    size?: number
    opacity?: number
}

/** "fly" zooms out and back in on the way (van Wijk & Nuij), "slide" moves
 *  straight across, "cut" jumps. */
export type GlideStyle = "fly" | "slide" | "cut"

export type SkeletonOverlaySize = "world" | "screen"

/** "margin" lands on F's fit, "edge" fills the window with the Frame. */
export type GlideFit = "margin" | "edge"

/** The board aids as the board shows them (`boardAids`). */
export interface BoardAids {
    /** Rulers, and a Frame's guides with them (Shift+R). */
    rulers: boolean
    /** The pixel grid over a Frame from 400% zoom (Cmd+'). */
    pixelGrid: boolean
}

/**
 * Application settings persisted to disk.
 *
 * Additive changes (new optional fields) are safe: `{ ...defaults, ...saved }` handles them.
 * For breaking changes, bump SETTINGS_VERSION in storage.ts and add migration logic.
 */
export interface AppSettings {
    /** Color theme identifier */
    theme: "carbon"

    /** Base font size for the editor UI (default: 13) */
    fontSize: number

    /** Font size for code editors in nodes — Shader, Text, Markdown (default: 14) */
    codeFontSize: number

    /** Hover-intent delay in ms before a tooltip's HUD appears (default: 600,
        range: 0–2000; 0 shows instantly). Resolved at hover time, so changes
        take effect on the next hover. */
    tooltipDwellMs?: number

    /** User-defined keyboard shortcut overrides */
    userKeybindings: UserKeybinding[]

    /** Recently opened documents (max 10, most recent first) */
    recentDocuments: RecentDocument[]

    /** Skeleton template files of the person's own, paths, most recent first (max 5): the Skeleton editor's Add Skeleton lists them */
    skeletonTemplateFiles?: string[]

    /** The Skeleton node's overlays (joint dots, bones, rig controls):
     *  "world" sizes them with the body, so they thin as the view zooms
     *  out; "screen" keeps fixed pixel sizes (default: "world") */
    skeletonOverlaySize?: SkeletonOverlaySize
    /** Skeleton editor: the size of those overlays, a factor from 0.5 to 3
     *  on their line widths and joint dots, its square root on the IK
     *  handles' size (default: 1) */
    skeletonOverlayScale?: number

    /** The last Check Body profile file opened, a path (the 3D editor's Check Body panel opens it again) */
    lastCheckBodyProfile?: string

    /** Favorite brush preset IDs (ordered) */
    brushFavorites?: string[]

    /** Per-brush size/opacity overrides keyed by preset ID */
    brushOverrides?: Record<string, BrushOverride>

    /** Recently used brush preset IDs (most recent first, max 8) */
    brushRecents?: string[]

    /** Nodes recently added from the Omni menu: node types, or `preset:<id>`
     *  for a stock subgraph (most recent first, max 5). Shown as its Recent
     *  group on an empty search. Per user, not per document. */
    omniRecents?: string[]

    /** How often each Omni menu item was added (same ids as omniRecents;
     *  the 200 most used kept). A search ranks a near tie by it. Per user. */
    omniUses?: Record<string, number>

    /** Exporter paths this person picked in the save dialog on this
     *  computer, as "<board file>\n<nodeId>\n<path>" (most recent first,
     *  max 500). A stored
     *  path not listed here came with the document, so the press asks first
     *  (app/exportPathConfirm.ts). */
    confirmedExportPaths?: string[]

    /** The folders the person let each extension save files in, by real
     *  path, each with the folders under it (extensions/grants.ts). Kept
     *  here, not in the extension's folder, so an extension cannot grant
     *  itself. */
    extensionFolderGrants?: ExtensionFolderGrant[]

    /** Updates come from the bleeding edge feed (`edge/`, not `paid/`):
     *  builds made as fixes land, for a signed-in Early Access account. Read
     *  by the native updaters (src/core/updater/FeedToken.h). */
    bleedingEdgeBuilds?: boolean

    /** True once the "sign in for automatic updates" nudge has been shown on
     *  this installation (#592). Persisted so the card appears once per
     *  install rather than on every launch. Re-armed (cleared) only on an
     *  EXPLICIT sign-out, since a signed-out install stops receiving updates
     *  under feed gating and deserves one prompt saying so; token expiry does
     *  not re-arm, or the per-launch nagging returns by the back door. */
    signInNudgeShown?: boolean

    /** True once the first-run "Use with your AI agent" card has been shown on
     *  this installation (js/src/app/AgentLineTip.tsx). The same line stays in
     *  Settings > Integrations. */
    agentLineTipShown?: boolean

    /** The first-run "Use with your AI agent" card shows only when this is
     *  true; absent means off until the card is approved. */
    agentLineTipOn?: boolean

    /** The key held to talk to the agent, by its place: a KeyboardEvent.code
     *  (voice/talkKey.ts lists them). Absent means "Backquote". */
    voiceTalkKey?: string

    /** The mic Voice Notes hears, when the person picked one: its id, and its
     *  name for when it is not connected. Absent means the system's default. */
    voiceMic?: { id: string; name: string }

    /** Voice Notes, where it can run. Absent means on; false takes the mic
     *  button away and the agents' "connect to Magerie" skill with it. */
    voiceNotes?: boolean

    /** Voice Notes over another app's window (voice/window.ts), where it can
     *  run. Absent means off: then no key is taken and nothing listens. */
    voiceAnyApp?: boolean

    /** True once this person has been told that Voice Notes records the board
     *  (voice/FirstWords.tsx). */
    voiceNotesTold?: boolean

    /** Global pen-pressure calibration curve (R1d, #399): monotone control
     *  points in [0,1] mapping raw stylus pressure to effective pressure,
     *  normalizing driver/vendor/grip differences across machines. Absent =
     *  identity (raw passthrough). Applied to PEN strokes only, at the input
     *  boundary, beneath each brush's own pressure response. Fitted by the
     *  calibration wizard; see docs/archive/reviews/pressure-calibration-design.md.
     *
     *  Structurally the brush module's `CurvePoint`, spelled out here rather
     *  than imported: brush already depends on settings, so importing back
     *  would close a module cycle. */
    penPressureCalibration?: Array<{ x: number; y: number }>

    /** The user's default Brush-node preview stroke: what a newly created
     *  Brush node draws in its preview, and what "Apply Default Stroke" puts
     *  back. Absent = the factory stroke baked into brushAutoPreview.
     *  Normalized 0-1 coordinates, same shape as a node's `previewStroke`
     *  param (spelled out structurally rather than imported: settings sits
     *  below node-graph / brush in the module DAG). */
    defaultBrushPreviewStroke?: {
        points: Array<{ x: number; y: number; pressure: number; t?: number; tiltX?: number; tiltY?: number }>
        sizeRatio: number
        aspect: number
        opacity: number
        strokeId?: string
    }

    /** Recently used picker colors as #rrggbb hex (most recent first, max 22) */
    recentColors?: string[]

    /** Auth token for Magerie backend (api.magerie.com) */
    authToken?: string

    /** The server that gave authToken (its API base); unset: api.magerie.com. */
    authApi?: string

    /** Username of the authenticated user */
    authUsername?: string

    /** Email of the authenticated user */
    authEmail?: string

    /** Last email used with the chat /login command. Persists across logout
        so the user can re-sign-in by typing /login with no argument. */
    lastLoginEmail?: string

    /** The local agent server (D1, docs/agent-access-research.md): lets AI
     *  agents on this machine drive the board through the `magerie` command,
     *  Terminal nodes and MCP clients. 127.0.0.1 only, bearer token. Turning
     *  it on writes NOTHING into any client's config (default: true). */
    agentServerEnabled?: boolean

    /** Register the agent server with Claude Code at user scope, so its
     *  sessions outside Magerie see it (writes ~/.claude.json via the Claude
     *  Code CLI). Default false; needs the agent server running. Replaces the old
     *  `mcpServerEnabled`, which did both at once (M1). */
    registerWithClaudeCode?: boolean

    /** Put the agent server in Codex's config.toml ($CODEX_HOME, else
     *  ~/.codex): one [mcp_servers.magerie] table, rewritten when the port
     *  moves, removed when this goes off. Default false; needs the agent
     *  server running. */
    registerWithCodex?: boolean

    /** Port for the MCP HTTP server (default: 7896) */
    mcpServerPort?: number

    /** Animate view jumps (F, Action Bar recalls, Reset Zoom) and node fits
     *  (Alt+F, Alt+Shift+F) instead of jumping (default: true) */
    animateTransitions?: boolean

    /** Seconds Right / Left take to glide to the next Frame (#848),
     *  0.3 to 3 (default: 1) */
    glideSeconds?: number

    /** How Right / Left move to the next Frame (#848, default: "fly").
     *  Animate Transitions off makes every glide a cut. */
    glideStyle?: GlideStyle

    /** How a glide frames its Frame (#848, default: "margin"). */
    glideFit?: GlideFit

    /** The snapping a new Frame takes: the last Frame toggle used. */
    frameSnapLastUsed?: import("../frame-snap").FrameSnapPrefs

    /** Whether grid snap is enabled by default — Shift toggles it off (default: false) */
    gridSnapEnabled?: boolean
    /** Rulers on the board (Shift+R); a Frame's guides show and snap only
     *  while they do. Default false. */
    rulersVisible?: boolean
    /** A hairline at each Frame unit over a Frame from 400% zoom (Cmd+').
     *  Default true, as in Figma. */
    pixelGridVisible?: boolean

    /** Grid size in world units (default: 20, range: 5–100) */
    gridSize?: number

    /** How many base grid lines per major (thicker) line (default: 5, range: 2–20) */
    gridMajorEvery?: number

    /** Frame units an arrow moves the selected members (Figma's Small
     *  nudge; default: 1, range: 0.1–10) */
    nudgeSmall?: number

    /** Frame units Shift+arrow moves them (Big nudge; default: 10,
     *  range: 1–100) */
    nudgeBig?: number

    /** Whether autosave is enabled (default: true) */
    autoSaveEnabled?: boolean

    /** Autosave interval in seconds (default: 30, range: 5–300) */
    autoSaveIntervalSec?: number

    /** Default canvas width for new image nodes (default: 1024, range: 64–8192) */
    defaultCanvasWidth?: number

    /** Default canvas height for new image nodes (default: 1024, range: 64–8192) */
    defaultCanvasHeight?: number

    /** Maximum undo history depth (default: 100, range: 10–500) */
    undoHistoryDepth?: number

    /** Confirm before discarding redo entries when painting from a
     *  scrubbed-back state (default: 5, range: 0–100; 0 = never confirm).
     *  Threshold counts how many redo entries the new stroke would
     *  truncate. Above the threshold the user gets a "Keep stroke /
     *  Undo stroke" prompt; below it (or at 0) the truncation is
     *  silent — standard linear-history behavior. */
    scrubConfirmThreshold?: number

    /** Cache capacity preset (default: "medium") */
    cacheCapacity?: "low" | "medium" | "high"

    /** What a video dropped on the board becomes: "ask" opens a chooser at
     *  the drop point, "copy" puts its bytes in the document (a Video node),
     *  "link" points at its file (a Video Proxy) (default: "ask") */
    droppedVideos?: "ask" | "copy" | "link"

    /** Whether to hide non-painting nodes while in brush mode (default: false) */
    hideOtherNodesWhilePainting?: boolean

    /** Brush cursor shows the shape texture's silhouette instead of a plain
     *  circle when the brush has one (default: true). Off = always the
     *  circle ring. */
    brushShapeCursor?: boolean

    /** QuickShape — hold-to-snap freehand strokes to recognized shapes (default: true) */
    quickShapeEnabled?: boolean

    /** QuickShape dwell duration in ms before snap fires (default: 750, range: 100–1500) */
    quickShapeDwellMs?: number

    /** QuickShape confidence threshold; lower = more permissive snapping (default: 0.6, range: 0.3–0.9) */
    quickShapeMinConfidence?: number
}

/**
 * Settings context value returned by useSettings()
 */
/** One folder an extension may save files in, and open them in with `opens`. */
export interface ExtensionFolderGrant {
    /** The extension's id: its folder name. */
    extension: string
    /** Its name when the person allowed it, for Settings. */
    name: string
    /** The folder's real path. */
    folder: string
    /** It may open files there too, not only save. A yes given before
     *  26 Nov 2026 saved only, so it asks once more before an open. */
    opens?: boolean
}

export interface SettingsContextValue {
    /** Current settings */
    settings: AppSettings

    /** Merge partial updates into settings and auto-save (debounced).
     *
     *  Pass `{ immediate: true }` for milestone updates that must survive a
     *  quick quit — `authToken` is the canonical example. The default 300ms
     *  debounce is appropriate for high-frequency updates like slider drags
     *  but silently drops updates if the user quits within the window.
     */
    updateSettings: (partial: Partial<AppSettings>, options?: { immediate?: boolean }) => void

    /** Reset all settings to defaults and save immediately */
    resetSettings: () => void
}

export type CachePreset = keyof typeof CACHE_PRESETS

export type AddonRowAction =
    | { type: "install"; id: string }
    | { type: "cancel"; id: string }
    | { type: "remove"; id: string }
    | { type: "setEnabled"; id: string; enabled: boolean }
    | { type: "setPinned"; id: string; pinned: boolean }
    | { type: "enableAnyway"; id: string }
    | { type: "rollback"; id: string }
