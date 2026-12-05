export default {
  async fetch(request, env) {
    if (request.headers.get("Upgrade") !== "websocket") {
      return new Response("Vidhyanagar Multiplayer Relay is Running!", { status: 200 });
    }
    const binding = env.LOBBY || env.ROOMS || env.GAME_ROOMS;
    const id = binding.idFromName("vidhyanagar-global-lobby");
    const stub = binding.get(id);
    return stub.fetch(request);
  }
};

export class RoomManager {
  constructor(state, env) {
    this.state = state;
    this.rooms = new Map(); // code -> { max, players: Map<id, { ws, name, gender }> }
  }

  async fetch(request) {
    const pair = new WebSocketPair();
    const [client, server] = Object.values(pair);
    server.accept();

    let myRoomCode = null;
    let myId = null;

    const sendJson = (ws, obj) => {
      try {
        ws.send(JSON.stringify(obj));
      } catch (e) {}
    };

    const broadcast = (room, senderId, obj) => {
      const msg = JSON.stringify(obj);
      for (const [pid, p] of room.players.entries()) {
        if (pid !== senderId) {
          try {
            p.ws.send(msg);
          } catch (e) {}
        }
      }
    };

    const leaveCurrentRoom = () => {
      if (!myRoomCode || !myId) return;
      const room = this.rooms.get(myRoomCode);
      if (room) {
        room.players.delete(myId);
        broadcast(room, myId, { type: "player_leave", id: myId });
        if (room.players.size === 0) {
          this.rooms.delete(myRoomCode);
        }
      }
      myRoomCode = null;
      myId = null;
    };

    const genCode = () => {
      let code = "";
      for (let i = 0; i < 20; i++) {
        code = String(Math.floor(1000 + Math.random() * 9000));
        if (!this.rooms.has(code)) return code;
      }
      return String(Math.floor(1000 + Math.random() * 9000));
    };

    server.addEventListener("message", (event) => {
      let d;
      try {
        d = JSON.parse(event.data);
      } catch (e) {
        return;
      }
      if (!d || typeof d !== "object") return;

      const t = d.type;

      if (t === "host") {
        leaveCurrentRoom();
        const code = genCode();
        const pid = "p_" + Math.random().toString(36).slice(2, 8);
        const maxP = Math.max(2, Math.min(4, Number(d.max) || 4));
        const name = String(d.name || "Host").slice(0, 20);
        const gender = String(d.gender || "male");

        const room = { max: maxP, players: new Map() };
        room.players.set(pid, { ws: server, name, gender });
        this.rooms.set(code, room);

        myRoomCode = code;
        myId = pid;

        sendJson(server, {
          type: "hosted",
          code,
          id: pid,
          players: []
        });
        return;
      }

      if (t === "join") {
        leaveCurrentRoom();
        const code = String(d.code || "").trim().toUpperCase();
        const room = this.rooms.get(code);

        if (!room) {
          sendJson(server, { type: "error", msg: "Team code galat hai ya room band ho gaya!" });
          return;
        }
        if (room.players.size >= room.max) {
          sendJson(server, { type: "error", msg: "Team full hai!" });
          return;
        }

        const pid = "p_" + Math.random().toString(36).slice(2, 8);
        const name = String(d.name || "Player").slice(0, 20);
        const gender = String(d.gender || "male");

        const existing = [];
        for (const [eid, ep] of room.players.entries()) {
          existing.push({ id: eid, name: ep.name, gender: ep.gender });
        }

        room.players.set(pid, { ws: server, name, gender });
        myRoomCode = code;
        myId = pid;

        sendJson(server, {
          type: "joined",
          code,
          id: pid,
          players: existing
        });

        broadcast(room, pid, {
          type: "player_join",
          id: pid,
          name,
          gender
        });
        return;
      }

      if (!myRoomCode || !myId) return;
      const room = this.rooms.get(myRoomCode);
      if (!room) return;

      if (t === "state" || t === "emote" || t === "chat" || t === "voice" || t === "world") {
        broadcast(room, myId, { ...d, id: myId });
      }
    });

    server.addEventListener("close", leaveCurrentRoom);
    server.addEventListener("error", leaveCurrentRoom);

    return new Response(null, { status: 101, webSocket: client });
  }
}
