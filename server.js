'use strict';
// Backend del gioco: serve la pagina, tiene la classifica e gestisce il quiz.
// Le domande stanno nel database e la risposta corretta non lascia mai il server:
// il browser riceve solo testo e opzioni, e chiede al server se la scelta è giusta.
const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { connect } = require('./db');

const PORT = process.env.PORT || 3000;
const PUBLIC = path.join(__dirname, 'public');
const ADMIN_TOKEN = process.env.ADMIN_TOKEN || '';

const TOP = 10;
const POINTS_PER_ANSWER = 100;
// Massimo ottenibile senza quiz: bacche, premi di fine quadro, vite rimaste e creature
// congelate rimandate alla tana. Il punteggio accettato è questo più 100 per risposta giusta.
const MAX_BASE_SCORE = 5600;
const TYPES = { '.html':'text/html; charset=utf-8', '.png':'image/png', '.js':'text/javascript; charset=utf-8', '.css':'text/css; charset=utf-8', '.ico':'image/x-icon', '.svg':'image/svg+xml' };
const ID = /^[A-Za-z0-9-]{8,64}$/;

let query;   // impostata all'avvio da connect()

class HttpError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}
const bad = (cond, status, message) => { if (cond) throw new HttpError(status, message); };

function json(res, code, body) {
  res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' });
  res.end(JSON.stringify(body));
}

function readJson(req, limit) {
  return new Promise((resolve, reject) => {
    let data = '';
    req.on('data', c => {
      data += c;
      if (data.length > limit) { reject(new HttpError(413, 'Richiesta troppo grande.')); req.destroy(); }
    });
    req.on('end', () => {
      try { const v = JSON.parse(data); if (!v || typeof v !== 'object') throw 0; resolve(v); }
      catch (e) { reject(new HttpError(400, 'Richiesta non valida.')); }
    });
    req.on('error', reject);
  });
}

const hits = new Map();      // limite semplice: 120 scritture al minuto per indirizzo
function limited(req) {
  const ip = String(req.headers['x-forwarded-for'] || req.socket.remoteAddress || '').split(',')[0].trim();
  const now = Date.now(), h = (hits.get(ip) || []).filter(t => now - t < 60000);
  h.push(now); hits.set(ip, h);
  if (hits.size > 10000) hits.clear();
  return h.length > 120;
}

function shuffled(n) {
  const a = Array.from({ length: n }, (_, i) => i);
  for (let i = n - 1; i > 0; i--) { const j = crypto.randomInt(i + 1); [a[i], a[j]] = [a[j], a[i]]; }
  return a;
}

/* ---------- Classifica ---------- */
async function top(id) {
  const { rows } = await query('SELECT player_id, name, score FROM scores ORDER BY score DESC, at ASC LIMIT $1', [TOP]);
  return rows.map(r => ({ name: r.name, score: r.score, me: r.player_id === id }));
}

async function loadGame(gameId, playerId) {
  bad(typeof gameId !== 'string' || !ID.test(gameId), 400, 'Partita non valida.');
  const { rows } = await query('SELECT * FROM games WHERE id = $1', [gameId]);
  bad(!rows.length || (playerId && rows[0].player_id !== playerId), 404, 'Partita non trovata.');
  return rows[0];
}

async function postScore(body) {
  const { id, score } = body;
  const name = typeof body.name === 'string' ? body.name.replace(/[\u0000-\u001f\u007f]/g, '').trim().slice(0, 16) : '';
  bad(typeof id !== 'string' || !ID.test(id) || !name || !Number.isInteger(score) || score < 0, 400, 'Dati non validi.');
  const game = await loadGame(body.game, id);
  bad(score > MAX_BASE_SCORE + game.correct * POINTS_PER_ANSWER, 400, 'Punteggio non valido per questa partita.');
  const old = await query('SELECT score FROM scores WHERE player_id = $1', [id]);
  const previous = old.rows.length ? old.rows[0].score : -1;
  // Resta il punteggio migliore; il nome viene comunque aggiornato.
  await query(
    `INSERT INTO scores (player_id, name, score) VALUES ($1, $2, $3)
     ON CONFLICT (player_id) DO UPDATE SET
       name = EXCLUDED.name,
       at = CASE WHEN EXCLUDED.score > scores.score THEN now() ELSE scores.at END,
       score = GREATEST(scores.score, EXCLUDED.score)`,
    [id, name, score]);
  return { previous, best: Math.max(previous, score), top: await top(id) };
}

