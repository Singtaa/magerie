#pragma once

// The owner file beside a user's open document.
//
// SQLite's locks do not hold between a Windows client and a process on the
// Mac over SMB, so the same .mage open on both machines can be corrupted. An
// exclusive create does hold there (measured 2026-10-19, OS calls only: 0
// double holds in 20 s of both machines taking one name). So the window that
// opens a document creates `.~<name>.owner` beside it, naming the machine, the
// process and the window; a second opener is refused the create, reads who
// has it, and warns. The heartbeat rewrites the file's bytes (a share's server
// then stamps the modified time with its own clock; setting the time instead
// stores the writer's clock) and checks it is still ours: a machine that
// opened it anyway while this one slept has taken it, and this window is told
// once. Close deletes it, only while it is still ours.
//
// Stale, and taken over without a warning: on this machine, a process that is
// not running (a crash); from another machine, a file the server last stamped
// over `staleMs` ago (asleep, crashed, off the network).
//
// A Windows client keeps a name the Mac deleted on its own disk for 9-14 s
// (its SMB client caches it, contents included; measured 2026-10-19).
// CreateExclusive asks the server past that cache (WindowsFileSystem.cpp,
// GoneOnServer), so a release seen late is not read as a holder. A refused
// create whose file cannot be read is still retried for up to `retryMs`
// before it reads as held by someone unknown.
//
// The file work blocks on a share, so Claim, Beat and Release run on a worker.
// The registry of what this window holds is main-thread only; each held
// document's slot carries the lock that orders a heartbeat against its release
// (a heartbeat never rewrites a file its window has released). A claim still
// on its worker is tracked too: a release meanwhile cancels it, and a claim
// that lands cancelled lets go of the file it made instead of holding it.
//
// When the owner file cannot be made at all (a read-only folder, no
// permission), the claim says why and the open goes ahead without one.

#include <chrono>
#include <cstdint>
#include <memory>
#include <mutex>
#include <optional>
#include <string>
#include <utility>
#include <vector>

namespace magerie {

// Who has a document open: what the owner file says.
struct DocumentOwnerRecord {
    std::string machine;    // the OS's name for the machine, UTF-8
    long pid = 0;
    std::string window;     // one window of that process (each Mac window is its own App)
    int64_t openedMs = 0;   // wall clock, ms since the epoch
};

// This window, as its owner files name it.
struct DocumentOwnerIdentity {
    std::string machine;
    long pid = 0;
    std::string window;
};

struct DocumentOwnerTiming {
    int64_t heartbeatMs = 60'000;
    int64_t staleMs = 10 * 60'000;
    int64_t retryMs = 10'000;
    int64_t retryStepMs = 500;
};

enum class DocumentClaimOutcome { Claimed, Held, Unavailable };

struct DocumentClaim {
    DocumentClaimOutcome outcome = DocumentClaimOutcome::Unavailable;
    // Claimed: the record this window now holds the file with.
    DocumentOwnerRecord mine;
    // Held: who has it, when the file could be read (else someone unknown).
    std::optional<DocumentOwnerRecord> holder;
    bool sameMachine = false;
    // Claimed over a stale owner file (a crash, or a machine gone quiet).
    bool tookOverStale = false;
    // Unavailable: why (the open goes ahead without an owner file).
    std::string reason;
};

enum class DocumentBeatOutcome {
    Kept,         // still ours, rewritten
    Lost,         // another window has it now
    Unreachable,  // could not tell (the share is away, a write in progress); try again next beat
    Released,     // this window let it go while the beat waited
};

struct DocumentBeat {
    DocumentBeatOutcome outcome = DocumentBeatOutcome::Unreachable;
    std::optional<DocumentOwnerRecord> holder;  // Lost: who has it
};

namespace documentowner {

// `<dir>/.~<name>.owner`: hidden on macOS by its leading dot, out of the User
// Library's *.mage scan by its suffix.
std::string OwnerFilePath(const std::string& docPath);

std::string Serialize(const DocumentOwnerRecord& record);
std::optional<DocumentOwnerRecord> Parse(const std::string& text);

bool IsOurs(const DocumentOwnerRecord& record, const DocumentOwnerIdentity& me);

// Worker thread: take the owner file for `docPath`, or say who has it. Blocks
// up to `timing.retryMs` on a refused create whose file cannot be read.
// `takeOver`: write ours over whatever is there (the person chose Open Anyway).
// `processAlive`: whether a pid on this machine is running (the app layer's
// check; a dead one is a crash, taken over).
DocumentClaim Claim(const std::string& docPath, const DocumentOwnerIdentity& me, bool takeOver,
                    const DocumentOwnerTiming& timing, bool (*processAlive)(long));

}  // namespace documentowner

// What this window holds, one slot per document (main thread, except the
// slot's own lock and flag, which its worker tasks take).
class DocumentOwnerRegistry {
public:
    using Clock = std::chrono::steady_clock;

