#pragma once

// Check Body's insides (CheckBody.h is the module's face): what one rule's
// measure sees, and what it writes back. Shape kinds live in ShapeKinds.cpp,
// skeleton and weight kinds in RigKinds.cpp; CheckBody.cpp walks the profile.

#include "json/Json.h"
#include "mesh/MeshCheck.h"
#include "mesh/MeshData.h"
#include <array>
#include <cstdint>
#include <memory>
#include <string>
#include <vector>

namespace magerie::mesh {

struct Rig;

namespace checkbody {

using V3 = std::array<double, 3>;

enum class Status : uint8_t { Pass, Fail, NotChecked };

// What a row's offenders are: element indices (vertices, edges, faces), or
// part and joint names.
enum class Offenders : uint8_t { None, Verts, Edges, Faces, Parts, Joints };

struct Row {
    Status status = Status::NotChecked;
    bool hasMeasured = false;
    double measured = 0;
    std::string unit;      // "m", "deg", "" (a count or share)
    std::string line;      // the pass line in words: "0", "1.79 to 1.81 m"
    uint64_t count = 0;    // how many offend
    Offenders kind = Offenders::None;
    std::vector<int32_t> elements;   // indices, every one
    std::vector<std::string> names;  // parts or joints, every one
    std::string note;
    void Measured(double v, const char* u = "") { hasMeasured = true; measured = v; unit = u; }
    void NotChecked(std::string why) { status = Status::NotChecked; note = std::move(why); }
};

// The run's view of the mesh and profile.
struct Context {
    const MeshData& mesh;
    const json::Value& profile;
    const json::Value* templates = nullptr;  // { id: template }, or null
    std::string body;                         // which per-body target
    std::string left = ".L", right = ".R";
    double height = 0;                        // H, for keys ending in H
    std::vector<std::string> partName;        // by part number; "" unnamed
    std::vector<bool> partHidden;

    Context(const MeshData& m, const json::Value& p) : mesh(m), profile(p) {}
    const Rig* rig() const { return mesh.GetRig(); }
    const std::string& PartOf(int32_t face) const;
    bool FaceHidden(int32_t face) const;
    // A joint's index by exact name, -1 for none.
    int32_t Joint(const std::string& name) const;
    // A name with no side named as both sides; one with a side as itself.
    std::vector<std::string> Sided(const std::string& name) const;
    // Each name of a string or a list, sided.
    std::vector<std::string> JointNames(const json::Value* v) const;
    V3 At(int32_t joint) const;
    // The joint's first child, -1 for a leaf.
    int32_t Child(int32_t joint) const;
    // Each vertex's heaviest joint, -1 unweighted; empty with no weights.
    std::vector<int32_t> Heaviest() const;
    // A template from `templates` by the rule's or the profile's `template`.
    const json::Value* Template(const json::Value& rule) const;
    // MeshCheck's health (held and welded across parts; with an axis, the
    // unpaired and off-plane points), measured once a walk per axis and
    // hidden-or-not, for every kind that reads it.
    const MeshHealth& Health(int axis, bool hidden) const;

private:
    mutable std::array<std::unique_ptr<MeshHealth>, 8> _health;
};

// A rule's number: a plain number, or one of a per-body object by `body`.
bool Number(const Context& c, const json::Value& rule, const char* key, double& out);
double NumberOr(const Context& c, const json::Value& rule, const char* key, double fallback);
// A string or a list of strings.
std::vector<std::string> Strings(const json::Value* v);
// Exact, or a pattern with '*'.
bool Matches(const std::string& pattern, const std::string& name);
bool MatchesAny(const std::vector<std::string>& patterns, const std::string& name);
// Which faces a rule counts: `parts` (only those) and `exceptParts`; hidden
// parts too when `hidden` is true, else the shown faces only.
std::vector<bool> CountedFaces(const Context& c, const json::Value& rule, bool shownDefault = true);
std::string Num(double v);
// "at most N" against a rule's max (default 0): the count is the row's.
void AtMost(Row& row, const json::Value& rule, uint64_t count, double fallbackMax = 0);
// The mirror plane's axis of a rule ("x" default), -1 when bad.
int AxisOf(const json::Value& rule);

using KindFn = void (*)(const Context&, const json::Value& rule, Row&);
// The kind's measure, or null for one this Magerie does not have.
KindFn ShapeKind(const std::string& kind);
KindFn RigKind(const std::string& kind);

} // namespace checkbody
} // namespace magerie::mesh
