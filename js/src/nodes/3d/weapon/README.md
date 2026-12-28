# nodes/3d/weapon/

The Weapon node (`bodyWeapon`) takes no input. It builds a mesh
by the native `bodyPart` op with `part: "weapon"`
(`src/core/mesh/parts/Weapon.h`) from its own table (`WeaponKinds.inc`,
written by `scripts/weapon-kinds.py`): one mesh, every face on one submesh
on one opaque material slot, both named as the kind ("Greatsword", so a
body holding two weapons keeps two pictures), no skeleton. It is built in its held
frame, a game's held-prop contract: metres, the fist at the origin, +Y
along the handle to the working end, +Z the striking side. So its Mesh
exports (`toGlb`) as the game's prop as it is.

Dials: Kind (Greatsword, Ladle, Wand, Spellbook, Shield, Sword, Dagger,
Staff, Bow), Length and Width
of its working part (the grip keeps its size), and Grip: the handle's
thickness in the fist (a book's spine and a shield's handle keep theirs).

- **Depends on:** `../part` (`buildAlone`, `meshOnly`),
  the node mesh helpers in `mesh/`.
- **Usage** Connect the output to a Mesh node and set its material.
