#pragma once

#include <memory>
#include <string>

namespace magerie::json { class Value; }

namespace magerie::mesh {

class MeshData;
struct Clip;
struct OpOutcome;

/** Transfer every sample from one rig to another using the conform maps.
 *  With inspect, only resolve the maps and chain settings. Otherwise
 *  return a regular baked clip with the source's timing and markers.
 *  The report includes goal error in mm over all samples. */
bool RetargetClip(const MeshData& source, const MeshData& target, const json::Value& request, bool inspect,
                  std::shared_ptr<const Clip>& clip, std::string& report, std::string& error);

/** Install the baked clip as a single mesh edit. */
bool AddRetargetedClip(const MeshData& mesh, std::shared_ptr<const Clip> clip, const json::Value& request, const std::string& report,
                       OpOutcome& out, std::string& error);
std::string RetargetProfiles(const MeshData& mesh);

} // namespace magerie::mesh
