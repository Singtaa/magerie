#pragma once

// Check Body (docs/design/check-body.md): a mesh measured against a written
// standard. The standard is a profile, data the caller gives: groups of rules,
// each { id, check: <kind>, ...its numbers }. No code here knows a studio's
// part, joint or region names; they come from the profile.
//
//   { "op": "checkBody", "profile": { .. }, "templates"?: { "<id>": <a skeleton
//     template file as it is> }, "body"?: "m", "select"?: "<rule id>" }
//
// A read: no undo step. It answers "checkBody": the report. With select, the
// selection becomes that rule's offenders (vertices, edges or faces; a part's
// faces; the vertices a joint leads), and "selected" says which kind and how
// many. The caller fills `templates` for the rules that name one (the JS side
// reads assets/skeleton-templates and the profile's templateFile).

#include <string>

namespace magerie::json { class Value; }

namespace magerie::mesh {

class MeshData;
struct OpOutcome;

/** The report as JSON: { profile, version, passed, failed, notChecked,
 *  groups: [{ name, rows: [{ id, check, status: "pass" | "fail" |
 *  "notChecked", measured?, line, count, kind, offenders: first 64 ids,
 *  names?, note? }] }], text: one line a row }. Empty with `error` for a
 *  profile that is not one. `options` holds templates and body. */
std::string CheckBodyJson(const MeshData& mesh, const json::Value& profile, const json::Value& options, std::string& error);

bool IsCheckBodyOp(const std::string& name);
bool RunCheckBodyOp(const json::Value& op, MeshData& mesh, OpOutcome& out, std::string& error);

} // namespace magerie::mesh
