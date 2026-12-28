// Run against the built site. All Rewire traffic is intercepted in this isolated browser.
"use strict";
const assert = require("node:assert/strict");
const { chromium } = require("playwright");

const base = new URL(process.argv[2] || "http://127.0.0.1:3000").origin;
const idle = {
  id: "node_" + "a".repeat(56),
  name: "测试会话",
  online: true,
  busy: false,
  paused: false,
};
const sessions = [
  idle,
  { ...idle, id: "node_" + "b".repeat(56), name: "忙碌会话", busy: true },
  { ...idle, id: "node_" + "c".repeat(56), name: "暂停会话", paused: true },
  { ...idle, id: "node_" + "d".repeat(56), name: "离线会话", online: false },
  {
    ...idle,
    id: "node_" + "e".repeat(56),
    name: "设计评审支持与协作 · 长名称预览",
  },
];
const bar = ".rewire-bar";
const submit = (p) => p.locator(".rw-action").click();
const readScene = (p) =>
  p.evaluate(() =>
    JSON.parse(localStorage.getItem("excalidraw") || "[]").filter(
      (e) => !e.isDeleted,
    ),
  );
const waitForCount = (p, n) =>
  p.waitForFunction(
    (count) =>
      JSON.parse(localStorage.getItem("excalidraw") || "[]").filter(
        (e) => !e.isDeleted,
      ).length === count,
    n,
  );

async function openBoard(
  browser,
  mobile = false,
  scene = null,
  listing = sessions,
) {
  const ctx = await browser.newContext({
    locale: "zh-CN",
    viewport: mobile
      ? { width: 390, height: 844 }
      : { width: 1350, height: 800 },
    isMobile: mobile,
    hasTouch: mobile,
    serviceWorkers: "block",
  });
  const p = await ctx.newPage();
  p.setDefaultTimeout(10000);
  await ctx.route("**/*", (r) => {
    const u = new URL(r.request().url());
    if (u.origin !== base && !["blob:", "data:"].includes(u.protocol))
      return r.abort();
    if (u.pathname === "/api/canvas/sessions")
      return r.fulfill({ json: { sessions: listing } });
    if (u.pathname.startsWith("/api/")) return r.abort();
    return r.continue();
  });
  if (scene) {
    await p.addInitScript((elements) => {
      if (window === window.top && !localStorage.getItem("excalidraw"))
        localStorage.setItem("excalidraw", JSON.stringify(elements));
    }, scene);
  }
  await p.goto(base, { waitUntil: "domcontentloaded" });
  await p.waitForSelector("canvas.excalidraw__canvas.interactive");
  await p.waitForSelector(bar + " .rw-session");
  await p.evaluate(() => document.fonts.ready);
  return p;
}

async function chooseSession(p) {
  await p.locator(".rw-session").click();
  await p
    .locator(".rw-session-menu")
    .getByRole("menuitem")
    .filter({ hasText: idle.name })
    .click();
  await p.locator(".rw-session-menu").waitFor({ state: "hidden" });
  assert.ok((await p.locator(".rw-session").innerText()).includes(idle.name));
}

