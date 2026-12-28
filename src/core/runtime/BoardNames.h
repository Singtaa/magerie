#pragma once

#include <string>
#include <vector>

namespace magerie {

// A new, empty window's default board name: "Board 1", "Board 2", ... (two
// fresh apps are Board 1 and Board 2; close Board 1, open another, it is
// Board 1 again). docs/design/driving-magerie.md section 4.
//
// A new board takes the lowest number no board open right now on this machine
// has: none of this process's boards, no window of another live Magerie (its
// runtime file's board=, AgentRouter::ReadInstances), and no claim another
// process holds. A claim is an OS lock on <agent dir>/board-names/<n>.lock
// (FileSystem::TryLockFile: per open file, let go however the process ends),
// so two apps starting at the same moment, before either has published its
// runtime file, never take the same number. The claim lasts while the board
// keeps that name: a rename, a document opened into the window, or the
// window's close lets it go. The lock files stay (one per number ever in use
// at once); deleting one while another process opens it would let two hold
// the same number.
//
// The agent dir is shared by every build (~/.magerie), so a dev build and a
// release build count together; under --test it is the process's own.
// A saved document may share a default name with a new board: the CLI's
// refusal of a name that matches two windows (exit 4, both listed) stays.
namespace BoardNames {

// The lowest free "<prefix> <n>" for `board` (an App), held for it. Lets go
// of the board's earlier claim first.
std::string Claim(const void* board, const std::string& prefix);
// The board's name now (App::SetDocumentName). A name other than its claim
// lets the claim go; every board's name counts as taken for the others.
void NoteName(const void* board, const std::string& name);
// The board is gone (App's destructor): its claim and name go.
void Forget(const void* board);

// Tests: numbers this process holds a claim on, in order.
std::vector<int> HeldForTests();

} // namespace BoardNames
} // namespace magerie
