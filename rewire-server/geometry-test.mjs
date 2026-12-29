// Run with Node 22.18 or later. No browser or server is needed.
import assert from "node:assert/strict";
import { JSDOM } from "jsdom";
import { Geometry } from "../excalidraw-app/rewire/geometry/chord-geometry.mjs";
import {
  sample,
  planGraph,
  types,
  normalize,
  replaySteps,
  diagram,
  home,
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
assert.equal(change(1).sample(0.5).values.get("g2").x, 4);

// Exercise the same time samples as both players, including mixed transforms
// and projections that are not valid static geometry (ellipses and polylines).
const demo = new Geometry();
const o = demo.add("point", [], { x: 0, y: 0 });
const p = demo.add("point", [], { x: 4, y: 0 });
const q = demo.add("point", [], { x: 0, y: 3 });
const side = demo.add("segment", [o, p]);
const axis = demo.add("line", [o, q]);
const circle = demo.add("circle", [p, o]);
const curve = demo.add("arc", [p, o], { sweep: -120 });
const source = demo.snapshot();
const turn = demo.add("rotation", [side, o], { angle: -270 });
const tip = demo.add("rotation", [p, o], { angle: -270 });
const other = demo.add("rotation", [q, o], { angle: -270 });
const link = demo.add("segment", [tip, other]);
const shift = demo.add("translation", [side, o, q]);
const scale = demo.add("dilation", [side, o], { factor: 3 });
const measure = demo.add("length", [scale]);
const mirror = demo.add("reflection", [p, axis]);
const disc = demo.add("reflection", [circle, axis]);
const edge = demo.add("reflection", [curve, axis]);
const collapse = demo.add("reflection", [side, axis]);
const target = demo.snapshot();
const manual = replaySteps(target);
assert.deepEqual(manual.find((s) => s.focus.includes(turn)).focus, [
  turn,
  tip,
  other,
  link,
]);
const phase = planGraph(target, source, [{ focus: [] }], home)(0);
const near = (x, y) => assert.ok(Math.abs(x - y) < 1e-8, x + " vs " + y);
const doc = new JSDOM().window.document;
const render = (t) => diagram(doc, phase.graph, home, phase.sample(t));
const beforeTurn = render(0);
assert.equal(beforeTurn.querySelector('[data-node="' + turn + '"]'), null);
const middle = phase.sample(0.5);
const at = (id) => middle.values.get(id);
near(at(turn).x2, -Math.SQRT2 * 2);
near(at(turn).y2, -Math.SQRT2 * 2);
near(at(link).x1, at(turn).x2);
near(at(link).y1, at(turn).y2);
near(Math.hypot(at(link).x1 - at(link).x2, at(link).y1 - at(link).y2), 5);
near(at(shift).y1, 1.5);
near(at(shift).y2, 1.5);
near(at(q).y, 3);
near(at(scale).x2, 8);
near(at(measure).value, 8);
near(at(mirror).x, 0);
assert.equal(at(disc).kind, "ellipse");
assert.equal(at(edge).kind, "polyline");
const svg = render(0.5);
assert.ok(svg.querySelector('[data-node="' + disc + '"] line'));
assert.ok(svg.querySelector('[data-node="' + collapse + '"] line'));
assert.ok(svg.querySelector('[data-node="' + edge + '"] polyline'));
assert.equal(svg.querySelectorAll("[data-rotation-guide]").length, 1);
assert.ok(render(0.25).querySelector("ellipse"));
assert.ok(!svg.outerHTML.match(/NaN|Infinity|undefined/));
assert.equal(render(1).querySelector("[data-rotation-guide]"), null);
assert.deepEqual(phase.sample(1).values, demo.evaluate());
assert.deepEqual(phase.sample(0.25, true).values, demo.evaluate());
assert.equal(render(0.5).outerHTML, svg.outerHTML);
assert.deepEqual(target, demo.snapshot());

// A second motion of the same object starts from its saved angle. A chain
// declared in one step waits for the preceding image to reach its target.
const revision = structuredClone(target);
revision.nodes.find((n) => n.id === turn).angle = -90;
const edited = planGraph(revision, target, [{ focus: [turn] }])(0);
near(edited.sample(0.5).values.get(turn).x2, -4);
const twice = demo.add("translation", [turn, o, q]);
const chain = planGraph(demo.snapshot(), source, [{ focus: [] }])(0);
assert.equal(chain.sample(0.25).parts.has(twice), false);
near(chain.sample(0.75).values.get(twice).y2, 5.5);
const combined = planGraph(target, undefined, [{ focus: [] }])(0);
assert.equal(combined.sample(0.1).parts.has(turn), false);
assert.equal(combined.sample(0.7).parts.get(turn), 1);
console.log(
  "Passed signed turns, linked sides, translation, scaling, folds, revision, replay, reduced motion and SVG projection.",
);
console.log(
  "Passed all geometry tools, linked motion, degeneracy, extension, intersection timing, frozen revisions and rewind.",
);
