// Local, isolated Edge profiles. No real task, microphone or synthesis.
"use strict";
const assert = require("node:assert/strict");
const path = require("node:path");
const { chromium } = require("playwright");
const {
  openBoard,
  chooseSession,
  readScene,
  waitForCount,
} = require("./smoke.cjs");
const frame = Buffer.alloc(417);
frame.writeUInt32BE(0xfffb9000);
const sound = Buffer.concat(Array(34).fill(frame));
const shot = async (page, suffix) => {
  if (process.env.REWIRE_SCREENSHOTS)
    await page.screenshot({
      path: path.join(
        process.env.REWIRE_SCREENSHOTS,
        "task-" + suffix + ".png",
      ),
    });
};

function lesson(id, caption, text, x, two = false) {
  const group = [
    { type: "rectangle", x, y: 150, width: 260, height: 68, color: "#4263eb" },
    { type: "text", x: x + 20, y: 168, text },
  ];
  const steps = [{ caption, focus: [], durationMs: 1600 }];
  if (two)
    steps.push({
      caption: "接下来调整导航栏。",
      focus: ["step:1"],
      durationMs: 1200,
    });
  return {
    id: id.repeat(32),
    status: "completed",
    playable: true,
    operation: { type: "lesson", draw: two ? [group, []] : [group], steps },
  };
}
const parts = [
  lesson("a", "先看首页的导航布局。", "首页    项目    设置", 120, true),
  lesson("b", "导航已调整，接下来检查手机布局。", "项目    首页    设置", 450),
];
async function test(browser, mode) {
  const phone = mode === "phone";
  const p = await openBoard(browser, phone);
  const errors = [];
  p.on("pageerror", (e) => errors.push(e.message));
  const events = [];
  let task,
    acknowledged = 0,
    failAudio = mode === "error",
    posted = 0;
  await p.route("**/api/canvas/turns**", async (route) => {
    const request = route.request();
    const tail = new URL(request.url()).pathname.replace(
      /^\/api\/canvas\/turns\/?/,
      "",
    );
    const ok = (json) => route.fulfill({ json });
    if (tail === "") {
      task = request.postDataJSON();
      assert.match(task.ticket, /^[a-f0-9]{64}$/);
      assert.equal(task.instruction, undefined);
      assert.equal(task.task, undefined);
      assert.equal(task.scene.elements[0].text, "优化导航栏，并验证手机布局。");
      assert.deepEqual(task.authored, [task.scene.elements[0].id]);
      return ok({ id: task.id, status: "running" });
    }
    if (tail === task.id + "/cancel") {
      events.push("cancel");
      return ok({ id: task.id, status: "cancelled" });
    }
    if (tail === task.id) {
      if (acknowledged === 2)
        return ok({
          id: task.id,
          status: "completed",
          operation: {
            type: "addText",
            text: "已验证手机布局。",
            x: 450,
            y: 250,
          },
        });
      return ok({
        id: task.id,
        status: "running",
        phase: "presenting",
        presentation: parts[acknowledged],
      });
    }
    const item = parts.find((s) => tail.startsWith(s.id + "/"));
    if (item && tail.endsWith("/playback"))
      return ok({ id: item.id, steps: item.operation.steps });
    if (item && tail.includes("/speech/")) {
      if (failAudio && tail.endsWith("/0")) {
        failAudio = false;
        return route.fulfill({ status: 503, json: { error: "speech-failed" } });
      }
      return route.fulfill({ body: sound, contentType: "audio/mpeg" });
    }
    if (tail.startsWith(task.id + "/played/")) {
      const marker = tail.split("/").pop();
      const data = request.postDataJSON();
      posted++;
      assert.equal(data.ticket, task.ticket);
      assert.equal(data.instruction, undefined);
      assert.ok(data.preview.startsWith("/9j/"));
      const i = parts.findIndex((s) => s.id === marker);
      assert.equal(data.scene.elements.length, (i + 1) * 2 + 1);
      assert.ok(
        data.scene.elements.find(
          (e) => e.text === parts[i].operation.draw[0][1].text,
        ),
      );
      if (i === acknowledged) {
        events.push("played" + i);
        acknowledged++;
      }
      if (mode === "retry" && posted === 1) return route.abort();
      return ok({ id: task.id, accepted: marker });
    }
    throw Error("Unexpected task route " + tail);
  });
  await chooseSession(p);
  if (phone) await p.locator(".rw-auto").click();
  assert.equal(await p.locator(".rw-task-open,.rw-task-dialog").count(), 0);
  await p.mouse.click(phone ? 160 : 400, 420);
  await p.keyboard.press("t");
  await p.mouse.click(phone ? 72 : 430, 285);
  await p.waitForSelector("textarea.excalidraw-wysiwyg");
  await p.keyboard.insertText("优化导航栏，并验证手机布局。");
  await p.keyboard.press("Escape");
  await waitForCount(p, 1);
  await shot(p, mode + "-toolbar");
  await p.locator(".rw-action").click();
  const stage = p.locator(".rw-stage");
  const main = p.locator(".rw-play-main");
  const pause = async () => {
    await p.waitForFunction(
      () =>
        document.querySelector(".rw-play-main")?.title === "暂停" &&
        document.querySelector(".rewire-bar audio").currentTime > 0.2,
    );
    await main.click();
    await p.locator('.rw-play-main[title="继续播放"]').waitFor();
  };
  await stage.waitFor();
  if (mode === "error") {
    await p.locator('.rw-play-main[title="重试"]').waitFor();
    assert.equal(await p.getByText("只看画面").count(), 0);
    assert.deepEqual(events, []);
    await main.click();
    await pause();
    await p.keyboard.press("Escape");
  } else if (mode === "offline") {
    await p.locator('.rw-play-main[title="暂停"]').waitFor();
    await p.context().setOffline(true);
    await p.locator('.rw-play-main[title="继续播放"]').waitFor();
    await p.context().setOffline(false);
    await p.waitForTimeout(1900);
    assert.equal(
      await p.locator(".rewire-bar audio").evaluate((el) => el.paused),
      true,
    );
    assert.deepEqual(events, []);
    await main.click();
    await pause();
    await p.reload({ waitUntil: "domcontentloaded" });
    await p.locator('.rw-play-main[title="继续播放"]').waitFor();
    assert.deepEqual(events, []);
    const other = await p.context().newPage();
    await other.route("**/api/canvas/turns**", async (route) => {
      assert.ok(
        route
          .request()
          .url()
          .endsWith(task.id + "/cancel"),
      );
      events.push("cancel");
      return route.fulfill({ json: { id: task.id, status: "cancelled" } });
    });
    await other.goto(p.url(), { waitUntil: "domcontentloaded" });
    await other.getByText("请在发起页继续").waitFor();
    assert.equal(await other.locator(".rw-stage").count(), 0);
    await other.locator(".rw-action").click();
  } else if (phone) {
    await p.locator('.rw-play-main[title="继续播放"]').waitFor();
    assert.equal(
      await p.locator(".rewire-bar audio").evaluate((el) => el.paused),
      true,
    );
    await main.click();
    await pause();
    await shot(p, "phone-paused");
    await p.getByRole("button", { name: "停止任务" }).click();
  } else {
    await pause();
    assert.ok(await p.getByRole("button", { name: "下一步" }).isDisabled());
    assert.equal(
      await p.evaluate(
        () => JSON.parse(localStorage.getItem("excalidraw") || "[]").length,
      ),
      1,
    );
    await p.locator(".rw-playback input").evaluate((el) => {
      Object.getOwnPropertyDescriptor(
        HTMLInputElement.prototype,
        "value",
      ).set.call(el, el.max);
      el.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await p.waitForTimeout(1750);
    assert.deepEqual(events, []);
    assert.equal(await stage.getAttribute("data-phase"), "1");
    await main.click();
    await p.locator('.rw-stage[data-phase="2"]').waitFor();
    await pause();
    assert.deepEqual(events, []);
    await shot(p, mode + "-pause");
    await main.click();
    if (mode === "retry") {
      await p.getByRole("button", { name: "重试同步" }).click();
    }
    await p.waitForFunction(() =>
      document
        .querySelector(".rw-caption")
        ?.textContent?.includes("导航已调整"),
    );
    assert.deepEqual(events, ["played0"]);
    await waitForCount(p, 6);
    assert.deepEqual(events, ["played0", "played1"]);
    assert.equal(posted, mode === "retry" ? 3 : 2);
    assert.equal(
      (await readScene(p)).filter((e) => e.text === "已验证手机布局。").length,
      1,
    );
    assert.equal(
      await p.evaluate(() => localStorage.getItem("rewire.pending.v1")),
      null,
    );
    assert.deepEqual(errors, []);
    await p.context().close();
    console.log(
      "PASS",
      mode,
      "two checkpoints, full audio and drawing, rewind guard, fresh scenes, final reply",
    );
    return;
  }
  await stage.waitFor({ state: "hidden" });
  await p.waitForTimeout(300);
  assert.deepEqual(events, ["cancel"]);
  assert.deepEqual(errors, []);
  assert.equal(
    await p.evaluate(
      () => JSON.parse(localStorage.getItem("excalidraw") || "[]").length,
    ),
    1,
  );
  await p.context().close();
  console.log("PASS", mode, "stop, no receipt, original board kept");
}
(async () => {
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
    for (const mode of ["desktop", "phone", "error", "retry", "offline"]) {
      if (process.env.REWIRE_CASE && mode !== process.env.REWIRE_CASE) continue;
      try {
        await test(browser, mode);
      } catch (e) {
        const p = browser.contexts().at(-1)?.pages()[0];
        if (p) {
          await shot(p, mode + "-failure");
          console.log(
            await p
              .locator(".rw-running,.rw-caption,.rewire-toast")
              .allTextContents(),
          );
        }
        throw e;
      }
    }
  } finally {
    await browser.close();
  }
})().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
