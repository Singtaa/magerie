#include "mesh/controls/Controls.h"

#include "json/Json.h"

#include <algorithm>
#include <cmath>
#include <cstdio>

namespace magerie::mesh::controls {

namespace {

constexpr const char* kShapes[] = {"circle", "square", "cube", "sphere", "pin", "arrows4", "arrow", "diamond", "gear"};
constexpr const char* kGroups[] = {"body", "arms", "legs", "hands", "face", "props", "extras"};

bool ShapeOf(const std::string& name, Shape& out) {
    for (size_t i = 0; i < std::size(kShapes); ++i) {
        if (name == kShapes[i]) {
            out = static_cast<Shape>(i);
            return true;
        }
    }
    return false;
}

bool IsGroup(const std::string& name) {
    return std::find_if(std::begin(kGroups), std::end(kGroups), [&](const char* g) { return name == g; }) != std::end(kGroups);
}

std::string Num(double v) {
    char b[32];
    std::snprintf(b, sizeof b, "%.6g", v);
    return b;
}

constexpr const char* kKinds[] = {"fk", "ik", "pole", "curl"};

bool KindOf(const std::string& name, Kind& out) {
    for (size_t i = 0; i < std::size(kKinds); ++i) {
        if (name == kKinds[i]) {
            out = static_cast<Kind>(i);
            return true;
        }
    }
    return false;
}

bool Vec3Of(const json::Value* v, float out[3]) {
    if (!v || !v->IsArray() || v->AsArray().size() != 3) return false;
    for (size_t k = 0; k < 3; ++k) {
        const json::Value& c = v->AsArray()[k];
        if (!c.IsNumber() || !std::isfinite(c.AsNumber())) return false;
        out[k] = static_cast<float>(c.AsNumber());
    }
    return true;
}

std::string Vec3Text(const float v[3]) {
    return "[" + Num(v[0]) + "," + Num(v[1]) + "," + Num(v[2]) + "]";
}

// A left turn's degrees as its right twin's: mirrored across X, a turn about
// X stays and turns about Y and Z flip (PoseCheck's MirrorX, by channel).
std::array<float, 3> MirroredDegrees(const std::array<float, 3>& d) {
    return {d[0], -d[1], -d[2]};
}

// The fields every kind writes, then the kind's own.
std::string Fields(const Rig& rig, const Control& c, bool withSide) {
    static const char* const kSides[] = {"centre", "left", "right"};
    std::string s = "{\"id\":" + std::to_string(c.id) + ",\"name\":" + json::Quote(c.name) + ",\"kind\":\"" + KindName(c.kind) + "\",\"drives\":[";
    for (size_t k = 0; k < c.drives.size(); ++k) s += (k ? "," : "") + std::to_string(c.drives[k]);
    s += "],\"shape\":\"" + std::string(ShapeName(c.shape)) + "\",\"frame\":\"" + (c.worldFrame ? "world" : "joint") + "\",\"size\":" + Num(c.size) +
         ",\"group\":\"" + c.group + "\"";
    if (withSide) s += ",\"side\":\"" + std::string(kSides[static_cast<size_t>(SideOf(rig, c))]) + "\"";
    s += ",\"move\":" + std::string(c.move ? "true" : "false");
    if (c.kind == Kind::Ik) {
        s += ",\"pole\":" + json::Quote(c.pole) + ",\"ik\":" + (c.ik ? "true" : "false") + ",\"poleDir\":" + Vec3Text(c.poleDir);
        if (c.toe) s += ",\"toe\":" + std::to_string(c.toe);
    } else if (c.kind == Kind::Pole) {
        s += ",\"pole\":" + json::Quote(c.pole) + ",\"poleDir\":" + Vec3Text(c.poleDir);
    } else if (c.kind == Kind::Curl) {
        for (const char* key : {"curl", "spread"}) {
            const auto& list = std::string(key) == "curl" ? c.curl : c.spread;
            s += ",\"" + std::string(key) + "\":[";
            for (size_t k = 0; k < list.size(); ++k) s += (k ? "," : "") + Vec3Text(list[k].data());
            s += "]";
        }
    }
    return s + "}";
}

bool ReadFields(const json::Value& e, Control& c, std::string& error, const std::string& where);

// An ik entry of a spec: the ik control and its pole, and their right
// twins when the chain is a left one. Joints the rig lacks: none made.
bool IkFromSpec(const Rig& rig, const json::Value& e, std::vector<Control>& out, std::string& error) {
    const json::Value* chain = e.FindArray("chain");
    const std::string name = e.StringOr("name", "");
    const std::string pole = e.StringOr("pole", "");
    const std::string where = "controls: " + (name.empty() ? std::string("an ik entry") : name);
    if (!chain || chain->AsArray().size() != 3 || name.empty() || pole.empty()) {
        error = where + ": an ik control is { kind: \"ik\", name, chain: [root, mid, end], pole, poleDir?, mode?, toe? }";
        return false;
    }
    std::string joints[3];
    for (size_t k = 0; k < 3; ++k) {
        if (!chain->AsArray()[k].IsString()) {
            error = where + ": the chain is three joint names";
            return false;
        }
        joints[k] = chain->AsArray()[k].AsString();
    }
    Control ik;
    ik.kind = Kind::Ik;
    ik.shape = Shape::Square;
    ik.worldFrame = true;
    ik.move = true;
    if (!ReadFields(e, ik, error, where)) return false;
    const std::string mode = e.StringOr("mode", "fk");
    if (mode != "ik" && mode != "fk") {
        error = where + ": mode is \"ik\" or \"fk\"";
        return false;
    }
    ik.ik = mode == "ik";
    if (e.Find("poleDir") && !Vec3Of(e.Find("poleDir"), ik.poleDir)) {
        error = where + ": poleDir is [x, y, z]";
        return false;
    }
    const std::string toe = e.StringOr("toe", "");
    Control polar;
    polar.kind = Kind::Pole;
    polar.shape = Shape::Sphere;
    polar.worldFrame = true;
    polar.move = true;
    polar.size = e.Find("poleSize") && e.Find("poleSize")->IsNumber() ? static_cast<float>(e.NumberOr("poleSize", 0.5)) : 0.5f;
    polar.group = ik.group;
    std::copy_n(ik.poleDir, 3, polar.poleDir);
    const auto make = [&](bool twin) {
        const auto named = [&](const std::string& n) { return twin ? TwinName(n) : n; };
        uint32_t ids[3];
        for (size_t k = 0; k < 3; ++k) {
            const int32_t at = rig.JointIndex(named(joints[k]));
            if (at < 0) return;
            ids[k] = rig.joints[static_cast<size_t>(at)].id;
        }
        Control a = ik, b = polar;
        a.name = named(name);
        a.pole = b.name = named(pole);
        b.pole = a.name;
        a.drives = b.drives = {ids[0], ids[1], ids[2]};
        if (!toe.empty()) {
            const int32_t at = rig.JointIndex(named(toe));
            a.toe = at < 0 ? 0 : rig.joints[static_cast<size_t>(at)].id;
        }
        if (twin) a.poleDir[0] = b.poleDir[0] = -a.poleDir[0];
        if (Find(out, a.name) || Find(out, b.name)) return;
        out.push_back(std::move(a));
        out.push_back(std::move(b));
    };
    make(false);
    if (mesh::SideOf(joints[2]) == Side::Left && !TwinName(name).empty() && TwinName(name) != name) make(true);
    return true;
}

// A curl entry of a spec: the hand's curl control, its right twin when the
// hand is a left one. A finger joint the rig lacks is passed over.
bool CurlFromSpec(const Rig& rig, const json::Value& e, std::vector<Control>& out, std::string& error) {
    const std::string name = e.StringOr("name", "");
    const std::string joint = e.StringOr("joint", "");
    const std::string where = "controls: " + (name.empty() ? std::string("a curl entry") : name);
    const json::Value* curl = e.FindObject("curl");
    const json::Value* spread = e.FindObject("spread");
    if (name.empty() || joint.empty() || (!curl && !spread)) {
        error = where + ": a curl control is { kind: \"curl\", name, joint, curl: { joint: [x, y, z] }, spread: { .. } }";
        return false;
    }
    Control base;
    base.kind = Kind::Curl;
    base.shape = Shape::Gear;
    base.group = "hands";
    if (!ReadFields(e, base, error, where)) return false;
    // The fingers in the order the spec names them, curl's then spread's.
    std::vector<std::string> fingers;
    std::vector<std::array<float, 3>> curls, spreads;
    const auto add = [&](const json::Value* list, bool isCurl) -> bool {
        if (!list) return true;
        for (const auto& [finger, degrees] : list->AsObject()) {
            float d[3];
            if (!Vec3Of(&degrees, d)) {
                error = where + ": " + finger + " turns by [x, y, z] degrees";
                return false;
            }
            auto at = std::find(fingers.begin(), fingers.end(), finger);
            if (at == fingers.end()) {
                fingers.push_back(finger);
                curls.push_back({0, 0, 0});
                spreads.push_back({0, 0, 0});
                at = fingers.end() - 1;
            }
            auto& slot = isCurl ? curls : spreads;
            slot[static_cast<size_t>(at - fingers.begin())] = {d[0], d[1], d[2]};
        }
        return true;
    };
    if (!add(curl, true) || !add(spread, false)) return false;
    const auto make = [&](bool twin) {
        const auto named = [&](const std::string& n) { return twin ? TwinName(n) : n; };
        const int32_t hand = rig.JointIndex(named(joint));
        if (hand < 0) return;
        Control c = base;
        c.name = named(name);
        c.drives = {rig.joints[static_cast<size_t>(hand)].id};
        c.curl = {{0, 0, 0}};
        c.spread = {{0, 0, 0}};
        for (size_t k = 0; k < fingers.size(); ++k) {
            const int32_t at = rig.JointIndex(named(fingers[k]));
            if (at < 0) continue;
            c.drives.push_back(rig.joints[static_cast<size_t>(at)].id);
            c.curl.push_back(twin ? MirroredDegrees(curls[k]) : curls[k]);
            c.spread.push_back(twin ? MirroredDegrees(spreads[k]) : spreads[k]);
        }
        if (c.drives.size() < 2 || Find(out, c.name)) return;
        out.push_back(std::move(c));
    };
    make(false);
    if (mesh::SideOf(joint) == Side::Left && !TwinName(name).empty() && TwinName(name) != name) make(true);
    return true;
}

// A spec or stored entry's display fields, into `c`. False on a bad value.
bool ReadFields(const json::Value& e, Control& c, std::string& error, const std::string& where) {
    if (const json::Value* s = e.Find("shape")) {
        if (!s->IsString() || !ShapeOf(s->AsString(), c.shape)) {
            error = where + ": shape is one of circle, square, cube, sphere, pin, arrows4, arrow, diamond, gear";
            return false;
        }
    }
    if (const json::Value* f = e.Find("frame")) {
        if (!f->IsString() || (f->AsString() != "joint" && f->AsString() != "world")) {
            error = where + ": frame is \"joint\" or \"world\"";
            return false;
        }
        c.worldFrame = f->AsString() == "world";
    }
    if (const json::Value* s = e.Find("size")) {
        if (!s->IsNumber() || !(s->AsNumber() > 0) || s->AsNumber() > 100) {
            error = where + ": size is above 0";
            return false;
        }
        c.size = static_cast<float>(s->AsNumber());
    }
    if (const json::Value* g = e.Find("group")) {
        if (!g->IsString() || !IsGroup(g->AsString())) {
            error = where + ": group is one of body, arms, legs, hands, face, props, extras";
            return false;
        }
        c.group = g->AsString();
    }
    if (const json::Value* m = e.Find("move")) {
        if (!m->IsBool()) {
            error = where + ": move is true or false";
            return false;
        }
        c.move = m->AsBool();
    }
    return true;
}

} // namespace

const char* ShapeName(Shape shape) {
    return kShapes[static_cast<size_t>(shape)];
}

const char* KindName(Kind kind) {
    return kKinds[static_cast<size_t>(kind)];
}

const Control* Find(const std::vector<Control>& list, const std::string& name) {
    for (const Control& c : list) if (c.name == name) return &c;
    return nullptr;
}

bool ChainOf(const Rig& rig, const Control& ik, int32_t out[3]) {
    if (ik.drives.size() != 3) return false;
    for (size_t k = 0; k < 3; ++k) {
        out[k] = rig.IndexOfJoint(ik.drives[k]);
        if (out[k] < 0) return false;
    }
    // The mid under the root, the end under the mid, each at any depth.
    const auto under = [&](int32_t child, int32_t ancestor) {
        for (int32_t at = rig.joints[static_cast<size_t>(child)].parent; at >= 0; at = rig.joints[static_cast<size_t>(at)].parent)
            if (at == ancestor) return true;
        return false;
    };
    return under(out[1], out[0]) && under(out[2], out[1]);
}

bool FromSpec(const Rig& rig, const json::Value& spec, std::vector<Control>& out, std::string& error) {
    out.clear();
    if (!spec.IsArray()) {
        error = "controls: a template's controls are a list of { joint, name?, shape?, frame?, size?, group?, move? }";
        return false;
    }
    std::vector<uint8_t> covered(rig.joints.size(), 0);
    for (const json::Value& e : spec.AsArray()) {
        Kind kind = Kind::Fk;
        if (e.IsObject() && e.Find("kind") && (!e.Find("kind")->IsString() || !KindOf(e.Find("kind")->AsString(), kind) || kind == Kind::Pole)) {
            error = "controls: kind is \"fk\", \"ik\" or \"curl\" (an ik control makes its pole)";
            return false;
        }
        if (kind == Kind::Ik) {
            if (!IkFromSpec(rig, e, out, error)) return false;
            continue;
        }
        if (kind == Kind::Curl) {
            if (!CurlFromSpec(rig, e, out, error)) return false;
            continue;
        }
        if (!e.IsObject() || !e.Find("joint") || !e.Find("joint")->IsString()) {
            error = "controls: a template's controls are a list of { joint, name?, shape?, frame?, size?, group?, move? }";
            return false;
        }
        const std::string joint = e.StringOr("joint", "");
        Control c;
        if (!ReadFields(e, c, error, "controls: " + joint)) return false;
        const std::string name = e.StringOr("name", "");
        const int32_t at = rig.JointIndex(joint);
        if (at >= 0 && !covered[static_cast<size_t>(at)]) {
            Control own = c;
            own.name = name.empty() ? joint : name;
            own.drives = {rig.joints[static_cast<size_t>(at)].id};
            covered[static_cast<size_t>(at)] = 1;
            out.push_back(std::move(own));
        }
        // The right twin of a left control, its name turned the same way.
        if (mesh::SideOf(joint) != Side::Left) continue;
        const int32_t twin = rig.JointIndex(TwinName(joint));
        if (twin < 0 || covered[static_cast<size_t>(twin)]) continue;
        Control other = c;
        other.name = name.empty() ? TwinName(joint) : (TwinName(name).empty() ? name : TwinName(name));
        other.drives = {rig.joints[static_cast<size_t>(twin)].id};
        covered[static_cast<size_t>(twin)] = 1;
        out.push_back(std::move(other));
    }
    // What no entry names, a twist joint aside: a small circle, among the
    // extras (an imported rig's own face joints, kept by a conform), a
    // socket among the props.
    for (size_t j = 0; j < rig.joints.size(); ++j) {
        if (covered[j] || rig.joints[j].twistFrom != 0) continue;
        Control c;
        c.name = rig.joints[j].name;
        c.drives = {rig.joints[j].id};
        c.size = 0.5f;
        c.group = c.name.rfind("socket", 0) == 0 ? "props" : "extras";
        out.push_back(std::move(c));
    }
    return true;
}

std::vector<Control> AllFk(const Rig& rig) {
    std::vector<Control> out;
    for (const Joint& j : rig.joints) {
        if (j.twistFrom != 0) continue;
        Control c;
        c.name = j.name;
        c.drives = {j.id};
        out.push_back(std::move(c));
    }
    return out;
}

bool Stored(const Rig& rig, std::vector<Control>& out) {
    out.clear();
    if (rig.controls.empty()) return false;
    json::Value doc;
    if (!json::Parse(rig.controls, doc) || !doc.IsObject()) return false;
    const json::Value* list = doc.FindArray("controls");
    if (!list) return false;
    std::string error;
    for (const json::Value& e : list->AsArray()) {
        if (!e.IsObject()) continue;
        Control c;
        if (!ReadFields(e, c, error, "controls")) continue;
        c.id = static_cast<uint32_t>(std::max(0.0, e.NumberOr("id", 0)));
        c.name = e.StringOr("name", "");
        if (!KindOf(e.StringOr("kind", "fk"), c.kind)) continue;
        c.pole = e.StringOr("pole", "");
        c.ik = e.BoolOr("ik", false);
        c.toe = static_cast<uint32_t>(std::max(0.0, e.NumberOr("toe", 0)));
        if (c.toe && rig.IndexOfJoint(c.toe) == -1) c.toe = 0;
        if (e.Find("poleDir")) Vec3Of(e.Find("poleDir"), c.poleDir);
        const json::Value* curls = e.FindArray("curl");
        const json::Value* spreads = e.FindArray("spread");
        if (const json::Value* d = e.FindArray("drives")) {
            for (size_t k = 0; k < d->AsArray().size(); ++k) {
                const json::Value& id = d->AsArray()[k];
                const bool kept = id.IsNumber() && id.AsNumber() >= 1 && rig.IndexOfJoint(static_cast<uint32_t>(id.AsNumber())) != -1;
                // A chain or a pole needs all three joints: one gone takes the control.
                if (!kept && (c.kind == Kind::Ik || c.kind == Kind::Pole)) {
                    c.drives.clear();
                    break;
                }
                if (!kept) continue;
                c.drives.push_back(static_cast<uint32_t>(id.AsNumber()));
                if (c.kind != Kind::Curl) continue;
                float cd[3] = {0, 0, 0}, sd[3] = {0, 0, 0};
                if (curls && k < curls->AsArray().size()) Vec3Of(&curls->AsArray()[k], cd);
                if (spreads && k < spreads->AsArray().size()) Vec3Of(&spreads->AsArray()[k], sd);
                c.curl.push_back({cd[0], cd[1], cd[2]});
                c.spread.push_back({sd[0], sd[1], sd[2]});
            }
        }
        if (c.drives.empty() || ((c.kind == Kind::Ik || c.kind == Kind::Pole) && c.drives.size() != 3)) continue;
        out.push_back(std::move(c));
    }
    return true;
}

std::vector<Control> Resolve(const Rig& rig, const json::Value* defaults) {
    std::vector<Control> out, spec;
    const bool stored = Stored(rig, out);
    std::string error;
    const bool given = defaults && defaults->IsArray() && !defaults->AsArray().empty() && FromSpec(rig, *defaults, spec, error);
    if (!stored) return given ? spec : AllFk(rig);
    const bool fkOnly = std::all_of(out.begin(), out.end(), [](const Control& c) { return c.kind == Kind::Fk; });
    if (given && fkOnly) {
        for (Control& c : spec) {
            if (c.kind == Kind::Fk || Find(out, c.name)) continue;
            c.id = 0;
            out.push_back(std::move(c));
        }
    }
    return out;
}

std::string StoredText(std::vector<Control> list) {
    uint32_t next = 1;
    for (const Control& c : list) next = std::max(next, c.id + 1);
    static const Rig none;
    std::string s = "{\"controls\":[";
    for (size_t i = 0; i < list.size(); ++i) {
        Control& c = list[i];
        if (c.id == 0) c.id = next++;
        if (i) s += ',';
        s += Fields(none, c, false);
    }
    return s + "]}";
}

Side SideOf(const Rig& rig, const Control& control) {
    const int32_t at = control.drives.empty() ? -1 : rig.IndexOfJoint(control.drives[0]);
    return at < 0 ? Side::Centre : mesh::SideOf(rig.joints[static_cast<size_t>(at)].name);
}

std::string InfoJson(const Rig& rig, const std::vector<Control>& list) {
    std::string s = "[";
    for (size_t i = 0; i < list.size(); ++i) {
        if (i) s += ',';
        s += Fields(rig, list[i], true);
    }
    return s + "]";
}

namespace {

// One part of a code name as capitalised words: "upperArm" "Upper Arm",
// "middle3" "Middle 3", "toe_end" "Toe End".
void PlainWords(const std::string& part, std::vector<std::string>& out) {
    std::string spaced;
    for (size_t i = 0; i < part.size(); ++i) {
        const char c = part[i];
        if (c == '_' || c == '-') {
            spaced += ' ';
            continue;
        }
        const char prev = i > 0 ? part[i - 1] : ' ';
        const bool lowerThen = prev >= 'a' && prev <= 'z' && ((c >= 'A' && c <= 'Z') || (c >= '0' && c <= '9'));
        const bool digitThen = prev >= '0' && prev <= '9' && ((c >= 'A' && c <= 'Z') || (c >= 'a' && c <= 'z'));
        if (lowerThen || digitThen) spaced += ' ';
        spaced += c;
    }
    std::string word;
    const auto flush = [&] {
        if (word.empty()) return;
        if (word[0] >= 'a' && word[0] <= 'z') word[0] = static_cast<char>(word[0] - 'a' + 'A');
        out.push_back(word);
        word.clear();
    };
    for (char c : spaced) {
        if (c == ' ') flush();
        else word += c;
    }
    flush();
}

const char* PlainSide(const std::string& part) {
    if (part == "L" || part == "l" || part == "left") return "Left";
    if (part == "R" || part == "r" || part == "right") return "Right";
    return nullptr;
}

}  // namespace

std::string PlainName(const std::string& name) {
    std::vector<std::string> parts;
    size_t from = 0;
    while (from <= name.size()) {
        const size_t dot = std::min(name.find('.', from), name.size());
        if (dot > from) parts.push_back(name.substr(from, dot - from));
        from = dot + 1;
    }
    std::string side;
    std::vector<std::string> out;
    for (size_t i = 0; i < parts.size(); ++i) {
        const std::string& part = parts[i];
        const char* s = i > 0 ? PlainSide(part) : nullptr;
        if (s && side.empty()) {
            side = s;
        } else if (i > 0 && i + 1 == parts.size() && (part == "ik" || part == "fk" || part == "pole" || part == "curl")) {
            // An IK end is the hand or foot itself; a pole and a gear say what they are.
            if (part == "pole") out.push_back("Pole");
            else if (part == "curl") out.push_back("Curl");
        } else {
            PlainWords(part, out);
        }
    }
    std::string text = side;
    for (const std::string& w : out) text += (text.empty() ? "" : " ") + w;
    return text;
}

} // namespace magerie::mesh::controls
