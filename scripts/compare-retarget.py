"""Compare two sampled poses on a common bind mesh. Inputs stay local."""

import argparse
import csv
import json
from collections import Counter
from pathlib import Path

import matplotlib
import numpy as np
from scipy.spatial import cKDTree

matplotlib.use("Agg")
from matplotlib import pyplot as plt


def read_json(path):
    with path.open(encoding="utf-8") as handle:
        return json.load(handle)


class Take:
    def __init__(self, manifest_path):
        self.manifest = read_json(manifest_path)
        self.directory = manifest_path.parent
        self.label = self.manifest["label"]
        self.names = self.manifest["jointNames"]
        self.frames = self.manifest["frames"]
        self.times = np.array([item["time"] for item in self.frames], dtype=float)
        if self.times.size == 0 or not np.isfinite(self.times).all() or np.any(np.diff(self.times) <= 0):
            raise ValueError(f"{self.label}: sample times must be finite, increasing and nonempty")
        self.basis = np.asarray(self.manifest.get("toComparison", np.eye(4)), dtype=float)
        if (self.basis.shape != (4, 4) or not np.isfinite(self.basis).all()
                or not np.allclose(self.basis[3], [0, 0, 0, 1])):
            raise ValueError(f"{self.label}: expected a row-major affine toComparison matrix")
        axes = self.basis[:3, :3].T @ self.basis[:3, :3]
        if axes[0, 0] <= 0 or not np.allclose(axes, np.eye(3) * axes[0, 0]):
            raise ValueError(f"{self.label}: toComparison axes must be orthogonal with uniform units")
        rest_data = read_json(self.directory / self.manifest["rest"])
        self.rest = self.points(rest_data["positions"])
        joint_matrices = rest_data.get("jointMatrices")
        self.rest_turns = None if joint_matrices is None else self.matrices(joint_matrices)[:, :3, :3]
        if self.rest_turns is not None and len(self.rest_turns) != len(self.names):
            raise ValueError(f"{self.label}: one bind matrix per joint is required")
        self.influences = rest_data.get("influences")
        if self.influences is not None and len(self.influences) != len(self.rest):
            raise ValueError(f"{self.label}: one influence signature per rest vertex is required")

    def points(self, values):
        values = np.asarray(values, dtype=float).reshape(-1, 3)
        if not np.isfinite(values).all():
            raise ValueError(f"{self.label}: nonfinite position")
        return values @ self.basis[:3, :3].T + self.basis[:3, 3]

    def frame(self, index):
        data = read_json(self.directory / self.frames[index]["file"])
        skin = self.points(data["positions"])
        joint_matrices = self.matrices(data["joints"])
        joints = self.points(joint_matrices[:, :3, 3])
        if skin.shape != self.rest.shape or len(joints) != len(self.names):
            raise ValueError(f"{self.label}: frame {index} does not match the bind topology or joint list")
        return joints, skin, joint_matrices[:, :3, :3]

    def matrices(self, values):
        return np.asarray(values, dtype=float).reshape(-1, 4, 4).transpose(0, 2, 1)

    def rotation(self, index, joint_rotation):
        if self.rest_turns is not None:
            joint_rotation = joint_rotation @ np.linalg.inv(self.rest_turns[index])
        axes = self.basis[:3, :3]
        left, _, right = np.linalg.svd(axes @ joint_rotation @ np.linalg.inv(axes))
        return left @ right


def joint_matches(actual, reference, aliases):
    lookup = {name: index for index, name in enumerate(actual.names)}
    duplicate_actual = {name for name, count in Counter(actual.names).items() if count > 1}
    duplicate_reference = {name for name, count in Counter(reference.names).items() if count > 1}
    pairs, missing, ambiguous = [], [], []
    for index, name in enumerate(reference.names):
        candidate = aliases.get(name, name)
        if candidate in duplicate_actual or name in duplicate_reference:
            ambiguous.append(index)
        elif candidate in lookup:
            pairs.append((lookup[candidate], index))
        else:
            missing.append(index)
    repeated = {index for index, count in Counter(i for i, _ in pairs).items() if count > 1}
    ambiguous.extend(j for i, j in pairs if i in repeated)
    return [pair for pair in pairs if pair[0] not in repeated], missing, ambiguous


def vertex_matches(actual, reference, tolerance, aliases):
    tolerance_m = tolerance * 0.001
    neighborhood = cKDTree(actual.rest).query_ball_point(reference.rest, tolerance_m)
    pairs, missing, ambiguous = [], [], {}
    covered, different_weights = set(), []
    for index, candidates in enumerate(neighborhood):
        signature = None
        if actual.influences is not None and reference.influences is not None:
            signature = sorted([aliases.get(name, name), weight] for name, weight in reference.influences[index])
            if len(candidates) > 1:
                candidates = [i for i in candidates if actual.influences[i] == signature]
        if len(candidates) == 1:
            candidate = candidates[0]
            pairs.append((candidate, index))
            covered.add(candidate)
            if signature is not None and actual.influences[candidate] != signature:
                different_weights.append(index)
        elif not candidates:
            missing.append(index)
        else:
            ambiguous[index] = candidates
    return pairs, missing, ambiguous, covered, different_weights


