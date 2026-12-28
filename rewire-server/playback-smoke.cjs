// Offline smoke test, isolated browser. No real board, session, or cloud traffic.
"use strict";
const assert = require("node:assert/strict");
const { chromium } = require("playwright");
const { openBoard, readScene } = require("./smoke.cjs");

// Silent MPEG-1 Layer III frames at 128 kbps and 44.1 kHz.
const frame = Buffer.alloc(417);
frame.writeUInt32BE(0xfffb9000);
const sound = Buffer.concat(Array(160).fill(frame));
const id = "a".repeat(32);
const steps = [
  { caption: "先看底边。", focus: ["leg"] },
  { caption: "再看答案。", focus: [] },
];

async function playback(browser, mobile) {
  const rect = {
    x: 80,
    y: 180,
    width: 180,
    height: 32,
    version: 1,
    versionNonce: 13,
  };
  const p = await openBoard(browser, mobile, [
    {
      ...rect,
      type: "line",
      id: "leg",
      height: 0,
      points: [
        [0, 0],
        [180, 0],
      ],
    },
    {
      ...rect,
      type: "text",
      id: "result",
      y: 252,
      text: "12",
      fontSize: 20,
      customData: { rewireTurn: id },
    },
  ]);
  const calls = [];
  let missing = false;
  await p.route("**/api/canvas/turns/**", (r) => {
    const req = r.request();
    const endpoint = new URL(req.url()).pathname;
    calls.push([
      req.method(),
      endpoint,
      req.postData(),
      req.headers()["x-canvas-board"],
    ]);
    if (missing)
      return r.fulfill({ status: 404, json: { error: "no-playback" } });
    if (endpoint.endsWith("/playback"))
      return r.fulfill({ json: { id, steps } });
    if (calls.length === 2)
      return r.fulfill({ status: 202, json: { status: "pending" } });
    return r.fulfill({ contentType: "audio/mpeg", body: sound });
  });
  const panel = p.locator(".rw-playback");
  const play = p.locator(".rw-listen");
  const media = p.locator(".rewire-bar audio");
  const main = panel.locator(".rw-play-main");
  const buttons = panel.locator(".rw-transport button");
  const initial = (await readScene(p)).map((el) => el.id);
  assert.equal(calls.length, 0);
  await play.click();
  await p.waitForFunction(() => {
    const a = document.querySelector(".rewire-bar audio");
    return (
      a.src.startsWith("blob:") &&
      !a.paused &&
      a.currentTime > 0.1 &&
      Number(
        document
          .querySelector(".rw-speaking-focus polyline")
          ?.getAttribute("stroke-dashoffset") ?? 1,
      ) < 1
    );
  });
  await main.click();
  await p.locator(".rw-speaking-focus polyline").waitFor({ state: "attached" });
  assert.equal(
    await panel.locator(".rw-caption").textContent(),
    steps[0].caption,
  );
  assert.ok(await media.evaluate((a) => a.paused));
  await buttons.last().click();
  assert.equal(await media.evaluate((a) => a.playbackRate), 1.25);
  const box = await panel.boundingBox();
  assert.ok(box.x >= 0 && box.x + box.width <= p.viewportSize().width + 1);
  await buttons.nth(2).click();
  await p.locator(".rw-speaking-focus rect").waitFor();
  assert.equal(
    await panel.locator(".rw-caption").textContent(),
    steps[1].caption,
  );
  await buttons.first().click();
  await p.locator(".rw-speaking-focus polyline").waitFor({ state: "attached" });
  await p.keyboard.press("Escape");
  await panel.waitFor({ state: "hidden" });
  assert.ok(await media.evaluate((a) => a.paused && !a.getAttribute("src")));
  assert.deepEqual(
    (await readScene(p)).map((el) => el.id),
    initial,
  );
  const prefix = "/api/canvas/turns/" + id;
  assert.equal(calls[0][1], prefix + "/playback");
  assert.ok(calls.some(([, url]) => url === prefix + "/speech/1"));
  for (const [method, url, body, board] of calls) {
    assert.ok(
      ["/playback", "/speech/0", "/speech/1"].some((s) => prefix + s === url),
    );
    assert.equal(method, url.endsWith("/playback") ? "GET" : "POST");
    assert.equal(body, null);
    assert.match(board, /^[a-f0-9]{64}$/);
  }
  missing = true;
  await play.click();
  await panel.locator(".rw-play-main[title='重试']").waitFor();
  await panel.locator(".rw-play-head button").click();
  await panel.waitFor({ state: "hidden" });
  await p.context().close();
  console.log(
    "Passed playback, polling, focus, controls, cleanup and missing audio",
    mobile ? "mobile" : "desktop",
  );
}
async function progressive(browser, mobile) {
  const p = await openBoard(browser, mobile, [
    {
      id: "answer",
      type: "text",
      x: 180,
      y: 250,
      width: 130,
      height: 32,
      text: "分步演示",
      fontSize: 20,
      version: 1,
      versionNonce: 21,
      customData: { rewireTurn: id },
    },
  ]);
  const segments = Array.from({ length: 6 }, (_, i) => ({
    caption: "第" + (i + 1) + "段。",
  }));
  const requests = [];
  const errors = [];
  p.on("pageerror", (e) => errors.push(e.message));
  const releases = [];
  const gates = segments.map(
    (_, i) =>
      new Promise((resolve) => {
        releases[i] = resolve;
      }),
  );
  let inflight = 0,
    peak = 0,
    single = false;
  await p.route("**/api/canvas/turns/**", async (route) => {
    const url = route.request().url();
    if (url.endsWith("/playback"))
      return route.fulfill({
        json: { id, steps: single ? segments.slice(0, 1) : segments },
      });
    const i = Number(url.split("/").pop());
    requests.push(i);
    inflight++;
    peak = Math.max(peak, inflight);
    await gates[i];
    inflight--;
    if (i === 4 && requests.filter((index) => index === 4).length === 1)
      return route.fulfill({ status: 502, json: { error: "speech-failed" } });
    return route.fulfill({ contentType: "audio/mpeg", body: sound });
  });
  const main = p.locator(".rw-play-main"),
    media = p.locator(".rewire-bar audio");
  const next = p.locator('.rw-transport [title="下一步"]');
  const waitRequest = async (index) => {
    for (let i = 0; i < 80 && !requests.includes(index); i++)
      await p.waitForTimeout(40);
    assert.ok(requests.includes(index), "Missing speech segment " + index);
  };
  const hear = async (i) =>
    p.waitForFunction((caption) => {
      const audio = document.querySelector(".rewire-bar audio");
      return (
        audio?.src.startsWith("blob:") &&
        audio.currentTime > 0.09 &&
        !audio.paused &&
        document.querySelector(".rw-caption")?.textContent === caption
      );
    }, segments[i].caption);
  try {
    await p.locator(".rw-listen").click();
    await waitRequest(0);
    await waitRequest(1);
    assert.equal(inflight, 2);
    releases[1]();
    await waitRequest(2);
    releases[2]();
    await waitRequest(3);
    assert.equal(await media.evaluate((a) => a.src.startsWith("blob:")), false);
    assert.match(await p.locator(".rw-caption").textContent(), /1\s*\/\s*2/);
    releases[0]();
    await hear(0);
    await waitRequest(4);
    const first = await media.evaluate((a) => a.src);
    releases[4]();
    await waitRequest(5);
    await p.waitForTimeout(130);
    assert.equal(await media.evaluate((a) => a.src), first);
    await hear(0);
    await next.click();
    await hear(1);
    await next.click();
    await hear(2);
    await next.click();
    await p.getByText(/正在准备第 4 段语音/).waitFor();
    await main.click();
    releases[3]();
    await p.locator(".rw-playback input:enabled").waitFor();
    assert.ok(await media.evaluate((a) => a.paused));
    assert.equal(
      await p.locator(".rw-caption").textContent(),
      segments[3].caption,
    );
    await main.click();
    await hear(3);
    await next.click();
    await p.locator('.rw-play-main[title="重试"]').waitFor();
    assert.match(await p.locator(".rw-caption").textContent(), /第 5 段/);
    await main.click();
    await hear(4);
    assert.deepEqual(requests.slice().sort(), [0, 1, 2, 3, 4, 4, 5]);
    assert.equal(peak, 2);
    await p.keyboard.press("Escape");
    releases[5]();
    await p.waitForTimeout(150);
    assert.equal(await p.locator(".rw-playback").count(), 0);
    assert.ok(await media.evaluate((a) => a.paused && !a.getAttribute("src")));
    single = true;
    await p.locator(".rw-listen").click();
    await hear(0);
    assert.equal(requests.length, 8);
    assert.deepEqual(errors, []);
    console.log(
      "Passed two concurrent speech requests, out-of-order opening, late failure, pause while buffering, single-step retry, cancel and single clip",
      mobile ? "touch" : "desktop",
    );
  } finally {
    for (const release of releases) release();
    await p.context().close();
  }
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
    await playback(browser, false);
    await playback(browser, true);
    await progressive(browser, false);
    await progressive(browser, true);
  } finally {
    await browser.close();
  }
}
main().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
