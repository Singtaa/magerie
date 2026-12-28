import React, { useCallback, useState, useRef, useMemo } from "react"
import { View } from "../primitives"
import { Text } from "../primitives"
import { Pressable } from "../components"
import { SearchField } from "../components"
import {
    SettingsModal,
    SettingsSection,
    SettingsRow,
    SettingsToggle,
    SettingsSegmented,
    SettingsSlider,
    SettingsTextField,
} from "../components"
import type { SettingsNavGroup, SettingsSegmentedOption } from "../components"
import { ShortcutDisplay } from "../components"
import { Keycap } from "../keycap"
import { useColors, useFullScreenTypography, useSpacing, useSizing, FULL_SCREEN_ROW_HEIGHT } from "../theme"
import type { AppSettings, GlideStyle, GlideFit, SkeletonOverlaySize } from "./types"
import { getDefaultSettings } from "./storage"
import { boardAids } from "./boardAids"
import {
    useKeybindingsOptional,
    parseKeyboardEvent,
    buildShortcutString,
    normalizeShortcut,
    scopesMeeting,
} from "../keybindings"
import type { NativeKeyboardEvent } from "../keybindings"
import { CommandRegistry, commandScopes, useCommandsOptional, useRegistryVersion } from "../commands"
import type { CommandScope } from "../commands"
import { isWindowsPlatform } from "../utils"
import { AddonsPanel } from "./AddonsPanel"
import { ExtensionFolderRows } from "./ExtensionFolderRows"
import { getAddonsManager } from "../addons"
import type { AddonsController } from "../addons"

export interface SettingsPageProps {
    settings: AppSettings
    onSettingsChange: (partial: Partial<AppSettings>) => void
    onClose?: () => void
    /** Defaults to the app-level manager; tests inject one. */
    addonsController?: AddonsController
    /** From the host: components/ can't import license/ without a cycle.
     *  Absent hides the Account nav entry. */
    accountSection?: React.ReactNode
    /** From the host (components/ can't import mcp/ without a cycle); shown
     *  under the MCP toggle. */
    mcpStatusRows?: React.ReactNode
    /** From the host: the row opens a sibling overlay this component can't
     *  reach. */
    penPressureRow?: React.ReactNode
    /** Instead of General (SignInNudge deep-links to Account); ignored when the
     *  section is absent. */
    initialSection?: "account"
}

type SectionId =
    | "account"
    | "general"
    | "node-graph"
    | "painting"
    | "3d"
    | "performance"
    | "integrations"
    | "models"
    | "shortcuts"

// One unlabeled group (no `label`: no group header). Account leads when the
// host supplied it.
function buildNavGroups(hasAccount: boolean): SettingsNavGroup[] {
    return [
        {
            sections: [
                ...(hasAccount ? [{ id: "account", label: "Account" }] : []),
                { id: "general", label: "General" },
                { id: "node-graph", label: "Node Graph" },
                { id: "painting", label: "Painting" },
                { id: "3d", label: "3D" },
                { id: "performance", label: "Performance" },
                { id: "integrations", label: "Integrations" },
                { id: "models", label: "Addons" },
                { id: "shortcuts", label: "Keyboard Shortcuts" },
            ],
        },
    ]
}

// Keyed by reset scope, not nav id: a page may reset several sections
// independently (node-graph: Grid and Canvas).
const SECTION_FIELDS: Record<string, (keyof AppSettings)[]> = {
    general: ["fontSize", "codeFontSize", "tooltipDwellMs", "autoSaveEnabled", "autoSaveIntervalSec"],
    view: ["rulersVisible", "pixelGridVisible", "animateTransitions", "glideStyle", "glideFit", "glideSeconds"],
    grid: ["gridSnapEnabled", "gridSize", "gridMajorEvery"],
    nudge: ["nudgeSmall", "nudgeBig"],
    canvas: ["defaultCanvasWidth", "defaultCanvasHeight"],
    skeleton: ["skeletonOverlaySize", "skeletonOverlayScale"],
    painting: ["hideOtherNodesWhilePainting", "brushShapeCursor", "quickShapeEnabled", "quickShapeDwellMs", "quickShapeMinConfidence"],
    "pen-pressure": ["penPressureCalibration"],
    history: ["undoHistoryDepth", "scrubConfirmThreshold"],
    cache: ["cacheCapacity"],
    integrations: ["agentServerEnabled", "registerWithClaudeCode", "registerWithCodex", "mcpServerPort", "voiceNotes", "voiceTalkKey", "voiceMic", "voiceAnyApp"],
    files: ["droppedVideos"],
}

const CANVAS_SIZE_OPTIONS: SettingsSegmentedOption[] = [
    { value: "512", label: "512" },
    { value: "1024", label: "1024" },
    { value: "2048", label: "2048" },
    { value: "4096", label: "4096" },
]

type CacheCapacity = NonNullable<AppSettings["cacheCapacity"]>

// The size alone: "Medium (512 MB)" wrapped in a third of the row even at
// 100% Text size (#889).
const CACHE_OPTIONS: SettingsSegmentedOption<CacheCapacity>[] = [
    { value: "low", label: "256 MB" },
    { value: "medium", label: "512 MB" },
    { value: "high", label: "1 GB" },
]

