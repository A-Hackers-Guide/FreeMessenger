// Remote computer access: linking, sessions, file transfer, AI connectors

const api = globalThis.fm_api || (async () => { throw new Error("API not initialized"); });

export const Computers = {
  computers: {},
  sessions: {},
  fileTransfers: {},
  aiRequests: {},
  currentUser: null, // Set by app.js

  // Computer linking
  async linkComputer(username, computer_id, hostname) {
    const res = await fetch("/api/computer/register", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ username, computer_id, hostname, platform: navigator.platform })
    });
    if (!res.ok) throw new Error((await res.json()).error);
    this.computers[computer_id] = { hostname, linked_at: Date.now(), active: true };
    return await res.json();
  },

  async requestAccess(target_username, computer_id) {
    if (!this.currentUser) throw new Error("Not authenticated");
    const res = await fetch(`/api/computer/access/${target_username}/${computer_id}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ requester: this.currentUser })
    });
    if (!res.ok) throw new Error("Access request failed");
    return await res.json();
  },

  // Session control
  async approveSession(sessionId) {
    return await api("/api/send", { kind: "remote-response", sessionId, approved: true });
  },

  async denySession(sessionId) {
    return await api("/api/send", { kind: "remote-response", sessionId, approved: false });
  },

  async endSession(sessionId) {
    if (this.sessions[sessionId]?.socket) {
      this.sessions[sessionId].socket.send(JSON.stringify({ type: "end-session", sessionId }));
    }
    delete this.sessions[sessionId];
  },

  // File transfer
  async requestFile(sessionId, path) {
    if (this.sessions[sessionId]?.socket) {
      const fileId = crypto.randomUUID();
      this.sessions[sessionId].socket.send(JSON.stringify({ type: "file-request", path, fileId }));
      this.fileTransfers[fileId] = { path, status: "pending" };
    }
  },

  async approveFileTransfer(fileId, sessionId) {
    if (this.sessions[sessionId]?.socket) {
      this.sessions[sessionId].socket.send(JSON.stringify({ type: "file-approved", fileId }));
      this.fileTransfers[fileId].status = "approved";
    }
  },

  async denyFileTransfer(fileId) {
    delete this.fileTransfers[fileId];
    return await api("/api/send", { kind: "file-denied", fileId });
  },

  // AI connector (access someone's API keys through their computer)
  async requestAIAccess(targetUsername, computerId, provider, purpose) {
    const requestId = crypto.randomUUID();
    this.aiRequests[requestId] = { targetUsername, computerId, provider, purpose };
    return await api("/api/send", {
      kind: "ai-access-request",
      target: targetUsername,
      requestId,
      provider,
      purpose
    });
  },

  async approveAIRequest(requestId, sessionId) {
    if (this.sessions[sessionId]?.socket) {
      this.sessions[sessionId].socket.send(JSON.stringify({ type: "ai-approved", requestId }));
    }
    return await api("/api/send", { kind: "ai-access-approved", requestId });
  },

  async denyAIRequest(requestId) {
    delete this.aiRequests[requestId];
    return await api("/api/send", { kind: "ai-access-denied", requestId });
  },

  // Message handling
  handleIncoming(msg) {
    if (msg.kind === "remote-request") this.showAccessPrompt(msg);
    else if (msg.kind === "remote-status") this.updateSessionStatus(msg);
    else if (msg.kind === "file-request") this.handleFileRequest(msg);
    else if (msg.kind === "ai-access-request") this.handleAIRequest(msg);
  },

  showAccessPrompt(msg) {
    const dialog = document.getElementById("remote-access-dialog");
    if (!dialog) return;
    const text = dialog.querySelector("p");
    text.textContent = `${msg.requester} wants to access your computer. Allow?`;
    dialog.querySelector("#remote-approve").onclick = () => this.approveSession(msg.request_id);
    dialog.querySelector("#remote-deny").onclick = () => this.denySession(msg.request_id);
    dialog.showModal();
  },

  // The requester, path, provider and purpose come from someone else: they're
  // shown as text, and the buttons call these functions directly (no markup
  // or inline handlers built from them).
  showBanner(parts, onAllow, onDeny) {
    const banner = document.getElementById("remote-banner");
    if (!banner) return;
    while (banner.firstChild) banner.removeChild(banner.firstChild);
    for (const [text, bold] of parts) {
      const node = bold ? document.createElement("strong") : document.createTextNode(String(text == null ? "" : text));
      if (bold) node.textContent = String(text == null ? "" : text);
      banner.appendChild(node);
    }
    for (const [label, fn] of [["Allow", onAllow], ["Deny", onDeny]]) {
      const b = document.createElement("button");
      b.className = "ghost small";
      b.textContent = label;
      b.onclick = fn;
      banner.appendChild(b);
    }
    banner.style.display = "block";
  },

  handleFileRequest(msg) {
    this.showBanner([[`${msg.requester} requesting: `], [msg.path, true]],
      () => this.approveFileTransfer(msg.fileId, msg.sessionId), () => this.denyFileTransfer(msg.fileId));
  },

  handleAIRequest(msg) {
    this.showBanner([[`${msg.requester} wants to use your ${msg.provider} key for: `], [msg.purpose, true]],
      () => this.approveAIRequest(msg.requestId, msg.sessionId), () => this.denyAIRequest(msg.requestId));
  },

  updateSessionStatus(msg) {
    const banner = document.getElementById("remote-banner");
    if (!banner) return;
    if (msg.status === "active") {
      banner.textContent = `🔴 ${msg.requester} is accessing your computer`;
      banner.style.display = "block";
      this.sessions[msg.sessionId] = { active: true, requester: msg.requester };
    } else if (msg.status === "ended") {
      banner.style.display = "none";
      delete this.sessions[msg.sessionId];
    }
  }
};