async function hostMenu(browser) {
  const listing = [
    { ...idle, nodeId: "host-aaaaaa", nodeName: "A 设计主机" },
    {
      ...idle,
      id: sessions[4].id,
      nodeId: "host-bbbbbb",
      nodeName: "B 工作站",
    },
    { ...sessions[1], nodeId: "host-aaaaaa", nodeName: "A 设计主机" },
    { ...sessions[2], nodeId: "host-aaaaaa", nodeName: "A 设计主机" },
    { ...sessions[3], nodeId: "host-cccccc", nodeName: "B 工作站" },
  ];
  const p = await openBoard(browser, false, null, listing);
  const trigger = p.locator(".rw-session");
  const menu = p.locator(".rw-session-menu");
  const hosts = menu.locator(".rw-host");
  const rows = menu.locator(".rw-host-sessions button");
  await trigger.press("ArrowDown");
  await hosts.first().waitFor();
  assert.equal(await hosts.count(), 3);
  assert.equal(await rows.count(), 0);
  assert.deepEqual(await menu.locator(".rw-host-count").allTextContents(), [
    "1/3 空闲",
    "1/1 空闲",
    "0/1 空闲",
  ]);
  // The two hosts have the same display name. Keep their sessions separate.
  assert.match(await hosts.nth(1).innerText(), /bbbbbb/);
  assert.match(await hosts.last().innerText(), /cccccc/);
  await hosts.first().press("Enter");
  await rows.last().waitFor();
  assert.equal(await rows.count(), 3);
  assert.ok(await rows.nth(1).isDisabled());
  assert.ok(await rows.nth(2).isDisabled());
  assert.ok(await p.locator(".rw-action").isDisabled());
  await p.keyboard.press("ArrowDown");
  await menu.locator(".rw-host-sessions button:focus").waitFor();
  await p.keyboard.press("Enter");
  await menu.waitFor({ state: "hidden" });
  const chosen = () =>
    p.evaluate(() => JSON.parse(localStorage.getItem("rewire.session.v1")));
  assert.equal(await chosen(), listing[0].id);
  assert.equal(
    await trigger.locator(".rw-host-name").innerText(),
    listing[0].nodeName,
  );
  await trigger.click();
  await hosts.last().click();
  assert.equal(await rows.count(), 1);
  assert.ok(await rows.first().isDisabled());
  await hosts.last().click();
  assert.equal(await rows.count(), 0);
  await hosts.nth(1).click();
  assert.equal(await chosen(), listing[0].id);
  await rows.first().click();
  assert.equal(await chosen(), listing[1].id);
  await p.reload({ waitUntil: "domcontentloaded" });
  await trigger.locator(".rw-host-name").waitFor();
  assert.match(await trigger.getAttribute("title"), /bbbbbb/);
  await trigger.click();
  await menu.locator('[aria-current="true"]').waitFor();
  assert.equal(await hosts.nth(1).getAttribute("aria-expanded"), "true");
  assert.equal(await rows.count(), 1);
  await p.keyboard.press("Escape");
  await menu.waitFor({ state: "hidden" });
  await p.context().close();
  console.log(
    "Passed: host groups, idle counts, duplicate names, keyboard and saved selection",
  );
}

