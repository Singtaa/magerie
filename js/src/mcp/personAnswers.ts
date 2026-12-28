/** Why an agent may not answer Recover Document in a person's window
 *  (#1254: an agent answers it only on boards it started). */
export function personAnswers(prompt: string): string {
    return `Refused: "${prompt}" is up in a person's window, and a person must answer it there. ` +
        "Restore brings back the board they had when Magerie quit unexpectedly; Dismiss deletes it. " +
        "Ask the person at this computer to choose. An agent answers it only on a Magerie it started (magerie start, or start --window)."
}
