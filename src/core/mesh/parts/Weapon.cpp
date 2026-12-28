#include "mesh/parts/Weapon.h"

#include "json/Json.h"
#include "mesh/MeshData.h"
#include "mesh/parts/PartBuild.h"

#include <algorithm>
#include <vector>

namespace magerie::mesh {
namespace body {
#include "mesh/parts/WeaponKinds.inc"
} // namespace body

namespace {

const char* const kKindNames[] = {"greatsword", "ladle", "wand", "book", "shield", "sword", "dagger", "staff", "bow"};
// Its submesh's and slot's name: a body holding two keeps two pictures.
const char* const kKindLabels[] = {"Greatsword", "Ladle", "Wand", "Spellbook", "Shield", "Sword", "Dagger", "Staff", "Bow"};
// How it is held, its plug's name (a Hand's mounts, Hand.h): in the fist,
// a book clasped by its spine (hanging, its cover out), or strapped on the
// forearm with the fist on its handle.
const char* const kKindMounts[] = {"grip", "grip", "grip", "clasp", "strap", "grip", "grip", "grip", "grip"};
static_assert(sizeof(kKindNames) / sizeof(kKindNames[0]) == body::kWeaponKindCount, "a name for every kind the table has");
static_assert(sizeof(kKindLabels) / sizeof(kKindLabels[0]) == body::kWeaponKindCount, "a label for every kind");
static_assert(sizeof(kKindMounts) / sizeof(kKindMounts[0]) == body::kWeaponKindCount, "a mount for every kind");

using RealKey = body::RealDial<WeaponSettings>;
using IntKey = body::IntDial<WeaponSettings>;

const std::vector<RealKey>& RealKeys() {
    static const std::vector<RealKey> keys = {
        {"length", &WeaponSettings::length, 0.5, 1.5},
        {"width", &WeaponSettings::width, 0.5, 1.5},
        {"grip", &WeaponSettings::grip, 0.5, 2.0},
    };
    return keys;
}

const std::vector<IntKey>& IntKeys() {
    static const std::vector<IntKey> keys = {
        {"kind", &WeaponSettings::kind, 0, body::kWeaponKindCount - 1, {0, 1, 2, 3, 4, 5, 6, 7, 8}},
    };
    return keys;
}

} // namespace

bool ReadWeaponSettings(const json::Value* v, WeaponSettings& s, std::string& error) {
    return body::ReadDials(v, "weapon", RealKeys(), IntKeys(), s, error);
}

std::string WeaponSettingsJson(const WeaponSettings& s) {
    return body::DialsJson(s, RealKeys(), IntKeys());
}

const char* WeaponKindName(int kind) {
    return kind >= 0 && kind < body::kWeaponKindCount ? kKindNames[kind] : "";
}

bool BuildWeapon(const WeaponSettings& s, MeshData& m, WeaponBuilt& built, std::string& error) {
    const body::WeaponKindTable& t = body::kWeaponKinds[std::clamp(s.kind, 0, body::kWeaponKindCount - 1)];
    const size_t n = static_cast<size_t>(t.verts);

    // Grip across about the Y axis, by its share (the handle in the fist);
    // Width about each point's centre, by its share; then Length along Y: a
    // point moves by (ly - pivot) * (Length - 1), so a stretching one scales
    // from the pivot and a rigid piece rides the end under it.
    std::vector<int32_t> made(n);
    for (size_t i = 0; i < n; ++i) {
        const float* p = t.point[i];
        const double thick = 1 + (s.grip - 1) * p[9];
        const double from[3] = {p[0] * thick, p[1], p[2] * thick};
        const double grow = 1 + (s.width - 1) * p[6];
        double at[3];
        for (int a = 0; a < 3; ++a) at[a] = p[3 + a] + (from[a] - p[3 + a]) * grow;
        if (p[8] > 0) at[1] += (p[7] - t.pivot) * (s.length - 1);
        made[i] = m.AddVertex(at[0], at[1], at[2]);
        for (int a = 0; a < 3; ++a) {
            const float v = static_cast<float>(at[a]);
            built.lo[a] = i == 0 ? v : std::min(built.lo[a], v);
            built.hi[a] = i == 0 ? v : std::max(built.hi[a], v);
        }
    }
    for (int f = 0; f < t.faces; ++f) {
        std::vector<int32_t> verts;
        std::vector<float> uvs;
        for (int k = 0; k < 4 && t.face[f][k] >= 0; ++k) {
            const int v = t.face[f][k];
            if (v >= t.verts) {
                error = std::string("bodyPart: the weapon table's ") + t.name + " face " + std::to_string(f) + " is broken";
                return false;
            }
            verts.push_back(made[static_cast<size_t>(v)]);
            uvs.push_back(t.uv[f][k][0]);
            uvs.push_back(t.uv[f][k][1]);
        }
        const int32_t face = m.AddFace(verts, 0, uvs.data());
        if (face == kNone) {
            error = std::string("bodyPart: the weapon table's ") + t.name + " face " + std::to_string(f) + " is broken";
            return false;
        }
        m.MutableFaces()[static_cast<size_t>(face)].material = 1;
        built.tris += static_cast<int>(verts.size()) - 2;
    }

    // One submesh on one opaque slot, both named as the kind.
    const int kind = std::clamp(s.kind, 0, body::kWeaponKindCount - 1);
    const char* label = kKindLabels[kind];
    MaterialSlot slot;
    slot.name = label;
    m.SetSlots({slot});
    MeshPart part;
    part.part = 1;
    part.name = label;
    part.slot = 0;
    m.SetParts({part});
    // A plug with no rim and no joint: how a Hand holds it.
    MeshSocket plug;
    plug.name = kKindMounts[kind];
    plug.kind = SocketKind::Plug;
    plug.takes = "hand";
    m.SetSockets({plug});
    built.picture[0] = t.pictureWidth;
    built.picture[1] = t.pictureHeight;
    return true;
}

} // namespace magerie::mesh