def equivalent_seams(take, ambiguous):
    if not ambiguous:
        return {}, 0.0
    # Importers may weld or split UV seams. Only accept multiple matches
    # when those candidates stay coincident to one micron for the whole clip.
    pairs = [(i, j) for candidates in ambiguous.values() for i, j in zip([candidates[0]] * (len(candidates) - 1), candidates[1:])]
    left, right = np.array(pairs).T
    spread = np.linalg.norm(take.rest[left] - take.rest[right], axis=1)
    for frame in range(len(take.frames)):
        _, skin, _ = take.frame(frame)
        spread = np.maximum(spread, np.linalg.norm(skin[left] - skin[right], axis=1))
    found, cursor, max_spread = {}, 0, 0.0
    for vertex, candidates in ambiguous.items():
        pair_count = len(candidates) - 1
        error_mm = float(np.max(spread[cursor:cursor + pair_count]) * 1000)
        if error_mm <= 0.001:
            found[vertex] = candidates
            max_spread = max(max_spread, error_mm)
        cursor += pair_count
    return found, max_spread


def differences(actual, reference, pairs, names, limit):
    if not pairs.size:
        return None, None, None, []
    distances = np.linalg.norm(actual[pairs[:, 0]] - reference[pairs[:, 1]], axis=1) * 1000
    worst = int(np.argmax(distances))
    outliers = [[names[pairs[i, 1]], float(distances[i])] for i in np.flatnonzero(distances > limit)]
    return float(np.mean(distances)), float(distances[worst]), names[pairs[worst, 1]], outliers


def plot(rows, output, labels, limit):
    fig, axes = plt.subplots(2, 1, sharex=True, figsize=(9, 6), layout="constrained")
    frames = [row["frame"] for row in rows]
    for axis, surface, key in zip(axes, ["Joint world positions", "Skinned vertex world positions"], ["joint", "vertex"]):
        axis.plot(frames, [row[key + "_max_mm"] for row in rows], label="Maximum", color="#a83a25")
        axis.plot(frames, [row[key + "_mean_mm"] for row in rows], label="Mean", color="#236699")
        axis.axhline(limit, linestyle="--", linewidth=1, color="#555555", label=f"{limit:g} mm review line")
        axis.set_title(surface, loc="left")
        axis.set_ylabel("Distance (mm)")
        axis.set_ylim(bottom=0)
        axis.legend(loc="upper right")
    axes[-1].set_xlabel("Sample frame (zero-based)")
    fig.suptitle(" and ".join(labels))
    fig.savefig(output / "frame-errors.png", dpi=160)
    plt.close(fig)