/* ---------- Quiz ---------- */
async function newGame(body) {
  bad(typeof body.id !== 'string' || !ID.test(body.id), 400, 'Giocatore non valido.');
  const game = crypto.randomUUID();
  await query('INSERT INTO games (id, player_id) VALUES ($1, $2)', [game, body.id]);
  return { game };
}

async function nextQuestion(body) {
  const game = await loadGame(body.game);
  let pending = game.pending;
  // Una domanda già consegnata resta la stessa finché non arriva una risposta:
  // ricaricare la pagina non serve a pescarne una più facile.
  if (!pending) {
    const all = (await query('SELECT id, options FROM questions')).rows;
    bad(!all.length, 503, 'Non ci sono ancora domande caricate.');
    const done = new Set(game.answered);
    const fresh = all.filter(q => !done.has(q.id));
    const pool = fresh.length ? fresh : all;
    const pick = pool[crypto.randomInt(pool.length)];
    pending = { q: pick.id, order: shuffled(pick.options.length) };
    await query('UPDATE games SET pending = $2::jsonb, answered = $3::jsonb WHERE id = $1',
      [game.id, JSON.stringify(pending), JSON.stringify(fresh.length ? game.answered : [])]);
  }
  const { rows } = await query('SELECT tema, text, options FROM questions WHERE id = $1', [pending.q]);
  if (!rows.length) {   // la domanda è stata tolta nel frattempo: se ne pesca un'altra
    await query('UPDATE games SET pending = NULL WHERE id = $1', [game.id]);
    return nextQuestion(body);
  }
  const q = rows[0];
  return { tema: q.tema, text: q.text, options: pending.order.map(i => q.options[i]) };
}

async function answer(body) {
  const game = await loadGame(body.game);
  const pending = game.pending;
  bad(!pending, 409, 'Nessuna domanda in attesa di risposta.');
  bad(!Number.isInteger(body.choice) || body.choice < 0 || body.choice >= pending.order.length, 400, 'Scelta non valida.');
  const { rows } = await query('SELECT tema, text, options, correct, why FROM questions WHERE id = $1', [pending.q]);
  bad(!rows.length, 409, 'Domanda non più disponibile.');
  const picked = pending.order[body.choice];
  const correct = picked === rows[0].correct;
  // Le statistiche non devono mai bloccare il gioco: se il registro fallisce si va avanti.
  query('INSERT INTO answer_log (question, tema, choice, correct) VALUES ($1, $2, $3, $4)',
    [rows[0].text, rows[0].tema, String(rows[0].options[picked]), correct]).catch(e => console.error('Registro risposte:', e.message));
  // La domanda sbagliata non entra tra quelle già uscite, così può tornare più avanti.
  await query(
    `UPDATE games SET pending = NULL, correct = correct + $2,
       answered = CASE WHEN $2 = 1 THEN answered || $3::jsonb ELSE answered END
     WHERE id = $1`,
    [game.id, correct ? 1 : 0, JSON.stringify([pending.q])]);
  return { correct, why: rows[0].why };
}

