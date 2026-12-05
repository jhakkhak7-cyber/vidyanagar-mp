export default {
  async fetch(request, env) {
    const id = env.ROOMS.idFromName("GLOBAL_LOBBY");
    const stub = env.ROOMS.get(id);
    const url = new URL(request.url);

    if (request.headers.get("Upgrade") === "websocket" || url.pathname.startsWith("/api/gaongram")) {
      return stub.fetch(request);
    }
    return new Response("Vidhyanagar Multiplayer & GaonGram Server is Running!", { status: 200 });
  }
};

export class RoomManager {
  constructor(state, env) {
    this.state = state;
    this.rooms = new Map();
  }

  async _getDB() {
    let db = await this.state.storage.get("gaongram_db");
    if (!db) {
      db = { accounts: {}, posts: [], dms: {}, accepted_dms: {} };
    }
    return db;
  }

  async _saveDB(db) {
    await this.state.storage.put("gaongram_db", db);
  }

  _json(obj, status = 200) {
    return new Response(JSON.stringify(obj), {
      status,
      headers: { "Content-Type": "application/json", "Access-Control-Allow-Origin": "*" }
    });
  }

  async _handleGaonGram(request) {
    if (request.method === "OPTIONS") {
      return new Response(null, { headers: { "Access-Control-Allow-Origin": "*", "Access-Control-Allow-Methods": "GET,POST", "Access-Control-Allow-Headers": "Content-Type" } });
    }
    const db = await this._getDB();

    if (request.method === "GET") {
      return this._json({ ok: true, db });
    }

    let body;
    try { body = await request.json(); } catch { return this._json({ ok: false, msg: "Invalid JSON" }, 400); }
    const act = body.action || "";

    if (act === "signup") {
      const u = String(body.username || "").trim().toLowerCase();
      if (!u || db.accounts[u]) return this._json({ ok: false, msg: "Username already exists!" });
      db.accounts[u] = {
        username: u,
        password: String(body.password || ""),
        name: String(body.name || u),
        bio: "Vidhyanagar ka asli explorer! 🌾",
        pfp: "",
        pfp_b64: "",
        followers: [],
        following: []
      };
      await this._saveDB(db);
      return this._json({ ok: true, db });
    }

    if (act === "login") {
      const u = String(body.username || "").trim().toLowerCase();
      const p = String(body.password || "");
      if (!db.accounts[u] || db.accounts[u].password !== p) {
        return this._json({ ok: false, msg: "Wrong username or password!" });
      }
      return this._json({ ok: true, db });
    }

    if (act === "toggle_follow") {
      const from = body.from, to = body.to;
      if (!db.accounts[from] || !db.accounts[to]) return this._json({ ok: false, db });
      const mf = db.accounts[from].following || [];
      const tf = db.accounts[to].followers || [];
      if (mf.includes(to)) {
        db.accounts[from].following = mf.filter(x => x !== to);
        db.accounts[to].followers = tf.filter(x => x !== from);
      } else {
        mf.push(to);
        if (!tf.includes(from)) tf.push(from);
        db.accounts[from].following = mf;
        db.accounts[to].followers = tf;
      }
      await this._saveDB(db);
      return this._json({ ok: true, db });
    }

    if (act === "create_post") {
      db.posts.unshift(body.post);
      if (db.posts.length > 60) db.posts = db.posts.slice(0, 60);
      await this._saveDB(db);
      return this._json({ ok: true, db });
    }

    if (act === "delete_post") {
      db.posts = db.posts.filter(p => p.id !== body.id);
      await this._saveDB(db);
      return this._json({ ok: true, db });
    }

    if (act === "edit_caption") {
      const po = db.posts.find(p => p.id === body.id);
      if (po) po.caption = body.caption;
      await this._saveDB(db);
      return this._json({ ok: true, db });
    }

    if (act === "toggle_like") {
      const po = db.posts.find(p => p.id === body.id);
      if (po) {
        po.liked_by = po.liked_by || [];
        if (po.liked_by.includes(body.user)) po.liked_by = po.liked_by.filter(x => x !== body.user);
        else po.liked_by.push(body.user);
      }
      await this._saveDB(db);
      return this._json({ ok: true, db });
    }

    if (act === "add_comment") {
      const po = db.posts.find(p => p.id === body.id);
      if (po) {
        po.comments = po.comments || [];
        po.comments.push({ user: body.user, text: body.text });
      }
      await this._saveDB(db);
      return this._json({ ok: true, db });
    }

    if (act === "send_dm") {
      const key = body.key;
      db.dms[key] = db.dms[key] || [];
      db.dms[key].push(body.msg);
      if (body.accept) db.accepted_dms[key] = true;
      await this._saveDB(db);
      return this._json({ ok: true, db });
    }

    if (act === "accept_dm") {
      db.accepted_dms[body.key] = true;
      await this._saveDB(db);
      return this._json({ ok: true, db });
    }

    if (act === "update_profile") {
      const u = body.user;
      if (db.accounts[u]) {
        if (body.name !== undefined) db.accounts[u].name = body.name;
        if (body.bio !== undefined) db.accounts[u].bio = body.bio;
        if (body.pfp_b64 !== undefined) db.accounts[u].pfp_b64 = body.pfp_b64;
      }
      await this._saveDB(db);
      return this._json({ ok: true, db });
    }

    return this._json({ ok: false, msg: "Unknown action" }, 400);
  }

  async fetch(request) {
    const url = new URL(request.url);
    if (url.pathname.startsWith("/api/gaongram")) {
      return this._handleGaonGram(request);
    }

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
        if (room.peers.size === 0) this.rooms.delete(currentCode);
      }
      currentCode = null;
    };

    server.addEventListener("message", (ev) => {
      let d;
      try { d = JSON.parse(ev.data); } catch { return; }

      if (d.type === "host") {
        leaveRoom();
        let code = String(Math.floor(1000 + Math.random() * 9000));
        while (this.rooms.has(code)) code = String(Math.floor(1000 + Math.random() * 9000));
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
        if (!room) { send(server, { type: "error", msg: "Galat Team Code! Koi room nahi mila." }); return; }
        if (room.peers.size >= room.max) { send(server, { type: "error", msg: "Team full hai (Max 4 players)!" }); return; }
        const existing = [];
        for (const [id, p] of room.peers.entries()) existing.push({ id, name: p.name, gender: p.gender });
        const me = { ws: server, name: d.name || "Player", gender: d.gender || "male" };
        room.peers.set(pid, me);
        currentCode = code;
        send(server, { type: "joined", code, id: pid, players: existing });
        broadcast(code, { type: "player_join", id: pid, name: me.name, gender: me.gender }, pid);
      }
      else if (d.type === "state" && currentCode) {
        broadcast(currentCode, { type: "state", id: pid, x: d.x, y: d.y, z: d.z, ry: d.ry, mv: d.mv, sp: d.sp }, pid);
      }
      else if (d.type === "emote" && currentCode) {
        broadcast(currentCode, { type: "emote", id: pid, eid: d.eid, fbx: d.fbx }, pid);
      }
            else if (d.type === "chat" && currentCode) {
        broadcast(currentCode, {
          type: "chat",
          id: pid,
          name: d.name || "Player",
          text: String(d.text || "").slice(0, 140)
        }, pid);
      }
      else if (d.type === "voice" && currentCode) {
        broadcast(currentCode, {
          type: "voice",
          id: pid,
          data: d.data
        }, pid);
      }
    });

    server.addEventListener("close", leaveRoom);
    server.addEventListener("error", leaveRoom);

    return new Response(null, { status: 101, webSocket: client });
  }
}
