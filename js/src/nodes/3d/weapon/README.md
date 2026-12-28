# nodes/3d/weapon/

The Weapon node (`bodyWeapon`, design: `docs/design/3d-body-parts.md`, the
Weapon section): a held thing on its own. It takes no input and builds alone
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
thickness in the fist (a book's spine and a shield's handle keep theirs). Its look is the board's: a
painted picture (`art/weapons/`, laid out by `art/weapons/layout.json`) into
the Mesh node's material.

- **Depends on:** `../part` (`buildAlone`, `meshOnly`),
  the node mesh helpers in `mesh/`.
- **Usage:** wire its Mesh into a Hand's Weapon input (joined on `hand.L`
  at the grip the Hand reports: in the fist, a Spellbook clasped by its
  spine with its cover out, or a Shield strapped on the forearm, as its plug
  says); or alone into a Mesh node.
