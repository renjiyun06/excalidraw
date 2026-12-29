import { arrayToMap, getFontString } from "@excalidraw/common";
import { getCommonBounds, getLineWidth } from "@excalidraw/element";

import type { NonDeletedExcalidrawElement as Item } from "@excalidraw/element/types";

import { constructionSchedule } from "./geometry/model";

import type { Graph } from "./geometry/chord-geometry.mjs";
import type { Construction } from "./geometry/insert";
import type { Step, Take } from "./lesson";

type Box = ReturnType<typeof getCommonBounds>;
type Size = { width: number; height: number };
export type Camera = Size & { x: number; y: number; zoom: number };

function union(a: Box | undefined, b: Box): Box {
  return a
    ? [
        Math.min(a[0], b[0]),
        Math.min(a[1], b[1]),
        Math.max(a[2], b[2]),
        Math.max(a[3], b[3]),
      ]
    : b;
}

export function revealStep(el: Item, steps: Step[]) {
  const assigned = el.customData?.rewireStep;
  if (Number.isInteger(assigned)) {
    return assigned as number;
  }
  const first = steps.findIndex((s) => s.focus?.includes(el.id));
  return first >= 0 ? first : steps.length - 1;
}

// A spoken text reply can be one very tall element. Follow just the range
// being revealed, using the same non-whitespace character counts as Ink.
function textRanges(el: Extract<Item, { type: "text" }>, counts: number[]) {
  const boxes: (Box | undefined)[] = [];
  const lines = el.text.split("\n");
  const h = el.height / lines.length;
  const font = getFontString(el);
  let index = 0;
  let remaining = counts[0];
  lines.forEach((line, row) => {
    let end = 0;
    let left = el.x;
    const y = el.y + h * row;
    for (const char of line) {
      if (char.trim()) {
        remaining--;
      }
      end += char.length;
      if (!remaining || end === line.length) {
        const right = el.x + getLineWidth(line.slice(0, end), font);
        boxes[index] = union(boxes[index], [left, y, right, y + h]);
        left = right;
        if (!remaining) {
          remaining = counts[++index];
        }
      }
    }
  });
  return boxes;
}

// Treat overlapping strokes or a nearby label as part of the same figure.
// Compare with the opening step, so a long chain of neighbouring drawings
// cannot gradually pull the first camera across the board.
function sameFigure(first: Box, next: Box) {
  const gap = Math.max(
    first[0] - next[2],
    next[0] - first[2],
    first[1] - next[3],
    next[1] - first[3],
  );
  return gap <= 24;
}

