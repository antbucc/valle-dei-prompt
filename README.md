# La valle dei prompt

Gioco di labirinto natalizio del progetto [AIM-PRO](https://aim-pro.eu). Si guida Lumi in un bosco innevato attraverso tre livelli con labirinti via via più complessi: si raccolgono le bacche evitando Fandonio, Sbilenco, Fumoso e Ficcanaso, e in ogni livello si aprono quattro regali che nascondono domande su prompt engineering e AI literacy. Ogni livello finisce con un augurio; chi arriva in fondo riceve gli auguri di Buon Natale e felice 2027 e può entrare nella classifica generale.

È un'app con backend: un server Node serve la pagina e tiene domande, partite e classifica in un database Postgres. Le risposte corrette restano sul server, che riceve la scelta del giocatore e dice se è giusta.

## Avvio in locale

Serve Node.js 20 o successivo.

```bash
npm install
npm start
```

Poi apri <http://localhost:3000>. Senza la variabile `DATABASE_URL` il server usa un Postgres di sviluppo che gira dentro Node (PGlite) e salva i dati in `data/pg`: non c'è nulla da installare a parte.

## Struttura

| File | Contenuto |
| --- | --- |
| `public/index.html` | Il gioco nel browser: grafica, livelli, musica, classifica |
| `public/stats.html` | Pagina delle statistiche del quiz, riservata a chi ha il token |
| `public/aimpro-logo.png` | Logo del progetto |
| `server.js` | Server HTTP: pagina, quiz, classifica, gestione delle domande |
| `db.js` | Connessione al database e creazione delle tabelle |
| `scripts/seed.js` | Carica le domande nel gioco in esecuzione |
| `questions.example.json` | Due domande di esempio, per vedere il formato |
| `railway.json` | Comando di avvio e controllo di salute per Railway |

I livelli (labirinto, creature, velocità) sono nell'elenco `LEVELS` in `public/index.html`.

## Domande del quiz

Le domande non fanno parte del repository. Stanno nella tabella `questions` e si caricano da un file JSON con questo formato:

```json
[
  {
    "tema": "AI literacy",
    "text": "Testo della domanda",
    "options": ["Prima opzione", "Seconda opzione", "Terza opzione"],
    "correct": 0,
    "why": "Spiegazione mostrata dopo la risposta"
  }
]
```

`correct` è la posizione dell'opzione giusta, partendo da 0. Le opzioni possono essere da 2 a 4 e a schermo vengono mescolate.

Tieni le tue domande in `questions.local.json`: il file è ignorato da git. Al primo avvio, se il database è vuoto, il server carica quel file se lo trova, altrimenti le due domande di esempio.

Per caricare o sostituire le domande su un gioco già in esecuzione:

```bash
ADMIN_TOKEN=il-tuo-token npm run seed -- https://il-tuo-gioco.up.railway.app
```

Il comando sostituisce tutte le domande presenti con quelle del file. Per usare un altro file, aggiungi il suo percorso in fondo al comando.

## Statistiche di apprendimento

Ogni risposta data nel quiz viene registrata in forma anonima: testo della domanda, opzione scelta, giusta o sbagliata, data. Non si salvano né il giocatore né la partita.

Chi gioca vede le proprie risposte: nella barra in alto il contatore di giuste e sbagliate, e a fine partita il riquadro "Il tuo quiz" con il risultato per tema e le domande da ripassare, ciascuna con la spiegazione. Questi dati restano nel browser del giocatore.

Apri `/stats.html` sul sito del gioco e inserisci l'`ADMIN_TOKEN`: vedi la percentuale di risposte giuste in totale e per tema, e l'elenco delle domande dalla più sbagliata, con le opzioni errate scelte più spesso. Conta ogni tentativo, anche quelli ripetuti sulla stessa domanda.

## API

| Chiamata | Cosa fa |
| --- | --- |
| `GET /api/health` | Controllo di salute (verifica anche il database) |
| `GET /api/scores` | I primi 10 della classifica |
| `POST /api/games` | Apre una partita per un giocatore |
| `POST /api/quiz/question` | Consegna la prossima domanda della partita, senza la soluzione |
| `POST /api/quiz/answer` | Riceve la scelta e risponde se è giusta, con la spiegazione |
| `POST /api/scores` | Salva un punteggio (resta il migliore di ogni giocatore) |
| `GET /api/admin/stats` | Statistiche delle risposte per tema e per domanda (richiede il token) |
| `GET /api/admin/questions` | Elenca le domande, soluzioni comprese (richiede il token) |
| `PUT /api/admin/questions` | Sostituisce tutte le domande (richiede il token) |

Le chiamate di amministrazione vogliono l'intestazione `Authorization: Bearer <ADMIN_TOKEN>` e rispondono "non trovato" se la variabile `ADMIN_TOKEN` non è impostata.

Il giocatore è riconosciuto da un identificativo casuale salvato nel suo browser, senza account. Il server conta le risposte giuste di ogni partita e rifiuta i punteggi più alti di quanto quella partita permette, ma bacche e vite sono contate dal browser: la classifica è pensata per un gioco tra colleghi, non per una gara con premi di valore.

## Deploy su Railway

1. Su Railway scegli New Project, poi Deploy from GitHub repo, e seleziona questo repository.
2. Nello stesso progetto aggiungi un database: New, poi Database, poi PostgreSQL.
3. Nel servizio del gioco, sotto Variables, aggiungi:
   - `DATABASE_URL` con valore `${{Postgres.DATABASE_URL}}`
   - `ADMIN_TOKEN` con una stringa lunga e casuale, per esempio il risultato di `openssl rand -hex 32`
4. Sotto Settings, poi Networking, genera un dominio pubblico.
5. Dal tuo computer carica le domande con il comando `npm run seed` mostrato sopra.

Le tabelle vengono create dal server al primo avvio. Railway imposta da solo la porta (`PORT`), e ogni push su `main` avvia un nuovo deploy.