async function desktop(browser) {
  const p = await openBoard(browser);
  const posted = [];
  let firstRoute,
    ready,
    cancels = 0,
    status = "running";
  const firstPoll = new Promise((resolve) => {
    ready = resolve;
  });
  await p.route("**/api/canvas/turns**", async (r) => {
    const req = r.request();
    if (req.url().endsWith("/turns") && req.method() === "POST") {
      const packet = req.postDataJSON();
      posted.push(packet);
      return r.fulfill({
        json: { id: packet.id, status: "running" },
        status: 202,
      });
    }
    const { id, scene } = posted.at(-1);
    if (req.url().endsWith("/cancel")) {
      cancels++;
      return r.fulfill({ json: { id, status: "cancelled" } });
    }
    if (posted.length === 1) {
      firstRoute = r;
      ready();
      return;
    }
    const arrowId = scene.elements.findLast((e) => e.type === "arrow")?.id;
    return r.fulfill({
      json: { id, status, operation: { type: "addText", text: "50", arrowId } },
    });
  });
  const trigger = p.locator(".rw-session");
  assert.equal(await p.locator(bar + " select").count(), 0);
  assert.equal(
    await p.locator(".rw-brand img").evaluate((img) => img.naturalWidth),
    128,
  );
  assert.ok(await p.locator(".rw-action").isDisabled());
  await trigger.press("Enter");
  const menu = p.locator(".rw-session-menu");
  await menu.waitFor();
  const items = menu.getByRole("menuitem");
  await items.last().waitFor();
  assert.equal(await items.count(), sessions.length);
  for (const index of [1, 2, 3]) {
    assert.ok(await items.nth(index).isDisabled());
  }
  await p.keyboard.press("Escape");
  await menu.waitFor({ state: "hidden" });
  assert.ok(await trigger.evaluate((el) => el.matches(":focus")));
  await trigger.press("ArrowDown");
  await menu.waitFor();
  await p.keyboard.press("ArrowDown");
  await menu
    .locator('[role="menuitem"]:focus')
    .filter({ hasText: sessions.at(-1).name })
    .waitFor();
  await p.keyboard.press("Enter");
  await menu.waitFor({ state: "hidden" });
  assert.ok((await trigger.innerText()).includes(sessions.at(-1).name));
  await chooseSession(p);
  assert.ok(
    await p
      .locator(".excalidraw[tabindex]")
      .evaluate((el) => el.matches(":focus")),
  );
  await trigger.click();
  assert.ok(
    (await menu.locator('[aria-current="true"]').innerText()).includes(
      idle.name,
    ),
  );
  await p.mouse.click(400, 500);
  await menu.waitFor({ state: "hidden" });
  assert.equal(
    await p.evaluate(() =>
      JSON.parse(localStorage.getItem("rewire.session.v1")),
    ),
    idle.id,
  );
  console.log(
    "Passed: Rewire icon, keyboard, selected session, disabled sessions, outside click",
  );
  await submit(p);
  assert.ok(
    (await p.locator(".rewire-toast").innerText()).includes(
      "请先录音，或在画布上写字、绘图",
    ),
  );
  assert.equal(posted.length, 0);

  await p.mouse.click(400, 500);
  await p.keyboard.press("t");
  await p.mouse.click(482, 219);
  await p.waitForSelector("textarea.excalidraw-wysiwyg");
  await p.keyboard.insertText("再加 8 呢？");
  await p.keyboard.press("Escape");
  await waitForCount(p, 1);
  await p.keyboard.press("a");
  await p.mouse.move(530, 248);
  await p.mouse.down();
  await p.mouse.move(530, 439, { steps: 14 });
  await p.mouse.up();
  await p.keyboard.press("Escape");
  await waitForCount(p, 2);
  const before = await readScene(p);
  assert.equal(before[0].text, "再加 8 呢？");
  await submit(p);
  await p.waitForSelector(".rw-running");
  await Promise.race([
    firstPoll,
    p.waitForTimeout(6000).then(() => {
      throw Error("Missing poll");
    }),
  ]);
  assert.equal(posted[0].scene.elements[0].text, before[0].text);
  assert.ok(posted[0].preview.startsWith("/9j/"));
  assert.deepEqual(
    posted[0].scene.changes.added,
    before.map((e) => e.id),
  );
  await p.mouse.click(618, 480);
  await p.keyboard.press("Control+z");
  await p.keyboard.press("Delete");
  await p.keyboard.press("r");
  await p.mouse.move(450, 553);
  await p.mouse.down();
  await p.mouse.move(600, 610, { steps: 8 });
  await p.mouse.up();
  await p.keyboard.press("Control+=");
  await p.waitForTimeout(900);
  assert.deepEqual(
    (await readScene(p)).map((e) => e.id),
    before.map((e) => e.id),
  );
  await p.locator(".rw-action.cancel").click();
  await p.waitForSelector(".rw-session");
  await firstRoute.fulfill({
    json: {
      id: posted[0].id,
      status: "completed",
      operation: { type: "addText", text: "迟到的回复", x: 40, y: 40 },
    },
  });
  await p.waitForTimeout(850);
  assert.equal(cancels, 1);
  assert.equal((await readScene(p)).length, 2);
  console.log(
    "Passed: empty scene, busy session, preview, read-only, cancellation and stale reply",
  );

  status = "failed";
  await submit(p);
  await p.waitForSelector(".rewire-toast.error");
  assert.equal((await readScene(p)).length, 2);
  status = "running";
  await submit(p);
  await p.waitForFunction(() => !!localStorage.getItem("rewire.pending.v1"));
  await p.reload({ waitUntil: "domcontentloaded" });
  await p.waitForSelector(".rw-running");
  status = "completed";
  await p.waitForSelector(".rw-session");
  await waitForCount(p, 3);
  const after = await readScene(p);
  assert.equal(posted.length, 3);
  assert.equal(after.at(-1).text, "50");
  assert.ok(after.at(-1).y > 439);
  assert.equal(after.at(-1).customData.rewireTurn, posted.at(-1).id);
  await p.keyboard.press("Control+z");
  await waitForCount(p, 2);
  await p.keyboard.press("Control+Shift+z");
  await waitForCount(p, 3);
  console.log("Passed: failure, page reload, vertical arrow, undo and redo");
  await p.context().close();
}

