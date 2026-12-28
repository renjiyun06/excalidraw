// The solid dots show handles or constructed points. Dashed strokes are guides.
// Keep the 24-unit grid and round line ends consistent with the host toolbar.
type Symbol = {
  line: string;
  accent?: string;
  dashed?: string;
  dots?: number[][];
};
const symbols: Record<string, Symbol> = {
  hand: { line: "M4 3l16 11-7.4.7-3.2 6.7Z" },
  point: { line: "M12 2v3m0 14v3M2 12h3m14 0h3", dots: [[12, 12, 3.3]] },
  segment: {
    line: "M4 19 20 5",
    dots: [
      [4, 19],
      [20, 5],
    ],
  },
  line: { line: "M3 21 21 3M3 14v7h7M14 3h7v7" },
  midpoint: { line: "M2 12h20M3 9v6M21 9v6", dots: [[12, 12, 2.75]] },
  circle: {
    line: "M21 12a9 9 0 1 1-18 0 9 9 0 1 1 18 0Z",
    accent: "M12 12l7-5.5",
    dots: [[12, 12, 1.65]],
  },
  arc: {
    line: "M3 17A11 11 0 0 1 21 7",
    dots: [
      [3, 17],
      [21, 7],
    ],
  },
  compass: {
    line: "M11 8 4 21M13 8l6.5 13M12 3V1.5M14.5 5.5a2.5 2.5 0 1 1-5 0 2.5 2.5 0 1 1 5 0Z",
    accent: "M3 12a12 12 0 0 0 18 0",
  },
  extension: {
    line: "M3 20l9-8",
    dashed: "M12 12l9-9",
    accent: "M15 3h6v6",
    dots: [
      [3, 20],
      [12, 12],
    ],
  },
  intersection: { line: "M3 4l18 16M21 4 3 20", dots: [[12, 12, 2.7]] },
  parallel: { line: "M2 15 14 3", accent: "M10 21 22 9" },
  perpendicular: { line: "M2 19h20M9 19V3", accent: "M9 13h6v6" },
  foot: {
    line: "M2 19h20M10 14h5v5",
    dashed: "M10 4v15",
    dots: [
      [10, 4],
      [10, 19, 2.2],
    ],
  },
  rotation: {
    line: "M4 13a8 8 0 1 0 3-7M3 3v6h6",
    accent: "M12 12l5 4",
    dots: [[12, 12]],
  },
  translation: {
    line: "M3 21l6-8v8Z",
    accent: "M15 11l6-8v8ZM4 11l8-7M7 4h5v5",
  },
  reflection: {
    line: "M3 18l5-12v12Z",
    dashed: "M12 2v20",
    accent: "M21 18 16 6v12Z",
  },
  dilation: {
    line: "M3 21 21 3v18ZM4 16V5h11",
    accent: "M3 21l8-8v8Z",
    dots: [[3, 21, 1.6]],
  },
  length: {
    line: "M3 6v12M21 6v12M3 12h18",
    accent: "M7 9l-4 3 4 3M17 9l4 3-4 3",
  },
  angle: { line: "M21 19H3L16 4", accent: "M11 19a8 8 0 0 0-2.8-6" },
  ratio: {
    line: "M3 7h11M3 17h18M3 4v6m11-6v6M3 14v6m18-6v6",
    dots: [
      [19, 5.2, 1.15],
      [19, 9.1, 1.15],
    ],
  },
  rightAngle: { line: "M4 3v17h17", accent: "M4 12h8v8" },
  equalAngles: {
    line: "M2 18h9L5 6M13 18h9L16 6",
    accent: "M6 18a5 5 0 0 1 2.8-4.5M17 18a5 5 0 0 1 2.8-4.5",
  },
  ticks: { line: "M2 16 22 8", accent: "M8 9l3 8m2-10 3 8" },
  arrows: { line: "M2 16 22 8", accent: "M7 9l6 3-2.4 6M12 7l6 3-2.4 6" },
  examples: { line: "M3 20 12 4l9 16Z", accent: "M12 4v16m0-4h4v4" },
  triangle: {
    line: "M2 20 9 4l13 16Z",
    dashed: "M9 4v16",
    accent: "M9 16h4v4",
  },
  mid: {
    line: "M2 20 10 4l12 16Z",
    accent: "M6 12h10",
    dots: [
      [6, 12, 1.5],
      [16, 12, 1.5],
    ],
  },
  bisector: {
    line: "M2 12h20M16 3a12 12 0 0 0 0 18M8 3a12 12 0 0 1 0 18",
    accent: "M12 2v20",
  },
  objects: { line: "M2 7l10-5 10 5-10 5ZM2 12l10 5 10-5M2 17l10 5 10-5" },
  play: { line: "M6 3v18l14-9Z" },
  pause: { line: "M8 5v14M16 5v14" },
  close: { line: "M5 5l14 14M5 19 19 5" },
  next: { line: "M9 5l7 7-7 7" },
  back: { line: "M15 5l-7 7 7 7" },
  add: { line: "M12 4v16M4 12h16" },
  reset: { line: "M3 4v6h6M4 10a8.5 8.5 0 1 1 1.5 8" },
  visible: {
    line: "M2 12Q12-3 22 12 12 27 2 12ZM15 12a3 3 0 1 1-6 0 3 3 0 1 1 6 0",
  },
  hide: { line: "M3 3l18 18M8 5q8-2 14 7l-3 4M5 8l-3 4q6 9 14 7" },
  auxiliary: {
    line: "M3 20h18",
    dashed: "M3 20 12 4l9 16M12 4v16",
    dots: [[12, 4]],
  },
  delete: { line: "M3 6h18M9 6V3h6v3M6 6l1 15h10l1-15M10 10v7m4-7v7" },
  label: { line: "M3 21l1-5L17 3l4 4L8 20ZM14 6l4 4M13 21h8" },
  settings: {
    line: "M3 7h4m4 0h10M3 17h10m4 0h4M11 7a2 2 0 1 1-4 0 2 2 0 1 1 4 0ZM17 17a2 2 0 1 1-4 0 2 2 0 1 1 4 0Z",
  },
};
export function GeometryIcon({
  name,
  size = 21,
}: {
  name: string;
  size?: number;
}) {
  const s = symbols[name] ?? symbols.compass;
  return (
    <svg
      className="rw-geo-icon"
      data-symbol={name}
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.7}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      focusable="false"
    >
      <path d={s.line} />
      {s.dashed && <path d={s.dashed} strokeDasharray="2.1 3" />}
      {s.accent && <path className="geo-accent" d={s.accent} />}
      {s.dots?.map(([x, y, r], i) => (
        <circle
          className="geo-accent"
          key={i}
          cx={x}
          cy={y}
          r={r ?? 2.1}
          stroke="none"
          fill="currentColor"
        />
      ))}
    </svg>
  );
}
