#include "storage/DocumentOwner.h"

#include "fs/FileSystem.h"
#include "json/Json.h"

#include <algorithm>
#include <atomic>
#include <cmath>
#include <thread>

namespace magerie {

namespace {

int64_t NowMs() {
    using namespace std::chrono;
    return duration_cast<milliseconds>(system_clock::now().time_since_epoch()).count();
}

// Tests (SetBeatPauseForTests): the wait between a heartbeat's read and its
// rewrite, and how many heartbeats are in it.
std::atomic<int> gBeatPauseMs{0};
std::atomic<int> gBeatsPaused{0};

std::string Why(const FSError& e) {
    return e.message + (e.path.empty() ? std::string{} : ": " + e.path);
}

// The owner file, read and parsed: its record, or nullopt when it is gone,
// unreadable or not (yet) a record (a create whose bytes have not landed).
// `gone`: it was not there at all.
std::optional<DocumentOwnerRecord> ReadOwner(IFileSystem& fs, const std::string& path, bool* gone = nullptr) {
    if (gone) *gone = false;
    auto read = fs.ReadFile(path);
    if (auto* err = std::get_if<FSError>(&read)) {
        if (gone && err->code == FSErrorCode::NotFound) *gone = true;
        return std::nullopt;
    }
    return documentowner::Parse(std::get<std::string>(read));
}

}  // namespace

namespace documentowner {

std::string OwnerFilePath(const std::string& docPath) {
    IFileSystem& fs = GetFileSystem();
    return fs.Join({fs.Dirname(docPath), ".~" + fs.Basename(docPath) + ".owner"});
}

std::string Serialize(const DocumentOwnerRecord& r) {
    return "{\"app\":\"Magerie\",\"machine\":" + json::Quote(r.machine) +
           ",\"pid\":" + std::to_string(r.pid) +
           ",\"window\":" + json::Quote(r.window) +
           ",\"opened\":" + std::to_string(r.openedMs) + "}\n";
}

std::optional<DocumentOwnerRecord> Parse(const std::string& text) {
    json::Value v;
    if (!json::Parse(text, v) || !v.IsObject()) return std::nullopt;
    const json::Value* machine = v.Find("machine");
    const json::Value* window = v.Find("window");
    const json::Value* pid = v.Find("pid");
    if (!machine || !machine->IsString() || !window || !window->IsString() || !pid || !pid->IsNumber()) {
        return std::nullopt;
    }
    DocumentOwnerRecord r;
    r.machine = machine->AsString();
    r.window = window->AsString();
    r.pid = static_cast<long>(pid->AsNumber());
    const double opened = v.NumberOr("opened", 0);
    r.openedMs = std::isfinite(opened) ? static_cast<int64_t>(opened) : 0;
    return r;
}

bool IsOurs(const DocumentOwnerRecord& r, const DocumentOwnerIdentity& me) {
    return r.window == me.window && r.pid == me.pid && r.machine == me.machine;
}

DocumentClaim Claim(const std::string& docPath, const DocumentOwnerIdentity& me, bool takeOver,
                    const DocumentOwnerTiming& timing, bool (*processAlive)(long)) {
    IFileSystem& fs = GetFileSystem();
    const std::string path = OwnerFilePath(docPath);
    DocumentClaim claim;
    claim.mine = DocumentOwnerRecord{me.machine, me.pid, me.window, NowMs()};
    const std::string bytes = Serialize(claim.mine);

    // Ours over whatever is there: the same file rewritten, so the name never
    // goes missing for a third opener to take.
    auto overwrite = [&](bool stale) -> DocumentClaim& {
        auto wrote = fs.OverwriteInPlace(path, bytes, true, true);
        if (auto* err = std::get_if<FSError>(&wrote)) {
            claim.outcome = DocumentClaimOutcome::Unavailable;
            claim.reason = Why(*err);
        } else {
            claim.outcome = DocumentClaimOutcome::Claimed;
            claim.tookOverStale = stale;
        }
        return claim;
    };
    if (takeOver) return overwrite(false);

    const auto deadline = std::chrono::steady_clock::now() + std::chrono::milliseconds(timing.retryMs);
    for (;;) {
        auto made = fs.CreateExclusive(path, bytes, true);
        if (auto* err = std::get_if<FSError>(&made)) {
            claim.outcome = DocumentClaimOutcome::Unavailable;
            claim.reason = Why(*err);
            return claim;
        }
        if (std::get<bool>(made)) {
            claim.outcome = DocumentClaimOutcome::Claimed;
            return claim;
        }

        std::optional<DocumentOwnerRecord> holder = ReadOwner(fs, path);
        if (holder) {
            if (IsOurs(*holder, me)) {
                claim.outcome = DocumentClaimOutcome::Claimed;
                claim.mine = *holder;
                return claim;
            }
            const bool sameMachine = !me.machine.empty() && holder->machine == me.machine;
            if (sameMachine && holder->pid != me.pid && processAlive && !processAlive(holder->pid)) {
                return overwrite(true);
            }
            if (!sameMachine) {
                auto stat = fs.Stat(path);
                if (auto* st = std::get_if<FileStats>(&stat)) {
                    const int64_t age = NowMs() - static_cast<int64_t>(st->modifiedAt);
                    if (age > timing.staleMs) return overwrite(true);
                }
            }
            claim.outcome = DocumentClaimOutcome::Held;
            claim.holder = std::move(holder);
            claim.sameMachine = sameMachine;
            return claim;
        }

        // Refused, but nothing readable there: a release this machine's SMB
        // client has not seen yet, or a create whose bytes have not landed.
        if (std::chrono::steady_clock::now() >= deadline) {
            claim.outcome = DocumentClaimOutcome::Held;
            return claim;
        }
        std::this_thread::sleep_for(std::chrono::milliseconds(std::max<int64_t>(1, timing.retryStepMs)));
    }
}

}  // namespace documentowner

DocumentOwnerRegistry::DocumentOwnerRegistry(DocumentOwnerIdentity me) : _me(std::move(me)) {}

bool DocumentOwnerRegistry::SetMachineForTests(std::string machine) {
    if (!_entries.empty()) return false;
    _me.machine = std::move(machine);
    return true;
}

bool DocumentOwnerRegistry::Holds(const std::string& docPath) const {
    return std::any_of(_entries.begin(), _entries.end(),
                       [&](const Entry& e) { return e.slot->docPath == docPath; });
}

void DocumentOwnerRegistry::Hold(const std::string& docPath, const DocumentOwnerRecord& record,
                                 Clock::time_point now) {
    Drop(docPath);
    auto slot = std::make_shared<Slot>();
    slot->docPath = docPath;
    slot->record = record;
    _entries.push_back(Entry{std::move(slot), now + std::chrono::milliseconds(_timing.heartbeatMs), false});
}

std::shared_ptr<DocumentOwnerRegistry::Slot> DocumentOwnerRegistry::Drop(const std::string& docPath) {
    for (PendingClaim& p : _pending) {
        if (p.docPath == docPath) p.cancelled = true;
    }
    for (auto it = _entries.begin(); it != _entries.end(); ++it) {
        if (it->slot->docPath == docPath) {
            std::shared_ptr<Slot> slot = std::move(it->slot);
            _entries.erase(it);
            return slot;
        }
    }
    return nullptr;
}

std::vector<std::string> DocumentOwnerRegistry::HeldPaths() const {
    std::vector<std::string> out;
    for (const Entry& e : _entries) out.push_back(e.slot->docPath);
    return out;
}

std::vector<std::shared_ptr<DocumentOwnerRegistry::Slot>> DocumentOwnerRegistry::TakeDue(Clock::time_point now) {
    std::vector<std::shared_ptr<Slot>> due;
    for (Entry& e : _entries) {
        if (!e.beating && e.nextBeat <= now) {
            e.beating = true;
            due.push_back(e.slot);
        }
    }
    return due;
}

void DocumentOwnerRegistry::BeatDone(const Slot* slot, Clock::time_point now) {
    for (Entry& e : _entries) {
        if (e.slot.get() == slot) {
            e.beating = false;
            e.nextBeat = now + std::chrono::milliseconds(_timing.heartbeatMs);
        }
    }
}

bool DocumentOwnerRegistry::DropIf(const Slot* slot) {
    for (auto it = _entries.begin(); it != _entries.end(); ++it) {
        if (it->slot.get() == slot) {
            _entries.erase(it);
            return true;
        }
    }
    return false;
}

std::optional<DocumentOwnerRegistry::Clock::time_point> DocumentOwnerRegistry::NextDeadline() const {
    std::optional<Clock::time_point> next;
    for (const Entry& e : _entries) {
        if (!e.beating && (!next || e.nextBeat < *next)) next = e.nextBeat;
    }
    return next;
}

std::vector<std::shared_ptr<DocumentOwnerRegistry::Slot>> DocumentOwnerRegistry::DropAll() {
    for (PendingClaim& p : _pending) p.cancelled = true;
    std::vector<std::shared_ptr<Slot>> all;
    for (Entry& e : _entries) all.push_back(std::move(e.slot));
    _entries.clear();
    return all;
}

uint64_t DocumentOwnerRegistry::BeginClaim(const std::string& docPath) {
    const uint64_t ticket = _nextTicket++;
    _pending.push_back(PendingClaim{ticket, docPath, false});
    return ticket;
}

bool DocumentOwnerRegistry::EndClaim(uint64_t ticket) {
    for (auto it = _pending.begin(); it != _pending.end(); ++it) {
        if (it->ticket == ticket) {
            const bool live = !it->cancelled;
            _pending.erase(it);
            return live;
        }
    }
    return false;
}

bool DocumentOwnerRegistry::HasPendingClaim(const std::string& docPath) const {
    return std::any_of(_pending.begin(), _pending.end(),
                       [&](const PendingClaim& p) { return p.docPath == docPath; });
}

std::vector<std::string> DocumentOwnerRegistry::PendingClaimPaths() const {
    std::vector<std::string> paths;
    for (const PendingClaim& p : _pending) {
        if (std::find(paths.begin(), paths.end(), p.docPath) == paths.end()) paths.push_back(p.docPath);
    }
    return paths;
}

std::vector<std::string> DocumentOwnerRegistry::TakePendingClaims() {
    std::vector<std::string> paths;
    for (const PendingClaim& p : _pending) {
        if (std::find(paths.begin(), paths.end(), p.docPath) == paths.end()) paths.push_back(p.docPath);
    }
    _pending.clear();
    return paths;
}

DocumentBeat DocumentOwnerRegistry::Beat(Slot& slot, const DocumentOwnerIdentity& me) {
    std::lock_guard<std::mutex> lock(slot.fileMutex);
    DocumentBeat beat;
    if (!slot.live) {
        beat.outcome = DocumentBeatOutcome::Released;
        return beat;
    }
    IFileSystem& fs = GetFileSystem();
    const std::string path = documentowner::OwnerFilePath(slot.docPath);
    bool gone = false;
    std::optional<DocumentOwnerRecord> holder = ReadOwner(fs, path, &gone);
    if (gone) {
        // Deleted under us (by hand, a sync tool): ours again if nobody took it.
        auto made = fs.CreateExclusive(path, documentowner::Serialize(slot.record), true);
        if (auto* created = std::get_if<bool>(&made); created && *created) {
            beat.outcome = DocumentBeatOutcome::Kept;
            return beat;
        }
        holder = ReadOwner(fs, path);
        if (!holder || documentowner::IsOurs(*holder, me)) return beat;   // Unreachable: next beat decides
    }
    if (!holder) return beat;   // unreadable, or mid-write: next beat decides
    if (!documentowner::IsOurs(*holder, me)) {
        beat.outcome = DocumentBeatOutcome::Lost;
        beat.holder = std::move(holder);
        return beat;
    }
    if (const int pause = gBeatPauseMs.load()) {
        ++gBeatsPaused;
        std::this_thread::sleep_for(std::chrono::milliseconds(pause));
        --gBeatsPaused;
    }
    // The same bytes rewritten: the server stamps the time.
    //
    // Not one step with the read above: another machine's take-over that
    // lands between the two is undone by this rewrite, and that machine is
    // told at its next beat that this one has it. Left so: the
    // window is one small write, the outcome is still one owner with the other
    // told within a beat (the same double hold any take-over has until then),
    // and the data is guarded at save, where a document on a share saves
    // through its working copy, whose check finds the other machine's save and
    // asks instead (WorkingCopy.h). A compare-and-swap over SMB would cost more
    // than that window is worth. What would change the call: a save onto a
    // shared document that skips that check, such as an open in place on a
    // share, or a take-over that writes the document without it.
    auto wrote = fs.OverwriteInPlace(path, documentowner::Serialize(slot.record), false, true);
    beat.outcome = std::holds_alternative<FSError>(wrote) ? DocumentBeatOutcome::Unreachable
                                                         : DocumentBeatOutcome::Kept;
    return beat;
}

bool DocumentOwnerRegistry::WriteOwnerFileForTests(const std::string& docPath, const std::string& bytes) {
    std::shared_ptr<Slot> slot;
    for (const Entry& e : _entries) {
        if (e.slot->docPath == docPath) slot = e.slot;
    }
    std::unique_lock<std::mutex> lock;
    if (slot) lock = std::unique_lock<std::mutex>(slot->fileMutex);
    IFileSystem& fs = GetFileSystem();
    const std::string path = documentowner::OwnerFilePath(docPath);
    if (fs.Exists(path)) return std::holds_alternative<FSVoid>(fs.OverwriteInPlace(path, bytes, false, true));
    const auto made = fs.CreateExclusive(path, bytes, true);
    const bool* created = std::get_if<bool>(&made);
    return created && *created;
}

void DocumentOwnerRegistry::SetBeatPauseForTests(int ms) {
    gBeatPauseMs = ms;
}

int DocumentOwnerRegistry::BeatsPausedForTests() {
    return gBeatsPaused.load();
}

bool DocumentOwnerRegistry::Release(Slot& slot, const DocumentOwnerIdentity& me) {
    std::lock_guard<std::mutex> lock(slot.fileMutex);
    slot.live = false;
    IFileSystem& fs = GetFileSystem();
    const std::string path = documentowner::OwnerFilePath(slot.docPath);
    std::optional<DocumentOwnerRecord> holder = ReadOwner(fs, path);
    if (!holder || !documentowner::IsOurs(*holder, me)) return false;
    return !std::holds_alternative<FSError>(fs.Delete(path));
}

}  // namespace magerie
