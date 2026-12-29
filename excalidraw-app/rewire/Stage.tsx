import {
  memo,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { arrayToMap } from "@excalidraw/common";
import { getCommonBounds } from "@excalidraw/element";
import { exportScene } from "@excalidraw/excalidraw";
import { useExcalidrawAppState } from "@excalidraw/excalidraw/components/App.context";

import type { NonDeletedExcalidrawElement } from "@excalidraw/element/types";

import { EmbedDocument } from "./EmbedDocument";
import { getContent } from "./embed";
import { aperture, clipStyle } from "./embedGeometry";
import { diagram, planGraph } from "./geometry/model";
import { constructions } from "./geometry/insert";
import {
  cameraPath,
  planCameras,
  revealStep,
  stepTargets,
} from "./replayCamera";

import type { Camera } from "./replayCamera";
import type { Plane } from "./geometry/insert";

import type { Graph } from "./geometry/chord-geometry.mjs";
import type { Step, Take } from "./lesson";

type Elements = readonly NonDeletedExcalidrawElement[];
const box = (e: Elements) => getCommonBounds(e, arrayToMap(e));
const place = ([l, t, r, b]: readonly number[]) => ({
  left: l - 4,
  top: t - 4,
  width: r - l + 8,
  height: b - t + 8,
});

// The replay is a read-only rendering. Do not call updateScene, including
// when seeking backwards or when the user's working copy has since changed.
const Original = memo(
  ({
    items,
    take,
    camera,
    ready,
  }: {
    items: Elements;
    take: Take;
    camera: Camera;
    ready: (ok: boolean) => void;
  }) => {
    const host = useRef<HTMLDivElement>(null);
    useEffect(() => {
      if (!items.length) {
        ready(true);
        return;
      }
      // Export the region at display resolution, not a miniature of the
      // infinite board. Overscan leaves some context during small pans.
      let alive = true;
      const width = Math.ceil((camera.width * 1.2) / camera.zoom);
      const height = Math.ceil((camera.height * 1.2) / camera.zoom);
      const x = Math.floor(camera.x - width / 2);
      const y = Math.floor(camera.y - height / 2);
      void exportScene({
        type: "canvas",
        data: { elements: items, files: take.files },
        config: {
          x,
          y,
          width,
          height,
          fit: "none",
          padding: 0,
          scale: Math.min(camera.zoom * 1.6, 2900 / Math.max(width, height)),
          canvasBackgroundColor: take.before.background,
        },
      })
        .then((pic) => {
          if (!alive || !host.current) {
            return;
          }
          // All patches are positioned in the original scene coordinates.
          Object.assign(host.current.style, {
            left: `${x}px`,
            top: `${y}px`,
            width: `${width}px`,
            height: `${height}px`,
          });
          host.current.replaceChildren(pic);
          ready(true);
        })
        .catch(() => {
          if (alive) {
            ready(false);
          }
        });
      return () => {
        alive = false;
      };
    }, [items, take, camera, ready]);
    return <div className="rw-stage-base" ref={host} />;
  },
);

const transform = ({ x, y, zoom }: Camera) =>
  `scale(${zoom}) translate(${-x}px, ${-y}px)`;

const patchKey = ({ x, y, zoom, width, height }: Camera) =>
  [x, y, zoom, width, height].join("/");

function useCameraMotion(
  camera: Camera | undefined,
  index: number,
  time: number,
  duration: number,
  scrollX: number,
  scrollY: number,
) {
  const paper = useRef<HTMLDivElement>(null);
  const displayed = useRef<{ index: number; view?: Camera } | null>(null);
  // A skip during motion starts at what the viewer can actually see. Keep
  // the same path when pausing, scrubbing or changing the playback rate.
  const path = useMemo(() => {
    const last = displayed.current;
    const win = paper.current?.ownerDocument.defaultView;
    if (
      !camera ||
      !win ||
      win.matchMedia("(prefers-reduced-motion: reduce)").matches
    ) {
      return;
    }
    // Begin at the actual editor viewport, including on manual replay.
    // A resize or user zoom changes the viewport without animating the scale.
    const from = last?.view ?? {
      ...camera,
      x: camera.width / (2 * camera.zoom) - scrollX,
      y: camera.height / (2 * camera.zoom) - scrollY,
    };
    if (
      (last?.view && last.index === index) ||
      from.width !== camera.width ||
      from.height !== camera.height ||
      from.zoom !== camera.zoom ||
      patchKey(from) === patchKey(camera)
    ) {
      return;
    }
    return cameraPath(from, camera);
  }, [index, camera, scrollX, scrollY]);

  const seconds = path ? Math.min(path.seconds, duration * 0.46) : 0;
  const position = seconds ? Math.min(1, time / seconds) : 0;
  const view = path ? path.at(position) : camera;
  useLayoutEffect(() => {
    displayed.current = { index, view };
  }, [index, view]);

  // Give blank areas a few stationary reference points during the drag.
  // They stay in board coordinates, and leave no marks in the saved take.
  let dots;
  const longMove = path && path.distance > 0.6;
  if (longMove && view && position > 0 && position < 1) {
    const spacing = Math.max(32, Math.min(view.width, view.height) / 13);
    const x = (path.from.x - view.x) * view.zoom;
    const y = (path.from.y - view.y) * view.zoom;
    dots = {
      opacity: 0.32 * Math.sin(Math.PI * position) ** 2,
      backgroundSize: `${spacing}px ${spacing}px`,
      backgroundPosition: `calc(50% + ${x}px) calc(50% + ${y}px)`,
    };
  }
  // For long pans the destination is off-screen until near the end.
  const delay =
    longMove && duration
      ? (Math.min(0.9, 1 - 0.4 / path.distance) * seconds) / duration
      : 0;
  return { paper, view, path, dots, delay };
}

function Ink({
  el,
  fraction,
  characters,
}: {
  el: NonDeletedExcalidrawElement;
  fraction: number;
  characters?: number;
}) {
  const host = useRef<HTMLDivElement>(null);
  const [svg, setSvg] = useState<SVGSVGElement | null>(null);
  useEffect(() => {
    let alive = true;
    // Only generated native text and primitives can enter this layer.
    void exportScene({
      type: "svg",
      data: { elements: [el], files: {} },
      config: {
        padding: 4,
        skipInliningFonts: true,
        canvasBackgroundColor: "transparent",
      },
    })
      .then((s) => {
        if (!alive || !host.current) {
          return;
        }
        host.current.replaceChildren(s);
        setSvg(s);
      })
      .catch(() => {
        if (alive && host.current && el.type === "text") {
          host.current.textContent = el.text;
        }
      });
    return () => {
      alive = false;
    };
  }, [el]);
  useLayoutEffect(() => {
    if (!svg) {
      return;
    }
    if (el.type === "text") {
      let remaining = characters ?? 0;
      const lines = svg.querySelectorAll("text");
      lines.forEach((line, i) => {
        const text = line.getAttribute("data-full") ?? line.textContent ?? "";
        line.setAttribute("data-full", text);
        const chars = Array.from(text);
        if (characters != null) {
          let i = 0;
          while (i < chars.length && remaining > 0) {
            if (chars[i++].trim()) {
              remaining--;
            }
          }
          line.textContent = chars.slice(0, i).join("");
          return;
        }
        line.textContent = chars
          .slice(
            0,
            Math.max(
              0,
              Math.ceil(chars.length * (fraction * lines.length - i)),
            ),
          )
          .join("");
      });
    } else {
      for (const line of svg.querySelectorAll(
        "path,ellipse,polyline,line,rect",
      )) {
        line.setAttribute("pathLength", "1");
        line.setAttribute("stroke-dasharray", "1");
        line.setAttribute("stroke-dashoffset", String(1 - fraction));
      }
    }
  }, [fraction, svg, el.type, characters]);
  return (
    <div
      ref={host}
      className="rw-ink"
      data-step-object={el.id}
      style={{
        ...place(box([el])),
        visibility: fraction > 0 ? "visible" : "hidden",
      }}
    />
  );
}
function Construction({
  el,
  plane,
  graph,
  prior,
  steps,
  index,
  fraction,
  motionFraction,
}: {
  el: { type: string };
  plane: Plane;
  graph: Graph;
  prior?: Graph;
  steps: Step[];
  index: number;
  fraction: number;
  motionFraction: number;
}) {
  const host = useRef<HTMLDivElement>(null);
  const { view, unit, x, y, angle } = plane;
  const native = el.type !== "image";
  const frame = useMemo(
    () => planGraph(graph, prior, steps, native ? view : undefined)(index),
    [graph, prior, steps, index, native, view],
  );
  // Ink finishes slightly early. A turn should instead be at half its
  // angle at the midpoint of the speech step, including when scrubbing.
  const position = frame.moving ? motionFraction : fraction;
  useLayoutEffect(() => {
    const root = host.current!;
    const reduced = root.ownerDocument.defaultView?.matchMedia(
      "(prefers-reduced-motion: reduce)",
    ).matches;
    const drawing = diagram(root.ownerDocument, frame.graph, view, {
      ...frame.sample(position, reduced),
      infinite: native,
      focus: steps[index].focus,
      helpers: index < steps.length - 1 || position < 1,
    });
    if (native) {
      drawing.setAttribute("overflow", "visible");
    }
    root.replaceChildren(drawing);
  }, [frame, index, position, steps, view, native]);
  return (
    <div
      className="rw-ink rw-construction"
      ref={host}
      style={{
        left: x - 380 * unit,
        top: y - 240 * unit,
        width: 760 * unit,
        height: 480 * unit,
        transform: `rotate(${angle}rad)`,
      }}
    />
  );
}
const empty = () => {};
const bound = (n: number) => Math.max(0, Math.min(1, n));
export function Stage({
  take,
  id,
  steps,
  index,
  time,
  duration,
  fraction: progress,
  ready,
}: {
  take: Take;
  id: string;
  steps: Step[];
  index: number;
  time: number;
  duration: number;
  fraction: number;
  ready: (ok: boolean) => void;
}) {
  const host = useRef<HTMLDivElement>(null);
  const { zoom, scrollX, scrollY } = useExcalidrawAppState();
  const [size, resize] = useState({ width: 0, height: 0 });
  const { original, newItems, geometry, prior, initial, final } =
    useMemo(() => {
      const after = take.after.elements;
      const before = take.before.elements;
      const initial = arrayToMap(before);
      const final = arrayToMap(after);
      const geometry = constructions(after).find(
        (c) => c.anchor.customData?.rewireTurn === id,
      );
      const previous =
        geometry &&
        constructions(before).find(
          (c) =>
            c.anchor.id ===
            (geometry.anchor.customData?.rewirePrior ?? geometry.anchor.id),
        );
      const original = before.filter((e) => !previous?.members.includes(e));
      const newItems = after.filter(
        (el) =>
          el.customData?.rewireTurn === id &&
          !geometry?.members.includes(el) &&
          !initial.has(el.id) &&
          el.type !== "image" &&
          el.type !== "embeddable",
      );
      return {
        original,
        newItems,
        geometry,
        prior: previous?.graph,
        initial,
        final,
      };
    }, [take, id]);
  useLayoutEffect(() => {
    const target = host.current!;
    const win = target.ownerDocument.defaultView!;
    const observer = new win.ResizeObserver(() => {
      resize({ width: target.clientWidth, height: target.clientHeight });
    });
    observer.observe(target);
    return () => observer.disconnect();
  }, []);
  // A plain multiline reply is a single editable text element. When its
  // caption chunks are the actual text, reveal only the part being read.
  const counts = useMemo(() => {
    const single = newItems[0];
    if (
      newItems.length !== 1 ||
      single.type !== "text" ||
      single.customData?.rewireStep != null ||
      steps.length < 2
    ) {
      return null;
    }
    const compact = (s: string) => s.replace(/\s/g, "");
    const segments = steps.map((s) => compact(s.caption));
    return segments.join("") === compact(single.text)
      ? segments.map((s) => Array.from(s).length)
      : null;
  }, [steps, newItems]);
  const targets = useMemo(
    () => stepTargets(take, id, steps, newItems, counts, geometry, prior),
    [take, id, steps, newItems, counts, geometry, prior],
  );
  const cameras = useMemo(
    () =>
      size.width && size.height ? planCameras(targets, size, zoom.value) : [],
    [targets, size, zoom.value],
  );
  const camera = cameras[index];
  const { paper, view, path, dots, delay } = useCameraMotion(
    camera,
    index,
    time,
    duration,
    scrollX,
    scrollY,
  );
  // Centre on the actual window, even though the bottom is clipped to
  // keep the caption and transport controls clear.
  const paperStyle = view && {
    transform: transform(view),
    top: size.height / 2,
  };
  // Start drawing as the destination comes into view, preserving the
  // end of the reveal and the existing speech/subtitle timeline.
  const fraction = bound((progress - delay) / (1 - delay));
  const focus = steps[index]?.focus ?? [];
  const group = newItems.filter((el) => revealStep(el, steps) === index);
  const embeds = [...final.values()].map((el) => {
    const changed = el.customData?.rewireEmbedTurn === id;
    const step = changed
      ? Math.max(
          0,
          steps.findIndex((s) => s.focus?.includes(el.id)),
        )
      : -1;
    const useOriginal =
      changed && (index < step || (index === step && fraction < 0.12));
    const item = useOriginal ? initial.get(el.id) : el;
    const content = item && getContent(item);
    const area =
      item && content && aperture(item, useOriginal ? initial : final);
    if (!area || !content) {
      return null;
    }
    return (
      <div
        key={el.id}
        className="rw-window"
        style={{
          left: area.x,
          top: area.y,
          width: area.width,
          height: area.height,
          transform: `translate(-50%,-50%) rotate(${area.angle}rad)`,
          clipPath: clipStyle(area),
        }}
      >
        <EmbedDocument
          content={content}
          id={el.id}
          active={false}
          onExit={empty}
        />
      </div>
    );
  });
  return (
    <div
      className="rw-stage"
      ref={host}
      data-phase={index + 1}
      style={{ background: take.before.background }}
      aria-label="本轮作图过程"
      onPointerDown={(e) => e.stopPropagation()}
      onWheel={(e) => e.stopPropagation()}
    >
      <div className="rw-stage-area">
        <div
          className="rw-stage-paper"
          ref={paper}
          inert
          data-camera-zoom={view?.zoom}
          data-camera-moving={path && view !== camera ? true : undefined}
          style={paperStyle ?? { visibility: "hidden" }}
        >
          {[path?.corridor, path?.from, camera].map((patch) =>
            patch ? (
              <Original
                key={patchKey(patch)}
                items={original}
                take={take}
                camera={patch}
                ready={ready}
              />
            ) : null,
          )}
          {embeds}
          {geometry && steps.length > 0 && (
            <Construction
              el={geometry.anchor}
              graph={geometry.graph}
              prior={prior}
              plane={geometry.plane}
              index={index}
              steps={steps}
              fraction={fraction}
              motionFraction={
                duration ? bound((time / duration - delay) / (1 - delay)) : 0
              }
            />
          )}
          {newItems.map((el) => {
            if (counts) {
              const chars =
                counts.slice(0, index).reduce((n, k) => n + k, 0) +
                Math.ceil(fraction * counts[index]);
              return (
                <Ink
                  key={el.id}
                  el={el}
                  characters={chars}
                  fraction={chars ? 1 : 0}
                />
              );
            }
            const phase = revealStep(el, steps);
            const f =
              phase < index
                ? 1
                : phase > index
                ? 0
                : bound(fraction * group.length - group.indexOf(el));
            return <Ink key={el.id} el={el} fraction={f} />;
          })}
          {focus.map((key) => {
            const el = initial.get(key);
            if (!el || el.id === geometry?.anchor.id) {
              return null;
            }
            if (el.type === "line" || el.type === "freedraw") {
              return (
                <svg
                  className="rw-stage-trace"
                  key={key}
                  style={{
                    left: el.x,
                    top: el.y,
                    width: Math.max(1, el.width),
                    height: Math.max(1, el.height),
                    transform: `rotate(${el.angle}rad)`,
                  }}
                >
                  <polyline
                    points={el.points.map((p) => p.join(",")).join(" ")}
                    pathLength="1"
                    stroke="currentColor"
                    strokeWidth="4"
                    strokeLinecap="round"
                    strokeDasharray="1"
                    strokeDashoffset={1 - fraction}
                    fill="none"
                  />
                </svg>
              );
            }
            return (
              <div
                className="rw-stage-light"
                key={key}
                style={place(getCommonBounds([el], initial))}
              />
            );
          })}
        </div>
        {dots && (
          <div aria-hidden="true" className="rw-stage-dots" style={dots} />
        )}
      </div>
    </div>
  );
}
