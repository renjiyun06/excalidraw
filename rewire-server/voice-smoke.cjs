// Isolated headless browser, synthetic microphone and intercepted API calls only.
"use strict";
const assert = require("node:assert/strict");
const path = require("node:path");
const fs = require("node:fs");
const { chromium } = require("playwright");
const { maxSeconds, acceptsBytes, block } =
  require("./voice-limits.mjs").voiceLimits();
const durationLabel =
  maxSeconds % 3600 === 0 ? `${maxSeconds / 3600} 小时` : `${maxSeconds} 秒`;
const {
  openBoard,
  chooseSession,
  submit,
  readScene,
  waitForCount,
} = require("./smoke.cjs");

// Feed known levels into a real MediaStream without playing them to the speakers.
async function testMeter(p, capture) {
  const mic = p.locator(".rw-mic");
  const meter = p.getByRole("meter", { name: "麦克风输入音量" });
  await p.evaluate(() => {
    const media = navigator.mediaDevices;
    const get = media.getUserMedia;
    media.getUserMedia = async () => {
      media.getUserMedia = get;
      const ctx = new AudioContext();
      const tone = ctx.createOscillator();
      const gain = ctx.createGain();
      const dest = ctx.createMediaStreamDestination();
      tone.connect(gain).connect(dest);
      gain.gain.value = 0;
      tone.start();
      await ctx.resume();
      window.setLevel = (v) => {
        gain.gain.value = v;
      };
      window.endTone = () => ctx.close();
      window.testTracks.push(...dest.stream.getTracks());
      return dest.stream;
    };
  });
  await mic.click();
  await meter.waitFor();
  assert.ok(
    await meter.evaluate((element) => {
      const doc = element.ownerDocument;
      const probe = doc.createElement("i");
      probe.style.color = "var(--color-primary)";
      element.appendChild(probe);
      const primary = doc.defaultView.getComputedStyle(probe).color;
      probe.remove();
      return (
        primary ===
        doc.defaultView.getComputedStyle(element.querySelector("svg")).stroke
      );
    }),
  );
  const level = async (value, min, max) => {
    await p.evaluate((v) => window.setLevel(v), value);
    await p.waitForFunction(
      ([lo, hi]) => {
        const meter = document.querySelector(".rw-meter");
        const v = Number(meter.getAttribute("aria-valuenow"));
        return meter.dataset.signal === "live" && v >= lo && v <= hi;
      },
      [min, max],
    );
    await p.waitForTimeout(180);
    const valueNow = Number(await meter.getAttribute("aria-valuenow"));
    assert.ok(valueNow >= min && valueNow <= max, String(valueNow));
    return valueNow;
  };
  await p.locator(".rw-meter[data-signal=quiet] .rw-silence").waitFor();
  assert.equal(await meter.getAttribute("aria-valuenow"), "0");
  await capture("quiet");
  const quiet = await level(0.01, 25, 45);
  const before = await meter.locator("path").getAttribute("d");
  const loud = await level(0.24, 80, 100);
  const after = await meter.locator("path").getAttribute("d");
  assert.ok(before && after && before !== after);
  await level(0.025, 40, 60);
  await level(0.12, 65, 85);
  await capture("wave");
  await level(0, 0, 0);
  await p.getByRole("button", { name: "放弃本次录音" }).click();
  await p.evaluate(() => window.endTone());
  assert.equal(await meter.count(), 0);
  assert.ok(
    await p.evaluate(() =>
      window.testTracks.every((t) => t.readyState === "ended"),
    ),
  );
  console.log("Meter silent / soft / loud / silent:", 0, quiet, loud, 0);
}

