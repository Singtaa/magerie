# src/core/mesh/parts/

The `bodyPart` mesh op, the Weapon it builds, and the switch for the Creature
body parts (design: `docs/design/3d-body-parts.md`).

| File | Purpose |
|------|---------|
| `PartOp.h/.cpp` | The `bodyPart` op (`RunPartOp`): reads `part` and `settings`, builds the Weapon, hands a body part to `mesh/body/`. A build without the body parts refuses them by name. |
| `PartBuild.h/.cpp` | What every part shares: `BuildPart` (a mesh built whole into the op's outcome), the UV seams, and the readers of a part's dials. |
| `Weapon.h/.cpp`, `WeaponKinds.inc` | The Weapon: a kind from its own table (written by `scripts/weapon-kinds.py`) in its held frame. |

- **Depends on:** `mesh/MeshData.h`, `mesh/MeshOps.h`, `json/Json.h`; `mesh/body/`
  only with the switch on.
- **Usage:** `magerie.mesh.apply(id, { op: "bodyPart", part: "weapon", settings })`.

## The Creature body parts' switch

The Torso, Arm, Leg, Hand, Foot and Head are private: a build holds them only
with `MAGERIE_BODY_PARTS=1` in the environment of `./run.sh`, `./test.sh`,
`./golden-path.sh`, `./make-fixture.sh` (and the `.ps1` twins). It is off by
default, read at every configure and never cached. The release scripts clear it
and ask the executable (`magerie:body-parts=0`, `PartOp.cpp`).

Off, a build needs none of these folders and holds nothing of them:

| Folder | Reached as | Off, in its place |
|---|---|---|
| `src/core/mesh/body/` | `mesh/body/BodyPart.h` in `PartOp.cpp` | `RunPartOp` refuses |
| `js/src/nodes/3d/body/` | `magerie-body-parts` | `js/src/nodes/3d/noBodyParts.ts` |
| `js/src/fixtures/body-parts/` | `magerie-body-fixtures` | `js/src/fixtures/no-body-parts.ts` |
| `js/tests/body-parts/` | `magerie-body-tests` | `js/tests/no-body-parts.ts` |

`js/body-parts.js` maps the three names for `build.js`. A board with a body
part still opens in a build without them: the node keeps its ports, dials and
wires, says it is not available, and is saved as it was. What a Mesh node took
from it is that node's own mesh, and stays.
