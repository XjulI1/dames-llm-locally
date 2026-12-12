# Dames LLM — des LLM locaux aux dames internationales

Des modèles Ollama locaux jouent aux dames internationales (10×10, règles FMJD), entre eux, contre un moteur ou contre vous. Les modèles ne sont pas laissés seuls face au plateau : un moteur alpha-beta leur fournit à chaque coup les calculs qu'ils ne savent pas faire, et une mémoire par modèle leur renvoie leurs erreurs passées. Un mode tournoi mesure ce que chaque joueur vaut réellement.

## Prérequis

- Node.js 18+ (testé sur 24)
- Ollama lancé (API sur `http://127.0.0.1:11434`)

## Installation

```bash
npm install
ollama pull qwen2.5:3b      # ou n'importe quel modèle de chat
```

## Lancer

### Interface web

```bash
npm run web          # → http://localhost:3000
```

Choisissez les joueurs de chaque camp dans les listes : les modèles Ollama installés sont détectés automatiquement, et s'y ajoutent **Humain** (vous jouez à la souris), **Moteur seul** (profondeur 2, 4 ou 6) et **Hasard**. Pendant la partie : **Pause**, **Pas à pas** (un coup à la fois), **Arrêter**. Fermer l'onglet interrompt la partie, y compris la requête Ollama en cours.

### Terminal

```bash
WHITE=qwen2.5:3b BLACK=engine:4 npm start
```

### Tournoi

```bash
npm run tournament -- --players llm:qwen2.5:3b,engine:6,random --games 4
```

Toutes rondes, couleurs alternées. À la fin, un tableau par joueur :

| Colonne | Sens |
|---|---|
| V / N / D, Score | victoires, nulles, défaites ; points FMJD (2 / 1 / 0) |
| Elo± | écart Elo estimé contre le reste du plateau |
| Fallback | réponses invalides du LLM remplacées par le moteur |
| Écart moteur | coups non forcés où le joueur n'a pas joué le premier choix de la recherche |
| Perte/écart | coût moyen d'un écart (100 = 1 pion) |
| Gaffes/partie | coups coûtant au moins 1 pion |

Les parties sont enregistrées en PDN (`games/tournoi-<date>.pdn`, lisible par tout logiciel de dames, avec `?`/`??` et le coup du moteur en commentaire) et en JSON. Options : `--max-moves`, `--search-ms`, `--no-reflect`, `--no-memory` (pour mesurer l'effet de la mémoire en A/B), `--out`.

### Tests

```bash
npm test
```

## Types de joueurs

| Spécification | Joueur |
|---|---|
| `llm:<modèle>` ou `<modèle>` | LLM Ollama guidé par l'analyse du moteur |
| `engine` / `engine:N` | moteur alpha-beta seul, profondeur N (défaut 6) |
| `random` | coup légal au hasard (référence basse) |
| `human` | vous, dans l'interface web |

Les références `engine` et `random` répondent à la question centrale : **le LLM fait-il mieux ou moins bien que de jouer simplement le premier choix du moteur ?**

## Comment le LLM est guidé

1. **Moteur de règles** (`engine.js`) : règles FMJD complètes. Prise majoritaire, dames volantes, coup turc (les pièces prises ne sont retirées qu'en fin de rafle), promotion seulement en fin de coup, nulles par triple répétition, par 25 coups de dames sans prise et par la règle des finales (art. 6.3 / 6.4). Vérifié par perft sur les valeurs de référence.
2. **Recherche alpha-beta** (`evaluator.js`) : approfondissement itératif avec un budget de temps (environ 7 demi-coups en 1 s). La prise étant obligatoire, la recherche ne s'arrête jamais au milieu d'un échange (quiescence) : fini l'effet d'horizon « il prend, je reprends ». L'évaluation compte le matériel, l'avancement, le centre, la dernière rangée, le soutien des pions et la mobilité des dames.
3. **Prompt enrichi** (`agent.js`) : position, menaces, opportunités, et les 6 meilleurs coups avec leur verdict (`excellent`, `solide`, `discutable`, `mauvais`), leur score de son point de vue et la **suite calculée**. Le modèle répond en JSON `{thinking, move, confidence}`, en notation complète (`32x21x30`) ou courte (`32x30`).
4. **Retry puis fallback** : JSON invalide ou coup illégal → relance avec l'erreur en contexte ; au bout de 3 échecs, le meilleur coup du moteur est joué et marqué `[fallback]`. Les coups forcés sont joués sans interroger le modèle.
5. **Mémoire par modèle** (`memory.js`, fichier `memory.json`) : en fin de partie, chaque LLM reçoit les **faits mesurés** (ses plus grosses erreurs, le coup que recommandait le moteur, son taux d'écart) et en tire une leçon. Les leçons sont propres à chaque modèle, dédoublonnées (une leçon redite est « renforcée » plutôt que dupliquée) et réinjectées en commençant par les plus renforcées, avec le bilan chiffré du modèle. Désactivable avec `REFLECT=0`.

## Structure

| Fichier | Rôle |
|---|---|
| `engine.js` | règles FMJD, coups légaux, nulles, notation, FEN |
| `evaluator.js` | évaluation, recherche alpha-beta, menaces |
| `agent.js` | pont Ollama, prompts, réflexion post-partie |
| `players.js` | types de joueurs (llm, engine, random, human) |
| `match.js` | boucle de partie commune, statistiques, faits de partie |
| `memory.js` | leçons et bilans par modèle |
| `pdn.js` | export PDN |
| `server.js` | serveur HTTP + SSE |
| `index.js` | mode terminal |
| `tournament.js` | tournoi et tableau de résultats |
| `public/index.html` | interface web |
| `test/` | tests (`node --test`) |

## Variables d'environnement

- `WHITE`, `BLACK` : joueurs par défaut (anciennement `WHITE_MODEL` / `BLACK_MODEL`, toujours acceptés)
- `OLLAMA_HOST` : hôte Ollama non par défaut
- `PORT` : port du serveur web (défaut 3000)
- `SEARCH_MS` : budget de recherche par coup en ms (défaut 1000)
- `REFLECT=0` : désactive la leçon post-partie
- `THINK=1` : réactive le mode « thinking » des modèles qui en ont un (qwen3, deepseek-r1…). Il est coupé par défaut, car il peut prendre plusieurs minutes par coup pour un gain nul ici.
- `MEMORY_FILE` : emplacement du fichier de mémoire (défaut `./memory.json`)
- `FEN` : position de départ (mode terminal), ex. `W:W31,32,K46:B5,9`

## Limites honnêtes

Le moteur fait l'essentiel du travail tactique : en pratique, la force du LLM dépend surtout de sa discipline à suivre les coups `excellent`. Le tournoi permet de le vérifier, et c'est là que la mémoire (bilan chiffré, erreurs précises) doit faire ses preuves. Le moteur lui-même reste modeste comparé à Scan ou Kingsrow : pas de table de transposition, pas de bibliothèque d'ouvertures, pas de base de finales.

## Pistes

- Table de transposition (hachage Zobrist) pour gagner 1 à 2 demi-coups de profondeur
- Bibliothèque d'ouvertures FMJD
- Comparer les annotations à un moteur de référence (Scan, via le protocole Hub)