async function smoke(browser, mobile) {
  const shape = {
    id: "figure",
    type: "rectangle",
    x: 80,
    y: 180,
    width: 150,
    height: 60,
    version: 1,
    versionNonce: 457,
  };
  const p = await openBoard(browser, mobile, mobile ? [shape] : null);
  const shots = process.env.REWIRE_CHECKS;
  const capture = async (name) => {
    if (shots) {
      await p.screenshot({
        path: path.join(
          shots,
          "voice-" + name + (mobile ? "-phone" : "") + ".png",
        ),
      });
    }
  };
  const mic = p.locator(".rw-mic"),
    send = p.locator(".rw-action");
  const voice = p.locator(".rw-voice");
  const positions = async () => {
    const bounds = [];
    // The preview button includes the time and waveform. Its icon stays put.
    for (const el of [
      p.locator(".rw-toolbar"),
      mic.locator("svg:last-child"),
      send,
    ]) {
      const b = await el.boundingBox();
      assert.ok(b);
      bounds.push(b.x, b.y, b.width, b.height);
    }
    return bounds;
  };
  let idle;
  const inline = async () => {
    assert.equal(await p.locator(".rw-voice-panel").count(), 0);
    assert.equal(await p.locator(".rw-toolbar .rw-voice").count(), 1);
    const current = await positions();
    assert.ok(
      current.every((v, i) => Math.abs(v - idle[i]) < 1),
      JSON.stringify({ idle, current }),
    );
    const row = await p.locator(".rw-toolbar").boundingBox();
    for (const element of await voice
      .locator("button:visible,.rw-duration:visible,.rw-meter:visible")
      .all()) {
      const b = await element.boundingBox();
      assert.ok(
        b &&
          b.x >= row.x &&
          b.x + b.width <= row.x + row.width + 1 &&
          b.y >= row.y &&
          b.y + b.height <= row.y + row.height + 1,
      );
      assert.ok(
        await element.evaluate((el) => {
          const box = el.getBoundingClientRect();
          return el.contains(
            el.ownerDocument.elementFromPoint(
              box.x + box.width / 2,
              box.y + box.height / 2,
            ),
          );
        }),
      );
    }
  };
  let calls = 0,
    cancels = 0,
    turn,
    data,
    state = "transcribing",
    failure;
  const issues = [];
  p.on("pageerror", (e) => issues.push(e.message));
  await p.route("**/api/canvas/turns**", async (r) => {
    const req = r.request();
    const url = new URL(req.url()).pathname;
    calls++;
    try {
      if (url.endsWith("/turns/voice")) {
        turn = req.postDataJSON();
        assert.match(turn.ticket, /^[a-f0-9]{64}$/);
        assert.deepEqual(turn.authored, []);
        assert.equal(turn.instruction, undefined);
        assert.equal(turn.task, undefined);
        data = Buffer.alloc(0);
        assert.equal(
          turn.scene.elements.length,
          (mobile ? 1 : 0) + (state === "presenting" ? 1 : 0),
        );
        if (mobile) assert.equal(turn.scene.elements[0].id, "figure");
        assert.ok(turn.scene.bounds.every(Number.isFinite));
        assert.match(turn.preview, /^\/9j\//);
        assert.ok(acceptsBytes(turn.voiceBytes));
        assert.ok(!("voiceTranscript" in turn.scene));
        assert.equal(turn.scene.directDraw, true);
        return r.fulfill({
          status: 202,
          json: { id: turn.id, status: "running", phase: "uploading" },
        });
      }
      const plan = {
        id: "f".repeat(32),
        playable: true,
        operation: {
          type: "lesson",
          draw: [[{ type: "text", x: 30, y: 160, text: "导航方案" }]],
          steps: [{ caption: "先看导航方案。", focus: [] }],
        },
      };
      if (url.endsWith(plan.id + "/playback"))
        return r.fulfill({
          json: { id: plan.id, steps: plan.operation.steps },
        });
      if (url.includes(plan.id + "/speech/"))
        return r.fulfill({ status: 503, json: { error: "speech-failed" } });
      assert.ok(url.includes(turn.id));
      if (url.includes("/voice/")) {
        const chunk = Buffer.from(req.postDataJSON().data, "base64");
        assert.equal(data.length, Number(url.split("/").pop()) * block);
        assert.ok(chunk.length <= block);
        data = Buffer.concat([data, chunk]);
        return r.fulfill({
          status: 202,
          json: {
            id: turn.id,
            status: "running",
            phase:
              data.length === turn.voiceBytes ? "transcribing" : "uploading",
          },
        });
      }
      if (url.endsWith("/cancel")) {
        cancels++;
        return r.fulfill({ json: { id: turn.id, status: "cancelled" } });
      }
      const result =
        state === "presenting"
          ? { status: "running", phase: "presenting", presentation: plan }
          : state === "completed"
          ? {
              status: "completed",
              operation: { type: "addText", text: "收到", x: 60, y: 260 },
            }
          : state === "failed"
          ? { status: "transcription-failed" }
          : { status: "running", phase: "transcribing" };
      return r.fulfill({ json: { id: turn.id, ...result } });
    } catch (err) {
      failure = err;
      return r.fulfill({ status: 400, json: { error: "invalid-voice" } });
    }
  });
  const record = async () => {
    await p.locator(".rw-stop").waitFor();
    assert.equal(
      await voice.getByRole("timer").getAttribute("title"),
      `最长录制 ${durationLabel}`,
    );
    await p.locator(".rw-meter[data-signal=live] path[d]").waitFor();
    assert.ok(await send.isDisabled());
    await p.waitForTimeout(1150);
    await inline();
    assert.equal(await p.getByRole("button", { name: "停止录音" }).count(), 1);
    await capture("recording");
    await p.mouse.click(idle[4] + idle[6] / 2, idle[5] + idle[7] / 2);
    await p.waitForSelector(".rw-mic[data-mode=ready]");
    assert.equal(await p.locator(".rw-meter").count(), 0);
    await inline();
    assert.ok(await send.isEnabled());
    assert.ok(
      await p.evaluate(() =>
        window.testTracks.every((t) => t.readyState === "ended"),
      ),
    );
  };
  try {
    await chooseSession(p);
    await p.evaluate(() => {
      const media = navigator.mediaDevices;
      const get = media.getUserMedia.bind(media);
      window.testTracks = [];
      media.getUserMedia = async (constraints) => {
        if (window.testDeny)
          throw new DOMException("denied", "NotAllowedError");
        const stream = await get(constraints);
        window.testTracks.push(...stream.getTracks());
        return stream;
      };
    });
    idle = await positions();
    assert.equal(
      await mic.getAttribute("title"),
      `语音输入 · 最长 ${durationLabel}，提交时上传`,
    );
    await capture("initial");
    await testMeter(p, capture);
    assert.equal(calls, 0);
    if (!mobile) {
      await submit(p);
      await p.getByText("请先录音", { exact: false }).waitFor();
      await p.evaluate(() => (window.testDeny = true));
      await mic.click();
      await p.getByText("未获得麦克风权限", { exact: false }).waitFor();
      await p.evaluate(() => (window.testDeny = false));
      await mic.click();
      await p.locator(".rw-stop").waitFor();
      await p.getByRole("button", { name: "放弃本次录音" }).click();
      assert.ok(
        await p.evaluate(() =>
          window.testTracks.every((t) => t.readyState === "ended"),
        ),
      );
    }
    await mic.click();
    await record();
    await capture("preview");
    const preview = voice.getByRole("button", { name: "试听录音" });
    const duration = preview.locator(".rw-duration");
    const wave = mic.locator(".rw-clip-wave");
    assert.ok(await duration.isVisible());
    assert.equal(await wave.isVisible(), !mobile);
    if (!mobile) {
      const paths = await wave
        .locator("path")
        .evaluateAll((nodes) =>
          nodes.map((el) => el.getAttribute("d").split("v")[1]),
        );
      assert.ok(paths.length > 1 && new Set(paths).size > 1);
    }
    await duration.click();
    await p.waitForFunction(
      () => document.querySelector(".rw-voice audio").currentTime > 0,
    );
    await voice.getByRole("button", { name: "暂停试听" }).waitFor();
    if (!mobile) {
      // Each stroked vertical path has a zero-width bounding box.
      await wave
        .locator("path[opacity='0.35']")
        .first()
        .waitFor({ state: "attached" });
      await wave.click();
    } else {
      await mic.locator(".rw-duration").tap();
    }
    await preview.waitFor();
    assert.ok(
      await voice
        .locator("audio")
        .evaluate(
          (el) =>
            el.paused && el.currentTime > 0 && el.currentTime < el.duration,
        ),
    );
    await voice.getByRole("button", { name: "重录" }).click();
    await record();
    await voice.getByRole("button", { name: "删除录音" }).click();
    assert.equal(await voice.locator("audio").count(), 0);
    assert.equal(await mic.getAttribute("data-mode"), "idle");
    await inline();
    await mic.click();
    await record();
    assert.equal(calls, 0);
    if (mobile) {
      for (const width of [320, 360, 390]) {
        await p.setViewportSize({ width, height: 780 });
        await p.waitForTimeout(150);
        await capture("width" + width);
        for (const el of [mic, send, voice, p.locator(".rw-session")]) {
          const box = await el.boundingBox();
          assert.ok(
            box &&
              box.x >= 0 &&
              box.width >= 24 &&
              box.x + box.width <= width + 1,
            JSON.stringify([width, box]),
          );
        }
      }
    }
    await submit(p);
    await p.getByText("转写中", { exact: true }).waitFor();
    assert.equal(data.length, turn.voiceBytes);
    assert.equal(data.toString("ascii", 0, 4), "RIFF");
    assert.equal(data.readUInt32LE(4), data.length - 8);
    assert.equal(data.readUInt32LE(24), 16000);
    assert.equal(data.readUInt16LE(22), 1);
    assert.equal(data.readUInt16LE(34), 16);
    assert.equal(data.readUInt32LE(40), data.length - 44);
    if (shots && !mobile)
      fs.writeFileSync(path.join(shots, "voice-synthetic.wav"), data);
    assert.ok(
      await p.evaluate(() => !JSON.stringify(localStorage).includes("UklGR")),
    );
    await capture("waiting");
    await send.click();
    await mic.waitFor();
    await p.waitForTimeout(100);
    assert.equal(cancels, 1);
    assert.equal(await mic.getAttribute("data-mode"), "ready");
    state = "failed";
    await submit(p);
    await p.getByText("语音转写失败", { exact: false }).waitFor();
    assert.equal(await mic.getAttribute("data-mode"), "ready");
    assert.equal((await readScene(p)).length, mobile ? 1 : 0);
    state = "completed";
    await submit(p);
    await p.waitForSelector(".rw-mic[data-mode=idle]");
    await waitForCount(p, mobile ? 2 : 1);
    assert.equal((await readScene(p)).at(-1).text, "收到");
    // Same submit button and transport. Only the session response decides
    // whether there is work to release after playback.
    assert.equal(await p.locator(".rw-task-open,.rw-task-dialog").count(), 0);
    state = "presenting";
    await mic.click();
    await record();
    await submit(p);
    await p.getByRole("button", { name: "停止任务" }).click();
    await mic.waitFor();
    await p.waitForTimeout(100);
    assert.equal(cancels, 2);
    assert.deepEqual(issues, []);
    if (failure) throw failure;
    console.log(
      mobile ? "mobile + drawing" : "desktop + blank",
      "PASS",
      data.length,
      "bytes",
    );
  } catch (error) {
    await capture("error");
    console.log(await p.locator(".rewire-bar").innerText(), issues);
    throw failure || error;
  } finally {
    await p.context().close();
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
    await smoke(browser, false);
    await smoke(browser, true);
  } finally {
    await browser.close();
  }
})().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
