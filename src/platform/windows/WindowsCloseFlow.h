#pragma once

#define WIN32_LEAN_AND_MEAN
#define NOMINMAX
#include <windows.h>

#include <functional>
#include <string>

namespace magerie {

class App;

// Save-on-close, the Mac's NSDocument sheet by hand (#330): a dirty document's
// WM_CLOSE asks Save / Don't Save / Cancel, a Save closes once it completes,
// repeat closes during it are swallowed. A dirty session end is vetoed with a
// shutdown-block reason (#331). Clean, no App, or --test: closes straight.
// true: handled, answer in *out; false: DefWindowProc.
bool HandleCloseMessage(HWND hwnd, App* app, UINT msg, WPARAM wParam, LPARAM lParam, LRESULT* out);

// The dirty bit: App's document-edited signal (magerie.document.setDirty).
void ConnectCloseFlowToApp(App* app);

// Asks the window to close, as its X does, with the same question when the
// document has unsaved edits. done(true): the window goes now. done(false):
// Cancel, or a save that failed; it stays. Main thread; never calls back
// before it returns.
void RequestClose(HWND hwnd, std::function<void(bool closing)> done);

// Whether the save prompt's box is up (#711).
bool ClosePromptOpen();

// Closes the window with no save prompt: an agent window's quit, once its
// session saved or discarded the board (magerie stop). False while the
// prompt is up or a save from it is running.
bool CloseWithoutPrompt(HWND hwnd);

// Presses the prompt's "save", "dontSave" or "cancel", as a click would
// (#711); false when no prompt is up or the answer is none of those.
bool AnswerClosePrompt(HWND hwnd, const std::string& answer);

// Test seam (#711): the next close under --test shows the real prompt, whose
// answer is recorded, not acted on; the recorded answer ("save", "dontSave",
// "cancel", or "" for none since the last take).
void ArmClosePromptForTests();
std::string TakeClosePromptChoiceForTests();

} // namespace magerie
