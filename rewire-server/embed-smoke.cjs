// All canvas routes are intercepted inside a fresh, disposable Edge profile.
"use strict";
const assert = require("node:assert/strict");
const path = require("node:path");
const { chromium } = require("playwright");
const { openBoard, chooseSession, submit, readScene } = require("./smoke.cjs");
const capture = async (p, name) => {
  if (process.env.REWIRE_SCREENSHOTS) {
    await p.screenshot({
      path: path.join(process.env.REWIRE_SCREENSHOTS, "frame-" + name + ".png"),
    });
  }
};
const rect = {
  id: "screen",
  type: "rectangle",
  x: 370,
  y: 191,
  width: 524,
  height: 400,
  angle: 0,
  version: 1,
  versionNonce: 2,
};
const free = {
  ...rect,
  id: "ring",
  type: "freedraw",
  x: 911,
  y: 390,
  width: 482,
  height: 408,
  simulatePressure: true,
  pressures: [],
  points: Array.from({ length: 87 }, (_, i) => {
    const t = (2 * Math.PI * i) / 86;
    return [241 * (Math.cos(t) - 1) + 7 * Math.sin(4 * t), 204 * Math.sin(t)];
  }),
};
const doc = (p) => p.frameLocator(".rw-window iframe");
async function mock(p) {
  let packet, result;
  await p.route("**/api/canvas/turns**", (r) => {
    if (r.request().method() === "POST") {
      packet = r.request().postDataJSON();
      return r.fulfill({ json: { id: packet.id, status: "running" } });
    }
    return r.fulfill({
      json: { id: packet.id, status: "completed", operation: result },
    });
  });
  await chooseSession(p);
  return async (op) => {
    result = op;
    await submit(p);
    await p.locator(".rw-running").waitFor();
    await p.locator(".rw-session").waitFor();
    return packet;
  };
}
const operation = (id, kind, source, fit = "inside") => ({
  type: "embed",
  boundaryId: id,
  content: { kind, title: "画板示例", source, fit },
});
const center = async (p) => {
  const b = await p.locator(".rw-window").boundingBox();
  return [b.x + b.width / 2, b.y + b.height / 2];
};
const html =
  '<style>body{display:grid;place-items:center;background:#e9e8ff}button{padding:20px;border-radius:16px;background:#5550c7;color:white;font:26px system-ui;border:0}</style><button onclick="this.textContent=42">6 × 7</button>';
