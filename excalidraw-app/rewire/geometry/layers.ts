import type { ExcalidrawElement as Item } from "@excalidraw/element/types";

// The native draw order must match the SVG layers, even when a stroke was
// constructed after its endpoints. A foot can have both line and point parts.
function layer(e: Item) {
  const part = e.customData?.rewirePart;
  if (e.type === "text") return 2;
  return part === "anchor" || part.includes(".point.") ? 1 : 0;
}

// Operate on a fresh array (a native edit or a deserialized scene). Keep
// fractional indices attached to slots. Other drawings, deleted elements,
// and the relative order within each layer stay where the user put them.
export function orderGeometryLayers(elements: Item[], onlyGroup?: string) {
  const groups = new Map<string, number[]>();
  elements.forEach((e, index) => {
    if (
      !e?.customData?.rewireNode ||
      e.isDeleted ||
      typeof e.customData.rewirePart !== "string"
    )
      return;
    const id = e.groupIds?.[0];
    if (!id || (onlyGroup && id !== onlyGroup)) return;
    const slots = groups.get(id);
    if (slots) slots.push(index);
    else groups.set(id, [index]);
  });
  for (const slots of groups.values()) {
    const parts = slots.map((i) => elements[i]);
    if (!parts.some((e) => e.customData?.rewireGeometry)) continue;
    parts.sort((a, b) => layer(a) - layer(b));
    slots.forEach((slot, i) => {
      const prev = elements[slot];
      if (prev !== parts[i])
        elements[slot] = { ...parts[i], index: prev.index };
    });
  }
}
