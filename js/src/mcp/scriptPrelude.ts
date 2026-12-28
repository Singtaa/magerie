// What a build script sees (docs/design/3d-pipeline.md section 5): JS text
// that runs in the script's own context, never in the app's. It gets the one
// bridge function and builds the script API on it. Every member is a tool or
// an op that exists, under its own name; the host (runScript.ts) answers each
// call as JSON.
//
// Plain ES5-style text on purpose: it is evaluated as written, not bundled,
// so it uses nothing a build step would have to rewrite.

/** The script's parameters, in order. The names are the whole top level. */
export const SCRIPT_PARAMS = ["board", "picture", "exportImage", "save", "readFile", "args", "console", "writeFile", "listFolder", "pixels", "magerie", "stats"] as const

/** The file name the prelude's own frames carry in a stack. */
export const PRELUDE_NAME = "<magerie run>"

/** Evaluates to `(host) => runner`. A function-body script: `runner(body)`
 *  calls the script's function and returns `{ value }` as JSON. A module
 *  script: `runner.install()` puts its names on the global object (every
 *  module the script imports sees them too), and `runner.finish(value)`
 *  makes the same JSON of its default export. */
export const SCRIPT_PRELUDE = `(function (host) {
    "use strict";
    // One call to the app: the payload as JSON and, for a call that moves
    // bytes, an ArrayBuffer or a typed array (copied once, natively). The
    // answer is { value, bytes }: bytes an ArrayBuffer when the app sent
    // some, else null.
    function askBytes(kind, payload, bytes) {
        var json = JSON.stringify(payload === undefined ? null : payload);
        var answer = bytes === undefined ? host(kind, json) : host(kind, json, bytes);
        var text = typeof answer === "string" ? answer : answer.json;
        var out = JSON.parse(text);
        if (!out.ok) throw new Error(out.error);
        return { value: out.value, bytes: typeof answer === "string" ? null : answer.bytes };
    }
    function ask(kind, payload, bytes) {
        return askBytes(kind, payload, bytes).value;
    }
    var start = ask("start");
    // A tool's bytes travel beside its JSON: the host puts them in
    // args[bytesArg] as an ArrayBuffer.
    function tool(name, args, bytes, bytesArg) {
        if (bytes === undefined) return ask("tool", { name: name, args: args });
        return ask("tool", { name: name, args: args, bytesArg: bytesArg }, bytes);
    }
    function graph(action) {
        return tool("graph_action", { actions: [action] }).results[0];
    }
    function idOf(node, what) {
        if (node && typeof node.id === "string") return node.id;
        if (typeof node === "string" && node.length > 0) return node;
        throw new TypeError(what + " takes a node (what board.add returns) or a node id.");
    }
    // A node, or one output of it: a multi-output op's member ([node, port],
    // channelSplit's .r) names its port; port is the caller's option.
    function outputOf(of, what, port) {
        if (Array.isArray(of) && of.length === 2 && typeof of[1] === "string") {
            if (port !== undefined && port !== of[1]) throw new TypeError(what + ": the member is port " + of[1] + " and port says " + port + ": give one of them.");
            return { id: idOf(of[0], what), port: of[1] };
        }
        return { id: idOf(of, what), port: port };
    }

    function Mesh(nodeId) {
        Object.defineProperty(this, "nodeId", { value: nodeId });
    }
    // A shell by rule: rule (and liftRule) is a function of a place.
    // It becomes the attribute a vertex, and where the cut crosses between
    // two vertices is found on the rule itself, halving 12 times, so the
    // shell's edge sits on the rule's line however coarse the mesh.
    function shellRules(mesh, one) {
        var rule = one.rule, liftRule = one.liftRule;
        delete one.rule;
        delete one.liftRule;
        if (rule === undefined && liftRule === undefined) return;
        if ((rule !== undefined && typeof rule !== "function") || (liftRule !== undefined && typeof liftRule !== "function")) throw new TypeError("mesh.shell: rule and liftRule are functions of a place [x, y, z].");
        var el = mesh.elements(), ids = el.verts.map(function (v) { return v.id; });
        var number = function (fn, p, name) {
            var x = Number(fn(p));
            if (!isFinite(x)) throw new TypeError("mesh.shell: " + name + " gave no number at [" + p.join(", ") + "].");
            return x;
        };
        if (liftRule) {
            if (one.liftBy === undefined) one.liftBy = "shell-lift";
            mesh.attribute({ name: one.liftBy, verts: ids, values: el.verts.map(function (v) { return number(liftRule, v.co, "liftRule"); }) });
        }
        if (!rule) return;
        if (one.by === undefined) one.by = "shell";
        var at = one.at === undefined ? 0.5 : one.at, sign = one.keep === "below" ? -1 : 1;
        var value = {}, place = {};
        el.verts.forEach(function (v) { place[v.id] = v.co; value[v.id] = number(rule, v.co, "rule"); });
        mesh.attribute({ name: one.by, verts: ids, values: ids.map(function (id) { return value[id]; }) });
        var only = Array.isArray(one.faces) ? {} : null;
        if (only) one.faces.forEach(function (id) { only[id] = true; });
        var seen = {}, crossings = [];
        var pair = function (a, b) {
            var key = a < b ? a + ":" + b : b + ":" + a;
            if (seen[key]) return;
            seen[key] = true;
            var da = sign * (value[a] - at), db = sign * (value[b] - at);
            if ((da >= 0) === (db >= 0)) return;
            // From the kept end (0) to the dropped end (1).
            var k = da >= 0 ? a : b, d = da >= 0 ? b : a, lo = 0, hi = 1, pk = place[k], pd = place[d];
            for (var i = 0; i < 12; i++) {
                var t = (lo + hi) / 2;
                var inside = sign * (number(rule, [pk[0] + (pd[0] - pk[0]) * t, pk[1] + (pd[1] - pk[1]) * t, pk[2] + (pd[2] - pk[2]) * t], "rule") - at) >= 0;
                if (inside) lo = t; else hi = t;
            }
            crossings.push([k, d, (lo + hi) / 2]);
        };
        el.faces.forEach(function (f) {
            if (only && !only[f.id]) return;
            var n = f.verts.length;
            for (var i = 0; i < n; i++) pair(f.verts[i], f.verts[(i + 1) % n]);
            // The cut runs through a face as triangles fanned from its first corner.
            for (var j = 2; j + 1 < n; j++) pair(f.verts[0], f.verts[j]);
        });
        one.crossings = crossings;
    }
    start.meshOps.forEach(function (op) {
        Mesh.prototype[op] = function (record) {
            var one = { op: op };
            if (record) for (var key in record) if (key !== "op") one[key] = record[key];
            // A join's piece or an attached part may be given as the node itself.
            if ((op === "join" || op === "attachPart") && one.from && typeof one.from.id === "string") one.from = one.from.id;
            if (op === "shell") shellRules(this, one);
            var out = tool("mesh", { nodeId: this.nodeId, ops: [one] });
            out.op = op;
            return out;
        };
    });
    Mesh.prototype.info = function () {
        return ask("read", "mesh/" + this.nodeId);
    };
    Mesh.prototype.elements = function () {
        return ask("read", "mesh/" + this.nodeId + "?full").elements;
    };
    Mesh.prototype.check = function (at) {
        var query = "?check";
        if (at && at.symmetry) query += "&symmetry=" + at.symmetry;
        if (at && at.hidden) query += "&hidden=true";
        var out = ask("read", "mesh/" + this.nodeId + query);
        if (out && out.error) throw new Error(out.error);
        return out;
    };
    // Bulk reads cross as lists of numbers and are typed arrays to the script.
    function floats(list) { return new Float32Array(list); }
    Mesh.prototype.arrays = function () {
        var a = ask("read", "mesh/" + this.nodeId + "?arrays");
        var out = { ids: new Uint32Array(a.ids), positions: floats(a.positions), attributes: {}, triangles: new Uint32Array(a.triangles), triangleFaces: new Uint32Array(a.triangleFaces), triangleParts: new Uint16Array(a.triangleParts) };
        if (a.joints) { out.joints = new Uint16Array(a.joints); out.weights = floats(a.weights); }
        for (var name in a.attributes) out.attributes[name] = floats(a.attributes[name]);
        return out;
    };
    Mesh.prototype.posed = function (at) {
        var query = "?posed";
        if (at && at.clip !== undefined && at.clip !== null) {
            if (typeof at.clip !== "string" || !at.clip.length) throw new TypeError("mesh.posed: clip is a clip's name.");
            query += "&clip=" + encodeURIComponent(at.clip);
        }
        if (at && at.frame !== undefined) {
            if (at.time !== undefined || !Number.isSafeInteger(at.frame) || at.frame < 0) throw new TypeError("mesh.posed: pass a zero-based frame index or a time.");
            query += "&frame=" + at.frame;
        } else if (at && at.time !== undefined) {
            if (typeof at.time !== "number" || !isFinite(at.time)) throw new TypeError("mesh.posed: time is seconds, a number.");
            query += "&time=" + at.time;
        }
        var p = ask("read", "mesh/" + this.nodeId + query);
        if (p && p.error) throw new Error(p.error);
        return { positions: floats(p.positions), joints: floats(p.joints) };
    };

    Mesh.prototype.bake = function (options) {
        var o = options || {};
        var query = "?bake";
        if (o.maps !== undefined) {
            if (!Array.isArray(o.maps) || !o.maps.every(function (m) { return /^[a-z]+$/.test(String(m)); })) throw new TypeError("mesh.bake: maps is a list of map names.");
            query += "&maps=" + o.maps.join(",");
        }
        ["size", "bleed", "samples", "distance"].forEach(function (key) {
            if (o[key] === undefined) return;
            if (typeof o[key] !== "number" || !isFinite(o[key])) throw new TypeError("mesh.bake: " + key + " is a number.");
            query += "&" + key + "=" + o[key];
        });
        // The maps come as one buffer; b.maps says where each sits in it.
        var r = askBytes("read", "mesh/" + this.nodeId + query), b = r.value;
        var out = { size: b.size, triangles: b.triangles, islands: b.islands };
        for (var name in b.maps) out[name] = new Float32Array(r.bytes, b.maps[name][0], b.maps[name][1] / 4);
        return out;
    };

    function Node(id, type, name, direction) {
        this.id = id;
        this.type = type;
        if (name !== undefined) this.name = name;
        if (direction !== undefined) this.direction = direction;
        if (type === "mesh") this.mesh = new Mesh(id);
    }
    function found(n) {
        return new Node(n.id, n.type, n.name, n.direction);
    }
    // An exported proxy's way: "in" or "out"; undefined asks for any node.
    function directionOf(options, what) {
        if (options === undefined) return undefined;
        if (typeof options !== "object" || options === null) throw new TypeError(what + " takes its filter as an object.");
        var d = options.direction;
        if (d === undefined) return undefined;
        if (d !== "in" && d !== "out") throw new TypeError(what + ": direction is \\"in\\" or \\"out\\", not " + JSON.stringify(d) + ".");
        return d;
    }
    Node.prototype.set = function (params) {
        graph({ action: "setParams", nodeId: this.id, params: params });
        return this;
    };
    Node.prototype.layer = function (op) {
        graph({ action: "layerAction", nodeId: this.id, op: op });
        return this;
    };
    Node.prototype.get = function () {
        return ask("read", "node/" + this.id).params;
    };

    function end(of, side, what) {
        if (Array.isArray(of)) return { node: idOf(of[0], what), port: String(of[1]) };
        var id = idOf(of, what);
        var ports = ask("read", "node/" + id)[side];
        if (!ports || ports.length === 0) {
            throw new Error("Node " + id + " has no " + (side === "outputs" ? "output" : "input") + " port to connect.");
        }
        return { node: id, port: ports[0].id };
    }

    var board = {
        add: function (type, params) {
            var own = {};
            var label;
            var position;
            if (params) {
                for (var key in params) {
                    if (key === "name") label = params[key];
                    // A place is { x, y }; a number is the node's own param
                    // of that name (Histogram Scan's position).
                    else if (key === "position" && params[key] !== null && typeof params[key] === "object") position = params[key];
                    else own[key] = params[key];
                }
            }
            var action = { action: "addNode", type: type, position: position || ask("place") || undefined, params: own };
            if (label !== undefined) action.label = String(label);
            return new Node(graph(action).id, type, label);
        },
        // The nodes already on the board, at the level the script edits.
        node: function (idOrName, options) {
            if (typeof idOrName !== "string" || idOrName.length === 0) throw new TypeError("board.node takes a node's id or its name.");
            var direction = directionOf(options, "board.node");
            var all = ask("nodes");
            var byId = all.filter(function (n) { return n.id === idOrName; });
            if (byId.length === 1) return found(byId[0]);
            var named = all.filter(function (n) { return n.name === idOrName && (direction === undefined || n.direction === direction); });
            if (named.length === 1) return found(named[0]);
            var facing = function (d) { return named.filter(function (n) { return n.direction === d; }).length; };
            if (named.length === 2 && direction === undefined && facing("in") === 1 && facing("out") === 1) {
                throw new Error("2 nodes are named \\"" + idOrName + "\\": one input, one output. Pass { direction: \\"in\\" } or an id.");
            }
            if (named.length > 1) throw new Error(named.length + " nodes are named \\"" + idOrName + "\\": " + named.map(function (n) { return n.id; }).join(", ") + ". Pass one's id.");
            var names = all.map(function (n) { return n.name ? "\\"" + n.name + "\\" (" + n.id + ")" : n.id; });
            throw new Error("No node is named or has the id \\"" + idOrName + "\\". On the board: " + (names.length ? names.join(", ") : "no nodes") + ".");
        },
        nodes: function (filter) {
            var f = filter || {};
            var direction = directionOf(f, "board.nodes");
            return ask("nodes").filter(function (n) {
                return (f.type === undefined || n.type === f.type) && (f.name === undefined || n.name === f.name) &&
                    (direction === undefined || n.direction === direction);
            }).map(found);
        },
        addPicture: function (picture) {
            var p = picture || {};
            var width = p.width !== undefined ? p.width : p.size, height = p.height !== undefined ? p.height : p.size;
            if (!(p.rgba instanceof Uint8Array) && !(p.rgba instanceof Uint8ClampedArray)) throw new TypeError("board.addPicture: rgba is a Uint8Array, 4 bytes a pixel.");
            var args = { width: width, height: height, position: p.position || ask("place") || undefined };
            if (p.name !== undefined) args.label = String(p.name);
            return new Node(tool("add_picture", args, p.rgba, "rgba").nodeId, "image", args.label);
        },
        connect: function (from, to) {
            var a = end(from, "outputs", "board.connect");
            var b = end(to, "inputs", "board.connect");
            graph({ action: "addConnection", fromNode: a.node, fromPort: a.port, toNode: b.node, toPort: b.port });
        }
    };
    // The board's Working Size, "Full", "Half", "Quarter" or "Eighth": every
    // picture is made at that share of its size; exportImage writes at Full.
    Object.defineProperty(board, "workingSize", {
        enumerable: true,
        get: function () { return tool("working_size", {}).size; },
        set: function (size) { tool("working_size", { size: String(size) }); }
    });

    // magerie.ops / magerie.generators: the JavaScript node's calls, spelled
    // the same, each making its node here and wiring it. A node, or
    // [node, port], stands where the JS node takes an image.
    function opArg(a, what) {
        if (a instanceof Node || (Array.isArray(a) && a.length === 2 && a[0] instanceof Node)) {
            var e = end(a, "outputs", what);
            return { $node: e.node, $port: e.port };
        }
        return a;
    }
    var magerie = { ops: {}, generators: {} };
    start.ops.forEach(function (op) {
        var what = "magerie." + op.namespace + "." + op.name;
        magerie[op.namespace][op.name] = function () {
            var args = [];
            for (var i = 0; i < arguments.length; i++) {
                var a = arguments[i];
                if (a !== null && typeof a === "object" && !(a instanceof Node) && !Array.isArray(a)) {
                    var o = {};
                    for (var k in a) o[k] = opArg(a[k], what);
                    args.push(o);
                } else args.push(opArg(a, what));
            }
            var made = ask("op", { name: op.name, namespace: op.namespace, args: args });
            var node = new Node(made.id, made.type);
            if (!op.outputs) return node;
            if (!op.withMembers) {
                var record = {};
                op.outputs.forEach(function (o) { record[o[0]] = [node, o[1]]; });
                return record;
            }
            // The node itself, each output a member (sdfShape's .image, .sdf),
            // left out of its JSON so it logs as a node.
            op.outputs.forEach(function (o) { Object.defineProperty(node, o[0], { value: [node, o[1]], enumerable: false }); });
            return node;
        };
    });
    // A name neither has is refused with the names it has, not a bare
    // "not a function" (a guess at a node's name is the usual slip).
    ["ops", "generators"].forEach(function (space) {
        var table = magerie[space];
        magerie[space] = new Proxy(table, {
            get: function (t, key) {
                if (typeof key !== "string" || key in t || key === "toJSON" || key === "then") return t[key];
                throw new TypeError("magerie." + space + " has no " + key + ": its names are " + Object.keys(t).join(", ") + ".");
            }
        });
    });

    function picture(node, options) {
        var o = options || {};
        var at = outputOf(node, "picture", o.port);
        var args = { nodeId: at.id };
        if (at.port !== undefined) args.portId = at.port;
        if (o.view !== undefined) args.view = o.view;
        if (o.wire !== undefined) args.wire = o.wire;
        if (o.checker !== undefined) args.checker = o.checker;
        if (o.oversample !== undefined) args.oversample = o.oversample;
        if (o.clip !== undefined) args.clip = o.clip;
        if (o.light !== undefined) args.light = o.light;
        if (o.size !== undefined) args.size = o.size;
        if (o.time !== undefined) args.time = o.time;
        if (o.file !== undefined) args.filePath = o.file;
        return tool("picture", args);
    }
    picture.sheet = function (sheet) {
        var s = sheet || {};
        var views = s.views, labels = s.labels || [];
        var name = function (v) { return typeof v === "string" ? v : ""; };
        var cell = function (c) {
            if (c === null || c === undefined) return null;
            var out = {};
            for (var k in c) if (k !== "node" && k !== "port") out[k] = c[k];
            // A picture file's cell: the host reads it.
            if (c.node === undefined && c.file !== undefined) return out;
            var at = outputOf(c.node, "picture.sheet", c.port);
            out.nodeId = at.id;
            if (at.port !== undefined) out.portId = at.port;
            return out;
        };
        var rows;
        if (Array.isArray(s.cells)) {
            rows = s.cells.map(function (row) { return (Array.isArray(row) ? row : [row]).map(cell); });
        } else {
            // A row a node, a column a view. With no views, a cell a node:
            // a mesh from iso, a picture as it is.
            rows = (s.nodes || []).map(function (node, r) {
                return (views || [undefined]).map(function (view) {
                    var label = [labels[r] !== undefined ? String(labels[r]) : "", name(view)].filter(Boolean).join(" ");
                    var c;
                    if (isFile(node)) {
                        c = { file: node.file };
                    } else {
                        var at = outputOf(node, "picture.sheet");
                        c = { nodeId: at.id };
                        if (at.port !== undefined) c.portId = at.port;
                    }
                    if (view !== undefined) c.view = view;
                    if (label) c.label = label;
                    if (s.oversample !== undefined) c.oversample = s.oversample;
                    if (s.wire !== undefined) c.wire = s.wire;
                    if (s.checker !== undefined) c.checker = s.checker;
                    if (s.crop !== undefined) c.crop = s.crop;
                    if (s.zoom !== undefined) c.zoom = s.zoom;
                    return c;
                });
            });
        }
        var args = { cells: rows };
        if (s.size !== undefined) args.size = s.size;
        if (s.gap !== undefined) args.gap = s.gap;
        if (s.background !== undefined) args.background = s.background;
        if (s.labelAlign !== undefined) args.labelAlign = s.labelAlign;
        if (s.blind !== undefined) args.blind = s.blind;
        if (s.seed !== undefined) args.seed = s.seed;
        if (s.file !== undefined) args.filePath = s.file;
        return tool("picture_sheet", args);
    };
    function exportImage(node, file, options) {
        var o = options || {};
        if (node !== null && typeof node === "object" && typeof node.id !== "string" && "rgba" in node) {
            if (!(node.rgba instanceof Uint8Array) && !(node.rgba instanceof Uint8ClampedArray)) throw new TypeError("exportImage({ width, height, rgba }, file): rgba is a Uint8Array, 4 straight bytes a pixel.");
            var px = { width: node.width, height: node.height, filePath: file };
            ["format", "quality", "colorSpace"].forEach(function (k) { if (o[k] !== undefined) px[k] = o[k]; });
            return tool("export_image", px, node.rgba, "rgba");
        }
        var args = { nodeId: idOf(node, "exportImage"), filePath: file };
        if (o.format !== undefined) args.format = o.format;
        if (o.quality !== undefined) args.quality = o.quality;
        return tool("export_image", args);
    }
    function save(file) {
        return tool("save_document", file === undefined ? {} : { filePath: file });
    }

    // A node's picture as straight RGBA, 4 bytes a pixel, row 0 the top.
    function pixels(node, options) {
        var o = options || {};
        var args;
        if (node !== null && typeof node === "object" && typeof node.id !== "string" && "file" in node) {
            // A picture file, read as it stores it: no size, port or view.
            if (Object.keys(node).length !== 1 || Object.keys(o).length > 0) throw new TypeError("pixels({ file }) reads the file as it stores it, whole: it takes no other key and no options.");
            args = { file: node.file };
        } else {
            var at = outputOf(node, "pixels", o.port);
            args = { nodeId: at.id };
            if (at.port !== undefined) args.portId = at.port;
        }
        ["size", "view", "wire", "checker", "oversample", "clip", "time"].forEach(function (k) { if (o[k] !== undefined) args[k] = o[k]; });
        var r = askBytes("pixels", args), v = r.value;
        return { width: v.width, height: v.height, format: v.format, colorSpace: v.colorSpace, rgba: r.bytes ? new Uint8Array(r.bytes) : new Uint8Array(0) };
    }
    // A picture's numbers, for a check without looking: its covered part's
    // mean colour, hue and saturation, the spread of its values (luma, 0 to
    // 1), how much of it is covered, and how far its opposite edges differ (0
    // tiles cleanly). The checks (stats, compare, edges) measure in the app,
    // on the CPU (core/imaging/PictureMeasure.h): the pixels never come into
    // the script. Each reads inside a mask (a picture, or a channel rule like
    // "r > 1.25*g"), a box, named regions, and bands of rows or columns.
    var READ_KEYS = ["size", "port", "view", "oversample", "clip", "wire", "checker", "time"];
    var WHERE_KEYS = ["mask", "box", "regions", "rows", "columns"];
    function isFile(of) {
        return of !== null && typeof of === "object" && !Array.isArray(of) && typeof of.id !== "string" && "file" in of;
    }
    function sourceOf(of, what, port) {
        if (isFile(of)) {
            if (Object.keys(of).length !== 1 || typeof of.file !== "string") throw new TypeError(what + ": a picture file is { file: path }.");
            return { file: of.file };
        }
        var at = outputOf(of, what, port);
        var src = { nodeId: at.id };
        if (at.port !== undefined) src.portId = at.port;
        return src;
    }
    function boxOf(box, what) {
        if (box === null || typeof box !== "object" || ["x", "y", "width", "height"].some(function (k) { return typeof box[k] !== "number"; })) {
            throw new TypeError(what + ": a box is { x, y, width, height } in pixels.");
        }
        return [box.x, box.y, box.width, box.height];
    }
    // A selection: { mask, box } as the app reads it; mask pictures are
    // added to masks and named by their place.
    function selectionOf(where, what, masks) {
        var sel = {};
        if (where.mask !== undefined) {
            if (typeof where.mask === "string") sel.rule = where.mask;
            else { masks.push(sourceOf(where.mask, what + " mask")); sel.picture = masks.length + 1; }
        }
        if (where.box !== undefined) sel.box = boxOf(where.box, what);
        return sel;
    }
    function measure(check, what, sources, options, extra) {
        var o = options === undefined ? {} : options;
        if (o === null || typeof o !== "object") throw new TypeError(what + "'s options are an object.");
        var read = {}, request = {}, masks = [];
        var known = READ_KEYS.concat(WHERE_KEYS, extra);
        Object.keys(o).forEach(function (k) {
            if (known.indexOf(k) < 0) throw new TypeError(what + " takes no option " + k + ": its options are " + known.join(", ") + ".");
        });
        READ_KEYS.forEach(function (k) { if (o[k] !== undefined && k !== "port") read[k] = o[k]; });
        var files = sources.filter(isFile).length;
        if (files > 0 && Object.keys(read).length > 0) throw new TypeError(what + " of a picture file reads it whole: " + Object.keys(read).join(", ") + " is for a node.");
        if (files === 0 && read.size === undefined) read.size = 256;
        var src = sources.map(function (s) { return sourceOf(s, what, o.port); });
        var top = selectionOf(o, what, masks);
        if (Object.keys(top).length > 0) request.mask = top;
        if (o.regions !== undefined) {
            if (o.regions === null || typeof o.regions !== "object" || Array.isArray(o.regions)) throw new TypeError(what + ": regions is { name: { mask, box } }.");
            request.regions = Object.keys(o.regions).map(function (name) {
                var r = o.regions[name];
                if (r === null || typeof r !== "object") throw new TypeError(what + ": region " + name + " is { mask, box }.");
                Object.keys(r).forEach(function (k) { if (k !== "mask" && k !== "box") throw new TypeError(what + ": region " + name + " takes mask and box, not " + k + "."); });
                var sel = selectionOf(r, what + " region " + name, masks);
                sel.name = name;
                return sel;
            });
        }
        ["rows", "columns"].concat(extra).forEach(function (k) { if (o[k] !== undefined) request[k] = o[k]; });
        return ask("measure", { check: check, source: src[0], other: src[1], read: read, masks: masks, request: request });
    }
    function stats(node, options) {
        return measure("stats", "stats", [node], options, []);
    }
    // picture.compare and picture.edges, beside picture.sheet: no new top
    // level names, since a script's own \`const { edges } = m.elements()\`
    // would collide with one.
    // Where two pictures differ: the share of pixels whose largest channel
    // step is over threshold, the mean and largest step, the luma shift (b
    // minus a) and the box round the change; per region and band too.
    picture.compare = function (a, b, options) {
        if (b === undefined) throw new TypeError("picture.compare takes two pictures: picture.compare(a, b, options).");
        return measure("compare", "picture.compare", [a, b], options, ["threshold"]);
    };
    // Hard edges, steps, streaks along rows or columns, flat patches and
    // blotches inside a mask: a game's judge's hfedge measures.
    picture.edges = function (node, options) {
        return measure("edges", "picture.edges", [node], options, ["erode", "stretch", "hard", "contrast", "flatStd"]);
    };
    function readFile(file, options) {
        if (options === undefined) return ask("file", file);
        var keys = options !== null && typeof options === "object" ? Object.keys(options) : null;
        if (!keys || keys.some(function (k) { return k !== "bytes"; }) || (options.bytes !== undefined && typeof options.bytes !== "boolean")) {
            throw new TypeError("readFile(path, options): options is { bytes: true }, for the file's bytes as a Uint8Array.");
        }
        if (options.bytes !== true) return ask("file", file);
        var r = askBytes("file", { file: file, bytes: true });
        return r.bytes ? new Uint8Array(r.bytes) : new Uint8Array(0);
    }
    function listFolder(folder) {
        return ask("list", folder === undefined ? "" : folder);
    }
    function writeFile(file, text) {
        if (typeof text !== "string") throw new TypeError("writeFile(file, text): text is a string. JSON.stringify an object first.");
        return ask("write", { file: file, text: text });
    }

    function words(list) {
        var out = [];
        for (var i = 0; i < list.length; i++) {
            var v = list[i];
            if (typeof v === "string") { out.push(v); continue; }
            var text;
            try { text = JSON.stringify(v); } catch (e) { text = undefined; }
            out.push(text === undefined ? String(v) : text);
        }
        return out.join(" ");
    }
    var console = {};
    ["log", "warn", "error"].forEach(function (level) {
        console[level] = function () { ask("log", { level: level, text: words(arguments) }); };
    });

    function finish(value) {
        return JSON.stringify({ value: value === undefined ? null : value });
    }
    var runner = function (body) {
        return finish(body(board, picture, exportImage, save, readFile, start.args, console, writeFile, listFolder, pixels, magerie, stats));
    };
    function names() {
        return { board: board, picture: picture, exportImage: exportImage, save: save, readFile: readFile, args: start.args, console: console, writeFile: writeFile, listFolder: listFolder, pixels: pixels, magerie: magerie, stats: stats };
    }
    runner.install = function () {
        var g = Function("return this")();
        var all = names();
        for (var key in all) Object.defineProperty(g, key, { value: all[key], writable: false, enumerable: false, configurable: false });
    };
    runner.finish = finish;
    // For a prelude built on this one (js/src/extensions): the names, a node
    // from its record ({ id, type, name }), and the start answer.
    runner.names = names();
    runner.node = found;
    runner.start = start;
    return runner;
})`