type DroppedVideos = NonNullable<AppSettings["droppedVideos"]>

const DROPPED_VIDEO_OPTIONS: SettingsSegmentedOption<DroppedVideos>[] = [
    { value: "ask", label: "Ask" },
    { value: "copy", label: "Copy into Board" },
    { value: "link", label: "Link to File" },
]

const GLIDE_STYLE_OPTIONS: SettingsSegmentedOption<GlideStyle>[] = [
    { value: "fly", label: "Fly" },
    { value: "slide", label: "Slide" },
    { value: "cut", label: "Cut" },
]

const GLIDE_FIT_OPTIONS: SettingsSegmentedOption<GlideFit>[] = [
    { value: "margin", label: "Margin" },
    { value: "edge", label: "Edge to Edge" },
]

const OVERLAY_SIZE_OPTIONS: SettingsSegmentedOption<SkeletonOverlaySize>[] = [
    { value: "world", label: "World" },
    { value: "screen", label: "Screen" },
]

function SettingsPage({ settings, onSettingsChange, onClose, addonsController, accountSection, mcpStatusRows, penPressureRow, initialSection }: SettingsPageProps) {
    const [activeSection, setActiveSection] = useState<SectionId>(
        () => (initialSection === "account" && accountSection != null) ? "account" : "general"
    )
    const addons = useMemo(() => addonsController ?? getAddonsManager(), [addonsController])
    const navGroups = useMemo(() => buildNavGroups(accountSection != null), [accountSection])
    const aids = boardAids(settings)

    const handleResetSection = useCallback((sectionId: string) => {
        const fields = SECTION_FIELDS[sectionId]
        if (!fields) return
        const defaults = getDefaultSettings()
        const partial: Partial<AppSettings> = {}
        for (const key of fields) {
            ;(partial as any)[key] = (defaults as any)[key]
        }
        onSettingsChange(partial)
    }, [onSettingsChange])

    return (
        <SettingsModal
            navGroups={navGroups}
            activeSection={activeSection}
            onSectionChange={(id) => setActiveSection(id as SectionId)}
            onClose={onClose}
        >
            {activeSection === "account" && accountSection}
            {activeSection === "general" && (
                <SettingsSection
                    title="General"
                    description="Font sizes and autosave"
                    onReset={() => handleResetSection("general")}
                >
                    <SettingsSlider
                        testID="settings-font-size"
                        label="Font Size"
                        value={settings.fontSize}
                        min={8}
                        max={20}
                        step={1}
                        width={160}
                        onChange={(v) => onSettingsChange({ fontSize: Math.round(v) })}
                        formatValue={(v) => `${Math.round(v)}px`}
                    />
                    <SettingsSlider
                        testID="settings-code-font-size"
                        label="Code Font Size"
                        value={settings.codeFontSize}
                        min={8}
                        max={24}
                        step={1}
                        width={160}
                        onChange={(v) => onSettingsChange({ codeFontSize: Math.round(v) })}
                        formatValue={(v) => `${Math.round(v)}px`}
                    />
                    <SettingsSlider
                        testID="settings-tooltip-delay"
                        label="Tooltip Delay"
                        value={settings.tooltipDwellMs ?? 600}
                        min={0}
                        max={2000}
                        step={50}
                        width={160}
                        onChange={(v) => onSettingsChange({ tooltipDwellMs: Math.round(v) })}
                        formatValue={(v) => `${Math.round(v)} ms`}
                    />
                    <SettingsToggle
                        testID="settings-autosave-enabled"
                        label="Autosave"
                        value={settings.autoSaveEnabled ?? true}
                        onChange={(v) => onSettingsChange({ autoSaveEnabled: v })}
                    />
                    {(settings.autoSaveEnabled ?? true) && (
                        <SettingsSlider
                            testID="settings-autosave-interval"
                            label="Save Interval"
                            value={settings.autoSaveIntervalSec ?? 30}
                            min={5}
                            max={300}
                            step={5}
                            width={160}
                            onChange={(v) => onSettingsChange({ autoSaveIntervalSec: Math.round(v) })}
                            formatValue={(v) => `${Math.round(v)}s`}
                        />
                    )}
                </SettingsSection>
            )}
            {activeSection === "general" && (
                <SettingsSection
                    title="Files"
                    description="What a file dropped on the board becomes"
                    onReset={() => handleResetSection("files")}
                >
                    <SettingsSegmented<DroppedVideos>
                        testID="settings-dropped-videos"
                        label="Dropped Videos"
                        description="Copy puts the video inside the document. Link points at its file."
                        value={settings.droppedVideos ?? "ask"}
                        options={DROPPED_VIDEO_OPTIONS}
                        onChange={(v) => onSettingsChange({ droppedVideos: v })}
                    />
                </SettingsSection>
            )}

            {activeSection === "node-graph" && (
                <>
                    <SettingsSection
                        title="Grid & Snapping"
                        description="Snap behavior and grid spacing"
                        onReset={() => handleResetSection("grid")}
                    >
                        <SettingsToggle
                            testID="settings-grid-snap"
                            label="Snap to Grid"
                            value={settings.gridSnapEnabled ?? false}
                            onChange={(v) => onSettingsChange({ gridSnapEnabled: v })}
                        />
                        <SettingsSlider
                            testID="settings-grid-size"
                            label="Grid Size"
                            value={settings.gridSize ?? 20}
                            min={5}
                            max={100}
                            step={5}
                            width={160}
                            onChange={(v) => onSettingsChange({ gridSize: Math.round(v) })}
                            formatValue={(v) => `${Math.round(v)}px`}
                        />
                        <SettingsSlider
                            testID="settings-grid-major"
                            label="Major Line Every"
                            value={settings.gridMajorEvery ?? 5}
                            min={2}
                            max={20}
                            step={1}
                            width={160}
                            onChange={(v) => onSettingsChange({ gridMajorEvery: Math.round(v) })}
                            formatValue={(v) => `${Math.round(v)} lines`}
                        />
                    </SettingsSection>
                    <SettingsSection
                        title="Canvas Defaults"
                        description="Default size for new image and generator nodes"
                        onReset={() => handleResetSection("canvas")}
                    >
                        <SettingsSegmented
                            testID="settings-canvas-width"
                            label="Width"
                            value={String(settings.defaultCanvasWidth ?? 1024)}
                            options={CANVAS_SIZE_OPTIONS}
                            onChange={(v) => onSettingsChange({ defaultCanvasWidth: parseInt(v, 10) })}
                        />
                        <SettingsSegmented
                            testID="settings-canvas-height"
                            label="Height"
                            value={String(settings.defaultCanvasHeight ?? 1024)}
                            options={CANVAS_SIZE_OPTIONS}
                            onChange={(v) => onSettingsChange({ defaultCanvasHeight: parseInt(v, 10) })}
                        />
                    </SettingsSection>
                    <SettingsSection
                        title="View"
                        onReset={() => handleResetSection("view")}
                    >
                        <SettingsToggle
                            testID="settings-rulers"
                            label="Rulers and Guides"
                            value={aids.rulers}
                            onChange={(v) => onSettingsChange({ rulersVisible: v })}
                        />
                        <SettingsToggle
                            testID="settings-pixel-grid"
                            label="Pixel Grid"
                            value={aids.pixelGrid}
                            onChange={(v) => onSettingsChange({ pixelGridVisible: v })}
                        />
                        <SettingsToggle
                            testID="settings-animate-transitions"
                            label="Animate Transitions"
                            value={settings.animateTransitions ?? true}
                            onChange={(v) => onSettingsChange({ animateTransitions: v })}
                        />
                        <SettingsSegmented
                            testID="settings-glide-style"
                            label="Glide"
                            description="How Right and Left move to the next Frame. Fly zooms out and back in on the way. Slide moves straight across. Cut jumps."
                            value={settings.glideStyle ?? "fly"}
                            options={GLIDE_STYLE_OPTIONS}
                            onChange={(v) => onSettingsChange({ glideStyle: v })}
                        />
                        <SettingsSegmented
                            testID="settings-glide-fit"
                            label="Glide Fit"
                            description="Edge to Edge fills the window with the Frame."
                            value={settings.glideFit ?? "margin"}
                            options={GLIDE_FIT_OPTIONS}
                            onChange={(v) => onSettingsChange({ glideFit: v })}
                        />
                        {(settings.glideStyle ?? "fly") !== "cut" && (
                            <SettingsSlider
                                testID="settings-glide-length"
                                label="Glide Length"
                                description="How long Right and Left take to glide to the next Frame."
                                value={settings.glideSeconds ?? 1}
                                min={0.3}
                                max={3}
                                step={0.1}
                                onChange={(v) => onSettingsChange({ glideSeconds: Math.round(v * 10) / 10 })}
                                formatValue={(v) => `${v.toFixed(1)} s`}
                            />
                        )}
                    </SettingsSection>
                    <SettingsSection
                        title="Nudge"
                        description="How far the arrow keys move a Frame's selected shapes, in Frame units"
                        onReset={() => handleResetSection("nudge")}
                    >
                        <SettingsSlider
                            testID="settings-nudge-small"
                            label="Small Nudge"
                            description="An arrow key."
                            value={settings.nudgeSmall ?? 1}
                            min={0.1}
                            max={10}
                            step={0.1}
                            width={160}
                            onChange={(v) => onSettingsChange({ nudgeSmall: Math.round(v * 10) / 10 })}
                            formatValue={(v) => `${Math.round(v * 10) / 10}`}
                        />
                        <SettingsSlider
                            testID="settings-nudge-big"
                            label="Big Nudge"
                            description="Shift and an arrow key."
                            value={settings.nudgeBig ?? 10}
                            min={1}
                            max={100}
                            step={1}
                            width={160}
                            onChange={(v) => onSettingsChange({ nudgeBig: Math.round(v) })}
                            formatValue={(v) => `${Math.round(v)}`}
                        />
                    </SettingsSection>
                </>
            )}

            {activeSection === "3d" && (
                <SettingsSection
                    title="Skeleton"
                    description="Joints, bones and rig controls drawn over the body"
                    onReset={() => handleResetSection("skeleton")}
                >
                    <SettingsSegmented
                        testID="settings-skeleton-overlay-size"
                        label="Overlay Size"
                        description="World: sized with the body, thinner as you zoom out. Screen: the same size at any zoom."
                        value={settings.skeletonOverlaySize ?? "world"}
                        options={OVERLAY_SIZE_OPTIONS}
                        onChange={(v) => onSettingsChange({ skeletonOverlaySize: v })}
                    />
                    <SettingsSlider
                        testID="settings-skeleton-overlay-scale"
                        label="Overlay Scale"
                        description="Thickness of the control lines and bones, and the size of the joint dots and IK handles."
                        value={Math.round((settings.skeletonOverlayScale ?? 1) * 100)}
                        min={50}
                        max={300}
                        step={10}
                        width={160}
                        onChange={(v) => onSettingsChange({ skeletonOverlayScale: Math.round(v) / 100 })}
                        formatValue={(v) => `${Math.round(v)}%`}
                    />
                </SettingsSection>
            )}

            {activeSection === "painting" && (
                <>
                    {penPressureRow && (
                        // The broader name leaves room for the stabilization
                        // controls (design doc §9.3).
                        <SettingsSection
                            title="Pen and Pressure"
                            description="How your pen's force maps to the brush. Calibrating once makes every brush feel the same on this machine."
                            onReset={() => handleResetSection("pen-pressure")}
                        >
                            {penPressureRow}
                        </SettingsSection>
                    )}
                    <SettingsSection
                        title="Painting"
                        description="Behavior while using the brush tool"
                        onReset={() => handleResetSection("painting")}
                    >
                        <SettingsToggle
                            testID="settings-hide-nodes-painting"
                            label="Hide Other Nodes"
                            value={settings.hideOtherNodesWhilePainting ?? false}
                            onChange={(v) => onSettingsChange({ hideOtherNodesWhilePainting: v })}
                        />
                        <SettingsToggle
                            testID="settings-brush-shape-cursor"
                            label="Shape Cursor"
                            description="Show the brush tip's actual silhouette as the cursor. Off: plain circle."
                            value={settings.brushShapeCursor !== false}
                            onChange={(v) => onSettingsChange({ brushShapeCursor: v })}
                        />
                    </SettingsSection>
                    <SettingsSection
                        title="QuickShape"
                        description="Hold a freehand stroke at the end to snap it to a recognized line, ellipse, or rectangle. Pressure character is preserved on the snapped path."
                    >
                        <SettingsToggle
                            testID="settings-quickshape-enabled"
                            label="Enable QuickShape"
                            value={settings.quickShapeEnabled !== false}
                            onChange={(v) => onSettingsChange({ quickShapeEnabled: v })}
                        />
                        <SettingsSlider
                            testID="settings-quickshape-dwell"
                            label="Hold Duration"
                            value={settings.quickShapeDwellMs ?? 750}
                            min={100}
                            max={1500}
                            step={50}
                            onChange={(v) => onSettingsChange({ quickShapeDwellMs: Math.round(v) })}
                            formatValue={(v) => `${Math.round(v)} ms`}
                        />
                        <SettingsSlider
                            testID="settings-quickshape-confidence"
                            label="Confidence Threshold"
                            value={settings.quickShapeMinConfidence ?? 0.6}
                            min={0.3}
                            max={0.9}
                            step={0.05}
                            onChange={(v) => onSettingsChange({ quickShapeMinConfidence: v })}
                            formatValue={(v) => v.toFixed(2)}
                        />
                    </SettingsSection>
                </>
            )}

            {activeSection === "performance" && (
                <>
                    <SettingsSection
                        title="History"
                        description="Undo/redo stack depth and scrub safety"
                        onReset={() => handleResetSection("history")}
                    >
                        <SettingsSlider
                            testID="settings-undo-depth"
                            label="Undo Steps"
                            value={settings.undoHistoryDepth ?? 100}
                            min={10}
                            max={500}
                            step={10}
                            width={160}
                            onChange={(v) => onSettingsChange({ undoHistoryDepth: Math.round(v) })}
                            formatValue={(v) => `${Math.round(v)}`}
                        />
                        <SettingsSlider
                            testID="settings-scrub-confirm-threshold"
                            label="Confirm Scrub Discard"
                            value={settings.scrubConfirmThreshold ?? 5}
                            min={0}
                            max={100}
                            step={1}
                            width={160}
                            onChange={(v) => onSettingsChange({ scrubConfirmThreshold: Math.round(v) })}
                            formatValue={(v) => Math.round(v) === 0 ? "Off" : `${Math.round(v)} steps`}
                        />
                    </SettingsSection>
                    <SettingsSection
                        title="Cache"
                        description="Pipeline output cache for node execution results"
                        onReset={() => handleResetSection("cache")}
                    >
                        <SettingsSegmented<CacheCapacity>
                            testID="settings-cache-capacity"
                            label="Capacity"
                            value={settings.cacheCapacity ?? "medium"}
                            options={CACHE_OPTIONS}
                            onChange={(v) => onSettingsChange({ cacheCapacity: v })}
                        />
                    </SettingsSection>
                </>
            )}

            {activeSection === "integrations" && (
                <SettingsSection
                    title="Integrations"
                    description="External tools and protocols"
                    onReset={() => handleResetSection("integrations")}
                >
                    <SettingsToggle
                        testID="settings-agent-server"
                        label="Agent Server"
                        description="Lets AI agents on this computer work in Magerie: the magerie command, MCP clients, Terminal nodes. Off, only Terminal nodes on your board still can. This computer only, with an access token. Changes no other app's settings."
                        value={settings.agentServerEnabled ?? true}
                        onChange={(v) => onSettingsChange({ agentServerEnabled: v })}
                    />
                    <SettingsToggle
                        testID="settings-mcp-register"
                        label="Register with Claude Code"
                        description="Adds Magerie to Claude Code's user settings, so its sessions outside Magerie see the board. Turning it off removes it. Needs the agent server."
                        value={settings.registerWithClaudeCode ?? false}
                        onChange={(v) => onSettingsChange({ registerWithClaudeCode: v })}
                    />
                    <SettingsToggle
                        testID="settings-codex-register"
                        label="Register with Codex"
                        description="Adds Magerie to Codex's config.toml, so its sessions outside Magerie see the board. Turning it off removes it. Needs the agent server."
                        value={settings.registerWithCodex ?? false}
                        onChange={(v) => onSettingsChange({ registerWithCodex: v })}
                    />
                    <SettingsTextField
                        testID="settings-mcp-port"
                        label="Port"
                        value={String(settings.mcpServerPort ?? 7896)}
                        onChangeText={(text) => {
                            const port = parseInt(text, 10)
                            if (!isNaN(port) && port >= 1024 && port <= 65535) {
                                onSettingsChange({ mcpServerPort: port })
                            }
                        }}
                        width={80}
                        monospace
                    />
                    {mcpStatusRows}
                </SettingsSection>
            )}
            {activeSection === "integrations" && (settings.extensionFolderGrants ?? []).length > 0 && (
                <SettingsSection
                    title="Extensions"
                    description="The folders each extension may open and save files in. Remove one and that extension asks again."
                    testID="settings-extensions"
                >
                    <ExtensionFolderRows grants={settings.extensionFolderGrants ?? []} onSettingsChange={onSettingsChange} />
                </SettingsSection>
            )}

            {activeSection === "models" && (
                <AddonsPanel controller={addons} />
            )}

            {activeSection === "shortcuts" && (
                <KeyboardShortcutsSection />
            )}
        </SettingsModal>
    )
}