async function web(browser) {
  const p = await openBoard(browser, false, [rect]);
  const run = await mock(p);
  const packet = await run(operation(rect.id, "html", html));
  assert.equal(packet.scene.elements[0].canEmbed, true);
  const btn = doc(p).locator("button");
  await btn.waitFor();
  const centerPt = await center(p);
  assert.equal(
    await p.locator(".rw-window iframe").getAttribute("sandbox"),
    "allow-scripts",
  );
  await p.mouse.dblclick(...centerPt);
  await p.locator(".rw-interacting").waitFor();
  await btn.click();
  assert.equal(await btn.innerText(), "42");
  await p.keyboard.press("Escape");
  await p.locator(".rw-interacting").waitFor({ state: "hidden" });
  await p.keyboard.press("Control+z");
  await p.locator(".rw-window").waitFor({ state: "hidden" });
  await p.keyboard.press("Control+Shift+z");
  await btn.waitFor();
  await p.waitForFunction(() =>
    JSON.parse(localStorage.getItem("excalidraw") || "[]").some(
      (e) => e.customData?.rewireEmbed,
    ),
  );
  await p.reload({ waitUntil: "domcontentloaded" });
  await btn.waitFor();
  const replacement = await run(
    operation(rect.id, "html", html.replace("6 × 7", "更新")),
  );
  assert.equal(replacement.scene.elements[0].embed.source, html);
  await doc(p).locator("button").filter({ hasText: "更新" }).waitFor();
  assert.equal(await p.locator(".rw-window").count(), 1);
  await run(operation("stale", "html", "invalid"));
  await p.locator(".rewire-toast.error").waitFor();
  await run(operation(rect.id, "url", "javascript:void(0)"));
  await p.locator(".rewire-toast.error").waitFor();
  assert.equal(await btn.innerText(), "更新");
  await run({ type: "clearInside", boundaryId: rect.id });
  await p.locator(".rw-window").waitFor({ state: "hidden" });
  await p.keyboard.press("Control+z");
  await btn.waitFor();
  await p.mouse.click(rect.x, rect.y + 112);
  await p.locator(".rw-context").waitFor();
  await p.locator(".rw-context button").last().click();
  await p.locator(".rw-remove").click();
  await p.locator(".rw-window").waitFor({ state: "hidden" });
  console.log(
    "Passed: generated HTML, pointer input, Escape, reload, update, stale ID, bad scheme, clear, removal, undo/redo",
  );
  await p.context().close();
}
async function globe(browser) {
  const p = await openBoard(browser, false, [free]);
  const run = await mock(p);
  await run(operation(free.id, "three", "makeEarth({spin:0});", "mask"));
  const view = doc(p).locator("#rw-view");
  await view.waitFor();
  await p.waitForTimeout(850);
  const pose = () =>
    view.evaluate((el) =>
      el.ownerDocument.defaultView.__rwViewer.camera.position.toArray(),
    );
  const pos = await pose();
  assert.ok(
    (await p.locator(".rw-window").evaluate((e) => e.style.clipPath)).includes(
      "polygon",
    ),
  );
  const [x, y] = await center(p);
  await p.mouse.dblclick(x, y);
  await p.locator(".rw-interacting").waitFor();
  await p.mouse.move(x, y);
  await p.mouse.down();
  await p.mouse.move(x + 100, y + 25, { steps: 9 });
  await p.mouse.up();
  await p.waitForTimeout(720);
  const moved = await pose();
  assert.ok(Math.hypot(...pos.map((v, i) => moved[i] - v)) > 0.2);
  await p.mouse.wheel(0, -180);
  await p.waitForTimeout(900);
  const zoom = await pose();
  assert.ok(Math.hypot(...zoom) < Math.hypot(...moved));
  await p.keyboard.press("Escape");
  await p.locator(".rw-interacting").waitFor({ state: "hidden" });
  await p.mouse.move(44, 111);
  const packet = await run(
    operation(free.id, "three", "makeEarth({equator:true,spin:0});", "mask"),
  );
  assert.equal(packet.scene.elements[0].embed.source, "makeEarth({spin:0});");
  await view.waitFor();
  await p.waitForTimeout(1400);
  await capture(p, "updated");
  const again = await pose();
  assert.ok(
    Math.hypot(...zoom.map((v, i) => again[i] - v)) < 0.2,
    JSON.stringify({ zoom, again }),
  );
  await p.keyboard.press("p");
  await p.mouse.move(x - 70, y - 18);
  await p.mouse.down();
  await p.mouse.move(x + 30, y + 40, { steps: 8 });
  await p.mouse.up();
  await p.waitForTimeout(880);
  await capture(p, "ink");
  assert.ok((await readScene(p)).length > 1);
  console.log(
    "Passed: freehand mask, 3D rotation, zoom, preserved viewpoint, equator update, annotations",
  );
  await p.context().close();
}