async function clearRegion(browser, boundary) {
  const shape = (id, x, y, width, height, extras = {}) => ({
    id,
    type: "rectangle",
    x,
    y,
    width,
    height,
    version: 1,
    versionNonce: 1,
    roughness: 0,
    ...extras,
  });
  const fixtures = [
    boundary,
    shape("inside", 470, 305, 40, 35),
    shape("ink", 570, 315, 36, 23, {
      type: "freedraw",
      points: [
        [0, 0],
        [20, 13],
        [36, 23],
      ],
      pressures: [],
      simulatePressure: true,
    }),
    shape("prior", 502, 386, 40, 24, {
      type: "text",
      text: "42",
      originalText: "42",
      fontSize: 20,
      customData: { rewireTurn: "prior-turn" },
    }),
    shape("outside", 825, 312, 77, 37),
    shape("crossing", 665, 322, 180, 60),
    shape("locked", 560, 390, 40, 35, { locked: true }),
    shape("partial-group", 455, 355, 30, 30, { groupIds: ["split"] }),
    shape("other-half", 845, 420, 25, 25, { groupIds: ["split"] }),
    shape("corner", 321, 163, 22, 22),
    shape("crossing-line", 430, 330, 415, 0, {
      type: "line",
      points: [
        [0, 0],
        [415, 0],
      ],
    }),
  ];
  const p = await openBoard(browser, false, fixtures);
  await chooseSession(p);
  await p.waitForTimeout(450);
  let target = boundary.id,
    lastPacket;
  await p.route("**/api/canvas/turns**", async (r) => {
    const req = r.request();
    if (req.method() === "POST") {
      lastPacket = req.postDataJSON();
      return r.fulfill({
        json: { id: lastPacket.id, status: "running" },
        status: 202,
      });
    }
    return r.fulfill({
      json: {
        id: lastPacket.id,
        status: "completed",
        operation: { type: "clearInside", boundaryId: target },
      },
    });
  });
  const run = async () => {
    await submit(p);
    await p.waitForSelector(".rw-running");
    await p.waitForSelector(".rw-session");
    return p.locator(".rewire-toast").innerText();
  };
  const ids = async () => (await readScene(p)).map((el) => el.id).sort();
  const initial = fixtures.map((e) => e.id).sort();
  const kept = initial.filter((id) => !["inside", "ink", "prior"].includes(id));
  assert.match(await run(), /已清空圈内 3 个元素/);
  assert.ok(
    lastPacket.scene.elements.find((el) => el.id === boundary.id)
      .canClearInside,
  );
  assert.ok(
    !lastPacket.scene.elements.find((el) => el.id === "crossing-line")
      .canClearInside,
  );
  await waitForCount(p, kept.length);
  assert.deepEqual(await ids(), kept);
  await p.keyboard.press("Control+z");
  await waitForCount(p, initial.length);
  assert.deepEqual(await ids(), initial);
  await p.keyboard.press("Control+Shift+z");
  await waitForCount(p, kept.length);
  assert.deepEqual(await ids(), kept);
  assert.match(await run(), /没有可清空/);
  target = "crossing-line";
  assert.match(await run(), /画布未改动/);
  target = "stale";
  assert.match(await run(), /画布未改动/);
  assert.deepEqual(await ids(), kept);
  console.log(
    "Passed: " +
      boundary.type +
      " containment, locks, partial groups, crossings, bad replies, undo and redo",
  );
  await p.context().close();
}