// Work exclusively from the saved take. The editor may now contain a different
// drawing, and the original submission may span many unrelated work areas.
export function stepTargets(
  take: Take,
  turn: string,
  steps: Step[],
  additions: readonly Item[],
  counts: number[] | null,
  geometry?: Construction,
  prior?: Graph,
) {
  const before = arrayToMap(take.before.elements);
  const after = arrayToMap(take.after.elements);
  const targets: (Box | undefined)[] = steps.map(() => undefined);
  const include = (i: number, bounds: Box) => {
    if (i >= 0 && i < steps.length && bounds.every(Number.isFinite)) {
      targets[i] = union(targets[i], bounds);
    }
  };
  for (const item of additions) {
    if (counts && item.type === "text") {
      textRanges(item, counts).forEach((box, i) => box && include(i, box));
    } else {
      include(revealStep(item, steps), getCommonBounds([item], after));
    }
  }
  for (const item of after.values()) {
    if (item.customData?.rewireEmbedTurn === turn) {
      const at = steps.findIndex((step) => step.focus?.includes(item.id));
      include(Math.max(0, at), getCommonBounds([item], after));
    }
  }

  // Only this construction owns the local g1, g2, ... names. Include labels
  // and implicit dependencies at the very step where their strokes appear.
  const nodes = new Map<string, Box>();
  if (geometry) {
    const { when, targets } = constructionSchedule(
      geometry.graph,
      prior,
      steps,
    );
    for (const part of geometry.members) {
      const node = part.customData?.rewireNode;
      if (typeof node === "string" && part.opacity) {
        nodes.set(node, union(nodes.get(node), getCommonBounds([part], after)));
      }
    }
    for (const [key, box] of nodes) {
      const step = when.get(key) ?? -1;
      include(step, box);
      const node = targets.get(key);
      // Keep the departure, destination and pivot/axis in the same shot.
      // Otherwise a distant mirror image can move the camera before the fold.
      if (
        step >= 0 &&
        node &&
        ["rotation", "reflection", "translation", "dilation"].includes(
          node.type,
        )
      ) {
        for (const id of node.parents) {
          const reference = nodes.get(id);
          if (reference) {
            include(step, reference);
          }
        }
      }
    }
  }

  // Plan with the full figure, while Ink and Construction still reveal
  // only the strokes due at each speech step.
  type Figure = { first: Box; bounds: Box };
  const figures: (Figure | undefined)[] = [];
  steps.forEach((step, i) => {
    for (const key of step.focus ?? []) {
      const node = nodes.get(key);
      const el = after.get(key) ?? before.get(key);
      if (node) {
        include(i, node);
      } else if (el) {
        include(i, getCommonBounds([el], after.has(key) ? after : before));
      } else if (/^step:[1-9]\d?$/.test(key)) {
        // The session cannot know the browser-generated IDs of earlier ink.
        const j = Number(key.slice(5)) - 1;
        const previous = figures[j];
        if (j < i && previous) {
          include(i, previous.bounds);
        }
      }
    }
    const target = targets[i];
    const current = figures.at(-1);
    if (!target) {
      figures.push(current);
    } else if (!counts && current && sameFigure(current.first, target)) {
      current.bounds = union(current.bounds, target);
      figures.push(current);
    } else {
      figures.push({ first: target, bounds: target });
    }
  });
  if (targets.length && !figures.some(Boolean)) {
    // Old recordings can lack step references. Still start the player.
    targets[0] = getCommonBounds(geometry?.members ?? take.after.elements);
    return targets;
  }
  return figures.map((figure) => figure?.bounds);
}

// Every stop uses the editor's live zoom. A spoken pause keeps the
// previous centre, and an introduction starts with the first target.
export function planCameras(
  targets: (Box | undefined)[],
  size: Size,
  zoom: number,
) {
  const first = targets.find((box) => box !== undefined);
  if (!first) {
    return [];
  }
  const views = new Map<Box, Camera>();
  return targets.map((target) => {
    const bounds = target ?? first;
    const existing = views.get(bounds);
    if (existing) {
      return existing;
    }
    const [l, t, r, b] = bounds;
    const view = { ...size, zoom, x: (l + r) / 2, y: (t + b) / 2 };
    views.set(bounds, view);
    return view;
  });
}

export function cameraPath(from: Camera, to: Camera) {
  const dx = to.x - from.x;
  const dy = to.y - from.y;
  const { width, height, zoom } = to;
  const distance = Math.max(Math.abs(dx) / width, Math.abs(dy) / height) * zoom;
  const seconds = Math.min(1.85, 0.18 + 0.55 * Math.log2(1 + distance));
  // A single bounded backing bitmap covers intermediate board content.
  // Its resolution is independent of the on-screen transform.
  const corridor =
    distance > 0.15
      ? {
          x: from.x + dx / 2,
          y: from.y + dy / 2,
          width: width + Math.abs(dx) * zoom,
          height: height + Math.abs(dy) * zoom,
          zoom,
        }
      : undefined;
  return {
    from,
    corridor,
    seconds,
    distance,
    at(t: number) {
      if (t >= 1) {
        return to;
      }
      const p = t * t * (3 - 2 * t);
      return { ...to, x: from.x + dx * p, y: from.y + dy * p };
    },
  };
}
