#pragma once

#define WIN32_LEAN_AND_MEAN
#define NOMINMAX
#include <windows.h>

#include <functional>

namespace magerie {

// The other Magerie processes of this install. Every window is a process of
// its own, and Velopack's Update.exe kills whatever runs from the install
// folder, so an update waits until they have closed (#1512).

// Before anything else in wWinMain: marks this process as running from this
// install, for as long as it lives. True when another one already was.
bool JoinInstall();

enum class OthersClosed {
    Yes,            // their processes have ended (at once when there are none, and under --test)
    KeptOpen,       // a person answered Cancel; the ones before it stay closed
    NotResponding,  // one hangs, or its process does not end
    AgentWork,      // a headless one has unsaved changes: nobody was asked, nothing closed
};

// Asks every other window of this install to close, one at a time, each with
// its own save question, for as long as that stays open. Main thread; one at
// a time.
void CloseOtherWindows(HWND hwnd, std::function<void(OthersClosed)> done);

// While CloseOtherWindows waits: brings the question it waits for to the front.
void ShowAwaitedWindow();

// Whether ending the other processes of this install would lose something: a
// window is open, or a headless one has unsaved changes.
bool OthersHoldWork();

// WindowProc's share of it: another window's ask, its answer, the wait.
bool HandleInstanceMessage(HWND hwnd, UINT msg, WPARAM wParam, LPARAM lParam, LRESULT* out);

} // namespace magerie
