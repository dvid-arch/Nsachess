const admin = require("firebase-admin");
const { Chess } = require("chess.js");
const app = () => admin.apps.length ? admin.app() : admin.initializeApp({
  credential: admin.credential.cert(JSON.parse(process.env.FIREBASE_SERVICE_ACCOUNT)),
  databaseURL: "https://nsachess-c11f3-default-rtdb.europe-west1.firebasedatabase.app" });
const fail = (msg, code = 400) => Object.assign(new Error(msg), { code });
const ID = /^[a-z2-9]{12}$/;
const newId = () => Array.from(require("crypto").randomBytes(12), x => "abcdefghjkmnpqrstuvwxyz23456789"[x % 31]).join("");
const other = c => c === "w" ? "b" : "w";

function replay(moves) {
  const chess = new Chess();
  for (const u of moves.split(" ").filter(Boolean)) chess.move({ from: u.slice(0, 2), to: u.slice(2, 4), promotion: u[4] });
  return chess;
}

const clock = g => { const B = g.m * 60, est = B + 40 * g.i; return {
  first: (g.m < 3 ? 15 : g.m < 10 ? 20 : 60) * 1000,
  back: Math.min(180, Math.max(30, est / 10)) * 1000, long: B * 500 }; };
const plies = g => g.moves ? g.moves.split(" ").length : 0;
const end = (g, r, why) => { g.r = r; g.why = why; g.dr = null; };
const quit = (g, k, why) => { if (plies(g) < 2) { end(g, "a", why); g.ab = g[k]; } else end(g, k, why); };
function canMate(g, c) {
  const p = replay(g.moves).board().flat().filter(x => x && x.color === c && x.type !== "k");
  return p.length > 1 || (p.length === 1 && !"bn".includes(p[0].type));
}
// Applies every time-based rule. Phones call this through "ping" because nothing runs between requests.
function settle(g, now) {
  if (g.r) return;
  if (!g.w || !g.b || !g.start) {
    if (now - (g.at || now) > (g.m ? 10 : 1440) * 60000) end(g, "a", "expired");
    return;
  }
  const k = g.turn, since = g.ts || g.start, t = clock(g);
  if (g.m) {
    const seen = c => (g.seen && g.seen[c]) || g.start;
    if (now - Math.max(seen("w"), seen("b")) > 27000) return end(g, "a", "bothgone");
    if (plies(g) < 2) { if (now - since > t.first) quit(g, k, "nofirst"); return; }
    if (g[k + "t"] - (now - since) <= 0) { g[k + "t"] = 0; return end(g, canMate(g, other(k)) ? k : "d", "time"); }
    if (plies(g) < 20 && now - since > t.long) return quit(g, k, "idle");
    if (now - Math.max(seen(k) + 12000, since) > t.back) return quit(g, k, "abandon");
  }
}

// Changes g in place. Throws if the request is not allowed.
function act(g, uid, { action, name, uci }, now) {
  let c = g.w === uid ? "w" : g.b === uid ? "b" : null;
  settle(g, now);
  if (action === "join") {
    if (c) return;
    if (g.r) throw fail("That game is over.");
    c = !g.w ? "w" : !g.b ? "b" : null;
    if (!c) throw fail("That game already has two players.");
    g[c] = uid; g[c + "n"] = name; return;
  }
  if (!c) throw fail("You are not a player in this game.", 403);
  if (action === "ping") {
    g.seen = { ...g.seen, [c]: now };
    if (!g.start && g.seen.w && g.seen.b) g.start = now;
    return;
  }
  if (g.r) return;
  if (action === "abort") {
    if (plies(g) >= (c === "w" ? 1 : 2)) throw fail("Too late to abort. You can resign.");
    end(g, "a", "abort"); if (g.w && g.b) g.ab = uid; return;
  }
  if (!g.w || !g.b) throw fail("Waiting for your opponent.");
  if (action === "move") {
    if (g.turn !== c) throw fail("It is not your turn.");
    const chess = replay(g.moves);
    try { chess.move({ from: uci.slice(0, 2), to: uci.slice(2, 4), promotion: uci[4] }); }
    catch { throw fail("Illegal move."); }
    g.start = g.start || now;
    if (g.m) g[c + "t"] += g.i * 1000 - (now - (g.ts || g.start));
    g.moves = (g.moves + " " + uci).trim(); g.turn = other(c); g.ts = now; g.dr = null;
    g.seen = { ...g.seen, [c]: now };
    if (chess.isCheckmate()) end(g, other(c), "mate");
    else if (chess.isDraw()) end(g, "d", "draw");
  } else if (action === "resign") end(g, c, "resign");
  else if (action === "offer") g.dr = c;
  else if (action === "decline") g.dr = null;
  else if (action === "accept") { if (g.dr !== other(c)) throw fail("There is no draw offer."); end(g, "d", "agreed"); }
  else throw fail("Unknown action.");
}

async function rate(db, ref, g) {
  if (g.r === "a" && g.ab) await db.ref("aborts/" + g.ab + "/" + ref.key).transaction(x => x || Date.now());
  if (!g.r || g.r === "a" || plies(g) < 2 || g.w === g.b) return;
  const claim = await ref.child("rated").transaction(x => x ? undefined : true);
  if (!claim.committed) return;
  const [w, b] = await Promise.all([g.w, g.b].map(async u => (await db.ref("ratings/" + u).get()).val() || { r: 1200, n: 0 }));
  const score = g.r === "d" ? 0.5 : g.r === "b" ? 1 : 0; // r names the loser
  const d = Math.round(32 * (score - 1 / (1 + 10 ** ((b.r - w.r) / 400))));
  await db.ref().update({
    ["ratings/" + g.w]: { r: w.r + d, n: w.n + 1, name: g.wn },
    ["ratings/" + g.b]: { r: b.r - d, n: b.n + 1, name: g.bn },
    [`games/${ref.key}/wr`]: w.r + d, [`games/${ref.key}/br`]: b.r - d,
    [`games/${ref.key}/wd`]: d, [`games/${ref.key}/bd`]: -d });
}