// Keyboard shortcuts: a bespoke layout private to this page, since its rows
// are built around recording and conflict state.

/** Read with no CommandProvider above the page: no commands, never a change. */
const NO_REGISTRY = new CommandRegistry()

const BARE_MODIFIERS = new Set(["shift", "control", "alt", "meta"])

// Others follow alphabetically. Keep in sync with the `category` fields in
// commands/app-commands.ts. The person's own commands (extensions/keys.ts)
// come after every built-in one, in one place.
const SHORTCUT_CATEGORY_ORDER = ["File", "Edit", "Arrange", "Graph", "Tools", "Brush", "Action Bar", "View"]
const SHORTCUT_CATEGORY_LAST = "Extensions"

type ShortcutEditState =
    | { mode: "idle" }
    | { mode: "recording"; commandType: string }

interface CommandEntry {
    type: string
    label: string
    defaultShortcut?: string
    category?: string
    /** A short note beside the label (an extension command's extension). */
    detail?: string
    scopes: CommandScope[]
    /** A native menu chord, shown read-only. */
    systemShortcut?: string
    /** A key that cannot be rebound (Escape, Delete), shown read-only. */
    fixed?: boolean
    /** A fixed key's other chords (Backspace beside Delete). */
    alsoShortcuts?: string[]
}

