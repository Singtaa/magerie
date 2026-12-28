#include "platform/windows/WindowsKeyboard.h"
#include "os/WinString.h"

#include "app/App.h"
#include "elements/TextInputElement.h"
#include "input/KeyboardEvent.h"
#include "scripting/bindings/ElementBindings.h"   // DispatchMenuCommand

#include <imm.h>

#include <algorithm>
#include <cmath>
#include <iterator>
#include <map>
#include <string>
#include <tuple>
#include <utility>

namespace magerie {

namespace {

bool Handled(LRESULT* out, LRESULT value) {
    *out = value;
    return true;
}

// Ctrl(+Shift)+key -> menu command type; also FileChordMenuCommands' list.
struct FileChord { WPARAM key; bool shift; const char* command; };
constexpr FileChord kFileChords[] = {
    {'N', false, "app.newDocument"},
    {'O', false, "app.openDocument"},
    {'S', false, "app.saveDocument"},
    {'S', true, "app.saveDocumentAs"},
};

// A main-block key named by its place, from its scan code, as the Mac's
// kVK_ANSI codes and a browser's KeyboardEvent.code name it: AZERTY's A key,
// where a US keyboard has Q, is KeyQ. The virtual key follows the layout, so
// on its own it named the same place two ways per platform. nullptr for a
// key off the main block, or no scan code (injected input).
const char* ScanCodeToCode(UINT scan) {
    static const char* const kMainBlock[0x3A] = {
        nullptr, nullptr, "Digit1", "Digit2", "Digit3", "Digit4", "Digit5", "Digit6",
        "Digit7", "Digit8", "Digit9", "Digit0", "Minus", "Equal", nullptr, nullptr,
        "KeyQ", "KeyW", "KeyE", "KeyR", "KeyT", "KeyY", "KeyU", "KeyI",
        "KeyO", "KeyP", "BracketLeft", "BracketRight", nullptr, nullptr, "KeyA", "KeyS",
        "KeyD", "KeyF", "KeyG", "KeyH", "KeyJ", "KeyK", "KeyL", "Semicolon",
        "Quote", "Backquote", nullptr, "Backslash", "KeyZ", "KeyX", "KeyC", "KeyV",
        "KeyB", "KeyN", "KeyM", "Comma", "Period", "Slash", nullptr, nullptr,
        nullptr, "Space",
    };
    if (scan < 0x3A) return kMainBlock[scan];
    return scan == 0x56 ? "IntlBackslash" : nullptr;
}

// Map Windows virtual key codes to standard key code strings
std::string VirtualKeyToCode(WPARAM vk, LPARAM lParam) {
    // Extended key flag
    bool extended = (lParam >> 24) & 1;
    if (!extended) {
        if (const char* place = ScanCodeToCode(static_cast<UINT>((lParam >> 16) & 0xFF))) return place;
    }

    switch (vk) {
        case 'A': return "KeyA";
        case 'B': return "KeyB";
        case 'C': return "KeyC";
        case 'D': return "KeyD";
        case 'E': return "KeyE";
        case 'F': return "KeyF";
        case 'G': return "KeyG";
        case 'H': return "KeyH";
        case 'I': return "KeyI";
        case 'J': return "KeyJ";
        case 'K': return "KeyK";
        case 'L': return "KeyL";
        case 'M': return "KeyM";
        case 'N': return "KeyN";
        case 'O': return "KeyO";
        case 'P': return "KeyP";
        case 'Q': return "KeyQ";
        case 'R': return "KeyR";
        case 'S': return "KeyS";
        case 'T': return "KeyT";
        case 'U': return "KeyU";
        case 'V': return "KeyV";
        case 'W': return "KeyW";
        case 'X': return "KeyX";
        case 'Y': return "KeyY";
        case 'Z': return "KeyZ";
        case '0': return "Digit0";
        case '1': return "Digit1";
        case '2': return "Digit2";
        case '3': return "Digit3";
        case '4': return "Digit4";
        case '5': return "Digit5";
        case '6': return "Digit6";
        case '7': return "Digit7";
        case '8': return "Digit8";
        case '9': return "Digit9";
        case VK_RETURN: return extended ? "NumpadEnter" : "Enter";
        case VK_TAB: return "Tab";
        case VK_SPACE: return "Space";
        case VK_BACK: return "Backspace";
        case VK_DELETE: return "Delete";
        case VK_ESCAPE: return "Escape";
        case VK_LEFT: return "ArrowLeft";
        case VK_RIGHT: return "ArrowRight";
        case VK_UP: return "ArrowUp";
        case VK_DOWN: return "ArrowDown";
        case VK_HOME: return "Home";
        case VK_END: return "End";
        case VK_PRIOR: return "PageUp";
        case VK_NEXT: return "PageDown";
        case VK_F1: return "F1";
        case VK_F2: return "F2";
        case VK_F3: return "F3";
        case VK_F4: return "F4";
        case VK_F5: return "F5";
        case VK_F6: return "F6";
        case VK_F7: return "F7";
        case VK_F8: return "F8";
        case VK_F9: return "F9";
        case VK_F10: return "F10";
        case VK_F11: return "F11";
        case VK_F12: return "F12";
        case VK_OEM_MINUS: return "Minus";
        case VK_OEM_PLUS: return "Equal";
        case VK_OEM_4: return "BracketLeft";
        case VK_OEM_6: return "BracketRight";
        case VK_OEM_5: return "Backslash";
        case VK_OEM_1: return "Semicolon";
        case VK_OEM_7: return "Quote";
        case VK_OEM_COMMA: return "Comma";
        case VK_OEM_PERIOD: return "Period";
        case VK_OEM_2: return "Slash";
        case VK_OEM_3: return "Backquote";
        case VK_SHIFT: return "ShiftLeft";
        case VK_CONTROL: return extended ? "ControlRight" : "ControlLeft";
        case VK_MENU: return extended ? "AltRight" : "AltLeft";
        case VK_LWIN: return "MetaLeft";
        case VK_RWIN: return "MetaRight";
        default: return "Unknown";
    }
}

// Map Windows virtual key to key string (printable character or key name)
std::string VirtualKeyToKeyString(WPARAM vk, bool shiftPressed) {
    switch (vk) {
        case VK_RETURN: return "Enter";
        case VK_TAB: return "Tab";
        case VK_SPACE: return " ";
        case VK_BACK: return "Backspace";
        case VK_DELETE: return "Delete";
        case VK_ESCAPE: return "Escape";
        case VK_LEFT: return "ArrowLeft";
        case VK_RIGHT: return "ArrowRight";
        case VK_UP: return "ArrowUp";
        case VK_DOWN: return "ArrowDown";
        case VK_HOME: return "Home";
        case VK_END: return "End";
        case VK_PRIOR: return "PageUp";
        case VK_NEXT: return "PageDown";
        case VK_F1: return "F1";
        case VK_F2: return "F2";
        case VK_F3: return "F3";
        case VK_F4: return "F4";
        case VK_F5: return "F5";
        case VK_F6: return "F6";
        case VK_F7: return "F7";
        case VK_F8: return "F8";
        case VK_F9: return "F9";
        case VK_F10: return "F10";
        case VK_F11: return "F11";
        case VK_F12: return "F12";
        case VK_SHIFT: return "Shift";
        case VK_CONTROL: return "Control";
        case VK_MENU: return "Alt";
        case VK_LWIN:
        case VK_RWIN: return "Meta";
        default: {
            // A key with no name below is "Unidentified" (the W3C key value),
            // never a made-up name: a text field ignores it instead of typing
            // it (#709 - "Unknown" used to land in the field as text).
            // For letter keys, return lowercase or uppercase based on shift
            if (vk >= 'A' && vk <= 'Z') {
                char c = static_cast<char>(vk);
                if (!shiftPressed) c = c - 'A' + 'a';
                return std::string(1, c);
            }
            // For digit keys
            if (vk >= '0' && vk <= '9') {
                if (shiftPressed) {
                    const char* shiftDigits = ")!@#$%^&*(";
                    return std::string(1, shiftDigits[vk - '0']);
                }
                return std::string(1, static_cast<char>(vk));
            }
            // Any other key the layout prints is named by its character, as
            // the Mac's event.characters and a browser's key value are: Ctrl+/
            // is "/" (Hide UI, #848), not "Unidentified". Unshifted, as the
            // digits are without Shift; with Shift or Alt held the shortcut
            // matcher reads the physical code instead. A dead key (the high
            // bit) stays unnamed: its character belongs to the next key.
            const UINT ch = MapVirtualKeyW(static_cast<UINT>(vk), MAPVK_VK_TO_CHAR);
            if (!(ch & 0x80000000u) && ch >= 32 && ch != 127) {
                const wchar_t wc = static_cast<wchar_t>(ch);
                std::string utf8 = os::WideToUtf8(std::wstring_view(&wc, 1));
                if (!utf8.empty()) return utf8;
            }
            return "Unidentified";
        }
    }
}

// Inside a TestKeyDispatch: the key state the test sender pinned, which the
// route reads instead of GetKeyState / GetKeyboardState.
int g_testDispatchDepth = 0;
BYTE g_testKeys[256] = {};

} // namespace

bool KeyHeld(int vk) {
    if (g_testDispatchDepth > 0) return (g_testKeys[vk & 0xFF] & 0x80) != 0;
    return (GetKeyState(vk) & 0x8000) != 0;
}

uint32_t ModifiersNow() {
    uint32_t modifiers = 0;
    if (KeyHeld(VK_SHIFT))   modifiers |= Modifier::Shift;
    if (KeyHeld(VK_CONTROL)) modifiers |= Modifier::Ctrl;
    if (KeyHeld(VK_MENU))    modifiers |= Modifier::Alt;
    if (KeyHeld(VK_LWIN) || KeyHeld(VK_RWIN)) modifiers |= Modifier::Meta;
    return modifiers;
}

namespace {

// True when the virtual key will produce a printable character via the
// matching WM_CHAR message (assuming TranslateMessage runs). The set is
// every key where pressing it alone — no modifier — types a character
// into a text field: letters, digits, OEM punctuation, space, numeric-
// keypad keys. When one of these fires WM_KEYDOWN with no command
// modifier held, we suppress the keyboard-event emit and let WM_CHAR
// emit it instead — that way the JS layer sees exactly one event per
// keystroke, matching the macOS `keyDown` + `event.characters` shape.
// Old code emitted from both WM_KEYDOWN and WM_CHAR, so every keystroke
// produced two events and text inputs inserted each character twice.
bool VKWillProduceWMChar(WPARAM vk) {
    if (vk >= 'A' && vk <= 'Z') return true;
    if (vk >= '0' && vk <= '9') return true;
    if (vk >= VK_NUMPAD0 && vk <= VK_NUMPAD9) return true;
    switch (vk) {
        case VK_SPACE:
        case VK_MULTIPLY: case VK_ADD: case VK_SUBTRACT:
        case VK_DECIMAL:  case VK_DIVIDE:
        case VK_OEM_1: case VK_OEM_2: case VK_OEM_3: case VK_OEM_4:
        case VK_OEM_5: case VK_OEM_6: case VK_OEM_7:
        case VK_OEM_PLUS: case VK_OEM_COMMA: case VK_OEM_MINUS: case VK_OEM_PERIOD:
            return true;
        default: {
            // Anything else the CURRENT keyboard layout maps to a printable
            // character also types through WM_CHAR: VK_OEM_102 (the ISO <> key),
            // VK_OEM_8 and other layout-specific keys (#709). The high bit
            // flags a dead key, which WM_DEADCHAR + the next key complete, so
            // its own keydown must not emit either. Control characters (Enter,
            // Tab, Backspace, Escape) keep their named WM_KEYDOWN events.
            const UINT ch = MapVirtualKeyW(static_cast<UINT>(vk), MAPVK_VK_TO_CHAR) & 0x7FFFFFFFu;
            return ch >= 32 && ch != 127;
        }
    }
}

} // namespace

double InputEventSeconds() {
    LARGE_INTEGER qpc, freq;
    if (QueryPerformanceCounter(&qpc) && QueryPerformanceFrequency(&freq) && freq.QuadPart) {
        return static_cast<double>(qpc.QuadPart) / static_cast<double>(freq.QuadPart);
    }
    return 0.0;
}

namespace {

// ── IME composition (IMM32, #168) ─────────────────────────────────────────
//
// Windows twin of MetalView.mm's NSTextInputClient adoption: the IMM32
// composition messages drive the SAME cross-platform TextInputElement API
// (SetMarkedText / UnmarkText / InsertTextAtCursor). The marked-text preview
// renders inline (TextInputElement::Render underline); the OS composition
// window is suppressed via WM_IME_SETCONTEXT, and the candidate list is
// anchored under the caret.

// Resolve the current focused TextInputElement (or nullptr). Renderer-mode
// inputs are excluded - their JS editor model owns composition itself.
// Mirrors MetalView.mm's -focusedTextInput.
TextInputElement* FocusedTextInput(magerie::App* app) {
    if (!app) return nullptr;
    auto* ti = dynamic_cast<TextInputElement*>(app->GetFocusedElement());
    if (!ti || ti->IsRendererMode()) return nullptr;
    return ti;
}

// Read one composition string (GCS_COMPSTR / GCS_RESULTSTR) as UTF-16.
std::wstring ReadImeString(HIMC himc, DWORD kind) {
    const LONG bytes = ImmGetCompositionStringW(himc, kind, nullptr, 0);
    if (bytes <= 0) return {};
    std::wstring w(static_cast<size_t>(bytes) / sizeof(wchar_t), L'\0');
    ImmGetCompositionStringW(himc, kind, w.data(), static_cast<DWORD>(bytes));
    return w;
}

// Anchor the candidate list (and the suppressed composition window - some
// IMEs key their candidate placement off it) under the focused input's caret.
// The Windows twin of firstRectForCharacterRange. Client physical pixels.
void PositionImeWindows(HWND hwnd, HIMC himc, TextInputElement* ti) {
    UINT dpi = GetDpiForWindow(hwnd);
    const float dpiScale = dpi / 96.0f;
    const auto cursor = ti->GetCursorScreenRect();
    const float caretH = cursor.height > 0 ? cursor.height : 16.0f;
    POINT pt = { static_cast<LONG>(std::lround(cursor.x * dpiScale)),
                 static_cast<LONG>(std::lround((cursor.y + caretH) * dpiScale)) };

    CANDIDATEFORM cf{};
    cf.dwIndex = 0;
    cf.dwStyle = CFS_CANDIDATEPOS;
    cf.ptCurrentPos = pt;
    ImmSetCandidateWindow(himc, &cf);

    COMPOSITIONFORM comp{};
    comp.dwStyle = CFS_POINT;
    comp.ptCurrentPos = pt;
    ImmSetCompositionWindow(himc, &comp);
}

// ── Key pairing (#767 W4-W7) ──────────────────────────────────────────────
//
// A printable key's down is emitted from its WM_CHAR (one event per
// keystroke, like the Mac's keyDown + characters), so WM_CHAR needs the
// physical key its keydown saw: without `code` the shortcut matcher cannot
// fold Shift+[ to the base key the way it does on the Mac (W6).
WPARAM g_charKeyVk = 0;
std::string g_charKeyCode;
// A chord's key emitted as the chord from its keydown when TranslateMessage
// also queued a printable character for it (Ctrl+left-Alt, and the Windows
// key, #1067): WM_CHAR drops that character. Each keydown clears it.
WPARAM g_chordCharVk = 0;

// Every non-modifier key the app saw go down, with the key and code its down
// carried. The up reports the same pair (W5: VK_OEM_4's up said
// "Unidentified" against a "[" down), and a focus loss releases them all
// (W7: a key released in another app never reaches us, so a Space held
// through Alt+Tab stayed held and the next press panned).
struct HeldKey {
    std::string key;
    std::string code;
};
std::map<WPARAM, HeldKey> g_heldKeys;

bool IsModifierVk(WPARAM vk) {
    switch (vk) {
        case VK_SHIFT: case VK_LSHIFT: case VK_RSHIFT:
        case VK_CONTROL: case VK_LCONTROL: case VK_RCONTROL:
        case VK_MENU: case VK_LMENU: case VK_RMENU:
        case VK_LWIN: case VK_RWIN: case VK_CAPITAL:
            return true;
        default:
            return false;
    }
}

// AltGr (German, French, Nordic, Polish, ... layouts) reaches us as Ctrl+Alt:
// AltGr+8 types "[" on a German keyboard. With Ctrl and Alt both down (no
// Windows key), what the current layout makes of this key in this key state:
// 1 for a character (TranslateMessage queues a WM_CHAR), -1 for a dead key
// (a WM_DEADCHAR), 0 for neither. A character or a dead key is typed, not a
// Ctrl+Alt chord (W4), when it comes from AltGr.
int AltGrCharacter(WPARAM vk, LPARAM lParam) {
    if (!KeyHeld(VK_CONTROL) || !KeyHeld(VK_MENU)) return 0;
    if (KeyHeld(VK_LWIN) || KeyHeld(VK_RWIN)) return 0;
    BYTE keys[256];
    if (g_testDispatchDepth > 0) std::copy(std::begin(g_testKeys), std::end(g_testKeys), keys);
    else if (!GetKeyboardState(keys)) return 0;
    wchar_t buf[4] = {};
    // Flag 0x4 leaves the keyboard state (the dead-key buffer) untouched, so
    // TranslateMessage still sees it (Windows 10 1607 and later).
    const int n = ToUnicodeEx(static_cast<UINT>(vk), static_cast<UINT>((lParam >> 16) & 0xFF),
                              keys, buf, 4, 0x4, GetKeyboardLayout(0));
    if (n < 0) return -1;
    return n > 0 && buf[0] >= 32 && buf[0] != 127 ? 1 : 0;
}

} // namespace

bool HandleKeyboardMessage(HWND hwnd, App* app, UINT uMsg, WPARAM wParam, LPARAM lParam, LRESULT* out) {
    switch (uMsg) {
        case WM_KEYDOWN:
        case WM_SYSKEYDOWN: {
            // Alt+F4: route to the OS window-close path (SC_CLOSE -> WM_CLOSE)
            // so the save-on-close prompt fires. WM_SYSKEYDOWN is otherwise
            // fully consumed below — every path returns 0 without ever calling
            // DefWindowProc — so without this the system never gets to turn
            // Alt+F4 into SC_CLOSE and the window won't close. Mirrors the
            // Ctrl+W handler's SC_CLOSE post; like the title-bar X, it is not
            // gated on shortcut capture (it's an OS close gesture).
            if (uMsg == WM_SYSKEYDOWN && wParam == VK_F4 &&
                KeyHeld(VK_MENU)) {
                ::PostMessageW(hwnd, WM_SYSCOMMAND, SC_CLOSE, 0);
                return Handled(out, 0);
            }

            if (!app) return Handled(out, 0);

            // Only the keydown that defers to WM_CHAR below names the key
            // behind that character; IME and VK_PACKET input has none.
            g_charKeyVk = 0;
            g_charKeyCode.clear();
            g_chordCharVk = 0;

            // #168: while an IME is composing it claims the raw keys and
            // delivers them as WM_IME_* messages; the keydown still arrives
            // here but with wParam == VK_PROCESSKEY. Dispatching that as a
            // real key would fire garbage named-key events mid-composition -
            // drop it (the Mac twin swallows these inside interpretKeyEvents).
            if (wParam == VK_PROCESSKEY) return Handled(out, 0);

            // #709: Unicode SendInput (KEYEVENTF_UNICODE: the on-screen keyboard,
            // voice typing, some IMEs, remote and automation input) arrives as a
            // VK_PACKET keydown that carries no key of its own; the character
            // follows as WM_CHAR (a surrogate pair for one outside the BMP).
            // Emitting the keydown typed its name into text fields.
            if (wParam == VK_PACKET) return Handled(out, 0);

            // While the keybindings UI is recording a new shortcut, route every
            // chord straight to the JS handler so the recorder captures it — don't
            // let the fixed handlers below (dev toggles + the File shortcuts) consume
            // it first. Mirrors the macOS performKeyEquivalent: menu-skip gated on the
            // same flag (see App::IsCapturingShortcut). Windows has no native menu bar,
            // so these fixed handlers are this platform's only pre-JS chord consumers;
            // every other chord reaches OnKeyboardEvent directly. A binding recorded
            // onto one of these chords is flagged "reserved" in Settings (matches macOS).
            const bool capturing = app->IsCapturingShortcut();

            // Check for debug mode toggle: Ctrl+Shift+D
            if (!capturing && wParam == 'D' && KeyHeld(VK_CONTROL) && KeyHeld(VK_SHIFT)) {
                app->ToggleDebugMode();
                return Handled(out, 0);
            }

            // Check for FPS display toggle: Ctrl+Shift+F (Mac: Cmd+Shift+F)
            if (!capturing && wParam == 'F' && KeyHeld(VK_CONTROL) && KeyHeld(VK_SHIFT)) {
                app->ToggleFPSDisplay();
                return Handled(out, 0);
            }

            // Fixed File shortcuts (read-only, NOT user-rebindable — the Windows analog
            // of macOS's native File menu owning Cmd+N/O/S/etc). With no native menu bar
            // nothing else fires these chords, so New/Open/Save/Save As dispatch through
            // the same menu-command bridge the macOS Edit menu uses; Close routes to the
            // OS window-close (SC_CLOSE) like clicking the title-bar X (the JS app.closeTab
            // command is display-only, as on macOS). Command types mirror CMD.* in
            // js/src/commands/app-commands.ts. Ctrl is the platform command modifier on
            // Windows. Skipped while
            // `capturing` so the recorder can bind onto them.
            if (!capturing &&
                KeyHeld(VK_CONTROL) &&
                !KeyHeld(VK_MENU) &&
                !(KeyHeld(VK_LWIN) || KeyHeld(VK_RWIN))) {
                const bool shift = KeyHeld(VK_SHIFT);
                if (wParam == 'W' && !shift) {
                    PostMessageW(hwnd, WM_SYSCOMMAND, SC_CLOSE, 0);
                    return Handled(out, 0);
                }
                const char* menuCommand = nullptr;
                for (const FileChord& chord : kFileChords) {
                    if (chord.key == wParam && chord.shift == shift) menuCommand = chord.command;
                }
                if (menuCommand) {
                    ElementBindings::DispatchMenuCommand(app, menuCommand);
                    app->SetDirty();
                    return Handled(out, 0);
                }
            }

            // Single-event-per-keystroke discipline (matches macOS keyDown +
            // event.characters): if this key produces a printable character
            // AND no command modifier is held, suppress this event and let
            // WM_CHAR emit the single event with the actual character. With
            // a modifier (Ctrl+S, Cmd+A, Alt+F, etc.) we MUST emit here —
            // WM_CHAR for Ctrl+letter is a control char we'd otherwise drop,
            // breaking every shortcut binding.
            bool hasCommandMod = KeyHeld(VK_CONTROL) ||
                                 KeyHeld(VK_MENU) ||
                                 KeyHeld(VK_LWIN) ||
                                 KeyHeld(VK_RWIN);
            // AltGr is Ctrl+Alt to Windows: a key it turns into a character
            // types through WM_CHAR like any other printable key (#767 W4).
            // AltGr is the right Alt (Windows adds a left Ctrl to it). Ctrl
            // with the left Alt is a chord the user pressed, as Ctrl+Alt+T
            // (Tidy Up), unless a text field has focus: there it types, as
            // AltGr does, for a keyboard that has none.
            const int altGr = hasCommandMod ? AltGrCharacter(wParam, lParam) : 0;
            const bool typedAltGr = altGr != 0 && (KeyHeld(VK_RMENU) || app->IsTextInputFocused());
            if ((VKWillProduceWMChar(wParam) && !hasCommandMod) || typedAltGr) {
                g_charKeyVk = wParam;
                g_charKeyCode = VirtualKeyToCode(wParam, lParam);
                return Handled(out, 0);
            }
            if (altGr > 0) g_chordCharVk = wParam;
            // The Windows key, unlike Ctrl, leaves a letter's character
            // printable, so its WM_CHAR would emit the chord a second time
            // (#1067: the dev UI's Meta+K was heard twice).
            const bool winHeld = KeyHeld(VK_LWIN) || KeyHeld(VK_RWIN);
            if (winHeld && !KeyHeld(VK_CONTROL) && !KeyHeld(VK_MENU) &&
                VKWillProduceWMChar(wParam)) {
                g_chordCharVk = wParam;
            }

            KeyboardEvent keyEvent;
            keyEvent.type = KeyEventType::Down;
            keyEvent.code = VirtualKeyToCode(wParam, lParam);
            keyEvent.key = VirtualKeyToKeyString(wParam, KeyHeld(VK_SHIFT));
            keyEvent.modifiers = ModifiersNow();
            keyEvent.repeat = (lParam & 0x40000000) != 0;  // Bit 30 = previous key state
            keyEvent.timestamp = InputEventSeconds();
            // #168: matches the Mac keyDown path - JS handlers (ChatBox's
            // "skip Enter during composition", etc.) check this flag.
            if (auto* ti = FocusedTextInput(app)) keyEvent.isComposing = ti->HasMarkedText();

            if (!IsModifierVk(wParam)) g_heldKeys[wParam] = HeldKey{keyEvent.key, keyEvent.code};
            app->OnKeyboardEvent(keyEvent);
            return Handled(out, 0);
        }

        case WM_KEYUP:
        case WM_SYSKEYUP: {
            if (!app) return Handled(out, 0);
            if (wParam == VK_PROCESSKEY) return Handled(out, 0);  // #168: IME-claimed key
            if (wParam == VK_PACKET) return Handled(out, 0);      // #709: see WM_KEYDOWN

            KeyboardEvent keyEvent;
            keyEvent.type = KeyEventType::Up;
            // The up names the key its down did (#767 W5): a key whose down
            // came through WM_CHAR is the typed character, "[", not the
            // virtual key's name.
            auto held = g_heldKeys.find(wParam);
            if (held != g_heldKeys.end()) {
                keyEvent.key = held->second.key;
                keyEvent.code = held->second.code;
                g_heldKeys.erase(held);
            } else {
                keyEvent.code = VirtualKeyToCode(wParam, lParam);
                keyEvent.key = VirtualKeyToKeyString(wParam, KeyHeld(VK_SHIFT));
            }
            keyEvent.modifiers = ModifiersNow();
            keyEvent.repeat = false;
            keyEvent.timestamp = InputEventSeconds();
            if (auto* ti = FocusedTextInput(app)) keyEvent.isComposing = ti->HasMarkedText();

            app->OnKeyboardEvent(keyEvent);
            return Handled(out, 0);
        }

        case WM_CHAR: {
            // Owns the keyboard event for printable characters. Special keys
            // (Tab, Enter, Backspace, etc.) were already emitted from
            // WM_KEYDOWN as named-key events ("Tab", "Enter", "Backspace"),
            // so any control character that lands here is a duplicate of
            // one of those and must be dropped — keeping it would surface
            // a second event with `key = "\t"` / `"\r"` / `"\b"`, which
            // both fires twice and confuses listeners that match on the
            // named form. Same for DEL (0x7F).
            if (!app) return Handled(out, 0);

            wchar_t wc = static_cast<wchar_t>(wParam);
            if (wc < 32 || wc == 127) return Handled(out, 0);
            // The character of a keystroke already emitted as a chord.
            if (g_chordCharVk) {
                g_chordCharVk = 0;
                return Handled(out, 0);
            }

            // #709: a character outside the BMP (emoji, from the Win+. panel or
            // Unicode SendInput) arrives as TWO WM_CHARs, a UTF-16 surrogate
            // pair. Hold the high half and convert the pair as one character;
            // converting each half alone typed two U+FFFD. A stray half on its
            // own is dropped.
            static wchar_t s_pendingHighSurrogate = 0;
            wchar_t units[2] = { wc, 0 };
            int unitCount = 1;
            if (IS_HIGH_SURROGATE(wc)) {
                s_pendingHighSurrogate = wc;
                return Handled(out, 0);
            }
            if (IS_LOW_SURROGATE(wc)) {
                if (!s_pendingHighSurrogate) return Handled(out, 0);
                units[0] = s_pendingHighSurrogate;
                units[1] = wc;
                unitCount = 2;
            }
            s_pendingHighSurrogate = 0;

            std::string utf8 = os::WideToUtf8(std::wstring_view(units, static_cast<size_t>(unitCount)));
            if (!utf8.empty()) {
                KeyboardEvent keyEvent;
                keyEvent.type = KeyEventType::Down;
                keyEvent.key = std::move(utf8);
                // The physical key behind the character, from the keydown
                // that deferred to this message (#767 W5/W6); "" for VK_PACKET
                // and IME input, which have none.
                keyEvent.code = g_charKeyCode;
                keyEvent.modifiers = ModifiersNow();
                // Ctrl+Alt on a typed character is AltGr, which the character
                // already carries: "[" from AltGr+8 is "[", not Ctrl+Alt+[
                // (#767 W4).
                if ((keyEvent.modifiers & Modifier::Ctrl) && (keyEvent.modifiers & Modifier::Alt)) {
                    keyEvent.modifiers &= ~static_cast<uint32_t>(Modifier::Ctrl | Modifier::Alt);
                }
                keyEvent.repeat = (lParam & 0x40000000) != 0;
                keyEvent.timestamp = InputEventSeconds();

                if (g_charKeyVk) g_heldKeys[g_charKeyVk] = HeldKey{keyEvent.key, keyEvent.code};
                // One keydown, one character: a WM_CHAR that arrives on its
                // own later (IME, posted) names no key.
                g_charKeyVk = 0;
                g_charKeyCode.clear();
                const auto type = [app, keyEvent] {
                    // Typed into a field: the take's text line (the Mac hears it at insertText:).
                    if (FocusedTextInput(app) && !(keyEvent.modifiers & (Modifier::Ctrl | Modifier::Meta))) {
                        app->NoteTextInput(magerie::TakeTextKind::Insert, keyEvent.key);
                    }
                    app->OnKeyboardEvent(keyEvent);
                };
                // The key held to talk, before the take notes it as typed; a
                // tap types it later, through here (as MetalView's keyDown does).
                if (!FocusedTextInput(app) || !app->OfferHoldKey(keyEvent, type)) type();
            }
            return Handled(out, 0);
        }

        // ── IME composition (IMM32, #168) ─────────────────────────────────
        // Drives TextInputElement through the same cross-platform API the
        // macOS NSTextInputClient path uses (SetMarkedText / UnmarkText /
        // InsertTextAtCursor). When no editable text input is focused, every
        // case falls through to DefWindowProc for stock behavior.

        case WM_IME_SETCONTEXT: {
            // Marked text renders inline (TextInputElement underline), so
            // suppress the OS composition window before DefWindowProc
            // activates the context - the documented way to own the
            // composition UI (returning 0 from STARTCOMPOSITION alone leaves
            // some IMEs' windows up).
            lParam &= ~ISC_SHOWUICOMPOSITIONWINDOW;
            return Handled(out, DefWindowProc(hwnd, uMsg, wParam, lParam));
        }

        case WM_IME_STARTCOMPOSITION: {
            auto* ti = FocusedTextInput(app);
            if (!ti) break;  // no editable target: stock behavior
            if (HIMC himc = ImmGetContext(hwnd)) {
                PositionImeWindows(hwnd, himc, ti);
                ImmReleaseContext(hwnd, himc);
            }
            return Handled(out, 0);  // no default composition window
        }

        case WM_IME_COMPOSITION: {
            auto* ti = FocusedTextInput(app);
            if (!ti) break;  // stock behavior (commit arrives via WM_IME_CHAR -> WM_CHAR)
            HIMC himc = ImmGetContext(hwnd);
            if (!himc) break;

            // The commit and the preview reach JS (onChange) as one dispatch (#784).
            app->RunInputDispatch(InputDispatch::TextInput, [&] {
                if (lParam & GCS_RESULTSTR) {
                    // Final commit. InsertTextAtCursor clears in-flight marked
                    // text itself (same contract the Mac insertText: path relies
                    // on). Handling this here - instead of DefWindowProc's
                    // WM_IME_CHAR synthesis - delivers the string exactly once.
                    const std::wstring result = ReadImeString(himc, GCS_RESULTSTR);
                    if (!result.empty()) {
                        app->NoteTextInput(magerie::TakeTextKind::Insert, os::WideToUtf8(result));
                        ti->InsertTextAtCursor(os::WideToUtf8(result));
                    }
                }
                if (lParam & GCS_COMPSTR) {
                    // In-progress preview. GCS_CURSORPOS is the IME caret in
                    // UTF-16 units within the composition string; translate to
                    // UTF-8 bytes by converting the prefix (the exact mirror of
                    // MagerieUTF16ToUTF8Bytes on Mac). An emptied composition
                    // string is a cancel.
                    const std::wstring comp = ReadImeString(himc, GCS_COMPSTR);
                    if (comp.empty()) {
                        ti->UnmarkText();
                    } else {
                        const LONG cursorU16 = ImmGetCompositionStringW(himc, GCS_CURSORPOS, nullptr, 0);
                        const size_t clamped = std::min<size_t>(
                            cursorU16 > 0 ? static_cast<size_t>(cursorU16) : 0, comp.size());
                        const size_t caretBytes = os::WideToUtf8(comp.substr(0, clamped)).size();
                        ti->SetMarkedText(os::WideToUtf8(comp), caretBytes, caretBytes);
                    }
                } else if (!(lParam & GCS_RESULTSTR) && lParam == 0) {
                    // lParam == 0 signals a cancelled composition (e.g. focus
                    // stolen mid-compose): drop the preview.
                    ti->UnmarkText();
                }
            });

            // Track the caret as the composition grows (the candidate list
            // follows the text being typed).
            PositionImeWindows(hwnd, himc, ti);
            ImmReleaseContext(hwnd, himc);
            app->SetDirty();
            return Handled(out, 0);
        }

        case WM_IME_ENDCOMPOSITION: {
            auto* ti = FocusedTextInput(app);
            if (!ti) break;
            // A well-behaved WM_IME_COMPOSITION already committed or
            // cancelled; be defensive so stale marked text never lingers.
            app->RunInputDispatch(InputDispatch::TextInput, [ti] { ti->UnmarkText(); });
            app->SetDirty();
            return Handled(out, 0);
        }
    }
    return false;
}

void ReleaseHeldKeys(App* app) {
    std::map<WPARAM, HeldKey> released;
    released.swap(g_heldKeys);
    if (!app) return;
    for (const auto& entry : released) {
        KeyboardEvent up;
        up.type = KeyEventType::Up;
        up.key = entry.second.key;
        up.code = entry.second.code;
        up.modifiers = 0;
        up.repeat = false;
        up.timestamp = InputEventSeconds();
        app->OnKeyboardEvent(up);
    }
    app->OnModifierChanged(0);
}

std::vector<std::string> FileChordMenuCommands() {
    std::vector<std::string> types;
    for (const FileChord& chord : kFileChords) types.emplace_back(chord.command);
    return types;
}

namespace {

struct OSKey {
    WPARAM vk = 0;      // the generic one (VK_CONTROL), as WM_KEYDOWN carries it
    WPARAM sideVk = 0;  // the sided one in the key state (VK_LCONTROL); vk if none
    UINT scan = 0;
    bool extended = false;
};

bool IsExtendedVk(WPARAM vk) {
    switch (vk) {
        case VK_LEFT: case VK_RIGHT: case VK_UP: case VK_DOWN:
        case VK_HOME: case VK_END: case VK_PRIOR: case VK_NEXT:
        case VK_INSERT: case VK_DELETE: case VK_LWIN: case VK_RWIN:
            return true;
        default:
            return false;
    }
}

// Main block by scan code (the layout picks the vk, as for a real press);
// the rest by VirtualKeyToCode's names.
bool CodeToOSKey(const std::string& code, OSKey* out) {
    for (UINT scan = 1; scan <= 0x56; ++scan) {
        const char* place = ScanCodeToCode(scan);
        if (!place || code != place) continue;
        out->vk = out->sideVk = MapVirtualKeyW(scan, MAPVK_VSC_TO_VK);
        out->scan = scan;
        return out->vk != 0;
    }
    for (int ext = 0; ext <= 1; ++ext) {
        for (WPARAM vk = 1; vk < 0xFF; ++vk) {
            if (VirtualKeyToCode(vk, static_cast<LPARAM>(ext) << 24) != code) continue;
            out->vk = out->sideVk = vk;
            out->scan = MapVirtualKeyW(static_cast<UINT>(vk), MAPVK_VK_TO_VSC);
            out->extended = ext == 1 || IsExtendedVk(vk);
            if (vk == VK_SHIFT) out->sideVk = VK_LSHIFT;
            if (vk == VK_CONTROL) out->sideVk = ext ? VK_RCONTROL : VK_LCONTROL;
            if (vk == VK_MENU) out->sideVk = ext ? VK_RMENU : VK_LMENU;
            return true;
        }
    }
    return false;
}

// One transition as the OS delivers it: key state first (GetKeyState and
// TranslateMessage read it), then the message, then the WM_CHAR it made.
// The modifier keys the tests hold, by virtual key (NoteTestKeyHeld).
bool g_testHeld[256] = {};

// kTestKeySyncAfterPin: a key the OS syncs in once the next pin is written.
int g_syncAfterPinVk = 0;
bool g_syncAfterPinDown = false;

void ApplyTestKeySyncAfterPin() {
    if (!g_syncAfterPinVk) return;
    BYTE state[256];
    if (GetKeyboardState(state)) {
        state[g_syncAfterPinVk] = static_cast<BYTE>((state[g_syncAfterPinVk] & 0x7F) | (g_syncAfterPinDown ? 0x80 : 0));
        SetKeyboardState(state);
    }
    g_syncAfterPinVk = 0;
}

bool IsModifierKey(WPARAM vk) {
    switch (vk) {
        case VK_SHIFT: case VK_LSHIFT: case VK_RSHIFT:
        case VK_CONTROL: case VK_LCONTROL: case VK_RCONTROL:
        case VK_MENU: case VK_LMENU: case VK_RMENU:
        case VK_LWIN: case VK_RWIN:
            return true;
        default:
            return false;
    }
}

// The four modifiers in a key state as the tests hold them: a side key as
// noted, the generic key held when it or either side is. Toggle bits stay.
void PinModifiers(BYTE* state) {
    auto set = [state](int vk, bool held) { state[vk] = static_cast<BYTE>((state[vk] & 0x7F) | (held ? 0x80 : 0)); };
    for (const auto [generic, left, right] : {std::tuple{VK_SHIFT, VK_LSHIFT, VK_RSHIFT},
                                              std::tuple{VK_CONTROL, VK_LCONTROL, VK_RCONTROL},
                                              std::tuple{VK_MENU, VK_LMENU, VK_RMENU}}) {
        set(left, g_testHeld[left]);
        set(right, g_testHeld[right]);
        set(generic, g_testHeld[generic] || g_testHeld[left] || g_testHeld[right]);
    }
    set(VK_LWIN, g_testHeld[VK_LWIN]);
    set(VK_RWIN, g_testHeld[VK_RWIN]);
}

// Windows syncs a key this thread has not read since the real keyboard moved
// it at the thread's next GetKeyState of the key; GetKeyboardState does not
// take the sync. Reading each modifier takes any sync still pending, so a pin
// written after it is what TranslateMessage reads.
void TakeOSKeySync() {
    for (const int vk : {VK_SHIFT, VK_LSHIFT, VK_RSHIFT, VK_CONTROL, VK_LCONTROL, VK_RCONTROL,
                         VK_MENU, VK_LMENU, VK_RMENU, VK_LWIN, VK_RWIN}) {
        (void)GetKeyState(vk);
    }
}

void DeliverOSKey(HWND hwnd, const OSKey& key, bool down) {
    TakeOSKeySync();
    BYTE state[256];
    if (!GetKeyboardState(state)) return;
    const bool modifier = IsModifierKey(key.vk);
    const bool wasDown = modifier ? g_testHeld[key.vk] : (state[key.vk] & 0x80) != 0;
    if (modifier) g_testHeld[key.vk] = g_testHeld[key.sideVk] = down;
    PinModifiers(state);
    const BYTE bit = down ? 0x80 : 0;
    state[key.vk] = static_cast<BYTE>((state[key.vk] & 0x7F) | bit);
    state[key.sideVk] = static_cast<BYTE>((state[key.sideVk] & 0x7F) | bit);
    SetKeyboardState(state);
    TestKeyDispatch dispatch;

    // Alt without Ctrl is a system key, the Alt key's own up included.
    const bool alt = (state[VK_MENU] & 0x80) || key.vk == VK_MENU;
    const bool sys = alt && !(state[VK_CONTROL] & 0x80);
    LPARAM lParam = 1 | (static_cast<LPARAM>(key.scan & 0xFF) << 16);
    if (key.extended) lParam |= LPARAM(1) << 24;
    if (sys) lParam |= LPARAM(1) << 29;
    if (!down || wasDown) lParam |= LPARAM(1) << 30;
    if (!down) lParam |= LPARAM(1) << 31;

    MSG msg = {};
    msg.hwnd = hwnd;
    msg.message = down ? (sys ? WM_SYSKEYDOWN : WM_KEYDOWN) : (sys ? WM_SYSKEYUP : WM_KEYUP);
    msg.wParam = key.vk;
    msg.lParam = lParam;
    msg.time = GetTickCount();
    GetCursorPos(&msg.pt);
    TranslateMessage(&msg);
    DispatchMessageW(&msg);
    MSG ch;
    while (PeekMessageW(&ch, hwnd, WM_CHAR, WM_SYSDEADCHAR, PM_REMOVE)) DispatchMessageW(&ch);
}

} // namespace

bool SendOSKey(HWND hwnd, const std::string& code, uint32_t modifiers, bool down) {
    OSKey key;
    if (!hwnd || !CodeToOSKey(code, &key)) return false;
    std::vector<OSKey> held;
    for (const auto& [bit, name] : {std::pair{Modifier::Ctrl, "ControlLeft"}, std::pair{Modifier::Shift, "ShiftLeft"},
                                    std::pair{Modifier::Alt, "AltLeft"}, std::pair{Modifier::Meta, "MetaLeft"}}) {
        OSKey mod;
        if ((modifiers & bit) && CodeToOSKey(name, &mod)) held.push_back(mod);
    }
    if (down) {
        for (const OSKey& mod : held) {
            if (!g_testHeld[mod.vk]) DeliverOSKey(hwnd, mod, true);
        }
        DeliverOSKey(hwnd, key, true);
    } else {
        DeliverOSKey(hwnd, key, false);
        for (auto it = held.rbegin(); it != held.rend(); ++it) DeliverOSKey(hwnd, *it, false);
    }
    return true;
}

void NoteTestKeyHeld(int vk, bool down) {
    if (vk > 0 && vk < 256 && IsModifierKey(static_cast<WPARAM>(vk))) g_testHeld[vk] = down;
}

void ForgetTestKeysHeld() {
    std::fill(std::begin(g_testHeld), std::end(g_testHeld), false);
    g_syncAfterPinVk = 0;
}

void ArmTestKeySyncAfterPin(int vk, bool down) {
    g_syncAfterPinVk = vk > 0 && vk < 256 ? vk : 0;
    g_syncAfterPinDown = down;
}

TestKeyDispatch::TestKeyDispatch() {
    ++g_testDispatchDepth;
    TakeOSKeySync();
    BYTE state[256];
    if (GetKeyboardState(state)) {
        PinModifiers(state);
        SetKeyboardState(state);
        std::copy(std::begin(state), std::end(state), g_testKeys);
    }
    ApplyTestKeySyncAfterPin();
}

TestKeyDispatch::~TestKeyDispatch() {
    --g_testDispatchDepth;
}

} // namespace magerie
