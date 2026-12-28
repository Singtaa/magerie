// What an extension's code runs on: the build-script prelude
// (mcp/scriptPrelude.ts), with its default export taken as `setup` instead
// of a result. The host's start answer says which of two calls this is:
//   { extension: { mode: "load" } }: call setup, and answer the commands it
//     added (all but each `run`);
//   { extension: { mode: "run", command, args, selection } }: call setup,
//     then that command's run({ args, selection }), and answer its result.
// Plain ES5-style text, evaluated as written, as the prelude it wraps.

import { SCRIPT_PRELUDE } from "../mcp"
import { ADD, COMMANDS, RUN_ARGS, RUN_SELECTION, SETUP_SCRIPT_NAMES, SOURCE_FILE } from "./names"

const SETUP_NAMES = JSON.stringify(SETUP_SCRIPT_NAMES)

export const EXTENSION_PRELUDE = `(function (host) {
    "use strict";
    var runner = (${SCRIPT_PRELUDE})(host);
    var finish = runner.finish;
    var ext = runner.start.extension;
    runner.finish = function (setup) {
        if (typeof setup !== "function") {
            throw new TypeError("${SOURCE_FILE}: its default export is setup, a function: export default function setup({ ${COMMANDS} }) { ${COMMANDS}.${ADD}({ id, label, run }) }.");
        }
        var added = [], runs = {};
        var commands = {};
        commands[${JSON.stringify(ADD)}] = function (spec) {
            if (!spec || typeof spec !== "object") throw new TypeError("${COMMANDS}.${ADD} takes { id, label, key, args, run }.");
            if (typeof spec.id !== "string" || !/^[A-Za-z][A-Za-z0-9]*$/.test(spec.id)) throw new TypeError("${COMMANDS}.${ADD}: id is a word of letters and digits, starting with a letter, such as \\"packSheet\\".");
            if (typeof spec.label !== "string" || spec.label.trim().length === 0) throw new TypeError("${COMMANDS}.${ADD}: label is the name the person sees, such as \\"Pack sprite sheet\\".");
            if (typeof spec.run !== "function") throw new TypeError("${COMMANDS}.${ADD}: run is a function: run({ ${RUN_ARGS}, ${RUN_SELECTION} }) { ... }.");
            if (spec.key !== undefined && typeof spec.key !== "string") throw new TypeError("${COMMANDS}.${ADD}: key is text, such as \\"F5\\".");
            if (Object.prototype.hasOwnProperty.call(runs, spec.id)) throw new Error("${COMMANDS}.${ADD}: the id \\"" + spec.id + "\\" is added twice.");
            runs[spec.id] = spec.run;
            var record = { id: spec.id, label: spec.label.trim() };
            if (spec.key !== undefined) record.key = spec.key;
            if (spec.args !== undefined) record.args = spec.args;
            added.push(record);
        };
        var all = runner.names, names = {};
        ${SETUP_NAMES}.forEach(function (key) { names[key] = all[key]; });
        names[${JSON.stringify(COMMANDS)}] = commands;
        setup(names);
        if (ext.mode === "load") return finish({ commands: added });
        if (!Object.prototype.hasOwnProperty.call(runs, ext.command)) {
            throw new Error("setup added no command \\"" + ext.command + "\\"" + (added.length ? "; it added " + added.map(function (c) { return c.id; }).join(", ") : "") + ".");
        }
        var input = {};
        input[${JSON.stringify(RUN_ARGS)}] = ext.args;
        input[${JSON.stringify(RUN_SELECTION)}] = ext.selection.map(runner.node);
        return finish(runs[ext.command](input));
    };
    return runner;
})`