def compare(actual, reference, out, tolerance, limit, aliases, relative_to):
    if actual.times.shape != reference.times.shape or not np.allclose(actual.times, reference.times, atol=1e-6, rtol=0):
        raise ValueError("Sample times differ. Sample both clips on the same clock before comparing.")
    joint_pairs, missing_joints, ambiguous_joints = joint_matches(actual, reference, aliases)
    vertex_pairs, missing_vertices, ambiguous_vertices, covered, different_weights = vertex_matches(actual, reference, tolerance, aliases)
    if actual.influences is not None and reference.influences is not None:
        seams, seam_spread = equivalent_seams(actual, ambiguous_vertices)
        for index, candidates in seams.items():
            vertex_pairs.append((candidates[0], index))
            covered.update(candidates)
            del ambiguous_vertices[index]
    else:
        seams, seam_spread = {}, 0.0
    vertex_pairs.sort(key=lambda pair: pair[1])
    vertex_indices = np.asarray(vertex_pairs, dtype=int)
    joint_indices = np.asarray(joint_pairs, dtype=int)
    root_pair = next((pair for pair in joint_pairs if reference.names[pair[1]] == relative_to), None)
    if relative_to is not None and root_pair is None:
        raise ValueError(f"Relative joint {relative_to} needs a unique match in both takes.")
    reference_vertices = range(len(reference.rest))
    actual_vertex_coverage = len(covered)
    actual_joint_coverage = len({a for a, _ in joint_pairs})
    coverage = {
        "actual": actual.label, "reference": reference.label,
        "referenceJoints": len(reference.names), "matchedJoints": len(joint_pairs),
        "missingJoints": [reference.names[j] for j in missing_joints],
        "ambiguousJoints": [reference.names[j] for j in ambiguous_joints],
        "actualJoints": len(actual.names), "matchedActualJoints": actual_joint_coverage,
        "referenceVertices": len(reference.rest), "matchedVertices": len(vertex_pairs),
        "missingVertices": missing_vertices, "ambiguousVertices": list(ambiguous_vertices),
        "equivalentSeamVertices": len(seams), "maxSeamSpreadMm": seam_spread,
        "changedWeightVertices": different_weights,
        "actualVertices": len(actual.rest), "matchedActualVertices": actual_vertex_coverage,
        "vertexBindToleranceMm": tolerance, "outlierThresholdMm": limit,
        "actualToComparison": actual.basis.tolist(), "referenceToComparison": reference.basis.tolist(),
        "samples": len(reference.times),
    }
    if vertex_pairs:
        bind_error = np.linalg.norm(actual.rest[vertex_indices[:, 0]] - reference.rest[vertex_indices[:, 1]], axis=1)
        coverage["maxVertexBindErrorMm"] = float(np.max(bind_error) * 1000)
    out.mkdir(parents=True, exist_ok=True)
    rows = []
    with (out / "outliers.csv").open("w", newline="", encoding="utf-8") as handle:
        outliers = csv.writer(handle)
        outliers.writerow(["frame", "time_s", "kind", "reference_element", "distance_mm"])
        for frame, time in enumerate(reference.times):
            actual_joints, actual_skin, actual_turns = actual.frame(frame)
            ref_joints, ref_skin, ref_turns = reference.frame(frame)
            row = {"frame": frame, "time_s": time}
            for key, a, b, indices, names in [
                ("joint", actual_joints, ref_joints, joint_indices, reference.names),
                ("vertex", actual_skin, ref_skin, vertex_indices, reference_vertices),
            ]:
                mean, peak, worst, anomalies = differences(a, b, indices, names, limit)
                row.update({key + "_mean_mm": mean, key + "_max_mm": peak, key + "_worst": worst})
                outliers.writerows([frame, time, key, label, mm] for label, mm in anomalies)
            if root_pair is not None:
                a, b = root_pair
                a_turn = actual.rotation(a, actual_turns[a])
                b_turn = reference.rotation(b, ref_turns[b])
                yaw = np.arctan2(a_turn[0, 2], a_turn[2, 2]) - np.arctan2(b_turn[0, 2], b_turn[2, 2])
                mean, peak, worst, _ = differences(
                    (actual_joints - actual_joints[a]) @ a_turn, (ref_joints - ref_joints[b]) @ b_turn,
                    joint_indices, reference.names, np.inf,
                )
                row.update({
                    "root_shift_mm": float(np.linalg.norm(actual_joints[a] - ref_joints[b]) * 1000),
                    "root_yaw_deg": float((np.degrees(yaw) + 180) % 360 - 180),
                    "relative_joint_mean_mm": mean, "relative_joint_max_mm": peak, "relative_joint_worst": worst,
                })
            rows.append(row)
    with (out / "frame-errors.csv").open("w", newline="", encoding="utf-8") as handle:
        writer = csv.DictWriter(handle, fieldnames=list(rows[0]))
        writer.writeheader()
        writer.writerows(rows)
    (out / "coverage.json").write_text(json.dumps(coverage, indent=2) + "\n", encoding="utf-8")
    plot(rows, out, [actual.label, reference.label], limit)
    print(f"{len(rows)} frames, {len(joint_pairs)}/{len(reference.names)} joints, "
          f"{len(vertex_pairs)}/{len(reference.rest)} vertices")
    return not (missing_joints or ambiguous_joints or missing_vertices or ambiguous_vertices
                or actual_vertex_coverage != len(actual.rest) or actual_joint_coverage != len(actual.names))


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("actual", type=Path, help="candidate manifest JSON")
    parser.add_argument("reference", type=Path, help="reference manifest JSON")
    parser.add_argument("output", type=Path, help="private report directory")
    parser.add_argument("--joint-map", type=Path, help="reference name to candidate name JSON object")
    parser.add_argument("--bind-tolerance", type=float, default=0.05, help="rest vertex correspondence tolerance in mm")
    parser.add_argument("--flag-mm", type=float, default=20, help="joint and vertex review threshold in mm")
    parser.add_argument("--relative-to", help="also compare joints in this reference joint's local frame")
    args = parser.parse_args()
    if not (np.isfinite(args.bind_tolerance) and args.bind_tolerance > 0 and np.isfinite(args.flag_mm) and args.flag_mm >= 0):
        parser.error("bind tolerance must be positive and the review threshold nonnegative")
    aliases = read_json(args.joint_map) if args.joint_map else {}
    complete = compare(Take(args.actual), Take(args.reference), args.output, args.bind_tolerance, args.flag_mm, aliases, args.relative_to)
    return 0 if complete else 2


if __name__ == "__main__":
    raise SystemExit(main())
