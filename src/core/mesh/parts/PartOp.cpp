#include "mesh/parts/PartOp.h"

#include "json/Json.h"
#include "mesh/MeshData.h"
#include "mesh/MeshOps.h"
#include "mesh/parts/PartBuild.h"
#include "mesh/parts/Weapon.h"
#ifdef MAGERIE_BODY_PARTS
#include "mesh/body/BodyPart.h"
#endif

#include <cstdio>

namespace magerie::mesh {

namespace {

// What the executable says of itself, as the dev-build marker does
// (TestConfig.cpp): the release lanes ask the binary they ship for one of
// "magerie:body-parts=0" / "=1". Read through a volatile pointer, so no
// optimiser drops it.
#ifdef MAGERIE_BODY_PARTS
#define MAGERIE_BODY_PARTS_MARKER "magerie:body-parts=1"
#else
#define MAGERIE_BODY_PARTS_MARKER "magerie:body-parts=0"
#endif
const char* volatile g_bodyPartsMarker = MAGERIE_BODY_PARTS_MARKER;

bool HasBodyParts() {
    const char* marker = g_bodyPartsMarker;
    return marker[sizeof(MAGERIE_BODY_PARTS_MARKER) - 2] == '1';
}

std::string Coord(double v) {
    char buf[32];
    std::snprintf(buf, sizeof buf, "%.6g", v);
    return buf;
}

bool RunWeapon(const json::Value* settingsValue, const MeshData& mesh, OpOutcome& out, std::string& error) {
    WeaponSettings settings;
    if (!ReadWeaponSettings(settingsValue, settings, error)) return false;
    WeaponBuilt facts;
    auto built = BuildPart(mesh, out, [&](MeshData& m) { return BuildWeapon(settings, m, facts, error); });
    if (!built) return false;
    out.label = "Build a Weapon";
    out.factsJson = "\"body\":{\"part\":\"weapon\",\"settings\":" + WeaponSettingsJson(settings) + ",\"kind\":" + json::Quote(WeaponKindName(settings.kind)) +
                    ",\"tris\":" + std::to_string(facts.tris) + ",\"box\":{\"lo\":[" + Coord(facts.lo[0]) + "," + Coord(facts.lo[1]) + "," + Coord(facts.lo[2]) + "],\"hi\":[" +
                    Coord(facts.hi[0]) + "," + Coord(facts.hi[1]) + "," + Coord(facts.hi[2]) + "]},\"picture\":[" + std::to_string(facts.picture[0]) + "," +
                    std::to_string(facts.picture[1]) + "],\"joined\":[],\"sockets\":[]}";
    out.replacement = std::move(built);
    return true;
}

} // namespace

bool RunPartOp(const json::Value& op, const MeshData& mesh, OpOutcome& out, std::string& error) {
    const std::string part = op.StringOr("part", "");
    const bool ofBody = part == "torso" || part == "arm" || part == "leg" || part == "hand" || part == "foot" || part == "head";
    if (ofBody && !HasBodyParts()) {
        error = "bodyPart: the " + part + " is not available in this build (it has: weapon)";
        return false;
    }
    if (!ofBody && part != "weapon") {
        error = HasBodyParts() ? "bodyPart: part is one of torso, arm, leg, hand, foot, head, weapon" : "bodyPart: part is weapon";
        return false;
    }
    const json::Value* settings = op.Find("settings");
    if (settings && !settings->IsObject() && !settings->IsNull()) {
        error = "bodyPart: settings is an object";
        return false;
    }
#ifdef MAGERIE_BODY_PARTS
    if (ofBody) return RunBodyPart(part, settings, op, mesh, out, error);
#endif
    return RunWeapon(settings, mesh, out, error);
}

} // namespace magerie::mesh