/** Two commands on one chord clash when one never fires: the same scope, or
 *  board and app (`app` is the default), which are always in the walk. A
 *  scope pushed only at times (a node selected) is not a clash: it takes the
 *  key while up, and the page notes that on the lower row. */
function chordPair(a: CommandScope[], b: CommandScope[]) {
    return scopesMeeting(a, b)
}

function categoryRank(category: string): number {
    if (category === SHORTCUT_CATEGORY_LAST) return SHORTCUT_CATEGORY_ORDER.length + 1
    const i = SHORTCUT_CATEGORY_ORDER.indexOf(category)
    return i === -1 ? SHORTCUT_CATEGORY_ORDER.length : i
}

// Chords the platform consumes before JS keybindings, so a command bound onto
// one records but never fires: the macOS menu bar owns all of them, WinMain.cpp
// the five File chords (Quit and Minimize are OS-level on Windows, hence
// macOnly). Not Cmd+A/C/V/X: the Edit menu defers to JS when no text field is
// focused.
const RESERVED_NATIVE_SHORTCUTS: Array<{ chord: string; label: string; macOnly?: boolean }> = [
    { chord: "Cmd+N", label: "New" },
    { chord: "Cmd+O", label: "Open" },
    { chord: "Cmd+S", label: "Save" },
    { chord: "Cmd+Shift+S", label: "Save As" },
    { chord: "Cmd+W", label: "Close" },
    { chord: "Cmd+Q", label: "Quit", macOnly: true },
    { chord: "Cmd+M", label: "Minimize", macOnly: true },
]

