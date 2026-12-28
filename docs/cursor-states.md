# Cursor states

What the window's cursor and the brush ring should be in each state of the board, and the test that pins each row. Use it before touching any cursor code.

## Who writes the cursor

The window shows, in this order of precedence:

1. **The cursor override**: one native slot (`App::SetCursorOverride`). On Windows `WM_SETCURSOR` resolves it first (`ResolveCursorForCurrentState`, WindowsWindow.cpp), and so does the Mac's cursor-change callback. `"none"` hides the OS cursor.
2. **The custom cursor**: the brush ring's bitmap (`magerie.setCustomCursor`). It shows only when no override is set. `BrushCursor` is its only writer.
3. **The hover style**: the `cursor` style of the element under the pointer (`App::ResolveCursorFromHover`).

The override has several askers, and each holds a **claim** (`js/src/utils/cursorClaims.ts`). Each asker sets or releases only its own claim. The highest tier's latest ask wins. Every claim change goes to native at once, and native re-applies the window's cursor right then. Only that file calls `magerie.setCursorOverride`; a lint rule (`no-restricted-properties` in `js/.eslintrc.cjs`) fails any other caller.

To add an asker: claim with `useCursorClaim(tier)` from `js/src/utils` (`createCursorClaim` outside a component), set or release only your own claim, and release it wherever your state ends: the release, a lost capture, leaving the tool, unmount. Add it to the table below, give each new state a row, and give each row a test.

| Asker | Tier | Asks for | Releases |
|---|---|---|---|
| `BrushCursor` | tool | `"none"` for a pen on Windows (the frame draws the ring); `"crosshair"` for a brush over 128 px or under 4 px | Over chrome, Alt with the mouse, a ring-sized brush with the mouse, leaving the brush, unmount |
| Lasso transform (`useLassoTransformLifecycle`) | mode | `"default"` (the arrow, not the lasso's crosshair) | At the transform's end, unmount |
| Middle-button or Space pan (`useNodeGraphPointerHandlers`) | gesture | `"grabbing"` | At the release, when Space comes up mid-drag, when the window takes the capture (LostCapture), unmount |
| Space held (`useNodeGraphKeyHandlers`) | gesture | `"grab"` | At Space up (Windows sends that key-up itself when the window loses focus, #767 W7), unmount |
| Trackpad scroll (`NodeGraph`, Mac only) | gesture | `"grabbing"` | 150 ms after the last scroll event, unmount |

Before claims, each asker wrote the slot as if it were its own (seen with an XP-Pen on Windows). The brush kept its pen `"none"` after V, so there was no cursor at all. A pan's end wrote `""` over it, so the arrow showed beside the in-frame ring. And the mouse, after the pen, had no cursor until a middle-button pan cleared the slot.

## The states

"Ring" is the in-frame ring (a View, testID `brush-cursor`). "Bitmap" is the ring as the OS cursor. "Precise" is four short ticks around an open centre, about 11 px across, in the ring's white and dark halo (`generatePreciseCursorImage`): never the OS crosshair, which is thick and big beside a 1-3 px brush. Tests are in `js/tests/cursor-states.test.tsx` unless named.

### The mouse (both platforms)

| Row | Tool | Phase | Override | Window shows | Ring | Pinned by |
|---|---|---|---|---|---|---|
| M1 | Brush, 4 to 128 px | Hover or stroke | none | Bitmap | No | M1/M2/M3, `brush-ring-every-size`, `brush-ring-through-stroke` |
| M2 | Brush, over 128 px | Hover or stroke | none | Precise bitmap | Yes | M1/M2/M3, `brush-ring-every-size` |
| M3 | Brush, under 4 px | Hover or stroke | none | Precise bitmap | No | M1/M2/M3, `brush-ring-every-size` |
| M4 | Any paint tool | Over a node's control, port or title pill, or the board's chrome | none | Hover style (arrow) | No | `brush-ring-over-node-chrome`, `brush-ring-after-popover-closes` |
| M5 | Any paint tool | Alt held | none | The eyedropper bitmap | No | `win32-brush-pen-stroke` (Alt) |
| K1 | Brush, then V | After the switch | none | Hover style (arrow) | No | K1 |
| G1 | Any | Middle-button pan | `grabbing`, then the tool's | Grabbing, then the tool's cursor | The tool's | G1 |
| G2 | Any | Space held, Space drag, Space up | `grab`, `grabbing`, `grab`, then the tool's | Same | The tool's | G2 |
| G3 | Any (Mac) | Trackpad scroll | `grabbing` for 150 ms, then the tool's | Same | The tool's | G3 |
| G4 | Any | Lasso transform | `default`, then the tool's | Arrow, then the tool's cursor | The tool's | G4 |
| C1 | Any | The window takes the capture mid-pan (Alt+Tab, a dialog) | The pan's claim goes | The tool's cursor | The tool's | C1 |
| C2 | Any | Space held as the window loses the keyboard (Cmd+Tab, Alt+Tab) | The Space's claim goes (the window lets go of every held key, #919) | The tool's cursor | The tool's | C2 |
| C3 | Any | The board unmounts (document switch, window close) | Every claim it held goes | Hover style | No | C3 |

### A pen on Windows

Windows stops drawing the OS cursor while a pen is in use (`CURSOR_SUPPRESSED`), and some tablets leave it on. So under a pen the frame draws the ring at every size, and the OS cursor is hidden. Rows run for Windows Ink and for Wintab (an XP-Pen), through the real WindowProc.

| Row | Tool | Phase | Override | Window shows | Ring | Pinned by |
|---|---|---|---|---|---|---|
| P1 | Brush, 4 px and up | Hover | `none` | Nothing from the OS | Yes | P1, `brush-ring-every-size` (pen) |
| P2 | Brush, under 4 px | Hover or stroke | `none` | Nothing from the OS | The precise cursor, in the frame | `brush-ring-every-size` (pen), `win32-brush-pen-stroke` |
| P3 | Brush | Stroke | `none` | Nothing from the OS | Yes, press to lift | `win32-brush-pen-stroke`, `brush-ring-through-stroke` |
| P4 | Brush, then V | After the switch | none | Arrow | No | P4 |
| P5 | Brush | After a Space pan with the pen (or a side button set to middle click) | `none` | Nothing from the OS | Yes, with no arrow beside it | P5 |
| P6 | V, after the pen | The mouse moves | none | Arrow | No | P6 |
| P7 | Brush, after the pen | The mouse's first move over the board | none | Bitmap | No | P7 |
| P8 | Any paint tool | Alt held | `none` | Nothing from the OS | The eyedropper, in the frame | `win32-brush-pen-stroke` (Alt) |
| P9 | Brush | A Windows Ink pen over chrome (a control, a port, a title pill) | none | Arrow, at the pen | No | "over a node's title pill" (#966) |

Windows moves the OS cursor for an Ink pen only when it turns the pen into mouse input, and Magerie takes the pen itself. So each pen sample puts the cursor on the pen (`WindowsPointer.cpp`, #966). Without that, the cursor stayed where the mouse had left it: over chrome the arrow showed there, away from the pen, and each lift's capture-release mouse move, which Windows sends at the cursor, flashed the mouse's ring bitmap there (seen with a Wacom). A Wintab driver moves the cursor itself.

When the pen leaves range, nothing is released. The next device's first move over the board decides, as in P6 and P7.
