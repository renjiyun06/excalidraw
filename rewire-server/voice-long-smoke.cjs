// Accelerate the actual AudioWorklet with a synthetic signal. openBoard
// intercepts the canvas API even if the in-page upload mock fails.
"use strict";
const assert = require("node:assert/strict");
const { chromium } = require("playwright");
const { openBoard, chooseSession, submit } = require("./smoke.cjs");

async function verify(browser) {
  const page = await openBoard(browser);
  try {
    await chooseSession(page);
    await page.evaluate(async () => {
      // Worklet resource requests need not pass through page.route.
      const context = new AudioContext();
      const api = Object.getPrototypeOf(context.audioWorklet);
      await context.close();
      const load = api.addModule;
      api.addModule = async function (url, options) {
        if (!String(url).includes("voice-worklet"))
          return load.call(this, url, options);
        const source = await (await fetch(url)).text();
        const marker =
          'registerProcessor("canvas-microphone", CanvasMicrophone);';
        if (!source.includes(marker)) throw Error("Missing recorder");
        const body = source.replace(
          marker,
          `
          class Accelerated extends CanvasMicrophone {
            process() {
              this.testInput ??= [[new Float32Array(128 * 1024).fill(0.25)]];
              return super.process(this.testInput);
            }
          }
          registerProcessor("canvas-microphone", Accelerated);
        `,
        );
        const local = URL.createObjectURL(
          new Blob([body], { type: "text/javascript" }),
        );
        try {
          return await load.call(this, local, options);
        } finally {
          URL.revokeObjectURL(local);
        }
      };
      const original = window.fetch.bind(window);
      const stats = (window.voiceCheck = { count: 0, size: 0, error: "" });
      window.fetch = async (url, init) => {
        if (typeof url !== "string" || !url.startsWith("/api/canvas/turns"))
          return original(url, init);
        const reply = (phase) =>
          Response.json({ id: stats.id, status: "running", phase });
        if (url === "/api/canvas/turns/voice") {
          const packet = JSON.parse(init.body);
          stats.id = packet.id;
          stats.declared = packet.voiceBytes;
          return reply("uploading");
        }
        const prefix = "/api/canvas/turns/" + stats.id + "/voice/";
        if (url.startsWith(prefix)) {
          const data = atob(JSON.parse(init.body).data);
          if (
            url !== prefix + stats.count ||
            data.length !== Math.min(512000, stats.declared - stats.size)
          )
            stats.error = "ordering or size";
          if (stats.count === 0) {
            const header = Uint8Array.from(data.slice(0, 44), (c) =>
              c.charCodeAt(0),
            );
            stats.rate = new DataView(header.buffer).getUint32(24, true);
          }
          stats.count++;
          stats.size += data.length;
          stats.tail =
            data.charCodeAt(data.length - 2) +
            data.charCodeAt(data.length - 1) * 256;
          return reply(
            stats.size === stats.declared ? "transcribing" : "uploading",
          );
        }
        if (url.endsWith("/cancel"))
          return Response.json({ id: stats.id, status: "cancelled" });
        if (window.simulatedWait && url === "/api/canvas/turns/" + stats.id)
          window.polledAfterWait = true;
        return reply("transcribing");
      };
    });
    await page.locator(".rw-mic").click();
    await page.getByRole("timer").waitFor();
    await page.waitForSelector(".rw-mic[data-mode=ready]", { timeout: 180000 });
    const duration = page.locator(".rw-mic .rw-duration");
    assert.equal(await duration.textContent(), "5:00:00");
    await page.waitForFunction(
      () => document.querySelector(".rw-voice audio").duration === 18000,
    );
    await page.locator(".rw-voice audio").evaluate((el) => {
      el.muted = true;
      el.currentTime = 17997;
    });
    await duration.click();
    await page.waitForFunction(
      () => document.querySelector(".rw-voice audio").currentTime > 17997.1,
    );
    await page.getByRole("button", { name: "暂停试听" }).click();
    console.log("PASS 5:00:00 preview and playback near the end");
    await submit(page);
    await page
      .getByText("转写中", { exact: true })
      .waitFor({ timeout: 180000 });
    const result = await page.evaluate(() => {
      const { id, ...check } = window.voiceCheck;
      return check;
    });
    assert.deepEqual(result, {
      count: 563,
      size: 288000044,
      declared: 288000044,
      rate: 8000,
      tail: 8192,
      error: "",
    });
    console.log("PASS simulated submission", result);
    await page.evaluate(() => {
      const now = Date.now;
      Date.now = () => now() + (5 * 60 + 59) * 60000;
      window.simulatedWait = true;
    });
    await page.waitForFunction(() => window.polledAfterWait);
    await page.getByText("转写中", { exact: true }).waitFor();
    console.log("PASS polling after a simulated 5 h 59 min");
    await page.locator(".rw-action").click();
    await page.locator(".rw-mic[data-mode=ready]").waitFor();
  } catch (e) {
    console.log(await page.locator(".rewire-bar").innerText());
    throw e;
  } finally {
    await page.context().close();
  }
}
(async () => {
  const browser = await chromium.launch({
    channel: process.env.REWIRE_BROWSER || "msedge",
    headless: true,
    args: [
      "--use-fake-device-for-media-stream",
      "--use-fake-ui-for-media-stream",
      "--no-proxy-server",
      "--disable-background-networking",
      "--no-first-run",
    ],
  });
  try {
    await verify(browser);
  } finally {
    await browser.close();
  }
})().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
