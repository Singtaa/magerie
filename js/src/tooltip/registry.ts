// Static tooltip registry.
//
// Add new entries here, reference them from call sites via `<Tooltip id="...">`
// or `useTooltip("...")`. The shortcut is auto-resolved from `command` so
// user remaps update labels without touching this file; a key named inside
// the text is written "{key:<command>}" for the same reason.
//
// Naming convention: `<surface>.<group?>.<action>` — keeps the registry
// browseable as it grows. Surfaces seen in Phase 1: `toolbar.*`, `titlebar.*`,
// `lasso.*`, `playback.*`. Add a new surface prefix when in doubt.

import { CMD } from "../commands"
import type { TooltipContent } from "./types"

export const tooltipRegistry = {
    // Paint Toolbar (left rail)
    "toolbar.brush": {
        title: "Brush",
        description: "Paint with the active brush",
        details: [
            "Click the slot to switch brushes",
            "Drag in the canvas to paint",
            "Hold ⇧ to constrain to a straight line",
            "{key:brush.sizeDown} and {key:brush.sizeUp} resize while painting",
        ],
    },
    "toolbar.eyedropper": {
        title: "Eyedropper",
        command: CMD.TOOL_EYEDROPPER,
        description: "Sample color from the canvas",
        details: "Click anywhere on screen to set the active color. The eyedropper reads the composited pixel: what you see is what you get. While painting, hold Alt (Option) and click a canvas to pick without switching tools.",
    },
    "toolbar.opacity": {
        title: "Opacity",
        description: "How much paint each stroke deposits",
        details: "Lower opacity lets layers build up gradually as you stroke over the same area. 100% lays full color in a single pass.",
    },
    "toolbar.strength": {
        title: "Strength",
        description: "How forcefully smudge displaces paint",
        details: "Smudge re-uses the Opacity slider for its strength. Higher values pull more paint along with each stroke.",
    },
    "toolbar.seamless": {
        title: "Seamless heal",
        description: "Gradient-domain (Poisson) blend on commit",
        details: "Off: fast tone-matched heal. On: at commit the healed patch is re-blended so its edges vanish into the surroundings, even across tone boundaries. Slower; the live preview shows the fast version.",
    },

    // Title Bar (top)
    "titlebar.color": {
        title: "Color",
        command: CMD.TOOL_COLOR_PICKER,
        description: "Global paint color - click to open the picker, drag onto an image to fill",
        details: [
            "Click to open the color picker",
            "Drag onto an image node to flood-fill - hold over the area to commit, then slide horizontally to tune the threshold",
            "Used by brush, pen, and vector draw",
            "Press X to swap with the previous color",
        ],
    },
    "titlebar.playback": {
        title: "Play / Pause",
        description: "Play the board's animation",
        details: "Everything driven by time plays at once: Time nodes, Animation Curves, Particles, animated Frames. Click again to pause. The pill expands to show Stop and the time; drag the time to scrub while paused.",
    },
    "titlebar.playbackStop": {
        title: "Stop",
        description: "Stop playback and return to the start",
    },
    "titlebar.agentWorking": {
        title: "Agent working",
        description: "An agent is changing this board. The sign goes when it stops. Undo takes back only your own steps.",
    },
    "titlebar.document.unsaved": {
        title: "Not saved yet",
        command: CMD.SAVE_DOCUMENT,
        description: "Save to choose where this board goes",
    },
    "titlebar.gridSettings": {
        title: "Grid Settings",
        description: "Configure the canvas grid and snap behavior",
        details: [
            "Toggle Snap to align nodes to the grid",
            "Adjust grid size (5–100 px)",
            "Set how often a major (thicker) line draws",
        ],
    },
    // The 3D editor's title bar (mesh-editor): its keys are mesh-editor/keys.ts's.
    "mesh.undo": {
        title: "Undo",
        command: CMD.GRAPH_UNDO,
        description: "Undo the last edit, here or on the board",
    },
    "mesh.redo": {
        title: "Redo",
        command: CMD.GRAPH_REDO,
        description: "Redo the edit you undid",
    },
    "mesh.tool.select": {
        title: "Select",
        command: "mesh.tool.select",
        description: "Click to select, drag to box-select",
        details: [
            "Shift-click toggles, Cmd-click removes, Cmd+Shift-click adds",
            "Alt-drag orbits, middle-drag pans, the wheel dollies",
        ],
    },
    "mesh.tool.move": {
        title: "Move",
        command: "mesh.tool.move",
        description: "Drag an arrow to move along it, a square to move in a plane",
        details: "Hold X to snap to the grid, V to a vertex, C to an edge.",
    },
    "mesh.tool.rotate": {
        title: "Rotate",
        command: "mesh.tool.rotate",
        description: "Drag a ring to turn around its axis",
        details: "Hold X to turn in 15 degree steps.",
    },
    "mesh.tool.scale": {
        title: "Scale",
        command: "mesh.tool.scale",
        description: "Drag a box to stretch along its axis, the centre to scale evenly",
        details: "Hold X to scale in steps of 0.1.",
    },
    "mesh.tool.paint": {
        title: "Paint",
        command: "mesh.tool.paint",
        description: "Paint on the model with the board's brush",
        details: "Size, pressure and tilt as on the board; a stroke crosses seams with no step. Faces turned away take no paint. With Symmetry on, the other side takes it too.",
    },
    "mesh.tool.weights": {
        title: "Weights",
        description: "Paint how much a joint moves the skin",
        details: "Click a joint, then drag on the model: Add, Subtract, Replace or Smooth its share. [ and ] size the brush. With Symmetry on, the twin joint is painted on the other side. One stroke is one undo step.",
    },
    "mesh.tool.laser": {
        title: "Laser Pointer",
        command: "mesh.tool.laser",
        description: "Point at the mesh with a fading trail",
        details: "Hold Alt while you draw and the strokes stay; let go to copy the window to the clipboard. G again, or a tool, turns it off.",
    },
    "mesh.tool.joint": {
        title: "Joint",
        command: "mesh.tool.joint",
        description: "Click on the body to add a joint",
        details: "It goes in the middle of the body under the pointer, the child of the selected joint, and is selected so the next click continues the chain.",
    },
    "skeleton.view.model": {
        title: "Model",
        description: "Make the skeleton's own mesh",
        details: "The 3D editor's modes and tools on a mesh this node holds, which wears its joints. A Mesh node wired into Mesh 1 stands in for it.",
    },
    "skeleton.view.build": {
        title: "Build",
        command: "mesh.mode.next",
        description: "Place the joints at rest",
    },
    "skeleton.view.animate": {
        title: "Animate",
        command: "mesh.mode.next",
        description: "Pose the skeleton with its rig controls",
        details: "Click a control or the body to pick a joint, then Rotate (E) to bend it. The pose is kept with the skeleton; every body wearing it bends.",
    },
    "skeleton.pose.move": {
        title: "Move",
        command: "mesh.tool.move",
        description: "Move the root or the body control",
    },
    "skeleton.pose.rotate": {
        title: "Rotate",
        command: "mesh.tool.rotate",
        description: "Drag a ring to turn the picked joint in its own frame",
    },
    "skeleton.mirror": {
        title: "Mirror",
        description: "Add, move and delete joints on both sides at once",
        details: "A joint's twin is the one with the other side's name (hand.L and hand.R) across X. A joint within a centimetre of the middle stays on it.",
    },
    "mesh.snap": {
        title: "Snap",
        description: "Make a snap hold while you drag, with no key",
        details: "Grid, Vertices or Edges. Holding X, V or C snaps the same way for one drag.",
    },
    "mesh.panels": {
        title: "Panels",
        description: "Hierarchy, the UV Editor and Image Planes",
        details: "Each opens beside the view and stays until you close it. The button lights while any is open.",
    },
    "mesh.planes": {
        title: "Image Planes",
        description: "Pin a picture from the board behind the mesh",
        details: "Front, Side or Top, at a height in metres. A plane shows in the view that looks along it: click the view cube's side.",
    },
    "mesh.parts": {
        title: "Hierarchy",
        description: "The model's pieces: show, hide, lock, select",
        details: "Docked beside the view, open until you close it. A tool changes only the shown, unlocked submeshes; a hidden submesh stays in the mesh and its export.",
    },
    "mesh.parts.menu": {
        title: "Show and Hide",
        description: "Show All, Hide All, Reset to Default, Set as Default",
        details: "The default is what the file showed, or every submesh for a mesh made here, until Set as Default makes what shows now the default. Reset returns to it, and an export writes it.",
    },
    "mesh.parts.newPart": {
        title: "New Submesh",
        description: "The selected faces as a new submesh, or an empty submesh to model into",
    },
    "effect.parts.newPart": {
        title: "New Part",
        description: "A new emitter at the end, a soft dot from a point",
    },
    "effect.burst.remove": {
        title: "Remove Burst",
    },
    "mesh.parts.newFolder": {
        title: "New Folder",
        description: "The selected submeshes in a new folder, or a folder with an empty submesh",
    },
    "mesh.parts.materials": {
        title: "Materials",
        description: "Each material slot's mode, sides and light, and New Slot",
        details: "A submesh draws with one slot; right-click a submesh for Material to choose it. The Mesh node takes each slot's material on its own input.",
    },
    "mesh.uv": {
        title: "UV Editor",
        description: "See how the picture lies on the mesh, and move its islands",
        details: "Click an island to select it, drag to move it; the box's corners scale and just outside them turn (Shift: 15 degree steps). Right-click for Unwrap and Pack.",
    },
    "mesh.symmetry": {
        title: "Symmetry",
        description: "Mirror every move and tool across the middle",
        details: "X, Y or Z. Moving a part moves its twin on the other side; vertices on the middle stay on it.",
    },
    "mesh.softSelect": {
        title: "Soft Select",
        description: "Let a move pull the vertices around the selection too",
        details: "On, radius, falloff and Connected Only in the panel. Drag the circle, or turn the wheel over it or while you drag, to size it.",
    },
    "mesh.orientation": {
        title: "Axes",
        description: "Turn the gizmo to the world, the selection's normal, or a custom frame",
        details: "Normal points Z out of the surface. Custom keeps the frame of what is selected when you set it.",
    },
    "mesh.xray": {
        title: "X-ray",
        description: "See through the mesh, and select the parts behind",
    },
    "mesh.mode.object": {
        details: "Tab steps to the next mode, Shift+Tab back.",
        title: "Object Mode",
        description: "Work on the mesh as a whole",
    },
    "mesh.mode.vertex": {
        details: "Tab steps to the next mode, Shift+Tab back.",
        title: "Vertex",
        description: "Select and move vertices",
    },
    "mesh.mode.edge": {
        details: "Tab steps to the next mode, Shift+Tab back.",
        title: "Edge",
        description: "Select and move edges",
    },
    "mesh.mode.face": {
        details: "Tab steps to the next mode, Shift+Tab back.",
        title: "Face",
        description: "Select and move faces",
    },
    "titlebar.tool.pointer": {
        title: "Pointer",
        command: CMD.TOOL_SELECT,
        description: "Select and move nodes on the board",
        details: [
            "Click a node to select it",
            "Drag the empty board to box-select",
            "⇧-click to add or remove from selection",
            "⌘-G groups selection into a subgraph",
        ],
    },
    // Each tool resolves its shortcut chip from its own command. The titlebar
    // groups are a visual/flyout grouping only; the keys select directly.
    "titlebar.tool.brush": {
        title: "Brush",
        command: CMD.TOOL_BRUSH,
        description: "Paint on the active layer",
        details: "Painting follows the active brush settings on the left rail.",
    },
    "titlebar.tool.smudge": {
        title: "Smudge",
        command: CMD.TOOL_SMUDGE,
        description: "Push paint around with a soft finger",
        details: "Re-uses the active brush's shape and size; the Opacity slider becomes Strength while Smudge is active.",
    },
    "titlebar.tool.clone": {
        title: "Clone stamp",
        command: CMD.TOOL_CLONE,
        description: "Copy pixels from one spot to another",
        details: "Alt-click (Option-click) to set a source point, then paint to clone from it.",
    },
    "titlebar.tool.heal": {
        title: "Healing brush",
        command: CMD.TOOL_HEAL,
        description: "Clone, blended into the surrounding tone",
        details: "Alt-click (Option-click) to set a clean source, then paint over a blemish; the patch takes on the destination's lighting. Flip on Seamless (left rail) for a Poisson blend.",
    },
    "titlebar.tool.spot": {
        title: "Spot removal",
        command: CMD.TOOL_SPOT,
        description: "One-click blemish heal, source auto-picked",
        details: "Just click a blemish; a clean nearby patch is chosen automatically and healed in.",
    },
    "titlebar.tool.eraser": {
        title: "Eraser",
        command: CMD.TOOL_ERASE,
        description: "Remove paint from the active layer",
        details: "Honors brush size and shape. Hold ⇧ for a straight-line erase.",
    },
    "titlebar.tool.pen": {
        title: "Marker",
        command: CMD.TOOL_PEN,
        description: "Annotate the screen with persistent ink",
        details: "Color and size live on the left rail; annotations stay on screen until you switch tools. In a Frame, P is the Pen.",
    },
    "titlebar.tool.laser": {
        title: "Laser Pointer",
        command: CMD.TOOL_LASER,
        description: "Highlight on screen with a fading trail",
        details: "Trails fade after about a second; pick a color on the left rail. Hold Alt while you draw and they stay; let go to copy the window to the clipboard.",
    },
    "titlebar.tool.path": {
        title: "Path",
        command: CMD.TOOL_PATH,
        description: "Draw editable vector paths on the board",
        details: "Draw a freehand stroke and it fits to a clean, editable bezier curve.",
    },
    "titlebar.tool.rect": {
        title: "Rectangle",
        command: CMD.TOOL_RECT,
        description: "Drag out an editable rectangle",
        details: "Hold Shift to constrain to a square.",
    },
    "titlebar.tool.ellipse": {
        title: "Ellipse",
        command: CMD.TOOL_ELLIPSE,
        description: "Drag out an editable ellipse",
        details: "Hold Shift to constrain to a circle.",
    },
    "titlebar.tool.polygon": {
        title: "Polygon",
        command: CMD.TOOL_POLYGON,
        description: "Drag out an editable polygon",
        details: "Hold Shift for a regular polygon. Pick its sides on the left.",
    },
    "titlebar.tool.star": {
        title: "Star",
        command: CMD.TOOL_STAR,
        description: "Drag out an editable star",
        details: "Hold Shift for a regular star. Pick its points and depth on the left.",
    },
    "titlebar.tool.pen-path": {
        title: "Pen",
        command: CMD.TOOL_PEN_PATH,
        description: "Click to place points, drag for curves",
        details: "Click the first point to close. Enter or Esc keeps it open. Alt breaks a curve's handles, Shift steps by 45 degrees.",
    },
    "titlebar.tool.line": {
        title: "Line",
        command: CMD.TOOL_LINE,
        description: "Drag out an editable line",
        details: "Hold Shift to snap to 45 degrees.",
    },
    "titlebar.tool.arrow": {
        title: "Arrow",
        command: CMD.TOOL_ARROW,
        description: "Drag out a line with an arrow end",
        details: "Hold Shift to snap to 45 degrees. Change its head under Line ends in the style bar.",
    },
    "titlebar.tool.lasso": {
        title: "Lasso",
        command: CMD.TOOL_LASSO,
        description: "Select a region to transform, mask, or lift",
        details: [
            "Drag to draw a freehand selection",
            "⇧ adds to the current selection",
            "⌥ subtracts from the current selection",
            "Enter commits, Esc cancels",
            "In a Frame, L is the Line",
        ],
    },
    "titlebar.tool.disabled": {
        title: "Tool unavailable",
        description: "No brushes are loaded. Open a document or library to enable painting tools",
    },

    // Lasso Toolbar (left rail, replaces PaintToolbar when Lasso is active)
    "lasso.mode.freeform": {
        title: "Freeform Lasso",
        description: "Draw a freehand selection",
        details: [
            "Drag to outline the region",
            "Release to close the loop automatically",
            "⇧ adds to the current selection",
            "⌥ subtracts from the current selection",
        ],
    },
    "lasso.mode.rect": {
        title: "Rectangular Lasso",
        description: "Draw a rectangular selection",
        details: [
            "Drag from corner to opposite corner",
            "⇧ adds to the current selection",
            "⌥ subtracts from the current selection",
        ],
    },
    "lasso.transform": {
        title: "Transform Selection",
        command: CMD.TOOL_TRANSFORM,
        description: "Reposition, scale, or rotate the selected pixels",
        details: [
            "Drag the body to move",
            "Corner handles scale; ⇧ to keep aspect ratio",
            "Edge handles scale one axis",
            "Drag outside the box to rotate",
            "Enter commits, Esc reverts",
        ],
    },
    "lasso.transform.disabled": {
        title: "Transform Selection",
        description: "Make a lasso selection first to enable Transform",
    },

    // Addons page (per-addon secondary actions)
    "addons.pin": {
        title: "Pin version",
        description: "Keep this exact version when updates land",
        details: "A pinned addon is skipped by Update All until you unpin it.",
    },
    "addons.unpin": {
        title: "Unpin version",
        description: "Let this addon update again",
    },
    "addons.rollback": {
        title: "Roll back",
        description: "Return to the previously installed version",
    },
    "addons.remove": {
        title: "Remove",
        description: "Delete the downloaded files from disk",
        details: "You can download it again at any time.",
    },

    // Vector style bar (floats above the selected path)
    "vector.fill": {
        title: "Fill",
        description: "Set the shape's fill color",
        details: [
            "Pick a swatch, or open the custom color picker",
            "The slashed chip clears the fill",
            "Fill rule appears once a fill is set",
        ],
    },
    "vector.stroke": {
        title: "Stroke",
        description: "Set the outline color, width, caps, joins, dashes, and line ends",
        details: [
            "Pick a swatch, or open the custom color picker",
            "The slashed chip clears the stroke",
            "Drag Width for a live preview; one undo entry on release",
        ],
    },
    "vector.startMarker.none": { title: "No start head" },
    "vector.startMarker.arrow": { title: "Arrow at start", description: "An open arrowhead, sized from the stroke width" },
    "vector.startMarker.triangle": { title: "Triangle at start", description: "A filled arrowhead, sized from the stroke width" },
    "vector.startMarker.dot": { title: "Dot at start", description: "A filled dot, sized from the stroke width" },
    "vector.endMarker.none": { title: "No end head" },
    "vector.endMarker.arrow": { title: "Arrow at end", description: "An open arrowhead, sized from the stroke width" },
    "vector.endMarker.triangle": { title: "Triangle at end", description: "A filled arrowhead, sized from the stroke width" },
    "vector.endMarker.dot": { title: "Dot at end", description: "A filled dot, sized from the stroke width" },
    "vector.stamp": {
        title: "Stamp Stroke",
        description: "Paint the path's contour with the current brush",
        details: [
            "Shape the pressure envelope from start to end",
            "Bakes onto the image node under the path",
        ],
    },
    "vector.bake": {
        title: "Bake Fill",
        description: "Rasterize the fill into the image node under the path",
        details: [
            "The editable path stays on the board",
            "Enter does the same thing",
        ],
    },
    "vector.stamp.multi": {
        title: "Stamp Stroke",
        description: "Select a single shape to stamp its contour",
    },
    "vector.bake.multi": {
        title: "Bake Fill",
        description: "Select a single shape to bake its fill",
    },
    "vector.bake.disabled": {
        title: "Bake Fill",
        description: "Needs a fill and an image node under the path",
    },
    "vector.mask": {
        title: "Use as Mask",
        description: "Turn this shape into a mask on its group",
        details: [
            "The shape stops being a member and clips the group instead",
            "Change its mode or invert it from Contents",
        ],
    },
    "vector.align": {
        title: "Align",
        description: "Line up the selected members, or space them evenly",
        details: "One member aligns to its group, or to the Frame.",
    },
    "vector.align.left": { title: "Align Left", command: CMD.ALIGN_LEFT },
    "vector.align.hcenter": { title: "Align Horizontal Centers", command: CMD.ALIGN_HCENTER },
    "vector.align.right": { title: "Align Right", command: CMD.ALIGN_RIGHT },
    "vector.align.top": { title: "Align Top", command: CMD.ALIGN_TOP },
    "vector.align.vcenter": { title: "Align Vertical Centers", command: CMD.ALIGN_VCENTER },
    "vector.align.bottom": { title: "Align Bottom", command: CMD.ALIGN_BOTTOM },
    "vector.align.distribute-h": { title: "Distribute Horizontal Spacing", command: CMD.DISTRIBUTE_H, description: "Equal gaps between 3 or more" },
    "vector.align.distribute-v": { title: "Distribute Vertical Spacing", command: CMD.DISTRIBUTE_V, description: "Equal gaps between 3 or more" },
    "vector.align.tidy": { title: "Tidy Up", command: CMD.TIDY_UP, description: "Even out a messy row, column or grid" },
    "vector.point": {
        title: "Point",
        description: "How the selected point's handles mirror each other",
        details: "Plain handle drags keep it; Alt-drag a handle to set None.",
    },
    "vector.mask.multi": {
        title: "Use as Mask",
        description: "Select a single shape to use it as a mask",
    },
    "vector.mask.disabled": {
        title: "Use as Mask",
        description: "Needs a shape inside a group in a Frame",
    },

    // Frame pill tabs (#619 field report: the pill-wide title tip covered
    // every button, so each control names itself)
    "framePill.contents": {
        title: "Contents",
        description: "Open the frame's layer tree",
        details: [
            "Click a row to select it; Shift or Cmd adds to the selection",
            "Drag rows to reorder or nest; Group wraps the selection",
        ],
    },
    "framePill.color": {
        title: "Frame Fill",
        description: "Pick the frame's background colour",
    },
    "framePill.animate": {
        title: "Animate",
        description: "States or keyframes: pick how this Frame moves",
        details: [
            "States: capture arrangements, play between them",
            "Keyframes: a timeline with keys and easing; imports and exports Lottie",
        ],
    },
    "framePill.options": {
        title: "Frame Options",
        description: "Size, clipping and export",
    },

    // Frame Animate panel, Keyframes mode (#632)
    "frameAnimate.play": { title: "Play", command: "vectorFrame.play", description: "Play or pause this Frame", details: ["A Space tap plays the selected Frame too"] },
    "frameAnimate.skipStart": { title: "Go to Start", command: "vectorFrame.start", description: "Move the playhead to 0", details: ["{key:vectorFrame.end} goes to the end"] },
    "frameAnimate.loop": { title: "Loop", description: "Repeat playback" },

    // Flipbook transport
    "flipbook.prev": { title: "Previous Frame", command: "flipbook.prevFrame", details: ["{key:flipbook.firstFrame} goes to the first frame"] },
    "effect.play": { title: "Play", command: "effect.play", description: "Play or stop the effect", details: ["A Space tap plays the selected Effect too", "Pauses off screen and when the window is in the back"] },
    "effect.loop": { title: "Loop", description: "Fire the effect again each time it ends" },
    "flipbook.play": { title: "Play", command: "flipbook.play", description: "Play or pause the frames", details: ["A Space tap plays the selected Flipbook too"] },
    "flipbook.next": { title: "Next Frame", command: "flipbook.nextFrame", details: ["{key:flipbook.lastFrame} goes to the last frame", "Past the last frame it adds one"] },
    "flipbook.loop": { title: "Loop", description: "Repeat playback" },
    "flipbook.onion": { title: "Onion Skin", command: "flipbook.toggleOnion", description: "Show the frames around this one, faded" },
    "flipbook.settings": { title: "Flipbook Settings", description: "Frame rate, onion skin and paper" },
    "frameAnimate.settings": { title: "Timeline Settings", description: "Frame rate, duration and key snapping" },
    "frameAnimate.render": { title: "Render", description: "Bake the animation to a video clip" },
    "frameAnimate.keyAll": { title: "Add Key", description: "Key the selected member here without changing it" },
    "frameAnimate.keyDiamond": { title: "Key", description: "Key this property at the playhead; click a filled diamond to remove the key" },
    "frameAnimate.expand": { title: "Properties", description: "Show this member's property rows" },

    // Frame Contents rows (#987)
    "frameContents.delete": { title: "Delete", description: "Delete this member", details: ["Undo brings it back", "To take a shape out of the Frame instead, drag it out on the board"] },
    "frameContents.deleteMask": { title: "Delete Mask", description: "Remove this mask from its group" },
    "frameContents.deleteGroup": { title: "Delete", description: "Delete this group and everything in it", details: ["Undo brings it back", "Ungroup above keeps the members"] },
    "frameContents.ungroup": { title: "Ungroup", description: "Drop the selected groups and keep their members" },

    // Layers popover rows
    "layerRow.guide": {
        title: "Guide Layer",
        description: "Shown while you paint, left out of the picture's output",
        details: ["A Material and Export glb never see it", "Add Layout to Picture again redraws it"],
    },
    "layerRow.filterMissing": {
        title: "Filter Missing",
        description: "This layer's filter subgraph is not on this level",
        details: ["Click to clear it", "Drop a filter subgraph on the layer to filter it again"],
    },

    // Node title pills (badges below nodes)
    "nodePill.layers": {
        title: "Layers",
        description: "Open the layer stack",
        details: [
            "Add, reorder, and blend layers",
            "Drop a filter subgraph on a layer to filter it live",
        ],
    },
    "nodePill.settings": {
        title: "Node Settings",
        description: "History scrubber and timelapse recording",
        details: [
            "Drag the scrubber to preview history; release to restore",
            "Play watches the drawing happen",
            "Timelapse creates a video node from the recording",
        ],
        command: CMD.TOGGLE_HISTORY,
    },
    "nodePill.export": {
        title: "Export",
        description: "Expose this node outside the board",
        details: [
            "Becomes a port when this board runs as a subgraph",
            "The connected side decides the role: in or out",
            "Shared assets appear in the Library",
        ],
    },
    "nodePill.run": {
        title: "Run",
        description: "Run the script's setup body now",
        details: [
            "Nothing executes until Run, or global Play",
            "Play re-runs it per frame while animating",
        ],
    },
    "nodePill.goToSource": {
        title: "Instance",
        description: "Linked copy. Click to select its source node.",
    },
    "nodePill.sourceMissing": {
        title: "Source missing",
        description: "Linked copy of a library item the library no longer has.",
        details: ["It comes back on its own when the library has it again"],
    },

    // History popover (an Image node's history and timelapse, #464)
    "historyPopover.skipStart": { title: "First Step", description: "Go back to before the first stroke", details: ["Skip forward or redo to return"] },
    "historyPopover.play": { title: "Play", description: "Watch the drawing happen, step by step", details: ["Ends back on the current step"] },
    "historyPopover.pause": { title: "Pause", description: "Hold the step shown" },
    "historyPopover.skipEnd": { title: "Latest Step", description: "Go to the newest stroke" },
    "historyPopover.timelapse": { title: "Timelapse", description: "Make a video of this drawing", details: ["Adds a Timelapse node wired to this image"] },
    "historyPopover.settings": { title: "Recording", description: "Timelapse recording settings" },
    "historyPopover.record": { title: "Record Timelapse", description: "Keep every stroke for timelapse videos", details: ["Saved with the document, so it grows the file"] },
    "historyPopover.purge": { title: "Purge", description: "Delete this image's timelapse recording", details: ["Asks first", "Frees memory and file space"] },

    // Render (#1060): one name wherever it is offered.
    "render.monitor": { title: "Render", description: "Bake the video that feeds this Monitor, so it plays smoothly" },
    "render.flipbook": { title: "Render", description: "Bake the frames to a video clip" },
    "render.imageToVideo": { title: "Render", description: "Bake the picture over Duration to a video clip" },
    "render.timelapse": { title: "Render", description: "Bake the painting's history to a video clip" },

    // Node stale dot (StaleDot, NodeBadges.tsx)
    "nodeStale.render": {
        title: "Out of date",
        description: "Render again to update it",
    },
    "nodeStale.bake": {
        title: "Out of date",
        description: "Bake again to update it",
    },
    // A node before it failed to run (#881).
    "nodeStale.upstreamError": {
        title: "Out of date",
        description: "A node before it has an error, so this is its last good result",
    },
} as const satisfies Record<string, TooltipContent>

/** Look up a static entry. Returns undefined for unknown keys. */
export function getRegisteredTooltip(id: string): TooltipContent | undefined {
    return (tooltipRegistry as Record<string, TooltipContent>)[id]
}
