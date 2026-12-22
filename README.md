# Dames LLM — des agents autonomes aux dames internationales

Des modèles Ollama locaux jouent aux dames internationales (10×10, règles FMJD) **comme des joueurs humains** : chaque agent ne connaît que les règles et le plateau. Aucun moteur ne lui souffle de coup. Il réfléchit seul, tient un carnet pendant la partie et, à la fin, relit sa partie pour en tirer des leçons qu'il réutilise ensuite. Un mode tournoi mesure s'il progresse réellement.

## Prérequis

- Node.js 18+ (testé sur 24)
- Ollama lancé (API sur `http://127.0.0.1:11434`)

## Installation

```bash
npm install
ollama pull qwen3.5:4b      # ou tout autre modèle de chat
ollama pull gemma3:4b
```

Sur un Mac à 16 Go, deux modèles de 3 à 4 milliards de paramètres tiennent ensemble en mémoire.

## Ce que sait un agent, et rien de plus

Les agents lisent et écrivent **en anglais** : les petits modèles suivent mieux des consignes en anglais. Tout ce qui s'affiche pour vous (interface web, terminal, refus de l'arbitre, tableaux) est en français. Seuls les mots propres aux agents (raisonnement, carnet, leçons) restent en anglais.

| Il reçoit | Il ne reçoit jamais |
|---|---|
| les règles FMJD (dans le prompt système) | évaluation, score, coups candidats |
| le plateau : grille numérotée + liste des pièces | avis d'un moteur, menaces pré-calculées |
| l'historique des coups de la partie | |
| ce qu'il constate depuis son dernier coup (pièces prises, dames obtenues) | |
| son carnet de partie | |
| sa mémoire des parties précédentes | |

### Un tour de jeu

Chaque tour se joue en deux temps, comme on l'apprend aux débutants :

1. **Coups envisagés** : l'agent nomme 2 ou 3 coups (`{"thinking": "…", "candidates": ["32-28", "33-29"]}`). Pour chacun, l'arbitre lui dit s'il perdrait des pièces juste après (« 32-28: you would LOSE 2 piece(s) — your opponent could then capture 23x32x41 »). C'est l'application des règles (prises obligatoires de l'adversaire), pas une évaluation : rien ne lui dit quel coup est bon.
2. **Coup joué** : il choisit librement, parmi ses coups envisagés ou non.

Un coup proposé directement passe d'abord par l'étape 1. `CANDIDATES=0` désactive cette étape, pour comparer.

L'agent répond toujours en JSON :

- `{"action": "legal_moves"}` : il demande la liste de ses coups légaux à l'arbitre (un **outil** dont il se sert quand il veut) ;
- `{"action": "preview", "move": "32-28"}` : il **vérifie un coup avant de le jouer**. L'arbitre lui dit ce que l'adversaire serait obligé de prendre après ce coup (« your opponent would be forced to capture 2 of your pieces: 23x32x41 »). C'est l'application des règles, comme un joueur qui visualise la réponse, pas une évaluation. 4 aperçus au plus par tour, sans consommer ses essais ;
- `{"thinking": "…", "move": "32-28", "notebook": "…"}` : il joue, en mettant à jour son carnet.

Ses réponses sont plafonnées à 1 024 tokens (`NUM_PREDICT`), et il doit raisonner en 5 phrases au plus.

Si le coup est illégal, **l'arbitre le refuse en expliquant pourquoi** (« capturing is mandatory: your piece on 28 must capture 1 piece… », « a man cannot move backward »…), rappelle qu'il peut demander ses coups légaux, et l'agent rejoue. Au bout de 8 échanges sans coup légal, l'arbitre joue un coup **au hasard**, jamais un coup de moteur. Le coup est alors marqué `[hasard]`.

### Le carnet

C'est la mémoire de l'agent pendant la partie (400 caractères maximum) : son plan, les menaces qu'il a repérées, les erreurs à ne pas refaire. Il le réécrit à chaque coup et le relit au suivant. Dans l'interface web, on voit les carnets évoluer en direct.

### La mémoire entre les parties

En fin de partie, l'agent relit sa partie à partir de **ce qu'il a pu observer lui-même**. On lui remontre ses (au plus) 3 coups les plus coûteux : pour chacun, **la position juste avant son coup**, le coup joué, son raisonnement de l'époque et la prise adverse qui a suivi. Il doit retrouver quelle pièce a sauté, par-dessus quoi, vers quelle case vide, et en tirer **la vérification à faire avant de jouer** la prochaine fois. Il reçoit aussi le nombre de coups refusés, le matériel final et son carnet.

Il écrit 1 à 3 leçons. Chacune garde **l'exemple concret** dont elle est tirée (« move 12: you played 32-28, opponent replied 23x32 »), relu avec elle. Les leçons hors sujet, par exemple celles qui parlent d'échecs (« checkmate », « queen »…), sont écartées.

Les leçons sont propres à chaque agent. Elles sont dédoublonnées par notions (synonymes ramenés à une même idée : « scan », « look », « check » ; « jump », « capture »…) : une leçon reformulée est « seen 2× » plutôt que recopiée, et les plus confirmées passent en premier. Elles sont relues au début de chaque partie, avec le bilan de l'agent (victoires, nulles, défaites, taux de coups refusés). Le fichier `memory.json` se réinitialise en le supprimant. `REFLECT=0` désactive l'écriture des leçons.

