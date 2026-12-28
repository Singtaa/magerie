#pragma once

// The Weapon (docs/design/3d-body-parts.md, the Weapon section): a held
// thing on its own (a greatsword, a ladle, a wand, a spellbook, a shield, a
// sword, a dagger, a staff or a bow), built in its held frame from its own
// table (WeaponKinds.inc, written by scripts/weapon-kinds.py). A Hand's
// Weapon input joins it into the fist at the hand's grip (Hand.h
// HandGrip), riding the hand joint.
//
// The held frame is a game's held-prop contract: metres, the origin the
// centre of the fist that holds it, +Y along the handle to the working end,
// +Z the striking side (a blade's edge, a ladle's open bowl, a book's front
// cover, a shield's face, a bow's back: its string behind at -Z). A
// rimless plug names how a hand holds it: "grip"
// (in the fist, the frame above) or "strap" (a shield: on the forearm, the
// fist on a handle across it at the origin, the forearm up its +Y; the
// Hand's strap frame). So the Weapon node's mesh exports as the game's
// prop as it is: no skeleton, one submesh on one opaque slot, both named as
// the kind ("Greatsword"; so a body holding two keeps two pictures), one
// picture (its rects: art/weapons/layout.json).

#include <string>

namespace magerie::json { class Value; }

namespace magerie::mesh {

class MeshData;

struct WeaponSettings {
    int kind = 0;           // 0 greatsword, 1 ladle, 2 wand, 3 spellbook, 4 shield, 5 sword, 6 dagger, 7 staff, 8 bow
    double length = 1;      // 0.5 .. 1.5: the working part along the handle (a blade, a shaft, a book's or a shield's height)
    double width = 1;       // 0.5 .. 1.5: the working part across (a blade, a bowl, a gem, a book's pages, a shield)
    double grip = 1;        // 0.5 .. 2: the handle's thickness in the fist; a shield's strap round the forearm (a book's spine keeps its own)
};

bool ReadWeaponSettings(const json::Value* settings, WeaponSettings& out, std::string& error);
std::string WeaponSettingsJson(const WeaponSettings& s);

/** The kind's name ("greatsword"), by its number. */
const char* WeaponKindName(int kind);

struct WeaponBuilt {
    int tris = 0;
    float lo[3] = {0, 0, 0};    // its box in the held frame, m
    float hi[3] = {0, 0, 0};
    int picture[2] = {0, 0};    // the picture it is laid out for, px
};

/** Builds the weapon alone into `mesh` (empty, its id counters set): its
 *  points, faces, UVs, submesh and slot. */
bool BuildWeapon(const WeaponSettings& s, MeshData& mesh, WeaponBuilt& built, std::string& error);

namespace body {

/** One kind (WeaponKinds.inc). A point: x y z, Width's centre x y z and
 *  share, Length's ly and flag, Grip's share. */
struct WeaponKindTable {
    const char* name;
    float pivot;                   // where Length stretches from, along Y
    int verts;
    const float (*point)[10];
    int faces;
    const int (*face)[4];          // -1 the fourth corner of a triangle
    const float (*uv)[4][2];
    int pictureWidth, pictureHeight;
};

} // namespace body
} // namespace magerie::mesh
