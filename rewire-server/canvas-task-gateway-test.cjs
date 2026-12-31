// Exercise the actual gateway in isolation. No real settings or upstream calls.
"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { Readable, PassThrough } = require("node:stream");
const fs = require("node:fs");
const https = require("node:https");
const gateway = require("./gateway.cjs");
const { voiceLimits } = require("./voice-limits.mjs");

function setup(t, voiceMaxSeconds) {
  const token = "a".repeat(64);
  const read = t.mock.method(fs, "readFileSync", (name) => {
    if (name.endsWith("gateway.key")) return token;
    if (name.endsWith("rewire-ca.pem")) return Buffer.alloc(0);
    throw Error("unexpected file");
  });
  const voice = gateway("fake", {
    localPeer: "192.168.1.3",
    playbackOnly: false,
    voiceMaxSeconds,
  });
  const basic = gateway("fake", { playbackOnly: true });
  read.mock.restore();
  let sent, forwardedPeer;
  t.mock.method(https, "request", (url, settings, accept) => {
    forwardedPeer = settings.headers["X-Canvas-Client"];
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
    if (status === 200 && handler === voice)
      assert.equal(forwardedPeer, "192.168.1.3");
    return sent;
  };
  return { basic, voice, data, board, call };
}

test("The session, not the submission endpoint, decides whether a lesson can continue", async (t) => {
  const { basic, voice, data, board, call } = setup(t);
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

// Exercise the full block budget, including three-digit indices.
for (const seconds of [undefined, 60, 120]) {
  const duration = seconds ?? voiceLimits().maxSeconds;
  test(`voice length and block routes (${duration} s)`, async (t) => {
    const { voice, basic, data, call } = setup(t, seconds);
    const max = Math.min(500000000, 44 + duration * 32000);
    const start = (voiceBytes, status) =>
      call(voice, "/voice", { ...data, voiceBytes }, status);
    for (const size of [4842, 9645, "9644", max + 2]) {
      await start(size, 400);
    }
    await start(4844, 200);
    await start(9644, 200);
    await start(44 + 61 * 32000, duration >= 61 ? 200 : 400);
    assert.equal((await start(max, 200)).voiceBytes, max);
    await call(
      voice,
      "/voice",
      { ...data, voiceMaxSeconds: duration + 1, voiceBytes: max + 2 },
      400,
    );

    const prefix = `/${data.id}/voice/`;
    const chunk = (size) => ({ data: Buffer.alloc(size).toString("base64") });
    const first = (size, hz, bytes) => {
      const pcm = Buffer.alloc(size);
      pcm.write("RIFF");
      pcm.writeUInt32LE(bytes - 8, 4);
      pcm.write("WAVEfmt ", 8);
      pcm.writeUInt32LE(16, 16);
      pcm.writeUInt16LE(1, 20);
      pcm.writeUInt16LE(1, 22);
      pcm.writeUInt32LE(hz, 24);
      pcm.writeUInt32LE(hz * 2, 28);
      pcm.writeUInt16LE(2, 32);
      pcm.writeUInt16LE(16, 34);
      pcm.write("data", 36);
      pcm.writeUInt32LE(bytes - 44, 40);
      return { data: pcm.toString("base64") };
    };
    await call(voice, prefix + "0", first(9642, 16000, 9642), 400);
    await call(voice, prefix + "0", first(4844, 8000, 4844), 200);
    const lowMax = 44 + duration * 16000;
    await start(lowMax, 200);
    await call(voice, prefix + "0", first(512000, 8000, lowMax), 200);
    await call(voice, prefix + "0", first(512000, 8000, lowMax + 2), 400);
    await call(voice, prefix + "0", first(512000, 16000, max + 2), 400);
    const blocks = Math.ceil(max / 512000);
    for (let index = 0; index < blocks; index++) {
      const size = Math.min(512000, max - index * 512000);
      const sent = await call(
        voice,
        prefix + index,
        index ? chunk(size) : first(size, 16000, max),
        200,
      );
      assert.equal(sent.action, "voiceBlock");
      assert.equal(sent.index, index);
      assert.equal(Buffer.from(sent.data, "base64").length, size);
    }
    const last = blocks - 1;
    await call(voice, prefix + last, chunk(max - last * 512000 + 1), 400);
    await call(voice, prefix + "0", chunk(512001), 400);
    await call(voice, prefix + "0", { data: "A".repeat(960 * 1024) }, 413);
    for (const invalid of [blocks, "01", "-1", "1e0"]) {
      await call(voice, prefix + invalid, chunk(2), 404);
    }
    await call(basic, prefix + "0", chunk(2), 403);
    await call(
      voice,
      prefix + last,
      chunk(2),
      403,
      "https://unrelated.invalid",
    );
  });
}