### L'observateur caché

Le moteur alpha-beta (`evaluator.js`) n'est plus là pour aider : il **observe** chaque coup des agents, sans qu'ils le sachent, pour mesurer leur niveau (part des coups égaux au meilleur coup, perte moyenne, gaffes). Ces notes servent au tableau du tournoi, aux marques `?`/`??` vues par le spectateur et à la courbe de progression conservée dans `memory.json`. Elles **n'entrent jamais** dans le prompt ni dans la mémoire d'un agent. Le moteur sert aussi d'adversaire de référence (`engine:N`).

## Lancer

### Interface web

```bash
npm run web          # → http://localhost:3000
```

Choisissez les joueurs de chaque camp : les modèles installés apparaissent comme agents, à côté d'**Humain** (vous jouez à la souris), **Moteur** (profondeur 2, 4 ou 6) et **Hasard**. Boutons **Pause**, **Pas à pas** et **Arrêter**. Fermer l'onglet interrompt la partie, y compris la requête en cours.

### Terminal

```bash
WHITE=qwen3.5:4b BLACK=gemma3:4b npm start
```

### Tournoi

```bash
# Toutes rondes
npm run tournament -- --players llm:qwen3.5:4b,llm:gemma3:4b,random --games 4

# Gauntlet : chaque agent contre la même référence
npm run tournament -- --players llm:gemma3:4b,llm:qwen3.5:4b --vs random --games 6
```

Le tableau de fin donne, par joueur :

| Colonne | Sens |
|---|---|
| V / N / D, Score, Elo± | résultats, points FMJD (2 / 1 / 0), écart Elo estimé |
| 1er essai | tours joués sans aucun refus de l'arbitre |
| Illégaux/tour | coups refusés par tour : sa maîtrise des règles |
| Outil | tours où l'agent a demandé ses coups légaux |
| Aperçu, Vérifié | tours où il a vérifié au moins un coup ; tours où le coup joué avait été vérifié |
| Hasard | tours où l'arbitre a dû jouer à sa place |
| s/coup | temps de réflexion moyen |
| Meilleur coup\*, Perte moy.\*, Gaffes/partie\* | notes de l'observateur caché |

Une section **Progression** compare ensuite la première et la seconde moitié des parties de chaque agent : c'est là qu'on voit si la mémoire le fait progresser. Pour isoler son effet, relancez la même série avec `--no-memory`.

Options : `--max-moves`, `--search-ms` (budget de l'observateur), `--no-reflect`, `--no-memory`, `--out`. Les parties sont enregistrées en PDN dans `games/`.

### Tests

```bash
npm test
```

## Joueurs

| Spécification | Joueur |
|---|---|
| `llm:<modèle>` ou `<modèle>` | agent autonome |
| `engine` / `engine:N` | moteur alpha-beta, profondeur N (défaut 6) |
| `random` | coup légal au hasard |
| `human` | vous, dans l'interface web |

## Structure

| Fichier | Rôle |
|---|---|
| `engine.js` | règles FMJD, coups légaux, nulles, notation, FEN |
| `arbiter.js` | validation des coups proposés et explication des refus |
| `agent.js` | tour de jeu d'un agent (outil, arbitre, carnet), réflexion de fin de partie |
| `prompts.js` | tout ce que lisent les agents (en anglais), et les refus affichés en français |
| `memory.js` | leçons et bilans par agent, courbe de progression |
| `evaluator.js` | moteur alpha-beta : observateur caché et adversaire de référence |
| `players.js` | types de joueurs |
| `match.js` | boucle de partie, statistiques, faits observables |
| `tournament.js` | tournoi, tableau et progression |
| `pdn.js` | export PDN |
| `server.js`, `public/index.html` | interface web |
| `index.js` | mode terminal |
| `test/` | tests (`node --test`) |

## Variables d'environnement

- `WHITE`, `BLACK` : joueurs par défaut
- `OLLAMA_HOST` : hôte Ollama non par défaut
- `PORT` : port du serveur web (défaut 3000)
- `SEARCH_MS` : budget de l'observateur par coup en ms (défaut 1000)
- `REFLECT=0` : désactive les leçons de fin de partie
- `THINK=1` : active le mode « thinking » des modèles qui en ont un (qwen3, deepseek-r1…). Il peut aider un agent qui doit tout calculer seul, au prix de plusieurs minutes par coup.
- `NUM_CTX` : taille du contexte envoyée à Ollama (défaut 8192)
- `NUM_PREDICT` : longueur maximale d'une réponse en tokens (défaut 1024)
- `CANDIDATES=0` : désactive l'étape « coups envisagés »
- `MEMORY_FILE` : emplacement de la mémoire (défaut `./memory.json`)
- `FEN` : position de départ (mode terminal), ex. `W:W31,32,K46:B5,9`

## À quoi s'attendre

Sans aide, un modèle de 4 milliards de paramètres joue en débutant : coups refusés, pièces laissées en prise, rafles non vues. C'est le point de départ. L'intérêt du projet est de mesurer ce que le carnet et la mémoire changent à ce niveau, partie après partie.
