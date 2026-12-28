# nodes/3d/part/

What a part node shares (design: `docs/design/3d-body-parts.md`): the Weapon
and, in a build that has them, the Creature body parts.

- `alone.ts` (`buildAlone`): builds a part whole by the native `bodyPart` op
  into the node's own mesh (by node id, never saved: the params are the
  document), attaches its wired parts and returns its outputs.
- `assemble.ts` (`attachParts`): each wired part attached at its socket.
- `dials.ts` (`dialSettings`): a part's params as its op's settings.
- `family.ts`: the one place the menu category and the family are named.
- `grow.ts` (`recallGrown`): keeps a part node's mesh on the build an undo shows.

- **Depends on:** `mesh/` (the node's engine mesh), `../skeleton` (the two
  outputs of a rigged node).
- **Usage:** `buildAlone({ part: "weapon", settings }, "weapon", context, [], { meshOnly: true })`
  in a node's `execute`.
