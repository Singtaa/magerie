#pragma once

// The `magerie` command on the user's PATH: a fresh agent
// outside Magerie runs `which magerie`, and without this it finds nothing and
// gives up. The Mac's Connect Claude Code / Codex links it when none is there
// (js/src/app/AgentConnect.tsx). Install links the bundle's
// Resources/bin/magerie (it follows its own symlink to find the app) into
// ~/.local/bin, and says so when the login shell's PATH lacks that folder.
// No admin prompt and no shell profile, ever (a root shell's
// steps are separate processes, so its check-then-act could not be made
// safe). Magerie records each link it makes
// (~/Library/Application Support/Magerie/command-links: link, target, inode)
// and replaces or removes only the link the record names, still that link
// (same inode) pointing where it says: a link the person made, even to
// Magerie's own launcher, even made again in the same place, is theirs.

// Magerie against Magerie: one per-user lock (command-links.lock beside the
// record, from HOME alone, so every build and data folder shares it) holds
// each Install and Remove, and the record is read and written under it.
// Against the person: a link goes in with one atomic swap (renamex_np) and
// the one that came out must be the one the check saw, else it goes back;
// a removal first moves the link to a name never in use, and puts back
// anything not Magerie's. A rollback deletes only Magerie's own new link:
// anything it cannot put back is kept beside, as
// magerie.magerie-kept-<pid>-<n>, and named in the error.

// Blocking (it asks the login shell): run on a worker. Bodies:
// os/posix/CommandInstall.cpp and os/windows/CommandInstall.cpp (Windows
// puts its folder on the user PATH from the installer instead, so there both
// answer an error).

#include <functional>
#include <optional>
#include <string>
#include <vector>

namespace magerie::os {

// Magerie's record of the links it made: a read that fills the file's
// text (nullopt: no file) and answers false when the file is there but
// cannot be read (then Install and Remove refuse, nothing changed: a whole
// write from an empty read would lose its lines), and a write that replaces
// it whole (a temp file, then one rename: a crash leaves the old or the
// new). Read and written only under the lock. The caller's file layer fills
// it (the bindings: fs ReadFile and UpdateFileAtomic); this folder includes
// nothing from the core. Unset: nothing is recorded, so nothing is
// Magerie's. `where` names the file in an error.
struct CommandRecordStore {
    std::function<bool(std::optional<std::string>& text)> read;
    std::function<bool(const std::string& next)> write;
    std::string where;
};

// Where the command goes, set by tests to scratch folders. Defaults: the
// real HOME, the login shell's PATH (asked).
struct CommandRoots {
    std::string home;
    std::string loginPath;            // ":"-joined; empty: ask $SHELL -l -i
    CommandRecordStore record;
    std::string lockPath;             // the per-user lock; empty: none
    // Tests only: after the ownership check, before the link is replaced or
    // removed, the link becomes a symlink to this (a person's edit landing in
    // that window; Codex review medium 6). Empty: none.
    std::string raceTargetForTests;
    // Tests only: Install's rollback finds its own link gone from the name
    // (taken away just before it swaps the person's link back). The
    // re-review, round 3.
    bool raceRollbackForTests = false;
    // Tests only: a file holding this text sits at the name Remove picks
    // to move the link aside to, put there just before the move. Empty: none.
    std::string raceAsideForTests;
    // Tests only (round 5): two Magerie builds at once. In this folder,
    // Remove writes remove-at once it took the link and waits (up to 10 s)
    // for remove-go before its record edit; Install writes install-at once
    // its link is in and waits for install-go the same way. Empty: none.
    std::string handshakeForTests;
};

struct CommandOutcome {
    bool ok = false;
    std::string path;                 // install: the link made
    std::vector<std::string> removed; // remove: the links taken away
    std::string blocker;              // a magerie there that is not Magerie's
    std::string shadow;               // another magerie earlier on PATH
    std::string found;                // install: the person's magerie later on PATH; none linked
    bool notOnPath = false;           // Magerie command linked, but login PATH lacks ~/.local/bin
    std::string error;                // in words, when !ok and nothing above says why
};

// False where the installer does it (Windows): no binding.
bool CommandInstallSupported();

// The real HOME, the login shell's PATH (asked).
CommandRoots DefaultCommandRoots();

// `source`: the bundle's Resources/bin/magerie.
CommandOutcome InstallCommand(const std::string& source, const CommandRoots& roots);
CommandOutcome RemoveCommand(const CommandRoots& roots);

// The `magerie` already in ~/.local/bin, Magerie's
// working link or anything else there (a person's shim, a dangling link of
// theirs), or "": what a Connect asks before it links one. Magerie's own
// recorded link into a gone app is not counted, so Install repairs it. A
// few stats, no shell: fine on the main thread. A magerie later on the login
// PATH is Install's to find (CommandOutcome::found).
std::string InstalledCommand(const CommandRoots& roots);

// Read-only PATH check for a working link Magerie made. Asks the login
// shell on a worker, with no change to the link or its ownership record.
CommandOutcome CheckCommandPath(const CommandRoots& roots);

// Tests only: Magerie's record says it made the link now at `link`, as
// Install would write it. False: nothing there (or no record here).
bool RecordLinkForTests(const CommandRoots& roots, const std::string& link);

} // namespace magerie::os