// Minimal, self-contained GLB mesh made for this test.
function model() {
  const data = Buffer.from(
    new Float32Array([0, 1, 0, -1, -1, 0, 1, -1, 0]).buffer,
  );
  const json = JSON.stringify({
    asset: { version: "2.0" },
    scene: 0,
    scenes: [{ nodes: [0] }],
    nodes: [{ mesh: 0 }],
    meshes: [{ primitives: [{ attributes: { POSITION: 0 }, material: 0 }] }],
    materials: [
      {
        doubleSided: true,
        pbrMetallicRoughness: { baseColorFactor: [0.25, 0.48, 0.88, 1] },
      },
    ],
    buffers: [{ byteLength: data.length }],
    bufferViews: [{ buffer: 0, byteLength: data.length }],
    accessors: [
      {
        bufferView: 0,
        componentType: 5126,
        count: 3,
        type: "VEC3",
        min: [-1, -1, 0],
        max: [1, 1, 0],
      },
    ],
  });
  const str = Buffer.from(json.padEnd(Math.ceil(json.length / 4) * 4));
  const total = 28 + str.length + data.length;
  return Buffer.concat([
    Buffer.from(
      new Uint32Array([0x46546c67, 2, total, str.length, 0x4e4f534a]).buffer,
    ),
    str,
    Buffer.from(new Uint32Array([data.length, 0x004e4942]).buffer),
    data,
  ]);
}
async function manual(browser) {
  const p = await openBoard(browser, false, [rect]);
  await p.mouse.click(rect.x, rect.y + 150);
  const action = p.locator(".rw-context button").last();
  await action.click();
  await p.locator(".rw-compose").waitFor();
  await p.getByRole("button", { name: "GLB 模型" }).click();
  await p.locator('.rw-compose input[type="file"]').setInputFiles({
    name: "triangle.glb",
    mimeType: "model/gltf-binary",
    buffer: model(),
  });
  await p.getByText("triangle.glb").waitFor();
  await p.getByRole("button", { name: "放入框内" }).click();
  await doc(p).locator("#rw-view").waitFor();
  const modelReady = () =>
    p
      .waitForFunction(() => !!document.querySelector(".rw-window iframe"))
      .then(async () => {
        const f = await p.locator(".rw-window iframe").elementHandle();
        const iframe = await f.contentFrame();
        await iframe.waitForFunction(
          () => window.__rwViewer?.root.children.length === 1,
        );
      });
  await modelReady();
  await capture(p, "glb");
  await p.waitForTimeout(1200);
  await p.reload({ waitUntil: "domcontentloaded" });
  await doc(p).locator("#rw-view").waitFor();
  await modelReady();
  const prior = await p.locator(".rw-window").boundingBox();
  await p.mouse.move(rect.x, rect.y + 150);
  await p.mouse.down();
  await p.mouse.move(rect.x + 75, rect.y + 181, { steps: 8 });
  await p.mouse.up();
  const moved = await p.locator(".rw-window").boundingBox();
  assert.ok(
    moved.x > prior.x + 60 && moved.y > prior.y + 20,
    JSON.stringify({ prior, moved }),
  );
  await action.click();
  await p.getByRole("button", { name: "HTML", exact: true }).click();
  await p.getByRole("button", { name: "计数器示例" }).click();
  await p.getByRole("button", { name: "更新内容" }).click();
  await doc(p).locator("output").waitFor();
  const run = await mock(p);
  const packet = await run(operation("missing", "html", "bad"));
  const content = packet.scene.elements[0].embed;
  assert.equal(content.kind, "html");
  assert.ok(!content.source);
  await p.locator(".rewire-toast").waitFor({ state: "hidden" });
  await p.mouse.click(moved.x - 4, moved.y + 123);
  await action.click();
  await p.getByRole("button", { name: "网址", exact: true }).click();
  await p.locator('input[type="url"]').fill("data:text/html,42");
  await p.getByRole("button", { name: "更新内容" }).click();
  await p.locator(".rw-compose [role='alert']").waitFor();
  const url = new URL("/mock-page", p.url()).href;
  let visits = 0;
  await p.route("**/mock-page", (r) => {
    visits++;
    return r.fulfill({ contentType: "text/html", body: "<h1>Frame site</h1>" });
  });
  await p.locator('input[type="url"]').fill(url);
  await p.getByRole("button", { name: "更新内容" }).click();
  await p.locator(".rw-placeholder").waitFor();
  assert.equal(visits, 0);
  await p.mouse.dblclick(...(await center(p)));
  await doc(p).getByText("Frame site").waitFor();
  assert.equal(visits, 1);
  await p.locator(".rw-leave").click();
  console.log(
    "Passed: manual GLB, browser storage, move, local HTML privacy, invalid URL, explicit URL activation",
  );
  await p.context().close();
}