    struct Slot {
        std::string docPath;
        DocumentOwnerRecord record;
        std::mutex fileMutex;   // orders Beat against Release on the file
        bool live = true;       // under fileMutex: false once released
    };

    explicit DocumentOwnerRegistry(DocumentOwnerIdentity me);

    const DocumentOwnerIdentity& Identity() const { return _me; }
    DocumentOwnerTiming Timing() const { return _timing; }
    void SetTiming(const DocumentOwnerTiming& timing) { _timing = timing; }
    // Tests: name this window's machine otherwise (two processes on one Mac
    // playing two machines). Refused while it holds anything: a held file's
    // record must keep matching its window.
    bool SetMachineForTests(std::string machine);

    bool Holds(const std::string& docPath) const;
    // After a claim lands: start its heartbeats (replaces any slot for it).
    void Hold(const std::string& docPath, const DocumentOwnerRecord& record, Clock::time_point now);
    // Stop holding it; the slot, for the release, or null when not held.
    std::shared_ptr<Slot> Drop(const std::string& docPath);
    std::vector<std::string> HeldPaths() const;

    // The slots whose heartbeat is due; each is marked in flight until BeatDone.
    std::vector<std::shared_ptr<Slot>> TakeDue(Clock::time_point now);
    // A slot's beat landed (a no-op when the slot was dropped meanwhile).
    void BeatDone(const Slot* slot, Clock::time_point now);
    // Stop holding `slot` if it is still the one held for its document.
    bool DropIf(const Slot* slot);
    std::optional<Clock::time_point> NextDeadline() const;

    // Every slot, dropped (quit, a script reload); claims in flight are
    // cancelled.
    std::vector<std::shared_ptr<Slot>> DropAll();

    // A claim going to its worker; Drop of its path (or DropAll) cancels it.
    uint64_t BeginClaim(const std::string& docPath);
    // The claim landed: false when a release cancelled it meanwhile (or it
    // was taken by TakePendingClaims).
    bool EndClaim(uint64_t ticket);
    bool HasPendingClaim(const std::string& docPath) const;
    // The paths of the claims on their workers (a path once however many).
    std::vector<std::string> PendingClaimPaths() const;
    // Quit, once the workers have joined: the paths of claims whose
    // completions will never run (their files may be ours).
    std::vector<std::string> TakePendingClaims();

    // Worker thread, under the slot's lock.
    static DocumentBeat Beat(Slot& slot, const DocumentOwnerIdentity& me);
    // True when the file was ours and is gone. Marks the slot released first.
    static bool Release(Slot& slot, const DocumentOwnerIdentity& me);

    // Tests: another machine's owner file for `docPath`, written as its
    // Magerie writes one: in place over the file there (a take-over), else an
    // exclusive create (hidden on Windows). Never a delete and a create, which
    // this window's own claim or heartbeat can come between (#928), making its
    // file again. Under the slot's lock
    // while this window holds `docPath`, so it never lands between a
    // heartbeat's read and its rewrite, which would undo it.
    bool WriteOwnerFileForTests(const std::string& docPath, const std::string& bytes);
    // Tests: each heartbeat waits `ms` between the read that finds the file
    // still ours and its rewrite (0: no wait); how many wait there now.
    static void SetBeatPauseForTests(int ms);
    static int BeatsPausedForTests();

private:
    struct Entry {
        std::shared_ptr<Slot> slot;
        Clock::time_point nextBeat;
        bool beating = false;
    };
    struct PendingClaim {
        uint64_t ticket = 0;
        std::string docPath;
        bool cancelled = false;
    };
    DocumentOwnerIdentity _me;
    DocumentOwnerTiming _timing;
    std::vector<Entry> _entries;
    std::vector<PendingClaim> _pending;
    uint64_t _nextTicket = 1;
};

}  // namespace magerie
