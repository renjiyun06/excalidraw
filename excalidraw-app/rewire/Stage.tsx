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

import type { NonDeletedExcalidrawElement } from "@excalidraw/element/types";

import { EmbedDocument } from "./EmbedDocument";
import { getContent } from "./embed";
import { aperture, clipStyle } from "./embedGeometry";
import { diagram, planGraph } from "./geometry/model";
import { constructions } from "./geometry/insert";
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
    ready,
  }: {
    items: Elements;
    take: Take;
    ready: (ok: boolean) => void;
  }) => {
    const host = useRef<HTMLDivElement>(null);
    useEffect(() => {
      let alive = true;
      if (!items.length) {
        ready(true);
        return;
      }
      const [l, t, r, b] = box(items);
      void exportScene({
        type: "canvas",
        data: { elements: items, files: take.files },
        config: {
          padding: 4,
          widthOrHeight: Math.min(
            2900,
            Math.ceil(Math.max(r - l, b - t) * 2 + 8),
          ),
          canvasBackgroundColor: take.before.background,
        },
      })
        .then((pic) => {
          if (!alive || !host.current) {
            return;
          }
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
    }, [items, take, ready]);
    return (
      <div
        className="rw-stage-base"
        ref={host}
        style={items.length ? place(box(items)) : undefined}
      />
    );
  },
);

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
            if (chars[i++].trim()) remaining--;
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
}: {
  el: { type: string };
  plane: Plane;
  graph: Graph;
  prior?: Graph;
  steps: Step[];
  index: number;
  fraction: number;
}) {
  const host = useRef<HTMLDivElement>(null);
  const { view, unit, x, y, angle } = plane;
  const native = el.type !== "image";
  const frame = useMemo(
    () => planGraph(graph, prior, steps, native ? view : undefined)(index),
    [graph, prior, steps, index, native, view],
  );
  useLayoutEffect(() => {
    const root = host.current!;
    const drawing = diagram(root.ownerDocument, frame.graph, view, {
      parts: frame.progress(fraction),
      infinite: native,
      focus: steps[index].focus,
      helpers: index < steps.length - 1 || fraction < 1,
    });
    if (native) drawing.setAttribute("overflow", "visible");
    root.replaceChildren(drawing);
  }, [frame, index, fraction, steps, view, native]);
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
  fraction,
  ready,
}: {
  take: Take;
  id: string;
  steps: Step[];
  index: number;
  fraction: number;
  ready: (ok: boolean) => void;
}) {
  const host = useRef<HTMLDivElement>(null);
  const [scale, resize] = useState(0);
  const { original, newItems, bounds, geometry, initial, final } =
    useMemo(() => {
      const after = take.after.elements;
      const before = take.before.elements;
      const initial = arrayToMap(before);
      const final = arrayToMap(after);
      const geo = constructions(after).find(
        (c) => c.anchor.customData?.rewireTurn === id,
      );
      const previous =
        geo &&
        constructions(before).find(
          (c) =>
            c.anchor.id ===
            (geo.anchor.customData?.rewirePrior ?? geo.anchor.id),
        );
      const geometry = geo
        ? {
            plane: geo.plane,
            graph: geo.graph,
            prior: previous?.graph,
            el: geo.anchor,
          }
        : null;
      const original = before.filter((e) => !previous?.members.includes(e));
      const newItems = after.filter(
        (el) =>
          el.customData?.rewireTurn === id &&
          !geo?.members.includes(el) &&
          !initial.has(el.id) &&
          el.type !== "image" &&
          el.type !== "embeddable",
      );
      const a = box(before);
      const b = box(after);
      const bounds = [
        Math.min(a[0], b[0]),
        Math.min(a[1], b[1]),
        Math.max(a[2], b[2]),
        Math.max(a[3], b[3]),
      ];
      return { original, newItems, bounds, geometry, initial, final };
    }, [take, id]);
  const [l, t, r, b] = bounds;
  useLayoutEffect(() => {
    const target = host.current!;
    const win = target.ownerDocument.defaultView!;
    const observer = new win.ResizeObserver(() => {
      resize(
        Math.min(
          2.25,
          (target.clientWidth - 24) / (r - l + 32),
          (target.clientHeight - 30) / (b - t + 32),
        ),
      );
    });
    observer.observe(target);
    return () => observer.disconnect();
  }, [l, t, r, b]);
  // A plain multiline reply is a single editable text element. When its
  // caption chunks are the actual text, reveal only the part being read.
  const counts = useMemo(() => {
    const single = newItems[0];
    if (
      newItems.length !== 1 ||
      single.type !== "text" ||
      single.customData?.rewireStep != null ||
      steps.length < 2
    )
      return null;
    const compact = (s: string) => s.replace(/\s/g, "");
    const segments = steps.map((s) => compact(s.caption));
    return segments.join("") === compact(single.text)
      ? segments.map((s) => Array.from(s).length)
      : null;
  }, [steps, newItems]);
  const current = steps[index];
  const focus = current?.focus ?? [];
  const reveals = (el: NonDeletedExcalidrawElement) => {
    const assigned = el.customData?.rewireStep;
    if (Number.isInteger(assigned)) {
      return assigned as number;
    }
    const first = steps.findIndex((s) => s.focus?.includes(el.id));
    return first >= 0 ? first : steps.length - 1;
  };
  const group = newItems.filter((el) => reveals(el) === index);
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
      data-phase={index + 1}
      style={{ background: take.before.background }}
      aria-label="本轮作图过程"
      onPointerDown={(e) => e.stopPropagation()}
      onWheel={(e) => e.stopPropagation()}
    >
      <div ref={host} className="rw-stage-area">
        <div
          className="rw-stage-paper"
          inert
          style={{
            transform: `scale(${Math.max(0.00001, scale)}) translate(${
              -(l + r) / 2
            }px,${-(t + b) / 2}px)`,
          }}
        >
          <Original items={original} take={take} ready={ready} />
          {embeds}
          {geometry && steps.length > 0 && (
            <Construction
              {...geometry}
              index={index}
              steps={steps}
              fraction={fraction}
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
            const phase = reveals(el);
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
            if (!el || el.id === geometry?.el.id) {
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
      </div>
    </div>
  );
}