async function mobile(browser) {
  const p = await openBoard(browser, true, [
    { ...rect, x: 36, y: 220, width: 310, height: 270 },
  ]);
  const run = await mock(p);
  await run(operation(rect.id, "html", html));
  const btn = doc(p).locator("button");
  await btn.waitFor();
  const [x, y] = await center(p);
  await p.touchscreen.tap(x, y);
  await p.touchscreen.tap(x, y);
  await p.locator(".rw-interacting").waitFor();
  await btn.tap();
  assert.equal(await btn.innerText(), "42");
  await p.locator(".rw-leave").tap();
  await p.locator(".rw-interacting").waitFor({ state: "hidden" });
  await capture(p, "mobile");
  console.log("Passed: mobile double tap, touch interaction and exit");
  await p.context().close();
}
async function drawn(browser) {
  const p = await openBoard(browser, false);
  const run = await mock(p);
  await p.mouse.click(300, 180);
  await p.keyboard.press("p");
  await p.mouse.move(900, 390);
  await p.mouse.down();
  for (let i = 1; i <= 64; i++) {
    const t = (2 * Math.PI * i) / 64;
    await p.mouse.move(
      663 + 237 * Math.cos(t),
      390 + 197 * Math.sin(t) + 6 * Math.sin(3 * t),
    );
  }
  await p.mouse.up();
  await p.waitForFunction(() =>
    JSON.parse(localStorage.getItem("excalidraw") || "[]").some(
      (el) => el.type === "freedraw",
    ),
  );
  const shape = (await readScene(p)).find((el) => el.type === "freedraw");
  const posted = await run(operation(shape.id, "html", html));
  assert.equal(
    posted.scene.elements.find((el) => el.id === shape.id).canEmbed,
    true,
  );
  await doc(p).locator("button").waitFor();
  const bounds = await p.locator(".rw-window").boundingBox();
  assert.ok(
    bounds.width > 250 &&
      bounds.height > 175 &&
      bounds.width < shape.width &&
      bounds.height < shape.height,
  );
  await p.keyboard.press("v");
  await p.mouse.dblclick(...(await center(p)));
  await p.locator(".rw-interacting").waitFor();
  await p.locator(".rw-leave").click();
  await capture(p, "drawn");
  console.log(
    "Passed: newly drawn pencil loop, inscribed HTML layout, selection and double-click",
  );
  await p.context().close();
}
async function incoming(browser) {
  const p = await openBoard(browser, false, [
    {
      ...rect,
      angle: 0.3,
      type: "ellipse",
      customData: {
        rewireEmbed: { kind: "html", title: "Demo", fit: "mask", source: html },
      },
    },
  ]);
  await p
    .locator(".rw-placeholder")
    .filter({ hasText: "外部嵌入内容" })
    .waitFor();
  assert.equal(await p.locator(".rw-window iframe").count(), 0);
  await p.mouse.dblclick(...(await center(p)));
  await doc(p).locator("button").waitFor();
  await doc(p)
    .locator("button")
    .evaluate(
      (node) =>
        new Promise((resolve) => {
          const win = node.ownerDocument.defaultView;
          win.requestAnimationFrame(() =>
            win.requestAnimationFrame(() => resolve()),
          );
        }),
    );
  // Hit the visual center in the editor, accounting for the rotated iframe.
  await p.mouse.click(...(await center(p)));
  await doc(p).locator("button").filter({ hasText: "42" }).waitFor();
  console.log(
    "Passed: imported content waits for explicit interaction, rotated ellipse",
  );
  await p.context().close();
}
async function main() {
  const browser = await chromium.launch({
    channel: process.env.REWIRE_BROWSER || "msedge",
    headless: true,
    args: [
      "--no-proxy-server",
      "--disable-background-networking",
      "--no-first-run",
    ],
  });
  try {
    const tests = [drawn, incoming, manual, mobile, web, globe];
    for (const test of tests) {
      if (!process.env.REWIRE_CASE || process.env.REWIRE_CASE === test.name) {
        try {
          await test(browser);
        } catch (e) {
          const target = browser.contexts().at(-1)?.pages()[0];
          if (target) {
            await capture(target, "error-" + test.name);
            console.log(
              test.name,
              await target
                .locator(".rewire-toast, .rw-context")
                .allTextContents(),
            );
          }
          console.error(e);
          process.exitCode = 1;
        }
      }
    }
  } finally {
    await browser.close();
  }
}
main().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