/** The action name ("New") if `shortcut` is a reserved chord on this platform. */
function reservedSystemLabel(shortcut: string): string | undefined {
    const norm = normalizeShortcut(shortcut)
    const win = isWindowsPlatform()
    const match = RESERVED_NATIVE_SHORTCUTS.find(r => normalizeShortcut(r.chord) === norm)
    if (!match || (win && match.macOnly)) return undefined
    return match.label
}

function KeyboardShortcutsSection() {
    const colors = useColors()
    const typo = useFullScreenTypography()
    const sp = useSpacing()
    const sz = useSizing()
    const kb = useKeybindingsOptional()
    const cmds = useCommandsOptional()
    // An extension's commands come and go while the page is open.
    const registryVersion = useRegistryVersion(cmds?.registry ?? NO_REGISTRY)

    const [editState, setEditState] = useState<ShortcutEditState>({ mode: "idle" })
    const editStateRef = useRef(editState)
    editStateRef.current = editState
    const [query, setQuery] = useState("")

    const commandItems = useMemo((): CommandEntry[] => {
        if (!cmds) return []
        return cmds.registry.getAll()
            .filter((reg: any) => reg.label && !reg.hiddenFromShortcuts)
            .map((reg: any) => ({
                type: reg.type,
                label: reg.label,
                defaultShortcut: reg.shortcut,
                category: reg.category,
                detail: reg.detail,
                scopes: commandScopes(reg),
                systemShortcut: reg.systemShortcut,
                fixed: reg.fixed,
                alsoShortcuts: reg.fixed ? reg.alsoShortcuts : undefined,
            }))
    }, [cmds, registryVersion])

    // The registry default fills in only for a command with no override: a
    // disabled override has no chord, and showing the default would name a
    // key that never fires.
    const effectiveShortcut = useCallback((type: string, fallback?: string): string | undefined => {
        if (!kb) return fallback
        const resolved = kb.getKeybindingForCommand(type)
        if (resolved !== undefined) return resolved
        return kb.getUserOverrides().some(o => o.commandType === type) ? undefined : fallback
    }, [kb])

    // kb's identity doesn't change on override, so memos key on this.
    const overrides = kb?.getUserOverrides() ?? []
    const overridesKey = overrides.map((o: any) => `${o.commandType}:${o.shortcut}`).join("|")

    // Over ALL commands, not the filtered view, so conflicts show while
    // searching, including clashes between two defaults.
    const { conflictedTypes, shadowedBy } = useMemo(() => {
        const byKey = new Map<string, CommandEntry[]>()
        for (const item of commandItems) {
            const sc = effectiveShortcut(item.type, item.defaultShortcut)
            if (!sc) continue
            const norm = normalizeShortcut(sc)
            const list = byKey.get(norm) ?? []
            list.push(item)
            byKey.set(norm, list)
        }
        const conflicted = new Set<string>()
        // The lower row of a pair that meets: the upper command takes its
        // chord while the upper scope is up. The first upper found names it.
        const shadows = new Map<string, { by: CommandEntry; remapped: boolean }>()
        const remapped = new Set((kb?.getUserOverrides() ?? []).map((o: any) => o.commandType))
        for (const list of byKey.values()) {
            if (list.length < 2) continue
            for (let i = 0; i < list.length; i++) {
                for (let j = i + 1; j < list.length; j++) {
                    const meeting = chordPair(list[i].scopes, list[j].scopes)
                    if (meeting === "clash") {
                        conflicted.add(list[i].type)
                        conflicted.add(list[j].type)
                    } else if (meeting === "over" || meeting === "under") {
                        const [upper, lower] = meeting === "over" ? [list[i], list[j]] : [list[j], list[i]]
                        if (!shadows.has(lower.type)) {
                            shadows.set(lower.type, { by: upper, remapped: remapped.has(upper.type) || remapped.has(lower.type) })
                        }
                    }
                }
            }
        }
        return { conflictedTypes: conflicted, shadowedBy: shadows }
    }, [commandItems, effectiveShortcut, overridesKey, kb])

    const groupedItems = useMemo(() => {
        const q = query.trim().toLowerCase()
        const match = (item: CommandEntry): boolean => {
            if (!q) return true
            if (item.label.toLowerCase().includes(q)) return true
            const sc = effectiveShortcut(item.type, item.defaultShortcut) ?? item.systemShortcut
            return !!sc && sc.toLowerCase().replace(/\s+/g, "").includes(q)
        }
        const categoryMap = new Map<string, CommandEntry[]>()
        for (const item of commandItems) {
            if (!match(item)) continue
            const cat = item.category ?? "Other"
            const list = categoryMap.get(cat) ?? []
            list.push(item)
            categoryMap.set(cat, list)
        }
        return Array.from(categoryMap.entries())
            .map(([category, items]) => ({ category, items }))
            .sort((a, b) => categoryRank(a.category) - categoryRank(b.category) || a.category.localeCompare(b.category))
    }, [commandItems, query, effectiveShortcut, overridesKey])

    const handleRecordedKey = useCallback((event: NativeKeyboardEvent) => {
        const parsed = parseKeyboardEvent(event)
        if (BARE_MODIFIERS.has(parsed.key.toLowerCase())) return
        // The Windows key is the OS's (#1030): its chord binds nothing, and
        // recording waits for the next one.
        if (parsed.modifiers.win) return

        const state = editStateRef.current
        if (state.mode !== "recording") return

        if (parsed.key === "esc") {
            kb?.setRecordingInterceptor(null)
            setEditState({ mode: "idle" })
            return
        }

        const shortcut = buildShortcutString(parsed)
        const cmd = commandItems.find(c => c.type === state.commandType)
        kb?.setUserOverride({
            commandType: state.commandType,
            shortcut,
            originalShortcut: cmd?.defaultShortcut,
        })
        kb?.setRecordingInterceptor(null)
        setEditState({ mode: "idle" })
    }, [kb, commandItems])

    // Reset is its own affordance, never a second click, so rebinding can't
    // reset by accident.
    const startRecording = useCallback((commandType: string) => {
        if (!kb) return
        setEditState({ mode: "recording", commandType })
        kb.setRecordingInterceptor(handleRecordedKey)
    }, [kb, handleRecordedKey])

    const handleCancelEdit = useCallback(() => {
        kb?.setRecordingInterceptor(null)
        setEditState({ mode: "idle" })
    }, [kb])

    const resetOne = useCallback((commandType: string) => {
        kb?.removeUserOverride(commandType)
    }, [kb])

    const resetAll = useCallback(() => {
        if (!kb) return
        for (const o of kb.getUserOverrides()) kb.removeUserOverride(o.commandType)
    }, [kb])

    return (
        <SettingsSection
            title="Keyboard Shortcuts"
            description="Click a shortcut to re-bind it. A re-bound shortcut shows Reset to restore its default."
            onReset={overrides.length > 0 ? resetAll : undefined}
            resetTestID="settings-shortcuts-reset-all"
        >
            {commandItems.length === 0 ? (
                <Text style={{
                    color: colors.textSecondary,
                    fontSize: typo.fontSizeLg,
                    paddingVertical: sp.md,
                }}>
                    No commands registered
                </Text>
            ) : (
                <>
                    <View style={{ marginBottom: sp.lg, flexDirection: "row", paddingHorizontal: sp.md, backgroundColor: colors.surface, borderRadius: sz.radiusMd }}>
                        <SearchField
                            testID="settings-shortcuts-search"
                            value={query}
                            onChangeText={setQuery}
                            placeholder="Search shortcuts"
                            height={sz.rowHeightFullScreen}
                            fontSize={typo.fontSizeLg}
                        />
                    </View>

                    {groupedItems.length === 0 ? (
                        <Text testID="settings-shortcuts-empty" style={{
                            color: colors.textSecondary,
                            fontSize: typo.fontSizeLg,
                            paddingVertical: sp.md,
                        }}>
                            No shortcuts match "{query}"
                        </Text>
                    ) : (
                        <View testID="settings-shortcuts-list">
                            {groupedItems.map((group) => (
                                <View
                                    key={group.category}
                                    testID={`settings-shortcut-group-${group.category.replace(/\s+/g, "-")}`}
                                    style={{ marginBottom: sp.xl }}
                                >
                                    <Text
                                        testID={`settings-shortcut-category-${group.category.replace(/\s+/g, "-")}`}
                                        style={{
                                            // Not textMuted: uppercase semibold already
                                            // de-emphasizes, and the headers must clear AA.
                                            color: colors.textSecondary,
                                            fontSize: typo.fontSizeSm,
                                            fontWeight: typo.fontWeightSemibold,
                                            textTransform: "uppercase",
                                            marginBottom: sp.sm,
                                        }}
                                    >
                                        {group.category}
                                    </Text>
                                    <View style={{ gap: 2 }}>
                                        {group.items.map((item) => {
                                            // Platform-owned or fixed: read-only, no rebind or reset.
                                            const readOnly = item.systemShortcut ?? (item.fixed ? item.defaultShortcut : undefined)
                                            if (readOnly) {
                                                return (
                                                    <View
                                                        key={item.type}
                                                        style={{
                                                            flexDirection: "row",
                                                            alignItems: "center",
                                                            height: FULL_SCREEN_ROW_HEIGHT,
                                                            paddingTop: sp.xs,
                                                            paddingBottom: sp.xs,
                                                        }}
                                                    >
                                                        <Text
                                                            testID={`settings-shortcut-label-${item.type}`}
                                                            style={{ flex: 1, color: colors.textSecondary, fontSize: typo.fontSizeLg }}
                                                        >
                                                            {item.label}
                                                        </Text>
                                                        <Text testID={`settings-shortcut-fixed-${item.type}`} style={{ color: colors.textSecondary, fontSize: typo.fontSizeSm, marginRight: sp.sm }}>
                                                            {item.systemShortcut ? (isWindowsPlatform() ? "Windows" : "macOS") : "Fixed"}
                                                        </Text>
                                                        <ShortcutDisplay shortcut={readOnly} color={colors.textSecondary} />
                                                        {(item.systemShortcut ? [] : item.alsoShortcuts ?? []).map((also) => (
                                                            <View key={also} style={{ marginLeft: sp.sm }}>
                                                                <ShortcutDisplay shortcut={also} color={colors.textSecondary} />
                                                            </View>
                                                        ))}
                                                    </View>
                                                )
                                            }
                                            const effective = effectiveShortcut(item.type, item.defaultShortcut)
                                            const isModified = kb?.getUserOverrides().some((o: any) => o.commandType === item.type) ?? false
                                            const isRecording = editState.mode === "recording" && editState.commandType === item.type
                                            const conflicted = conflictedTypes.has(item.type)
                                            const shadow = shadowedBy.get(item.type)
                                            // It would record but never fire: flag it.
                                            const reservedLabel = effective ? reservedSystemLabel(effective) : undefined
                                            const shortcutColor = (conflicted || reservedLabel) ? colors.warning
                                                : isModified ? colors.accent
                                                : colors.text

                                            return (
                                                <View
                                                    key={item.type}
                                                    style={{
                                                        flexDirection: "row",
                                                        alignItems: "center",
                                                        height: FULL_SCREEN_ROW_HEIGHT,
                                                        paddingTop: sp.xs,
                                                        paddingBottom: sp.xs,
                                                    }}
                                                >
                                                    <Text
                                                        testID={`settings-shortcut-label-${item.type}`}
                                                        style={{
                                                            flex: 1,
                                                            color: colors.textSecondary,
                                                            fontSize: typo.fontSizeLg,
                                                        }}
                                                    >
                                                        {item.label}
                                                    </Text>

                                                    {item.detail !== undefined && (
                                                        <Text
                                                            testID={`settings-shortcut-detail-${item.type}`}
                                                            style={{ color: colors.textSecondary, fontSize: typo.fontSizeSm, marginRight: sp.sm }}
                                                        >
                                                            {item.detail}
                                                        </Text>
                                                    )}

                                                    {!isRecording && shadow && (
                                                        <Text
                                                            testID={`settings-shortcut-shadow-${item.type}`}
                                                            style={{
                                                                color: shadow.remapped ? colors.warning : colors.textSecondary,
                                                                fontSize: typo.fontSizeSm,
                                                                marginRight: sp.sm,
                                                            }}
                                                        >
                                                            {`${shadow.by.category ?? "Other"}: ${shadow.by.label}`}
                                                        </Text>
                                                    )}

                                                    {!isRecording && (reservedLabel || conflicted) && (
                                                        <Text
                                                            testID={reservedLabel
                                                                ? `settings-shortcut-reserved-${item.type}`
                                                                : `settings-shortcut-conflict-${item.type}`}
                                                            style={{
                                                                color: colors.warning,
                                                                fontSize: typo.fontSizeSm,
                                                                marginRight: sp.sm,
                                                            }}
                                                        >
                                                            {reservedLabel ? `reserved by ${isWindowsPlatform() ? "Windows" : "macOS"} (${reservedLabel})` : "conflict"}
                                                        </Text>
                                                    )}

                                                    <Pressable
                                                        testID={`settings-shortcut-${item.type}`}
                                                        onPress={() => isRecording ? handleCancelEdit() : startRecording(item.type)}
                                                        style={{
                                                            flexDirection: "row",
                                                            alignItems: "center",
                                                            gap: sp.xs,
                                                        }}
                                                    >
                                                        {isRecording ? (
                                                            <View style={{
                                                                backgroundColor: colors.accentFill,
                                                                borderRadius: sz.radiusSm,
                                                                height: 24,
                                                                paddingHorizontal: sp.md,
                                                                justifyContent: "center",
                                                            }}>
                                                                <Text style={{
                                                                    color: colors.textInverse,
                                                                    fontSize: typo.fontSizeSm,
                                                                }}>
                                                                    Press keys · Esc to cancel
                                                                </Text>
                                                            </View>
                                                        ) : effective ? (
                                                            <ShortcutDisplay shortcut={effective} color={shortcutColor} />
                                                        ) : (
                                                            <Keycap label="Not set" size="lg" backgroundColor={colors.surface} color={colors.textSecondary} />
                                                        )}
                                                    </Pressable>

                                                    {isModified && !isRecording && (
                                                        <Pressable
                                                            testID={`settings-shortcut-reset-${item.type}`}
                                                            onPress={() => resetOne(item.type)}
                                                            style={{
                                                                marginLeft: sp.sm,
                                                                paddingHorizontal: sp.xs,
                                                                justifyContent: "center",
                                                                hitSlop: 6,
                                                            }}
                                                        >
                                                            <Text style={{
                                                                color: colors.textSecondary,
                                                                fontSize: typo.fontSizeSm,
                                                            }}>
                                                                Reset
                                                            </Text>
                                                        </Pressable>
                                                    )}
                                                </View>
                                            )
                                        })}
                                    </View>
                                </View>
                            ))}
                        </View>
                    )}
                </>
            )}
        </SettingsSection>
    )
}

const MemoizedSettingsPage = React.memo(SettingsPage)
export { MemoizedSettingsPage as SettingsPage }
