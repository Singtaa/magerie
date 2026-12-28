// A rig control's name as a person reads it. Controls and joints carry code
// names ("foot.L.ik", "hand.L.curl", "upperArm.R"): agents and the data keep
// those; Animate's card shows "Left Foot", "Left Hand Curl", "Right Upper Arm".
// The rule is native (mesh::controls::PlainName), so the undo labels the
// engine writes use the same words.

/** "foot.L.ik" reads "Left Foot"; "knee.R.pole", "Right Knee Pole". */
export function plainControlName(name: string): string {
    return magerie.mesh?.plainControlName(name) ?? name
}
