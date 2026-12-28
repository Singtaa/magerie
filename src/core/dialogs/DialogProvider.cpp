#include "dialogs/DialogProvider.h"
#include "runtime/AgentLog.h"
#include "runtime/PlatformServices.h"

namespace magerie {

DialogProvider& GetDialogs() {
    return *Platform().dialogs;
}

int UnattendedAlertAnswer(const AlertOptions& options) {
    const int count = static_cast<int>(options.buttons.size());
    if (options.cancelButtonIndex >= 0 && options.cancelButtonIndex < count) return options.cancelButtonIndex;
    if (count <= 1) return 0;
    for (int i = 0; i < count; i++) {
        if (options.buttons[i] == "Cancel") return i;
    }
    return options.defaultButtonIndex >= 0 && options.defaultButtonIndex < count ? options.defaultButtonIndex : 0;
}

void NoteSuppressedDialog(const std::string& title, const std::string& answer) {
    AgentLog::Append(AgentLog::Kind::Dialog, "suppressed: " + (title.empty() ? std::string("Alert") : title) + ", answered " + answer);
}

std::string AlertButtonLabel(const AlertOptions& options, int index) {
    if (index >= 0 && index < static_cast<int>(options.buttons.size())) return options.buttons[index];
    return options.buttons.empty() ? "OK" : "button " + std::to_string(index);
}

} // namespace magerie
