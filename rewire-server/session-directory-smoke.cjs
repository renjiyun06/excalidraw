// Read-only session picker regression test. The API and names are fixtures.
"use strict";
const assert = require("node:assert/strict");
const path = require("node:path");
const { chromium } = require("playwright");
const { openBoard } = require("./smoke.cjs");

const project = { id: "board", name: "Excalidraw", project: true };
const lessons = { id: "math", name: "几何课", project: false };
const work = { id: "work", name: "日常工作", project: false };
const session = (char, name, trail, extra) => ({
  id: "node_" + char.repeat(56),
  nodeId: "host-a",
  nodeName: "本机",
  online: true,
  paused: false,
  busy: false,
  name,
  trail,
  ...extra,
});

async function shortNameInLongFolder(browser) {
  const folder = { ...lessons, name: "几何课程资料与教学计划整理小组" };
  const selected = session("b", "002", [project, folder]);
  const p = await openBoard(browser, false, null, [selected]);
  const trigger = p.locator(".rw-session");
  const menu = p.locator(".rw-session-menu");
  await trigger.click();
  await menu.getByRole("searchbox").fill(selected.name);
  await menu.locator(".rw-result").click();
  await menu.waitFor({ state: "hidden" });
  const name = trigger.locator(".rw-name");
  assert.equal(await name.textContent(), selected.name);
  assert.ok((await trigger.getAttribute("title")).includes(folder.name));
  for (const width of [781, 641, 390]) {
    await p.setViewportSize({ width, height: 800 });
    assert.ok(
      await name.evaluate(
        (el) => el.clientWidth > 0 && el.scrollWidth <= el.clientWidth + 1,
      ),
      `Short session number clipped at ${width}px`,
    );
  }
  await p.context().close();
}

