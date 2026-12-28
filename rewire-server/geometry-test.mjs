// Run with Node 22.18 or later. No browser or server is needed.
import assert from "node:assert/strict";
import { Geometry } from "../excalidraw-app/rewire/geometry/chord-geometry.mjs";
import {
  sample,
  planGraph,
  types,
  normalize,
} from "../excalidraw-app/rewire/geometry/model.ts";

const g = new Geometry();
const a = g.add("point", [], { x: 0, y: 0 }),
  b = g.add("point", [], { x: 6, y: 0 }),
  c = g.add("point", [], { x: 2, y: 3 });
const ab = g.add("segment", [a, b]),
  ac = g.add("segment", [a, c]);
const bc = g.add("line", [b, c]);
const arc = g.add("arc", [a, c], { sweep: 120 });
const circ = g.add("circle", [a, b]);
const compass = g.add("compass", [c, ab]);
const i = g.add("intersection", [circ, compass]);
const mid = g.add("midpoint", [a, b]);
g.add("extension", [ab, b]);
g.add("parallel", [c, ab]);
g.add("perpendicular", [c, ab]);
const h = g.add("foot", [c, ab]);
const angle = g.add("angle", [b, a, c]);
g.add("rightAngle", [a, h, c]);
g.add("equalAngles", [a, b, c, a, c, b]);
g.add("arrows", [ac]);
g.add("ticks", [ab]);
const length = g.add("length", [ab]);
const ratio = g.add("ratio", [ac, ab]);
const reflected = g.add("reflection", [c, ab]);
const rotated = g.add("rotation", [b, a], { angle: 90 });
const enlarged = g.add("dilation", [c, a], { factor: 3 });
const moved = g.add("translation", [c, a, b]);
const values = g.evaluate();
assert.deepEqual(
  [...new Set(g.nodes.map((n) => n.type))].sort(),
  Object.keys(types).sort(),
);
for (const key of [i, bc, angle, arc, ratio, ...values.keys()])
  assert.ok(values.get(key), key);
assert.equal(values.get(length).value, 6);
assert.equal(values.get(rotated).y, 6);
assert.equal(values.get(reflected).y, -3);
assert.equal(values.get(enlarged).y, 9);
assert.equal(values.get(moved).x, 8);
assert.equal(values.get(mid).x, 3);
assert.equal(values.get(h).extensionFrom, null);
g.movePoint(c, 8, 3);
assert.deepEqual(g.evaluate().get(h).extensionFrom, [6, 0]);
g.movePoint(b, 0, 0);
assert.equal(g.evaluate().get(length), null);
g.movePoint(b, 8, 0);
assert.equal(g.evaluate().get(length).value, 8);
assert.deepEqual(normalize(g.snapshot()), g.snapshot());
const graph = sample("bisector");
const plan = planGraph(graph, undefined, [
  { focus: ["g1", "g2", "g3"] },
  { focus: ["g4", "g5", "g6", "g7"] },
  { focus: ["g8", "g9", "g10"] },
]);
assert.equal(plan(0).progress(1).has("g4"), false);
const arcs = plan(1);
const intersections = (t) =>
  [...arcs.progress(t)].filter(([id, p]) => ["g6", "g7"].includes(id) && p > 0)
    .length;
assert.equal(intersections(0.15), 0);
assert.equal(intersections(0.5), 1);
assert.equal(intersections(0.93), 2);
assert.equal(arcs.progress(1).has("g8"), false);
assert.equal(plan(2).progress(1).get("g8"), 1);
const amended = new Geometry().load(graph);
amended.movePoint("g2", 5, 0);
const change = planGraph(amended.snapshot(), graph, [
  { focus: ["g1"] },
  { focus: ["g2"] },
]);
assert.equal(change(0).graph.nodes[1].x, 3);
assert.equal(change(1).graph.nodes[1].x, 5);
assert.equal(change(0).graph.nodes[1].x, 3);
assert.equal(graph.nodes[1].x, 3);
console.log(
  "Passed all geometry tools, linked motion, degeneracy, extension, intersection timing, frozen revisions and rewind.",
);
