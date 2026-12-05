cat << 'EOF' > worker.js
export default {
  async fetch(request, env) {
    if (request.headers.get("Upgrade") !== "websocket") {
      return new Response("Vidhyanagar Multiplayer Relay is Running!", { status: 200 });
    }
    const id = env.ROOMS.idFromName("GLOBAL_LOBBY");
    const stub = env.ROOMS.get(id);
    return stub.fetch(request);
  }
};

export class RoomManager {
  constructor(state, env) {
    this.rooms = new Map();
  }

  async fetch(request) {
    const pair = new WebSocketPair();
    const [client, server] = Object.values(pair);
    server.accept();

    const pid = Math.random().toString(36).substring(2, 9);
    let currentCode = null;

    const send = (ws, obj) => {
      try { ws.send(JSON.stringify(obj)); } catch (_) {}
    };

    const broadcast = (code, obj, excludeId = null) => {
      const room = this.rooms.get(code);
      if (!room) return;
      const raw = JSON.stringify(obj);
      for (const [id, peer] of room.peers.entries()) {
        if (id !== excludeId) {
          try { peer.ws.send(raw); } catch (_) {}
        }
      }
    };

    const leaveRoom = () => {
      if (!currentCode) return;
      const room = this.rooms.get(currentCode);
      if (room) {
        room.peers.delete(pid);
        broadcast(currentCode, { type: "player_leave", id: pid });
        if (room.peers.size === 0) {
          this.rooms.delete(currentCode);
        }
      }
      currentCode = null;
    };

    server.addEventListener("message", (ev) => {
      let d;
      try { d = JSON.parse(ev.data); } catch { return; }

      if (d.type === "host") {
        leaveRoom();
        let code = String(Math.floor(1000 + Math.random() * 9000));
        while (this.rooms.has(code)) {
          code = String(Math.floor(1000 + Math.random() * 9000));
        }
        const max = Math.min(Math.max(Number(d.max) || 4, 2), 4);
        const peers = new Map();
        peers.set(pid, { ws: server, name: d.name || "Host", gender: d.gender || "male" });
        this.rooms.set(code, { max, peers });
        currentCode = code;
        send(server, { type: "hosted", code, id: pid, players: [] });
      }
      else if (d.type === "join") {
        leaveRoom();
        const code = String(d.code || "").trim().toUpperCase();
        const room = this.rooms.get(code);
        if (!room) {
          send(server, { type: "error", msg: "Galat Team Code! Koi room nahi mila." });
          return;
        }
        if (room.peers.size >= room.max) {
          send(server, { type: "error", msg: "Team full hai (Max 4 players)!" });
          return;
        }
        const existing = [];
        for (const [id, p] of room.peers.entries()) {
          existing.push({ id, name: p.name, gender: p.gender });
        }
        const me = { ws: server, name: d.name || "Player", gender: d.gender || "male" };
        room.peers.set(pid, me);
        currentCode = code;
        send(server, { type: "joined", code, id: pid, players: existing });
        broadcast(code, { type: "player_join", id: pid, name: me.name, gender: me.gender }, pid);
      }
      else if (d.type === "state" && currentCode) {
        broadcast(currentCode, {
          type: "state",
          id: pid,
          x: d.x, y: d.y, z: d.z,
          ry: d.ry, mv: d.mv, sp: d.sp
        }, pid);
      }
      else if (d.type === "emote" && currentCode) {
        broadcast(currentCode, {
          type: "emote",
          id: pid,
          eid: d.eid,
          fbx: d.fbx
        }, pid);
      }
    });

    server.addEventListener("close", leaveRoom);
    server.addEventListener("error", leaveRoom);

    return new Response(null, { status: 101, webSocket: client });
  }
}
EOF
