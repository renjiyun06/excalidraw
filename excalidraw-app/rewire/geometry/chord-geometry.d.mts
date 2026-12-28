export type NodeSpec = {
  id: string;
  type: string;
  parents: string[];
  label: string;
  x?: number;
  y?: number;
  color?: string;
  branch?: number;
  count?: number;
  hidden?: boolean;
  labelVisible?: boolean;
  auxiliary?: boolean;
  angle?: number;
  factor?: number;
  sweep?: number;
};
export type Graph = { version: 1; nextId?: number; nodes: NodeSpec[] };
export type Value = {
  kind: "point" | "line" | "arc" | "circle" | "measure";
  x: number;
  y: number;
  r: number;
  x1: number;
  y1: number;
  x2: number;
  y2: number;
  ux: number;
  uy: number;
  segment?: boolean;
  ray?: boolean;
  value: number;
  start: number;
  sweep: number;
  angles?: Value[];
  normalFrom?: [number, number];
  extensionFrom?: [number, number] | null;
  baseDirection?: [number, number];
};
export class Geometry {
  get nodes(): NodeSpec[];
  load(data: Graph): this;
  evaluate(): Map<string, Value | null>;
  add(type: string, parents?: string[], options?: Partial<NodeSpec>): string;
  movePoint(id: string, x: number, y: number): boolean;
  remove(id: string): boolean;
  snapshot(): Graph;
}
export function acceptsParent(
  type: string,
  index: number,
  value: Partial<Value>,
): boolean;
export function parentCount(type: string): number;
export function intersections(a: Value, b: Value): (Value | null)[];