async function directory(browser, mobile) {
  const selected = session("c", "会话 04", [project]);
  const listing = [
    session("a", "主会话", []),
    session("b", "资料整理", [work]),
    selected,
    session("d", "动态几何", [project, lessons]),
    session("e", "讲解演示", [project, lessons], { busy: true }),
    session("f", "会话 04", [], { nodeId: "host-b", nodeName: "演示电脑" }),
  ];
  // A nonempty board keeps the welcome screen out of the picker preview.
  const p = await openBoard(
    browser,
    mobile,
    [
      {
        id: "sample",
        type: "rectangle",
        x: 440,
        y: 135,
        width: 110,
        height: 64,
        angle: 0,
        version: 1,
        versionNonce: 1,
      },
    ],
    listing,
  );
  const trigger = p.locator(".rw-session");
  const menu = p.locator(".rw-session-menu");
  const host = menu.locator(".rw-host").filter({ hasText: "本机" });
  const projectRow = menu.locator(".rw-project-row");
  const folder = menu.locator(".rw-folder").filter({ hasText: "几何课" });
  const input = menu.getByRole("searchbox");
  const choose = (target) => (mobile ? target.tap() : target.click());
  const chosen = () =>
    p.evaluate(() => JSON.parse(localStorage.getItem("rewire.session.v1")));
  const capture = async (file) => {
    if (!process.env.REWIRE_PICKER_SHOTS) return;
    const bounds = await menu.boundingBox();
    const bar = await p.locator(".rewire-bar").boundingBox();
    const { width, height } = p.viewportSize();
    const top = Math.max(0, Math.min(bounds.y, bar.y) - 20);
    const left = Math.max(0, Math.min(bounds.x, bar.x) - 22);
    await p.screenshot({
      path: path.join(process.env.REWIRE_PICKER_SHOTS, file + ".png"),
      clip: {
        x: left,
        y: top,
        width:
          Math.min(
            width,
            Math.max(bounds.x + bounds.width, bar.x + bar.width) + 22,
          ) - left,
        height:
          Math.min(
            height,
            Math.max(bounds.y + bounds.height, bar.y + bar.height) + 20,
          ) - top,
      },
    });
  };
  await choose(trigger);
  await choose(host);
  await projectRow.waitFor();
  assert.match(await host.innerText(), /4\/5/);
  assert.equal(await menu.locator(".rw-leaf").count(), 1);
  assert.equal(await projectRow.getAttribute("aria-expanded"), "false");
  assert.match(await projectRow.innerText(), /2\/3/);
  await choose(projectRow);
  await choose(menu.locator(".rw-leaf").filter({ hasText: selected.name }));
  await menu.waitFor({ state: "hidden" });
  assert.equal(await chosen(), selected.id);
  const parent = trigger.locator(".rw-host-name");
  const divider = trigger.locator(".rw-path-divider");
  assert.equal(await parent.textContent(), "Excalidraw");
  assert.equal(await parent.isVisible(), !mobile);
  assert.equal(await divider.isVisible(), !mobile);
  if (!mobile) {
    const group = await parent.boundingBox();
    const name = await trigger.locator(".rw-name").boundingBox();
    assert.ok(group.x + group.width < name.x);
    assert.ok(Math.abs(group.y - name.y) < 3);
  }
  assert.match(await trigger.getAttribute("title"), /本机 \/ Excalidraw/);
  assert.ok(
    await trigger
      .locator(".rw-name")
      .evaluate((el) => el.scrollWidth <= el.clientWidth + 1),
  );
  await choose(trigger);
  await folder.waitFor();
  assert.equal(await folder.getAttribute("aria-expanded"), "false");
  assert.equal(await menu.locator('[aria-current="true"]').count(), 1);
  await choose(folder);
  const nested = menu.locator(".rw-children .rw-children .rw-leaf");
  assert.equal(await nested.count(), 2);
  assert.ok(await nested.last().isDisabled());
  assert.equal(await menu.locator("a,[draggable=true]").count(), 0);
  if (!mobile) await p.mouse.move(10, 10);
  await capture(mobile ? "mobile" : "directory");
  if (!mobile) {
    // A status poll must not collapse the user's open branch or reorder its rows.
    listing[4].busy = false;
    await p.waitForFunction(() =>
      document.querySelector(".rw-project-row").innerText.includes("3/3"),
    );
    assert.equal(await nested.count(), 2);
    assert.ok(await nested.last().isEnabled());
    await p.keyboard.press("/");
    assert.equal(
      await input.evaluate((el) => el === el.ownerDocument.activeElement),
      true,
    );
  }
  await choose(input);
  await input.fill("会话 04");
  const hits = menu.locator(".rw-result");
  await hits.nth(1).waitFor();
  assert.equal(await hits.count(), 2);
  assert.deepEqual(await hits.locator(".rw-result-path").allTextContents(), [
    "本机 / Excalidraw",
    "演示电脑",
  ]);
  await capture(mobile ? "mobile-search" : "search");
  await input.fill("没这个会话");
  await menu.getByText("没有匹配的会话").waitFor();
  await input.fill("本机 exca 几何课 动态");
  assert.equal(await hits.count(), 1);
  assert.equal(
    await hits.locator(".rw-result-path").innerText(),
    "本机 / Excalidraw / 几何课",
  );
  if (mobile) {
    await choose(hits.first());
  } else {
    await input.press("ArrowDown");
    await p.keyboard.press("Enter");
  }
  await menu.waitFor({ state: "hidden" });
  assert.equal(await chosen(), listing[3].id);
  assert.equal(await parent.textContent(), "几何课");
  assert.match(
    await trigger.getAttribute("title"),
    /本机 \/ Excalidraw \/ 几何课/,
  );
  await choose(trigger);
  await menu.locator(".rw-children .rw-children [aria-current=true]").waitFor();
  assert.equal(await input.inputValue(), "");
  if (mobile) {
    for (const [width, height] of [
      [320, 640],
      [390, 844],
      [740, 320],
    ]) {
      await p.setViewportSize({ width, height });
      await menu.locator("[aria-current=true]").scrollIntoViewIfNeeded();
      const box = await menu.boundingBox();
      assert.ok(
        box.x >= 0 &&
          box.y >= 0 &&
          box.x + box.width <= width + 1 &&
          box.y + box.height <= height + 1,
      );
      assert.ok(
        await menu
          .locator(".rw-directory")
          .evaluate((el) => el.scrollWidth <= el.clientWidth + 1),
      );
    }
  } else {
    listing.splice(3, 1);
    await p.waitForFunction(
      () => localStorage.getItem("rewire.session.v1") === null,
    );
    await p
      .locator(".rewire-toast")
      .filter({ hasText: "请重新选择" })
      .waitFor();
    assert.ok(await p.locator(".rw-action").isDisabled());
    assert.equal(await menu.locator("[aria-current]").count(), 0);
  }
  await p.context().close();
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
    await Promise.all([
      directory(browser, false),
      directory(browser, true),
      shortNameInLongFolder(browser),
    ]);
    console.log(
      "PASS: hierarchy, search, duplicate names, touch, polling, stale selection and keyboard",
    );
  } finally {
    await browser.close();
  }
})().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
