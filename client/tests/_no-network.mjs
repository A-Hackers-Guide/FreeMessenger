// Imported first by every test: the tests use mock data only and must never
// reach the relay or any other server. Any attempt fails the test loudly.
import net from "node:net";

const blocked = (what) => function () { throw new Error("Network is blocked in tests (" + what + ")"); };

globalThis.fetch = blocked("fetch");
globalThis.WebSocket = blocked("WebSocket");
globalThis.EventSource = blocked("EventSource");
globalThis.XMLHttpRequest = blocked("XMLHttpRequest");
net.Socket.prototype.connect = blocked("net.Socket.connect");
