#include "os/CommandInstall.h"
#include "os/Spawn.h"

#include <algorithm>
#include <cerrno>
#include <climits>
#include <cstdio>
#include <cstdlib>
#include <cstring>
#include <optional>
#include <string>
#include <utility>
#include <vector>

#include <fcntl.h>
#include <sys/file.h>
#include <sys/stat.h>
#include <unistd.h>

namespace magerie::os {
namespace {

constexpr const char kLinkName[] = "magerie";
constexpr const char kPathMark[] = "__MAGERIE_PATH__=";

std::string Join(const std::string& dir, const char* name) {
    return !dir.empty() && dir.back() == '/' ? dir + name : dir + "/" + name;
}

std::string Trimmed(std::string dir) {
    while (dir.size() > 1 && dir.back() == '/') dir.pop_back();
    return dir;
}

std::string LocalBin(const CommandRoots& roots) {
    return Trimmed(roots.home + "/.local/bin");
}

bool Exists(const std::string& path) {
    struct stat st;
    return ::lstat(path.c_str(), &st) == 0;
}

std::string LinkTarget(const std::string& path) {
    struct stat st;
    if (::lstat(path.c_str(), &st) != 0 || !S_ISLNK(st.st_mode)) return "";
    char buf[PATH_MAX];
    const ssize_t n = ::readlink(path.c_str(), buf, sizeof(buf) - 1);
    return n > 0 ? std::string(buf, (size_t)n) : std::string();
}

// A link as Magerie proves it: where it points and which link it is (its
// inode: one made again by hand to the same target is another link).
struct LinkId {
    std::string target;
    unsigned long long ino = 0;
};

LinkId IdOf(const std::string& path) {
    struct stat st;
    if (::lstat(path.c_str(), &st) != 0 || !S_ISLNK(st.st_mode)) return {};
    return {LinkTarget(path), static_cast<unsigned long long>(st.st_ino)};
}

bool Same(const LinkId& a, const LinkId& b) {
    return !a.target.empty() && a.target == b.target && a.ino == b.ino;
}

bool MakeDirs(const std::string& dir) {
    if (dir.empty()) return false;
    struct stat st;
    if (::stat(dir.c_str(), &st) == 0) return S_ISDIR(st.st_mode);
    const size_t slash = dir.find_last_of('/');
    if (slash != std::string::npos && slash > 0 && !MakeDirs(dir.substr(0, slash))) return false;
    return ::mkdir(dir.c_str(), 0755) == 0 || errno == EEXIST;
}

// One Magerie change to the command at a time, across every build and data
// folder of the person's (round 5): an exclusive flock on roots.lockPath,
// waited for up to 30 s, let go when this goes (a crash lets it go too).
class CommandLock {
public:
    explicit CommandLock(const std::string& path) {
        if (path.empty()) {
            held_ = true;
            return;
        }
        const size_t slash = path.find_last_of('/');
        if (slash != std::string::npos) MakeDirs(path.substr(0, slash));
        fd_ = ::open(path.c_str(), O_RDWR | O_CREAT | O_CLOEXEC, 0600);
        if (fd_ < 0) return;
        for (int i = 0; i < 300; ++i) {
            if (::flock(fd_, LOCK_EX | LOCK_NB) == 0) {
                held_ = true;
                return;
            }
            if (errno != EWOULDBLOCK && errno != EINTR) return;
            ::usleep(100000);
        }
    }
    ~CommandLock() {
        if (fd_ >= 0) ::close(fd_);
    }
    CommandLock(const CommandLock&) = delete;
    CommandLock& operator=(const CommandLock&) = delete;
    bool Held() const { return held_; }

private:
    int fd_ = -1;
    bool held_ = false;
};

CommandOutcome Busy() {
    CommandOutcome o;
    o.error = "another Magerie is changing the magerie command. Try again in a moment";
    return o;
}

// Magerie's record of the links it made (roots.record: the bindings'
// ~/Library/Application Support/Magerie/command-links), one
// "link<TAB>target<TAB>inode" a line: its text ("" when there is none), or
// nullopt when it is there but cannot be read. Nothing is decided or
// written from an unreadable record (the round 5 read).
std::optional<std::string> RecordText(const CommandRoots& roots) {
    if (!roots.record.read) return std::string();
    std::optional<std::string> text;
    if (!roots.record.read(text)) return std::nullopt;
    return text.value_or("");
}

CommandOutcome Unreadable(const CommandRoots& roots) {
    CommandOutcome o;
    o.error = "Magerie could not read its record of the links it made, at " + roots.record.where + ". Nothing changed";
    return o;
}

// What the record says of `link`, or {}.
LinkId Recorded(const CommandRoots& roots, const std::string& link) {
    const std::optional<std::string> text = RecordText(roots);
    if (!text) return {};
    size_t start = 0;
    while (start < text->size()) {
        size_t nl = text->find('\n', start);
        if (nl == std::string::npos) nl = text->size();
        const std::string line = text->substr(start, nl - start);
        start = nl + 1;
        const size_t a = line.find('\t'), b = a == std::string::npos ? a : line.find('\t', a + 1);
        if (b == std::string::npos || line.compare(0, a, link) != 0 || a != link.size()) continue;
        return {line.substr(a + 1, b - a - 1), std::strtoull(line.c_str() + b + 1, nullptr, 10)};
    }
    return {};
}

// The record with `link` as `id` (an empty target drops it); every other
// line stays as written. Under the lock: no other Magerie writes it meanwhile.
bool EditRecord(const CommandRoots& roots, const std::string& link, const LinkId& id) {
    if (!roots.record.read || !roots.record.write) return false;
    const std::optional<std::string> was = RecordText(roots);
    if (!was) return false;
    const std::string& text = *was;
    std::string next;
    size_t start = 0;
    while (start < text.size()) {
        size_t nl = text.find('\n', start);
        if (nl == std::string::npos) nl = text.size();
        const std::string line = text.substr(start, nl - start);
        start = nl + 1;
        if (line.compare(0, link.size() + 1, link + "\t") == 0) continue;
        next += line + "\n";
    }
    if (!id.target.empty()) next += link + "\t" + id.target + "\t" + std::to_string(id.ino) + "\n";
    return roots.record.write(next);
}

// A link Magerie can prove it made, ours to replace or remove (Codex review
// medium 6, and the re-review): Magerie's record names it, and it is still
// that link, pointing where the record says. Anything else at the name is
// someone else's: another tool's link, a link the person made by hand, even
// to Magerie's own launcher, even one made again where Magerie's was. A
// recorded link into a Magerie since deleted is ours to repair.
bool IsOurLink(const std::string& link, const CommandRoots& roots) {
    return Same(IdOf(link), Recorded(roots, link));
}

// Something at `from` Magerie cannot put back, moved beside `link` to a
// name never in use (.magerie-kept-<pid>-<n>) and never deleted: where it
// is now (`from` when no name was free).
std::string KeepBeside(const std::string& from, const std::string& link) {
    const std::string stem = link + ".magerie-kept-" + std::to_string(::getpid()) + "-";
    for (int n = 0; n < 100; ++n) {
        const std::string name = stem + std::to_string(n);
        if (::renamex_np(from.c_str(), name.c_str(), RENAME_EXCL) == 0) return name;
        if (errno != EEXIST) break;
    }
    return from;
}

std::string RealPath(const std::string& path) {
    char buf[PATH_MAX];
    return ::realpath(path.c_str(), buf) ? std::string(buf) : std::string();
}

bool Executable(const std::string& path) {
    struct stat st;
    return ::stat(path.c_str(), &st) == 0 && S_ISREG(st.st_mode) && ::access(path.c_str(), X_OK) == 0;
}

std::vector<std::string> SplitPath(const std::string& joined) {
    std::vector<std::string> dirs;
    size_t start = 0;
    while (start <= joined.size()) {
        const size_t colon = joined.find(':', start);
        const std::string dir = joined.substr(start, colon == std::string::npos ? std::string::npos : colon - start);
        if (!dir.empty()) dirs.push_back(Trimmed(dir));
        if (colon == std::string::npos) break;
        start = colon + 1;
    }
    return dirs;
}

// The PATH a new login shell of the user's has: what an agent's shell sees,
// where the app's own (launched from the Finder) is launchd's bare one.
std::string LoginPath(const CommandRoots& roots) {
    if (!roots.loginPath.empty()) return roots.loginPath;
    const char* shell = std::getenv("SHELL");
    const std::string script = std::string("printf '\\n") + kPathMark + "%s\\n' \"$PATH\"";
    os::ProcessResult r = RunProcess(shell && *shell ? shell : "/bin/zsh", {"-l", "-i", "-c", script}, 6000);
    if (!r.ran) return "";
    const size_t at = r.out.rfind(kPathMark);
    if (at == std::string::npos) return "";
    const size_t from = at + sizeof(kPathMark) - 1;
    return r.out.substr(from, r.out.find('\n', from) - from);
}

// Tests: a pause at `step`, told through files (CommandRoots::handshakeForTests).
void HandshakeForTests(const CommandRoots& roots, const char* step) {
    if (roots.handshakeForTests.empty()) return;
    const std::string at = roots.handshakeForTests + "/" + step + "-at", go = roots.handshakeForTests + "/" + step + "-go";
    if (FILE* f = std::fopen(at.c_str(), "w")) std::fclose(f);
    for (int i = 0; i < 1000 && !Exists(go); ++i) ::usleep(10000);
}

// Tests: the person's edit in the window between the check and the change.
void RaceForTests(const CommandRoots& roots, const std::string& link) {
    if (roots.raceTargetForTests.empty()) return;
    ::unlink(link.c_str());
    ::symlink(roots.raceTargetForTests.c_str(), link.c_str());
}

CommandOutcome Changed(const std::string& link) {
    CommandOutcome o;
    o.error = link + " changed while Magerie worked on it; left as it is";
    return o;
}

// A magerie that a shell finds before `dir`'s: an old copy, a shim.
std::string ShadowOf(const std::vector<std::string>& path, const std::string& dir, const std::string& source) {
    const std::string mine = RealPath(source);
    for (const auto& d : path) {
        if (d == dir) break;
        const std::string other = Join(d, kLinkName);
        if (Executable(other) && RealPath(other) != mine) return other;
    }
    return "";
}

// Take Magerie's own link at `link` away. Moved aside first, to a name never
// in use (one exclusive rename), then looked at: the link the record names
// goes, anything else (the person's, landed since the check) is put back,
// or kept there and named. True when it went.
bool TakeOurLink(const std::string& link, const LinkId& ours, const CommandRoots& roots, CommandOutcome& o) {
    RaceForTests(roots, link);
    const std::string stem = link + ".magerie-old-" + std::to_string(::getpid()) + "-";
    if (!roots.raceAsideForTests.empty()) {
        if (FILE* f = std::fopen((stem + "0").c_str(), "wbx")) {
            std::fputs(roots.raceAsideForTests.c_str(), f);
            std::fclose(f);
        }
    }
    std::string aside;
    for (int n = 0; n < 100 && aside.empty(); ++n) {
        const std::string name = stem + std::to_string(n);
        if (::renamex_np(link.c_str(), name.c_str(), RENAME_EXCL) == 0) {
            aside = name;
        } else if (errno != EEXIST) {
            if (errno == ENOENT) return false;
            o.error = "could not remove " + link + ": " + std::strerror(errno);
            return false;
        }
    }
    if (aside.empty()) {
        o.error = "could not remove " + link + ": no free name beside it";
        return false;
    }
    if (Same(IdOf(aside), ours)) {
        ::unlink(aside.c_str());
        return true;
    }
    if (::renamex_np(aside.c_str(), link.c_str(), RENAME_EXCL) != 0) {
        o.error = link + " changed while Magerie removed it. Nothing is lost: the one that was there is at " + aside;
    }
    return false;
}

} // namespace

bool CommandInstallSupported() { return true; }

CommandRoots DefaultCommandRoots() {
    CommandRoots roots;
    const char* home = std::getenv("HOME");
    roots.home = home ? home : "";
    return roots;
}

CommandOutcome InstallCommand(const std::string& source, const CommandRoots& roots) {
    CommandOutcome o;
    if (!Executable(source)) {
        o.error = "this copy of Magerie has no magerie command at " + source;
        return o;
    }
    const std::vector<std::string> path = SplitPath(LoginPath(roots));
    const std::string dir = LocalBin(roots);
    const bool onPath = std::find(path.begin(), path.end(), dir) != path.end();
    const std::string link = Join(dir, kLinkName);
    const CommandLock lock(roots.lockPath);
    if (!lock.Held()) return Busy();
    if (!RecordText(roots)) return Unreadable(roots);

    // What the check saw at the name: the change goes ahead only while that
    // is still there.
    const bool had = Exists(link);
    const LinkId checked = IdOf(link);
    if (had && !IsOurLink(link, roots)) {
        // The person's own link to this very launcher: already what Install
        // would make. Theirs, so left and not recorded.
        if (checked.target == source) {
            o.ok = true;
            o.path = link;
            o.shadow = ShadowOf(path, dir, source);
            o.notOnPath = !onPath;
            return o;
        }
        o.blocker = link;
        return o;
    }
    // A magerie the person has later on PATH: one linked here would come
    // first and hide it (Codex review medium 7). It is theirs to keep; none is
    // linked, and the card says it is there.
    bool after = false;
    for (const auto& d : path) {
        if (after && d != dir) {
            const std::string other = Join(d, kLinkName);
            if (Exists(other) && !IsOurLink(other, roots)) {
                o.found = other;
                return o;
            }
        }
        after = after || d == dir;
    }
    RaceForTests(roots, link);
    // A name of this process's own beside it: symlink fails on a name
    // already there, so a file the person keeps by it is never touched
    // (Codex review medium 6).
    const std::string temp = link + ".magerie-new-" + std::to_string(::getpid());
    if (!MakeDirs(dir) || ::symlink(source.c_str(), temp.c_str()) != 0) {
        o.error = "could not write " + link + ": " + std::strerror(errno);
        return o;
    }
    // The link Magerie makes keeps its inode through the renames.
    const LinkId made = IdOf(temp);
    if (!had) {
        // In only while nothing is at the name.
        if (::renamex_np(temp.c_str(), link.c_str(), RENAME_EXCL) != 0) {
            const int e = errno;
            ::unlink(temp.c_str());
            if (e == EEXIST) return Changed(link);
            o.error = "could not write " + link + ": " + std::strerror(e);
            return o;
        }
    } else {
        // One atomic swap, then a look at what came out: the link the
        // check saw, or the person's put there since, which goes back.
        if (::renamex_np(temp.c_str(), link.c_str(), RENAME_SWAP) != 0) {
            const int e = errno;
            ::unlink(temp.c_str());
            if (e == ENOENT) return Changed(link);
            o.error = "could not write " + link + ": " + std::strerror(e);
            return o;
        }
        if (!Same(IdOf(temp), checked)) {
            // Someone's link came out: back it goes. Deleted after is
            // only Magerie's own new link (round 3); anything else that
            // cannot go back is kept beside, named.
            if (roots.raceRollbackForTests) ::unlink(link.c_str());
            if (::renamex_np(temp.c_str(), link.c_str(), RENAME_SWAP) != 0) {
                const int e = errno;
                // Magerie's link was taken away: theirs goes back, only
                // while the name is free.
                if (e == ENOENT && ::renamex_np(temp.c_str(), link.c_str(), RENAME_EXCL) == 0) return Changed(link);
                o.error = link + " changed while Magerie worked on it, and putting it back failed (" + std::strerror(e) +
                          "). Nothing is lost: it is at " + KeepBeside(temp, link);
                return o;
            }
            if (Same(IdOf(temp), made)) {
                ::unlink(temp.c_str());
                return Changed(link);
            }
            o.error = link + " changed twice while Magerie worked on it. Nothing is lost: one is at " + link +
                      ", the other at " + KeepBeside(temp, link);
            return o;
        }
        ::unlink(temp.c_str());
    }
    HandshakeForTests(roots, "install");
    if (!EditRecord(roots, link, made)) {
        o.error = "linked " + link + ", but Magerie could not write its record of it";
        return o;
    }
    o.ok = true;
    o.path = link;
    o.shadow = ShadowOf(path, dir, source);
    o.notOnPath = !onPath;
    return o;
}

std::string InstalledCommand(const CommandRoots& roots) {
    const std::string path = Join(LocalBin(roots), kLinkName);
    if (!Exists(path)) return {};
    // Magerie's own link into a gone app runs nothing: not installed, and
    // a Connect's Install repairs it (Codex review medium 7). Anything
    // else there, a dangling link of someone else's included, is theirs.
    if (IsOurLink(path, roots) && !Executable(path)) return {};
    return path;
}

CommandOutcome CheckCommandPath(const CommandRoots& roots) {
    CommandOutcome o;
    o.ok = true;
    const std::string dir = LocalBin(roots);
    const std::string link = Join(dir, kLinkName);
    const LinkId existing = IdOf(link);
    if (!Same(existing, Recorded(roots, link)) || !Executable(link)) return o;

    const auto path = SplitPath(LoginPath(roots));
    // The login shell can take a moment. Only report on the same link.
    o.notOnPath = std::find(path.begin(), path.end(), dir) == path.end() && Same(IdOf(link), existing);
    return o;
}

bool RecordLinkForTests(const CommandRoots& roots, const std::string& link) {
    const LinkId id = IdOf(link);
    return !id.target.empty() && EditRecord(roots, link, id);
}

CommandOutcome RemoveCommand(const CommandRoots& roots) {
    CommandOutcome o;
    const std::string local = Join(LocalBin(roots), kLinkName);
    const CommandLock lock(roots.lockPath);
    if (!lock.Held()) return Busy();
    if (!RecordText(roots)) return Unreadable(roots);
    if (IsOurLink(local, roots)) {
        if (TakeOurLink(local, Recorded(roots, local), roots, o)) {
            HandshakeForTests(roots, "remove");
            EditRecord(roots, local, {});
            o.removed.push_back(local);
        }
        if (!o.error.empty()) return o;
    }
    o.ok = true;
    return o;
}

} // namespace magerie::os
