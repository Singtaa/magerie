#include "os/CommandInstall.h"

// Windows: the installer puts Resources\bin on the user PATH, so
// the app never links one and these are never called.

namespace magerie::os {

bool CommandInstallSupported() { return false; }

CommandRoots DefaultCommandRoots() { return CommandRoots{}; }

CommandOutcome InstallCommand(const std::string&, const CommandRoots&) {
    CommandOutcome o;
    o.error = "on Windows the installer puts magerie on PATH";
    return o;
}

CommandOutcome RemoveCommand(const CommandRoots& roots) { return InstallCommand("", roots); }

std::string InstalledCommand(const CommandRoots&) { return {}; }

CommandOutcome CheckCommandPath(const CommandRoots& roots) { return InstallCommand("", roots); }

bool RecordLinkForTests(const CommandRoots&, const std::string&) { return false; }

} // namespace magerie::os
