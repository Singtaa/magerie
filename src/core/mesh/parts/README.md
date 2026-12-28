# src/core/mesh/parts/

The `bodyPart` mesh operation builds a Weapon.

| File | Purpose |
|------|---------|
| `PartOp.h/.cpp` | `RunPartOp` reads `part` and `settings`. This build accepts `weapon`. |
| `PartBuild.h/.cpp` | What every part shares: `BuildPart` (a mesh built whole into the op's outcome), the UV seams, and the readers of a part's dials. |
| `Weapon.h/.cpp`, `WeaponKinds.inc` | The Weapon: a kind from its own table (written by `scripts/weapon-kinds.py`) in its held frame. |

- Depends on `mesh/MeshData.h`, `mesh/MeshOps.h` and `json/Json.h`.
- **Usage:** `magerie.mesh.apply(id, { op: "bodyPart", part: "weapon", settings })`.
