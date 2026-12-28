// DialogExpectations - the native dialogs a test said it would raise (#922 M22)
#pragma once

#include <optional>
#include <string>
#include <vector>

namespace magerie {

// Native: a window the app showed without magerie.dialog (an NSDocument
// sheet, a system panel, an app-modal window; DialogProvider::
// TakeForeignWindowsForTests), named "<kind> <class>" in its title.
enum class DialogKind { Alert, Open, Save, Native };

const char* DialogKindName(DialogKind kind);
// "alert" / "open" / "save" / "native"; false for anything else.
bool ParseDialogKind(const std::string& name, DialogKind& out);

struct DialogExpectation {
    DialogKind kind = DialogKind::Alert;
    std::string titleMatch;               // a substring of the title; empty matches any
    bool answers = false;                 // false: the provider answers, as for any dialog under --test
    int alertButton = 0;
    std::vector<std::string> openPaths;
    std::string savePath;
};

struct RaisedDialog {
    DialogKind kind = DialogKind::Alert;
    std::string title;
    std::string message;
    double atMs = 0;                      // system clock, ms since the epoch: JS Date.now()
};

// Under --test, every dialog magerie.dialog shows passes through here first
// (DialogBindings). It meets the first expectation of its kind whose
// titleMatch is in its title, which is used up; a dialog that meets none is
// recorded as unexpected and the provider answers it as before. The test
// runner takes both lists after every test. Per App, main thread only.
class DialogExpectations {
public:
    void Expect(DialogExpectation expectation);
    std::optional<DialogExpectation> Meet(DialogKind kind, const std::string& title, const std::string& message);
    std::vector<RaisedDialog> TakeUnexpected();
    std::vector<DialogExpectation> TakeUnmet();

private:
    std::vector<DialogExpectation> _expected;
    std::vector<RaisedDialog> _unexpected;
};

} // namespace magerie
