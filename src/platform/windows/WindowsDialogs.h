#pragma once

#include "dialogs/DialogProvider.h"
#include <memory>
#include <string>

namespace magerie {

// IFileOpenDialog / IFileSaveDialog / the eyedropper behind DialogProvider.
// WinMain makes the one instance and installs it (runtime/PlatformServices.h).
std::unique_ptr<DialogProvider> MakeWindowsDialogProvider();

// The next Save panel (IFileSaveDialog) answers `path` at once, without
// showing, exactly as if the person had typed it and pressed Save: the caller's
// callback gets the path on the main thread, as from a real dialog. One-shot,
// and it lapses after 10 s so a stray arm can never answer a later, real Save
// As. Main thread only.
//
// The dev/test document commands use it (WinMain: injectDocumentCommand
// "answerSave" -> here, then ui_menu presses the title bar's own File > Save
// As item; "saveAs" arms it and runs Save As through the menu bridge),
// so `magerie ui menu save-as <path>` and the golden path go through the real
// menu and the real save code; only the panel's own UI is skipped, as on the
// Mac, where Save As enters NSDocument at the call the panel's OK makes.
void AnswerNextSavePanel(const std::string& path);

} // namespace magerie
