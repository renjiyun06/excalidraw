// Canvas-only same-origin gateway. Never pass the caller's headers or arbitrary paths upstream.
"use strict";
const fs = require("node:fs");
const https = require("node:https");
const path = require("node:path");
const crypto = require("node:crypto");
const { voiceLimits } = require("./voice-limits.mjs");
const MAX = 960 * 1024;
const ID = /^[a-f0-9]{32}$/;
const BOARD = /^[a-f0-9]{64}$/;

function gateway(
  config,
  { playbackOnly = false, localPeer = "192.168.1.5", voiceMaxSeconds } = {},
) {
  const voice = voiceLimits(voiceMaxSeconds);
  const ca = fs.readFileSync(path.join(config, "rewire-ca.pem"));
  const token = fs
    .readFileSync(path.join(config, "gateway.key"), "utf8")
    .trim();
  if (!BOARD.test(token)) throw Error("Invalid canvas proxy configuration");
  const target = new URL("https://192.168.1.11:47664/node/sessions");
  const agent = new https.Agent({
    ca,
    keepAlive: true,
    maxSockets: 10,
    timeout: 12000,
  });
  const rates = new Map();

  return async function canvas(req, res) {
    function send(status, data) {
      if (res.writableEnded || res.destroyed) return;
      res.writeHead(status, {
        "Content-Type": "application/json; charset=utf-8",
        "Cache-Control": "no-store",
        "X-Content-Type-Options": "nosniff",
      });
      res.end(JSON.stringify(data));
    }
    const reject = (status, error) => send(status, { error });
    const host = req.headers.host;
    const ip = req.socket.remoteAddress;
    // Only the local HTTPS proxy can supply a LAN client address.
    const forwarded = req.headers["x-forwarded-for"];
    const peer =
      ip !== "127.0.0.1"
        ? ip
        : !playbackOnly &&
          typeof forwarded === "string" &&
          /^192\.168\.1\.\d{1,3}$/.test(forwarded)
        ? forwarded
        : localPeer;
    const origin = req.headers.origin;
    if (
      req.headers["x-rewire-canvas"] !== "1" ||
      (req.method === "POST" && !origin) ||
      (origin && origin !== "http://" + host) ||
      (req.headers["sec-fetch-site"] &&
        req.headers["sec-fetch-site"] !== "same-origin")
    ) {
      return reject(403, "forbidden");
    }
    const now = Date.now();
    let rate = rates.get(peer);
    if (!rate || now >= rate.end) {
      rate = { end: now + 60000, count: 0, submits: 0, blocks: 0 };
      rates.set(peer, rate);
    }
    const route = req.url.split("?")[0];
    // The session interprets the whole submission. Voice only changes how
    // the input is delivered. The browser cannot select an execution mode.
    const voiceStart = route === "/api/canvas/turns/voice";
    const played =
      /^\/api\/canvas\/turns\/([a-f0-9]{32})\/played\/([a-f0-9]{32})$/.exec(
        route,
      );
    const block =
      /^\/api\/canvas\/turns\/([a-f0-9]{32})\/voice\/(0|[1-9]\d*)$/.exec(route);
    // A single legal recording can require 977 sequential requests.
    if (
      block
        ? ++rate.blocks > Math.max(180, 2 * voice.maxBlocks)
        : ++rate.count > 180
    )
      return reject(429, "rate");
    if (block && Number(block[2]) >= voice.maxBlocks)
      return reject(404, "not-found");
    if ((voiceStart || block) && (playbackOnly || ip !== "127.0.0.1"))
      return reject(403, "voice-https");
    const playback =
      /^\/api\/canvas\/turns\/([a-f0-9]{32})\/(playback|speech\/(\d{1,3}))$/.exec(
        route,
      );
    const match = /^\/api\/canvas\/turns\/([a-f0-9]{32})(\/cancel)?$/.exec(
      route,
    );
    let payload;
    const boardKey = req.headers["x-canvas-board"];
    if (route === "/api/canvas/sessions" && req.method === "GET") {
      payload = { action: "sessions" };
    } else {
      if (typeof boardKey !== "string" || !BOARD.test(boardKey))
        return reject(403, "forbidden");
      const board = crypto
        .createHmac("sha256", token)
        .update(boardKey)
        .digest("hex");
      if (playback && req.method === (playback[3] ? "POST" : "GET")) {
        // Only accept a reference to a server-issued step. Never forward arbitrary text.
        if (
          req.headers["transfer-encoding"] ||
          Number(req.headers["content-length"] || 0) !== 0
        ) {
          return reject(400, "invalid-request");
        }
        payload = {
          action: playback[3] ? "speech" : "playback",
          board,
          id: playback[1],
        };
        if (playback[3]) payload.index = Number(playback[3]);
      } else if (match && req.method === (match[2] ? "POST" : "GET")) {
        payload = {
          action: match[2] ? "cancel" : "status",
          board,
          id: match[1],
        };
      } else if (
        (route === "/api/canvas/turns" || played || voiceStart || block) &&
        req.method === "POST"
      ) {
        if (!block && !played && ++rate.submits > 15)
          return reject(429, "rate");
        if (!(req.headers["content-type"] || "").startsWith("application/json"))
          return reject(415, "invalid-request");
        if (Number(req.headers["content-length"]) > MAX)
          return reject(413, "too-large");
        let size = 0;
        const chunks = [];
        try {
          for await (const chunk of req) {
            size += chunk.length;
            if (size > MAX) return reject(413, "too-large");
            chunks.push(chunk);
          }
          const packet = JSON.parse(Buffer.concat(chunks).toString("utf8"));
          if (block) {
            const { data } = packet;
            const index = Number(block[2]);
            const limit = Math.min(
              voice.block,
              voice.maxBytes - index * voice.block,
            );
            if (
              typeof data !== "string" ||
              !data.length ||
              data.length > Math.ceil(limit / 3) * 4 ||
              data.length % 4 !== 0 ||
              !/^[a-zA-Z0-9+/]+={0,2}$/.test(data) ||
              Buffer.byteLength(data, "base64") > limit
            )
              return reject(400, "invalid-voice");
            // An 8 kHz file can exceed five hours while still below 500 MB.
            // Check its declared duration early. Pharo validates the complete WAV.
            if (index === 0 && data.length >= 60) {
              const header = Buffer.from(data.slice(0, 60), "base64");
              const hz = header.readUInt32LE(24);
              const bytes = header.readUInt32LE(40) + voice.header;
              if (
                (hz !== voice.rate && hz !== voice.lowRate) ||
                !voice.acceptsBytes(bytes, hz) ||
                header.readUInt32LE(4) + 8 !== bytes
              )
                return reject(400, "invalid-voice");
            }
            payload = {
              action: "voiceBlock",
              board,
              id: block[1],
              index,
              data,
            };
          } else {
            const {
              id,
              sessionId,
              scene,
              preview,
              voiceBytes,
              authored,
              ticket,
            } = packet;
            if (
              (played || ticket !== undefined || authored !== undefined) &&
              (typeof ticket !== "string" || !BOARD.test(ticket))
            )
              return reject(400, "invalid-task");
            if (voiceStart && !voice.acceptsBytes(voiceBytes))
              return reject(400, "invalid-voice");
            if (
              (!played &&
                (!ID.test(id) ||
                  typeof id !== "string" ||
                  typeof sessionId !== "string" ||
                  !/^node_[A-Za-z0-9_-]{56}$/.test(sessionId))) ||
              typeof preview !== "string" ||
              preview.length > 550000 ||
              !/^\/9j\/[A-Za-z0-9+/=]+$/.test(preview) ||
              !Array.isArray(scene.elements) ||
              (!voiceStart && !played && !scene.elements.length) ||
              Object.hasOwn(scene, "voiceTranscript") ||
              scene.elements.length > 3000 ||
              !scene.changes ||
              !scene.elements.every(
                (e) =>
                  e &&
                  typeof e.id === "string" &&
                  typeof e.type === "string" &&
                  Number.isFinite(e.x) &&
                  Number.isFinite(e.y),
              )
            ) {
              return reject(400, "invalid-scene");
            }
            if (played) {
              payload = {
                action: "played",
                board,
                id: played[1],
                presentation: played[2],
                ticket,
                scene,
                preview,
              };
            } else {
              const written = authored ?? [];
              if (ticket) {
                if (
                  !Array.isArray(written) ||
                  written.length > scene.elements.length
                )
                  return reject(400, "invalid-scene");
                const available = new Set(
                  scene.elements
                    .filter(
                      (e) =>
                        e.type === "text" &&
                        typeof e.text === "string" &&
                        e.isReply === false &&
                        !e.embed,
                    )
                    .map((e) => e.id),
                );
                if (!written.every((key) => available.delete(key)))
                  return reject(400, "invalid-scene");
              }
              payload = {
                action: voiceStart ? "submitVoice" : "submit",
                board,
                id,
                sessionId,
                scene,
                preview,
                ...(voiceStart && { voiceBytes }),
                ...(ticket && { authored: written, ticket }),
              };
            }
          }
        } catch {
          return reject(400, "invalid-request");
        }
      } else return reject(404, "not-found");
    }
    const body = Buffer.from(JSON.stringify(payload));
    if (body.length > MAX) return reject(413, "too-large");
    const upstream = https.request(
      target,
      {
        method: "POST",
        agent,
        headers: {
          "Content-Type": "application/json",
          "Content-Length": body.length,
          "X-Rewire": "canvas-v1",
          "X-Canvas-Gateway": token,
          "X-Canvas-Client": peer,
        },
      },
      (response) => {
        const parts = [];
        response.on("data", (chunk) => parts.push(chunk));
        response.on("error", () => reject(502, "disconnected"));
        response.on("end", () => {
          if (response.statusCode === 403) return reject(403, "forbidden");
          if (response.statusCode === 413) return reject(413, "too-large");
          try {
            const value = JSON.parse(Buffer.concat(parts).toString("utf8"));
            if (
              !value ||
              (!value.error &&
                !(payload.action === "sessions"
                  ? Array.isArray(value.sessions)
                  : value.id === payload.id))
            )
              return reject(502, "unavailable");
            if (payload.action === "speech" && response.statusCode === 200) {
              if (
                typeof value.audio !== "string" ||
                value.audio.length > 5600000
              ) {
                return reject(502, "speech-failed");
              }
              const audio = Buffer.from(value.audio, "base64");
              if (!audio.length) return reject(502, "speech-failed");
              if (res.destroyed || res.writableEnded) return;
              res.writeHead(200, {
                "Content-Type": "audio/mpeg",
                "Content-Length": audio.length,
                "Cache-Control": "private, no-store",
                "X-Content-Type-Options": "nosniff",
              });
              return res.end(audio);
            }
            send(response.statusCode, value);
          } catch {
            reject(502, "unavailable");
          }
        });
      },
    );
    upstream.setTimeout(block ? 75000 : 12000, () => upstream.destroy());
    upstream.on("error", () => reject(502, "disconnected"));
    upstream.end(body);
  };
}
module.exports = gateway;
