#pragma once

#define WIN32_LEAN_AND_MEAN
#define NOMINMAX
#include <windows.h>

#include <cstdint>
#include <string>
#include <vector>

namespace magerie {

class App;

// Key, WM_CHAR and IMM32 (#168) messages. One KeyboardEvent per keystroke,
// like the Mac: printable key's down from its WM_CHAR, up names the same key
// (#767 W4-W6). Plus the menu-less chords (Alt+F4, Ctrl+N/O/S/W, Ctrl+Shift+S/D/F).
// true: handled, answer in *out; false: DefWindowProc.
bool HandleKeyboardMessage(HWND hwnd, App* app, UINT msg, WPARAM wParam, LPARAM lParam, LRESULT* out);

// The Ctrl+N/O/S, Ctrl+Shift+S chords' menu command types: Windows' native
// menu commands (listNativeMenuCommands, #922 H9).
std::vector<std::string> FileChordMenuCommands();

// Focus lost: held keys go up (#767 W7, the release lands in another app).
void ReleaseHeldKeys(App* app);

// The OS key path (docs/testing-api.md), test and dev-ui only: a key by its
// KeyboardEvent.code going down or up as a real key does: modifiers down
// first and up last, thread key state, WM_(SYS)KEYDOWN / UP through the
// WndProc, TranslateMessage's WM_CHAR from the current layout. false: no such key.
bool SendOSKey(HWND hwnd, const std::string& code, uint32_t modifiers, bool down);

// Test and dev-ui only: the modifiers the suite holds. Windows syncs a real
// modifier press or release, in any app, into this thread's key state at the
// thread's next GetKeyState of that key, over whatever was written there (with
// Alt held at the box a typed letter read as Alt+letter; a Ctrl released there
// lost the test's Ctrl+/). Every test write of the thread key state notes it
// here, and the key route reads the four modifiers from that record while a
// test message dispatches (TestKeyDispatch, KeyHeld), never what the person at
// the box holds.
void NoteTestKeyHeld(int vk, bool down);
void ForgetTestKeysHeld();
// kTestKeySyncAfterPin: the OS's sync of vk, written once after the next pin.
void ArmTestKeySyncAfterPin(int vk, bool down);

// One test message's dispatch, for the test senders: pins Shift / Ctrl / Alt /
// Win in the thread key state to the record (TranslateMessage reads them
// there) and, until it ends, has KeyHeld read the state it pinned. Nests.
class TestKeyDispatch {
public:
    TestKeyDispatch();
    ~TestKeyDispatch();
    TestKeyDispatch(const TestKeyDispatch&) = delete;
    TestKeyDispatch& operator=(const TestKeyDispatch&) = delete;
};

// Whether the key route reads vk as down: GetKeyState, or inside a
// TestKeyDispatch the key state the test sender pinned.
bool KeyHeld(int vk);

uint32_t ModifiersNow();

// QPC seconds, shared by key and pointer events (#767).
double InputEventSeconds();

} // namespace magerie
