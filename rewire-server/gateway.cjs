// Canvas-only same-origin gateway. Never pass the caller's headers or arbitrary paths upstream.
"use strict";
const fs = require("node:fs");
const https = require("node:https");
const path = require("node:path");
const crypto = require("node:crypto");
const MAX = 960 * 1024;
const ID = /^[a-f0-9]{32}$/;
const BOARD = /^[a-f0-9]{64}$/;

function gateway(config) {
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
    const peer = ip === "127.0.0.1" ? "192.168.1.5" : ip;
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
    let rate = rates.get(ip);
    if (!rate || now >= rate.end) {
      rate = { end: now + 60000, count: 0, submits: 0 };
      rates.set(ip, rate);
    }
    if (++rate.count > 180) return reject(429, "rate");
    const route = req.url.split("?")[0];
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
      if (match && req.method === (match[2] ? "POST" : "GET")) {
        payload = {
          action: match[2] ? "cancel" : "status",
          board,
          id: match[1],
        };
      } else if (route === "/api/canvas/turns" && req.method === "POST") {
        if (++rate.submits > 15) return reject(429, "rate");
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
          const { id, sessionId, scene, preview } = JSON.parse(
            Buffer.concat(chunks).toString("utf8"),
          );
          if (
            !ID.test(id) ||
            typeof id !== "string" ||
            typeof sessionId !== "string" ||
            !/^node_[A-Za-z0-9_-]{56}$/.test(sessionId) ||
            typeof preview !== "string" ||
            preview.length > 550000 ||
            !/^\/9j\/[A-Za-z0-9+/=]+$/.test(preview) ||
            !Array.isArray(scene.elements) ||
            !scene.elements.length ||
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
          payload = { action: "submit", board, id, sessionId, scene, preview };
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
            send(response.statusCode, value);
          } catch {
            reject(502, "unavailable");
          }
        });
      },
    );
    upstream.setTimeout(12000, () => upstream.destroy());
    upstream.on("error", () => reject(502, "disconnected"));
    upstream.end(body);
  };
}
module.exports = gateway;