async function mobile(browser) {
  const p = await openBoard(browser, true);
  await p.locator(".rw-session").tap();
  await p
    .locator(".rw-session-menu")
    .getByRole("menuitem")
    .filter({ hasText: idle.name })
    .tap();
  await p.locator(".rw-session-menu").waitFor({ state: "hidden" });
  const light = await p
    .locator(".rw-toolbar")
    .evaluate((el) => getComputedStyle(el).backgroundColor);
  await p.evaluate(() => localStorage.setItem("excalidraw-theme", "dark"));
  await p.reload({ waitUntil: "domcontentloaded" });
  await p
    .locator(".theme--dark .rw-session")
    .filter({ hasText: idle.name })
    .waitFor();
  const dark = await p
    .locator(".rw-toolbar")
    .evaluate((el) => getComputedStyle(el).backgroundColor);
  assert.notEqual(light, dark);
  const menu = p.locator(".rw-session-menu");
  for (const [width, height] of [
    [390, 844],
    [320, 640],
    [430, 844],
    [640, 760],
    [720, 844],
    [844, 390],
    [740, 320],
  ]) {
    await p.setViewportSize({ width, height });
    await p.locator(".rw-session").tap();
    await menu.waitFor();
    const rect = await p.locator(bar).boundingBox();
    const bounds = await menu.boundingBox();
    assert.ok(
      bounds.x >= 0 &&
        bounds.x + bounds.width <= width &&
        bounds.y >= 0 &&
        bounds.y + bounds.height <= height,
    );
    assert.ok(rect.x >= 46 && rect.x + rect.width + 46 <= width);
    if (await p.locator(".excalidraw--mobile").count()) {
      assert.ok(rect.y < 20 && bounds.y >= rect.y + rect.height);
      const bottom = await p.locator(".App-bottom-bar").boundingBox();
      assert.ok(
        bounds.y + bounds.height <= bottom.y,
        "Menu clears bottom controls",
      );
      await menu.getByRole("menuitem").last().scrollIntoViewIfNeeded();
      assert.ok(
        await menu
          .getByRole("menuitem")
          .last()
          .evaluate((el) => {
            const r = el.getBoundingClientRect();
            return el.contains(
              document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2),
            );
          }),
      );
    } else {
      assert.ok(bounds.y + bounds.height <= rect.y);
    }
    assert.equal(
      await menu
        .locator(".dropdown-menu-container")
        .evaluate((el) => getComputedStyle(el).backgroundColor),
      dark,
    );
    await p.locator(".rw-session").tap();
    await menu.waitFor({ state: "hidden" });
    assert.ok(
      await p.locator(".rw-action").evaluate((e) => {
        const r = e.getBoundingClientRect();
        return e.contains(
          document.elementFromPoint(r.x + r.width * 0.8, r.y + r.height / 2),
        );
      }),
    );
    for (const tool of await p
      .locator(".App-toolbar:visible, .App-bottom-bar:visible")
      .all()) {
      const tools = await tool.boundingBox();
      assert.ok(
        tools.y >= rect.y + rect.height || tools.y + tools.height <= rect.y,
        `Rewire overlaps drawing tools at ${width}x${height}`,
      );
    }
  }
  console.log(
    "Passed: theme, persisted session, touch menu placement and toolbar clearance at 320–844 px",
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
    if (!process.argv.includes("--region")) {
      await hostMenu(browser);
      await desktop(browser);
      await mobile(browser);
    }
    const boundary = {
      id: "ring",
      type: "ellipse",
      x: 320,
      y: 160,
      width: 420,
      height: 380,
      angle: 0.2,
      version: 1,
      versionNonce: 1,
    };
    await clearRegion(browser, boundary);
    await clearRegion(browser, {
      ...boundary,
      type: "freedraw",
      angle: 0,
      points: Array.from({ length: 80 }, (_, i) => [
        210 * Math.cos((i * Math.PI) / 40) - 210,
        190 * Math.sin((i * Math.PI) / 40),
      ]),
      x: 740,
      y: 350,
      pressures: [],
      simulatePressure: true,
    });
  } finally {
    await browser.close();
  }
}
module.exports = { openBoard, chooseSession, submit, readScene, waitForCount };
if (require.main === module)
  main().catch((e) => {
    console.error(e);
    process.exitCode = 1;
  });
