#include "dialogs/DialogExpectations.h"

#include <chrono>
#include <utility>

namespace magerie {

const char* DialogKindName(DialogKind kind) {
    switch (kind) {
        case DialogKind::Alert: return "alert";
        case DialogKind::Open: return "open";
        case DialogKind::Save: return "save";
        case DialogKind::Native: return "native";
    }
    return "alert";
}

bool ParseDialogKind(const std::string& name, DialogKind& out) {
    if (name == "alert") { out = DialogKind::Alert; return true; }
    if (name == "open") { out = DialogKind::Open; return true; }
    if (name == "save") { out = DialogKind::Save; return true; }
    if (name == "native") { out = DialogKind::Native; return true; }
    return false;
}

void DialogExpectations::Expect(DialogExpectation expectation) {
    _expected.push_back(std::move(expectation));
}

std::optional<DialogExpectation> DialogExpectations::Meet(DialogKind kind, const std::string& title, const std::string& message) {
    for (auto it = _expected.begin(); it != _expected.end(); ++it) {
        if (it->kind != kind || title.find(it->titleMatch) == std::string::npos) continue;
        DialogExpectation met = std::move(*it);
        _expected.erase(it);
        return met;
    }
    const auto now = std::chrono::system_clock::now().time_since_epoch();
    _unexpected.push_back({ kind, title, message,
        static_cast<double>(std::chrono::duration_cast<std::chrono::milliseconds>(now).count()) });
    return std::nullopt;
}

std::vector<RaisedDialog> DialogExpectations::TakeUnexpected() {
    return std::exchange(_unexpected, {});
}

std::vector<DialogExpectation> DialogExpectations::TakeUnmet() {
    return std::exchange(_expected, {});
}

} // namespace magerie