/* ---------- Gestione delle domande (protetta da ADMIN_TOKEN) ---------- */
function checkAdmin(req) {
  bad(!ADMIN_TOKEN, 404, 'Non trovato.');
  const given = Buffer.from(String(req.headers.authorization || '').replace(/^Bearer\s+/i, ''));
  const want = Buffer.from(ADMIN_TOKEN);
  bad(given.length !== want.length || !crypto.timingSafeEqual(given, want), 401, 'Token non valido.');
}

function cleanQuestions(list) {
  bad(!Array.isArray(list) || !list.length || list.length > 500, 400, 'Serve un elenco di domande (da 1 a 500).');
  return list.map((q, n) => {
    const where = 'Domanda ' + (n + 1) + ': ';
    bad(!q || typeof q !== 'object', 400, where + 'formato non valido.');
    bad(typeof q.tema !== 'string' || !q.tema.trim(), 400, where + 'manca "tema".');
    bad(typeof q.text !== 'string' || !q.text.trim(), 400, where + 'manca "text".');
    bad(!Array.isArray(q.options) || q.options.length < 2 || q.options.length > 4 || q.options.some(o => typeof o !== 'string' || !o.trim()), 400, where + '"options" deve avere da 2 a 4 testi.');
    bad(!Number.isInteger(q.correct) || q.correct < 0 || q.correct >= q.options.length, 400, where + '"correct" deve essere la posizione dell\'opzione giusta, partendo da 0.');
    return { tema: q.tema.trim(), text: q.text.trim(), options: q.options.map(o => o.trim()), correct: q.correct, why: typeof q.why === 'string' ? q.why.trim() : '' };
  });
}

// Sostituisce tutte le domande in un'unica istruzione, così il quiz non resta mai vuoto a metà.
async function replaceQuestions(list) {
  const clean = cleanQuestions(list);
  await query(
    `WITH gone AS (DELETE FROM questions)
     INSERT INTO questions (tema, text, options, correct, why)
     SELECT x->>'tema', x->>'text', x->'options', (x->>'correct')::int, x->>'why'
     FROM jsonb_array_elements($1::jsonb) AS x`,
    [JSON.stringify(clean)]);
  return { questions: clean.length };
}

async function listQuestions() {
  const { rows } = await query('SELECT tema, text, options, correct, why FROM questions ORDER BY id');
  return { questions: rows };
}

// Statistiche sulle risposte: per ogni domanda quante volte è uscita, quante giuste,
// e quali opzioni sbagliate sono state scelte. Ogni tentativo conta, anche i ripetuti.
async function stats() {
  const perQ = (await query(
    `SELECT question, tema, count(*)::int AS answers, sum(correct::int)::int AS right,
            min(at) AS first, max(at) AS last
     FROM answer_log GROUP BY question, tema`)).rows;
  const wrong = (await query(
    `SELECT question, choice, count(*)::int AS n FROM answer_log
     WHERE NOT correct GROUP BY question, choice ORDER BY n DESC`)).rows;
  const questions = perQ.map(q => ({
    question: q.question, tema: q.tema, answers: q.answers, right: q.right, wrong: q.answers - q.right,
    wrongChoices: wrong.filter(w => w.question === q.question).map(w => ({ choice: w.choice, n: w.n }))
  })).sort((a, b) => b.wrong / b.answers - a.wrong / a.answers || b.answers - a.answers);
  const temi = {};
  for (const q of questions) {
    const t = temi[q.tema] || (temi[q.tema] = { tema: q.tema, answers: 0, right: 0 });
    t.answers += q.answers; t.right += q.right;
  }
  const games = (await query('SELECT count(*)::int AS n FROM scores')).rows[0].n;
  const times = perQ.flatMap(q => [q.first, q.last]).map(d => new Date(d).getTime());
  return {
    answers: questions.reduce((n, q) => n + q.answers, 0),
    right: questions.reduce((n, q) => n + q.right, 0),
    playersInBoard: games,
    from: times.length ? new Date(Math.min(...times)).toISOString() : null,
    to: times.length ? new Date(Math.max(...times)).toISOString() : null,
    temi: Object.values(temi), questions
  };
}

