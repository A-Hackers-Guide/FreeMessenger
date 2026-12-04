// For tests that start their own sandbox home server on this machine: imported
// BEFORE _no-network.mjs, it keeps one way to reach 127.0.0.1 (and nothing
// else), so those tests still can't reach the relay or any other server.
import net from "node:net";
import http from "node:http";

const connect = net.Socket.prototype.connect;

// POST JSON to 127.0.0.1:port. Gives { status, data }.
export function localPost(port, path, body, { timeout = 30000 } = {}) {
  return new Promise((resolve, reject) => {
    const data = Buffer.from(JSON.stringify(body));
    const req = http.request({
      host: "127.0.0.1", port, path, method: "POST", timeout,
      headers: { "Content-Type": "application/json", "Content-Length": data.length, Connection: "close" },
      createConnection: () => {
        const s = new net.Socket();
        connect.call(s, { host: "127.0.0.1", port });
        return s;
      },
    }, (res) => {
      const parts = [];
      res.on("data", (c) => parts.push(c));
      res.on("end", () => {
        const text = Buffer.concat(parts).toString("utf8");
        let json = null;
        try { json = JSON.parse(text); } catch {}
        resolve({ status: res.statusCode, data: json });
      });
    });
    req.on("timeout", () => req.destroy(new Error("timeout")));
    req.on("error", reject);
    req.end(data);
  });
}
