'use strict';
// Accesso al database. In produzione (Railway) è Postgres, indicato da DATABASE_URL.
// In locale, senza DATABASE_URL, si usa PGlite: un Postgres che gira dentro Node e
// salva i dati nella cartella data/pg, così non serve installare nulla.
const fs = require('fs');
const path = require('path');

const SCHEMA = [
  `CREATE TABLE IF NOT EXISTS scores (
     player_id text PRIMARY KEY,
     name text NOT NULL,
     score integer NOT NULL,
     at timestamptz NOT NULL DEFAULT now())`,
  `CREATE TABLE IF NOT EXISTS questions (
     id serial PRIMARY KEY,
     tema text NOT NULL,
     text text NOT NULL,
     options jsonb NOT NULL,
     correct integer NOT NULL,
     why text NOT NULL DEFAULT '')`,
  // Una riga per partita: quante risposte giuste, quali domande sono già uscite
  // e la domanda in attesa di risposta (con l'ordine in cui sono state mostrate le opzioni).
  `CREATE TABLE IF NOT EXISTS games (
     id text PRIMARY KEY,
     player_id text NOT NULL,
     correct integer NOT NULL DEFAULT 0,
     answered jsonb NOT NULL DEFAULT '[]'::jsonb,
     pending jsonb,
     created timestamptz NOT NULL DEFAULT now())`,
  // Registro anonimo delle risposte, per le statistiche: niente giocatore né partita.
  // Si salva il testo della domanda (non l'id) così i dati restano anche se le domande vengono ricaricate.
  `CREATE TABLE IF NOT EXISTS answer_log (
     id bigserial PRIMARY KEY,
     question text NOT NULL,
     tema text NOT NULL,
     choice text NOT NULL,
     correct boolean NOT NULL,
     at timestamptz NOT NULL DEFAULT now())`
];

// Restituisce una funzione query(sql, params) -> { rows }.
async function connect() {
  let query;
  if (process.env.DATABASE_URL) {
    const { Pool } = require('pg');
    const pool = new Pool({ connectionString: process.env.DATABASE_URL, max: 5 });
    pool.on('error', e => console.error('Errore del database:', e.message));
    query = (sql, params) => pool.query(sql, params);
  } else {
    let PGlite;
    try { ({ PGlite } = await import('@electric-sql/pglite')); }
    catch (e) { throw new Error('Manca la variabile DATABASE_URL. In locale esegui "npm install" per usare il database di sviluppo.'); }
    const dir = path.join(__dirname, 'data', 'pg');
    fs.mkdirSync(dir, { recursive: true });
    const db = new PGlite(dir);
    query = (sql, params) => db.query(sql, params);
    console.log('Database di sviluppo locale in ' + dir);
  }
  for (const sql of SCHEMA) await query(sql);
  return query;
}

module.exports = { connect };
