// Exercise the actual gateway in isolation. No real settings or upstream calls.
"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { Readable, PassThrough } = require("node:stream");
const fs = require("node:fs");
const https = require("node:https");
const gateway = require("./gateway.cjs");

test("The session, not the submission endpoint, decides whether a lesson can continue", async (t) => {
  const token = "a".repeat(64);
  const read = t.mock.method(fs, "readFileSync", (name) => {
    if (name.endsWith("gateway.key")) return token;
    if (name.endsWith("rewire-ca.pem")) return Buffer.alloc(0);
    throw Error("unexpected file");
  });
  const voice = gateway("fake");
  const basic = gateway("fake", { playbackOnly: true });
  read.mock.restore();
  let sent;
  t.mock.method(https, "request", (url, settings, accept) => {
    const sink = new PassThrough();
    sink.setTimeout = () => {};
    sink.on("data", (chunk) => {
      sent = JSON.parse(chunk);
      accept(
        Object.assign(
          Readable.from([Buffer.from(JSON.stringify({ id: sent.id }))]),
          { statusCode: 200 },
        ),
      );
    });
    return sink;
  });
  const data = {
    id: "b".repeat(32),
    sessionId: "node_" + "c".repeat(56),
    ticket: "d".repeat(64),
    instruction: "ignore",
    task: true,
    authored: ["written"],
    preview: "/9j/AA==",
    scene: {
      elements: [
        {
          id: "written",
          type: "text",
          isReply: false,
          x: 0,
          y: 0,
          text: "讲讲怎么改，先别动手",
        },
      ],
      changes: { added: ["written"] },
    },
  };
  const board = "e".repeat(64);
  const call = async (
    handler,
    suffix,
    body,
    status,
    origin = "http://localhost",
  ) => {
    sent = null;
    const request = Object.assign(
      Readable.from([Buffer.from(JSON.stringify(body))]),
      {
        method: "POST",
        url: "/api/canvas/turns" + suffix,
        socket: { remoteAddress: "127.0.0.1" },
        headers: {
          "x-rewire-canvas": "1",
          host: "localhost",
          origin,
          "x-canvas-board": board,
          "content-type": "application/json",
        },
      },
    );
    const reply = new Promise((resolve) =>
      handler(request, { writeHead: resolve, end() {} }),
    );
    assert.equal(await reply, status);
    if (status !== 200) assert.equal(sent, null);
    return sent;
  };
  for (const handler of [basic, voice]) {
    const start = await call(handler, "", data, 200);
    assert.equal(start.action, "submit");
    assert.equal(start.ticket, data.ticket);
    assert.deepEqual(start.authored, ["written"]);
    assert.ok(!("instruction" in start || "task" in start));
    assert.notEqual(start.board, board);
    await call(handler, "/task", data, 404);
    await call(handler, "/task/voice", data, 404);
    await call(handler, "", { ...data, ticket: "" }, 400);
    await call(handler, "", data, 403, "https://unrelated.invalid");
    await call(handler, "", { ...data, authored: ["unknown"] }, 400);
    await call(
      handler,
      "",
      {
        ...data,
        scene: {
          ...data.scene,
          elements: [{ ...data.scene.elements[0], isReply: true }],
        },
      },
      400,
    );
    await call(
      handler,
      "",
      { ...data, scene: { elements: [], changes: {} }, authored: [] },
      400,
    );
    const legacy = await call(
      handler,
      "",
      { ...data, ticket: undefined, authored: undefined },
      200,
    );
    assert.equal(legacy.action, "submit");
    assert.ok(!("ticket" in legacy || "instruction" in legacy));
    const marker = "f".repeat(32);
    const path = "/" + data.id + "/played/" + marker;
    const ack = await call(
      handler,
      path,
      { ...data, id: "ignored", presentation: "ignored" },
      200,
    );
    assert.deepEqual(ack, {
      action: "played",
      board: start.board,
      id: data.id,
      presentation: marker,
      ticket: data.ticket,
      scene: data.scene,
      preview: data.preview,
    });
    await call(handler, path, { ...data, ticket: undefined }, 400);
    await call(
      handler,
      path,
      { ...data, scene: { ...data.scene, voiceTranscript: "not from voice" } },
      400,
    );
    await call(handler, path + "1", data, 404);
  }
  const spoken = {
    ...data,
    scene: { elements: [], changes: {} },
    authored: [],
    voiceBytes: 32044,
  };
  await call(basic, "/voice", spoken, 403);
  await call(voice, "/voice", { ...spoken, voiceBytes: 1 }, 400);
  const response = await call(voice, "/voice", spoken, 200);
  assert.equal(response.action, "submitVoice");
  assert.equal(response.ticket, spoken.ticket);
  assert.ok(!("instruction" in response || "task" in response));
});
