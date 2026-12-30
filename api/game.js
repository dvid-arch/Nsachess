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

// Changes g in place. Throws if the request is not allowed.
function act(g, uid, { action, name, uci }, now) {
  let c = g.w === uid ? "w" : g.b === uid ? "b" : null;
  if (action === "join") {
    if (c) return;
    c = !g.w ? "w" : !g.b ? "b" : null;
    if (!c) throw fail("That game already has two players.");
    g[c] = uid; g[c + "n"] = name; return;
  }
  if (!c) throw fail("You are not a player in this game.", 403);
  if (g.r) return;
  if (!g.w || !g.b) throw fail("Waiting for your opponent.");
  const left = g.m && g.ts ? g[g.turn + "t"] - (now - g.ts) : Infinity;
  const end = (r, why) => { g.r = r; g.why = why; g.dr = null; };
  if (left <= 0) { g[g.turn + "t"] = 0; return end(g.turn, "time"); }
  if (action === "move") {
    if (g.turn !== c) throw fail("It is not your turn.");
    const chess = replay(g.moves);
    try { chess.move({ from: uci.slice(0, 2), to: uci.slice(2, 4), promotion: uci[4] }); }
    catch { throw fail("Illegal move."); }
    if (g.m && g.ts) g[c + "t"] = left + g.i * 1000;
    g.moves = (g.moves + " " + uci).trim(); g.turn = other(c); g.ts = now; g.dr = null;
    if (chess.isCheckmate()) end(other(c), "mate");
    else if (chess.isDraw()) end("d", "draw");
  } else if (action === "resign") end(c, "resign");
  else if (action === "offer") g.dr = c;
  else if (action === "decline") g.dr = null;
  else if (action === "accept") { if (g.dr !== other(c)) throw fail("There is no draw offer."); end("d", "draw"); }
  else if (action !== "flag") throw fail("Unknown action.");
}

async function rate(db, ref, g) {
  if (!g.r || g.moves.split(" ").length < 2 || g.w === g.b) return;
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

module.exports = async (req, res) => {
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
    if (action === "create" || action === "rematch") {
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
      const made = await db.ref("games/" + id).transaction(x => x || g);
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
    await rate(db, ref, done.snapshot.val());
    res.status(200).json({ id, g: (await ref.get()).val(), now: Date.now() });
  } catch (e) {
    if (!e.code || typeof e.code !== "number") console.error(e);
    res.status(typeof e.code === "number" ? e.code : 500).json({ error: typeof e.code === "number" ? e.message : "Server error. Check the Vercel logs." });
  }
};
