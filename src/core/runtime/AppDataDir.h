#pragma once

#include <string>
#include <vector>

namespace magerie {

class IFileSystem;

// Where this process keeps the user's Magerie data, kept apart between the
// real app and a dev launch.
//
// The data is keyed by PATH, not by bundle id: ~/.magerie/settings.json
// (every setting, the recent documents), ~/.magerie/user-library/,
// ~/.magerie/session/, and the session-less drafts under the temp dir. A dev build run with the real
// HOME (run.sh, run.ps1, a scratch launch, a harness without its own HOME)
// read and wrote the person's own: agents' scratch documents filled the
// recents, a dead dev instance was offered to the installed app as a crash
// backup, a dev run's draft sweep could delete real drafts.
//
// The rule: a development build (IsDevBuild(), the dev marker) uses the dev
// data, unless its bundle id is the real one. On the Mac only
// the staging script stamps that id back onto a dev build, for the
// staged builds, so those keep the real data; every other dev launch
// (<id>.dev, a harness's <id>.harness) gets its own. Windows has no bundle id
// and stages no builds, so there the dev marker alone decides. Release builds
// always use the real data.
namespace AppData {

// The rule above as a pure function, for tests: `devBuild` is the dev marker,
// `bundleId` the running bundle's id ("" where there is none).
bool IsDevFor(bool devBuild, const std::string& bundleId);

// The rule for this process, from `fs`'s bundle id. Not cached: a value
// latched before the platform FileSystem was registered would read the id as
// "" and put a staged build on the dev data.
bool IsDev(IFileSystem& fs);

// <home>/.magerie, or <home>/.magerie-dev for a dev launch. "" without a home.
std::string Dir(IFileSystem& fs);

// The app data folder scripts see (magerie.fs.appDataDir): Dir, or under
// --test <TestTempDir::ForProcess()>/app-data, so no test resolves the
// person's own (#1403: a test that mounted the App made and scanned
// ~/.magerie-dev/takes, where the take recovery finishes a cut-short take).
std::string ScriptDirFor(IFileSystem& fs, bool testMode);
std::string ScriptDir(IFileSystem& fs);

// Both of the person's data folders, the real app's and a dev launch's,
// whatever this launch is: <home>/.magerie and <home>/.magerie-dev (none
// when there is no home). The folders a test run must not reach (#1405,
// RealDataGuard.h).
std::vector<std::string> PersonDirs(IFileSystem& fs);

// <home>/.magerie whatever the build: agent discovery (run/<pid>.info, the
// MCP token and auth helper) is shared on purpose, so `magerie` and agents
// find every running instance, dev or real. Under --test,
// <TestTempDir::ForProcess()>/agent: a test run never reads or writes the
// person's own (a suite's agent server rewrote the real
// README and auth helper to name its harness, which reds a golden's
// isolation step and points the person's agents at a test build).
// $MAGERIE_AGENT_DIR when set, outside --test: the folder the CLI side reads
// too, which a --test process sets for its children (TestEnvironment.h), so an
// app a test shell starts publishes where that shell's CLI looks.
std::string AgentDirFor(IFileSystem& fs, bool testMode);
std::string AgentDir(IFileSystem& fs);

// The session root (#734): <Dir>/session, so a dev launch and the real app
// never offer each other's dead instances as crash backups. Not under the
// temp dir, which the OS ages out (#956). The temp dir's root when there is
// no home. Under --test, <TestTempDir::ForProcess()>/session, the
// process's own magerie-test-<pid> folder, so a test never offers or claims
// a dev launch's or another test's dead instances, and a killed suite leaves
// none for a dev launch to offer.
std::string SessionRoot(IFileSystem& fs);

// SessionRoot as a pure function of the test switch, for tests: the
// production root is pinned from a --test process through it.
std::string SessionRootFor(IFileSystem& fs, bool testMode);

// <Dir>/<name>; under --test <TestTempDir::ForProcess()>/<name>, so no test
// reads or writes a dev launch's data (#984). "" without a home.
std::string DataDirFor(IFileSystem& fs, const std::string& name, bool testMode);

// <Dir>/user-library, by the rule above. The pure form pins production's
// from a --test process.
std::string UserLibraryDirFor(IFileSystem& fs, bool testMode);
std::string UserLibraryDir(IFileSystem& fs);

// <Dir>/extensions, by the rule above: one folder an extension
// (js/src/extensions), each with extension.json and extension.js.
std::string ExtensionsDir(IFileSystem& fs);

// <Dir>/working (storage/WorkingCopy.h), by the rule above.
std::string WorkingRoot(IFileSystem& fs);

// Where the session root was before #956: <TempDir>/magerie-session (-dev for
// a dev launch). Read for the sessions an older version left there.
std::string OldSessionRoot(IFileSystem& fs);

} // namespace AppData

} // namespace magerie
