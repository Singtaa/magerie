#pragma once

// The magerie command on the user's PATH (Windows): what the PATH value
// becomes when an install adds Magerie's command folder or an uninstall takes
// it away. Pure, so a test reaches it on every platform; the registry read and
// write are the platform's (src/platform/windows/WindowsCommandPath.cpp).
//
// Why it is on PATH at all: a cold agent's first move is `which magerie`, and
// the default model gave up when that failed (docs/design/driving-magerie.md
// section 6, 3 Dec 2026).

#include <functional>
#include <optional>
#include <string>

namespace magerie::os {

struct CommandPathProbe {
    /** An entry with its %VARS% expanded (REG_EXPAND_SZ values hold them). */
    std::function<std::string(const std::string&)> expand;
    /** Whether the (expanded) folder already holds a magerie command. */
    std::function<bool(const std::string&)> holdsCommand;
};

/** Two PATH entries name the same folder: case-insensitive, slashes either
 *  way, a trailing separator ignored, after expansion. */
bool SamePathEntry(const std::string& a, const std::string& b, const CommandPathProbe& probe);

/** The ';'-separated PATH value with `dir` appended, or nullopt when nothing
 *  changes: `dir` is there already, or another entry already holds a
 *  magerie command (an older install, the person's own), which is left to
 *  win. Empty entries are kept as they were. */
std::optional<std::string> PathAddingCommandDir(const std::string& path, const std::string& dir, const CommandPathProbe& probe);

/** The PATH value without the entry the install added, or nullopt when there
 *  is nothing of Magerie's to take. `recorded` is the entry an install
 *  recorded appending, as it wrote it ("" none): an entry the person put
 *  there themselves, which the install then skipped, stays (Codex review
 *  medium 8). The entry exactly as recorded goes only when it is the one
 *  copy there (the install appends only where none stands); with a second
 *  exact copy, the person's, neither can be told apart and both stay. An
 *  alias spelt another way and every other entry stay as written. */
std::optional<std::string> PathRemovingCommandDir(const std::string& path, const std::string& dir, const CommandPathProbe& probe,
                                                  const std::string& recorded);

/** Where the user PATH and the install's record of its entry live: the
 *  registry on Windows (platform/windows/WindowsCommandPath.cpp), a string in
 *  a test. readPath: nullopt when it cannot be read. */
struct UserPathStore {
    std::function<std::optional<std::string>()> readPath;
    std::function<bool(const std::string&)> writePath;
    std::function<std::string()> readRecord;
    std::function<void(const std::string&)> writeRecord;  // "" clears
};

/** An install: `dir` appended to the user PATH unless it, or another folder
 *  holding the command, is there; the entry Magerie appended is recorded,
 *  as written. The PATH is read again just before the write: one someone
 *  else wrote meanwhile is planned again, never written over. True when the
 *  PATH holds the command after; `changed`: it was written. */
bool AddCommandDirToPath(const UserPathStore& store, const std::string& dir, const CommandPathProbe& probe, bool* changed);

/** An uninstall: the entry the install recorded appending goes (only that),
 *  read again before the write as above; the record is cleared when it is
 *  this folder's and still what was read. */
bool RemoveCommandDirFromPath(const UserPathStore& store, const std::string& dir, const CommandPathProbe& probe, bool* changed);

} // namespace magerie::os