module.exports = handler;
handler.settle = settle;
async function handler(req, res) {
  try {
    if (req.method !== "POST") throw fail("Use POST.", 405);
    app();
    const db = admin.database();
    const token = (req.headers.authorization || "").replace("Bearer ", "");
    const { uid } = await admin.auth().verifyIdToken(token).catch(() => { throw fail("Sign-in expired. Try again.", 401); });
    const body = req.body || {};
    body.name = String(body.name || "Player").slice(0, 16);
    body.uci = String(body.uci || "");
    const rating = async u => ((await db.ref(`ratings/${u}/r`).get()).val() || 1200);
    let { id, action } = body;
    if (action === "backup") {
      const data = String(body.data || "");
      if (data.length > 500000) throw fail("Too much data to back up.");
      await db.ref("backups/" + uid).transaction(() => data);
      return res.status(200).json({ ok: true });
    }
    if (action === "restore") return res.status(200).json({ data: (await db.ref("backups/" + uid).get()).val() });
    if (action === "adopt") {
      const old = await admin.auth().verifyIdToken(String(body.old || "")).catch(() => null);
      if (old && old.uid !== uid) {
        const was = (await db.ref("ratings/" + old.uid).get()).val();
        if (was) await db.ref("ratings/" + uid).transaction(x => x || was);
      }
      return res.status(200).json({ ok: true });
    }
    if (action === "history") {
      const list = [];
      for (const c of ["w", "b"]) {
        const mine = (await db.ref("games").orderByChild(c).equalTo(uid).get()).val() || {};
        for (const k in mine) { const g = mine[k];
          if (g.r && g.r !== "a" && g.moves) list.push({ at: g.at || g.ts || 0, black: c === "b", w: g.wn, b: g.bn,
            result: g.r === "d" ? "Draw" : g.r === c ? "Lost" : "Won", san: replay(g.moves).history() }); }
      }
      return res.status(200).json({ games: list.sort((a, b) => b.at - a.at).slice(0, 30) });
    }
    if (action === "delete") {
      for (const c of ["w", "b"]) {
        const mine = (await db.ref("games").orderByChild(c).equalTo(uid).get()).val() || {};
        for (const k in mine) await db.ref(`games/${k}/${c}n`).transaction(() => "Deleted player");
      }
      await db.ref().update({ ["ratings/" + uid]: null, ["backups/" + uid]: null, ["live/" + uid]: null, ["aborts/" + uid]: null });
      await admin.auth().deleteUser(uid);
      return res.status(200).json({ ok: true });
    }
    if (action === "create" || action === "rematch") {
      const live = (await db.ref("live/" + uid).get()).val();
      if (live) {
        const x = (await db.ref("games/" + live).get()).val();
        if (x) settle(x, Date.now());
        if (x && !x.r) return res.status(200).json({ id: live, g: x, now: Date.now(), open: true });
      }
      const recent = Object.values((await db.ref("aborts/" + uid).get()).val() || {}).filter(t => Date.now() - t < 600000);
      if (recent.length >= 3) throw fail("Too many aborted games. Wait a few minutes.", 429);
      let g;
      const fresh = (m, i) => ({ m, i, wt: m * 60000, bt: m * 60000, moves: "", turn: "w" });
      if (action === "create") {
        const c = body.color === "b" ? "b" : "w";
        const m = Math.min(60, Math.max(0, Number(body.m) || 0)), i = Math.min(60, Math.max(0, Number(body.i) || 0));
        id = newId();
        g = { ...fresh(m, i), [c]: uid, [c + "n"]: body.name, [c + "r"]: await rating(uid) };
      } else {
        if (!ID.test(id)) throw fail("Bad game link.");
        const old = (await db.ref("games/" + id).get()).val();
        if (!old || !old.r || (old.w !== uid && old.b !== uid)) throw fail("Rematch is not available.");
        const next = await db.ref(`games/${id}/next`).transaction(x => x || newId());
        id = next.snapshot.val();
        g = { ...fresh(old.m, old.i), w: old.b, b: old.w, wn: old.bn, bn: old.wn, wr: await rating(old.b), br: await rating(old.w) };
      }
      const made = await db.ref("games/" + id).transaction(x => x || { ...g, at: Date.now() });
      await db.ref().update({ ["live/" + uid]: id });
      return res.status(200).json({ id, g: made.snapshot.val(), now: Date.now() });
    }
    if (!ID.test(id)) throw fail("Bad game link.");
    const ref = db.ref("games/" + id);
    const mine = await rating(uid);
    let error = null;
    const done = await ref.transaction(g => {
      error = null;
      if (!g) return g;
      try {
        act(g, uid, body, Date.now());
        for (const c of ["w", "b"]) if (g[c] === uid && !g[c + "r"]) g[c + "r"] = mine;
        return g;
      } catch (e) { error = e; }
    });
    if (error) throw error;
    if (!done.snapshot.val()) throw fail("No game found for that link.", 404);
    if (body.action === "join") await db.ref().update({ ["live/" + uid]: id });
    await rate(db, ref, done.snapshot.val());
    res.status(200).json({ id, g: (await ref.get()).val(), now: Date.now() });
  } catch (e) {
    if (!e.code || typeof e.code !== "number") console.error(e);
    res.status(typeof e.code === "number" ? e.code : 500).json({ error: typeof e.code === "number" ? e.message : "Something went wrong on our side. Please try again." });
  }
}