// Al primo avvio il database è vuoto: si caricano le domande del file locale se c'è
// (non incluso nel repository), altrimenti le due di esempio.
async function seedIfEmpty() {
  const { rows } = await query('SELECT count(*)::int AS n FROM questions');
  if (rows[0].n) return rows[0].n;
  for (const name of ['questions.local.json', 'questions.example.json']) {
    const file = path.join(__dirname, name);
    if (!fs.existsSync(file)) continue;
    const { questions } = await replaceQuestions(JSON.parse(fs.readFileSync(file, 'utf8')));
    console.log('Caricate ' + questions + ' domande da ' + name);
    return questions;
  }
  return 0;
}

/* ---------- Pagina e instradamento ---------- */
function serveFile(req, res, pathname) {
  let rel;
  try { rel = decodeURIComponent(pathname); } catch (e) { res.writeHead(400); return res.end(); }
  if (rel === '/') rel = '/index.html';
  const file = path.join(PUBLIC, rel);
  if (!file.startsWith(PUBLIC + path.sep)) { res.writeHead(403); return res.end(); }
  fs.readFile(file, (err, data) => {
    if (err) { res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' }); return res.end('Pagina non trovata'); }
    res.writeHead(200, { 'Content-Type': TYPES[path.extname(file)] || 'application/octet-stream', 'X-Content-Type-Options': 'nosniff', 'Cache-Control': 'no-cache' });
    res.end(req.method === 'HEAD' ? undefined : data);
  });
}

const POST_ROUTES = { '/api/scores': postScore, '/api/games': newGame, '/api/quiz/question': nextQuestion, '/api/quiz/answer': answer };

async function api(req, res, url) {
  const p = url.pathname;
  if (p === '/api/health') { await query('SELECT 1'); return json(res, 200, { ok: true }); }
  if (p === '/api/scores' && req.method === 'GET') return json(res, 200, { top: await top(url.searchParams.get('id')) });
  if (p === '/api/admin/stats') {
    checkAdmin(req);
    bad(req.method !== 'GET', 405, 'Metodo non consentito.');
    return json(res, 200, await stats());
  }
  if (p === '/api/admin/questions') {
    checkAdmin(req);
    if (req.method === 'GET') return json(res, 200, await listQuestions());
    bad(req.method !== 'PUT', 405, 'Metodo non consentito.');
    const body = await readJson(req, 500000);
    return json(res, 200, await replaceQuestions(body.questions || body));
  }
  bad(!POST_ROUTES[p], 404, 'Non trovato.');
  bad(req.method !== 'POST', 405, 'Metodo non consentito.');
  bad(limited(req), 429, 'Troppe richieste, riprova tra un minuto.');
  json(res, 200, await POST_ROUTES[p](await readJson(req, 2000)));
}

const server = http.createServer((req, res) => {
  const url = new URL(req.url, 'http://localhost');
  if (url.pathname.startsWith('/api/')) {
    return api(req, res, url).catch(e => {
      if (!(e instanceof HttpError)) console.error(e);
      json(res, e instanceof HttpError ? e.status : 500, { error: e instanceof HttpError ? e.message : 'Errore del server.' });
    });
  }
  if (req.method !== 'GET' && req.method !== 'HEAD') { res.writeHead(405); return res.end(); }
  serveFile(req, res, url.pathname);
});

async function main() {
  query = await connect();
  const n = await seedIfEmpty();
  const sweep = () => query("DELETE FROM games WHERE created < now() - interval '2 days'").catch(e => console.error(e.message));
  sweep(); setInterval(sweep, 6 * 3600 * 1000).unref();
  server.listen(PORT, () => console.log('La valle dei prompt in ascolto sulla porta ' + PORT + ' con ' + n + ' domande'));
}
main().catch(e => { console.error(e.message); process.exit(1); });
