'use strict';
// Carica le domande del quiz nel gioco in esecuzione, sostituendo quelle presenti.
// Uso:  ADMIN_TOKEN=... node scripts/seed.js https://il-tuo-gioco.up.railway.app [file.json]
// Il file predefinito è questions.local.json, che non fa parte del repository.
const fs = require('fs');
const path = require('path');

async function main() {
  const [base, file = 'questions.local.json'] = process.argv.slice(2);
  const token = process.env.ADMIN_TOKEN;
  if (!base || !token) {
    console.error('Uso: ADMIN_TOKEN=... node scripts/seed.js <indirizzo del gioco> [file.json]');
    process.exit(1);
  }
  const questions = JSON.parse(fs.readFileSync(path.resolve(file), 'utf8'));
  const res = await fetch(new URL('/api/admin/questions', base), {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + token },
    body: JSON.stringify({ questions })
  });
  const out = await res.json().catch(() => ({}));
  if (!res.ok) { console.error('Caricamento rifiutato (' + res.status + '): ' + (out.error || 'errore sconosciuto')); process.exit(1); }
  console.log('Caricate ' + out.questions + ' domande su ' + base);
}
main().catch(e => { console.error(e.message); process.exit(1); });
