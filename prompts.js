// Tous les textes adressés aux agents, en français et en anglais.
// Un agent ne reçoit QUE : les règles, le plateau, l'historique de la partie,
// son propre carnet et sa mémoire des parties précédentes. Jamais d'évaluation,
// de suggestion ni de coup candidat. Les deux langues ont une structure
// strictement parallèle pour que les tests A/B ne mesurent que la langue.
import { EMPTY, WHITE, BLACK, WKING, BKING, rcToNum, numToRc } from './engine.js'

export const LANGS = ['fr', 'en']

// ===== Vue du plateau pour un agent =====
// Grille 10×10 où chaque case jouable affiche son numéro et son occupant
// ("32o" = pion blanc en 32), puis la liste des pièces de chaque camp.
const GLYPH = { [EMPTY]: '.', [WHITE]: 'o', [WKING]: 'O', [BLACK]: 'x', [BKING]: 'X' }

export function agentBoard(state, lang = 'fr') {
  const T = text(lang)
  const rows = []
  for (let r = 0; r < 10; r++) {
    const cells = []
    for (let c = 0; c < 10; c++) {
      const n = rcToNum(r, c)
      cells.push(n === null ? '   ' : `${String(n).padStart(2, '0')}${GLYPH[state.board[r][c]]}`)
    }
    rows.push(cells.join(' '))
  }
  const list = { w: [], W: [], b: [], B: [] }
  for (let n = 1; n <= 50; n++) {
    const [r, c] = numToRc(n)
    const p = state.board[r][c]
    if (p !== EMPTY) list[p].push(n)
  }
  const fmt = a => a.length ? a.join(', ') : '—'
  return `${T.boardLegend}
${rows.join('\n')}

${T.side('w')} : ${T.men} ${fmt(list.w)} ; ${T.kings} ${fmt(list.W)}
${T.side('b')} : ${T.men} ${fmt(list.b)} ; ${T.kings} ${fmt(list.B)}`
}

const RESULTS = {
  fr: { win: 'gagné', loss: 'perdu', draw: 'fait nulle' },
  en: { win: 'won', loss: 'lost', draw: 'drew' },
}

export const TEXT = {
  fr: {
    side: c => (c === 'w' ? 'Blancs' : 'Noirs'),
    men: 'pions', kings: 'dames',
    boardLegend: 'Plateau (haut = rangée 10, côté Noirs ; bas = rangée 1, côté Blancs). Chaque case jouable : numéro + occupant (o = pion blanc, O = dame blanche, x = pion noir, X = dame noire, . = vide).',

    rules: `RÈGLES DES DAMES INTERNATIONALES (FMJD)
- Plateau 10×10, on joue sur les 50 cases foncées, numérotées de 1 (en haut à gauche) à 50 (en bas à droite), ligne par ligne, 5 cases par ligne.
- Les Blancs commencent sur les cases 31 à 50 et montent vers les cases 1 à 5. Les Noirs commencent sur 1 à 20 et descendent vers 46 à 50.
- Un pion avance d'une case en diagonale, uniquement vers l'avant (Blancs : vers les petits numéros ; Noirs : vers les grands numéros), sur une case vide.
- Prise : un pion prend une pièce adverse voisine en diagonale en sautant par-dessus, vers une case vide juste derrière. Il peut prendre en avant ET en arrière.
- Rafle : après une prise, si la pièce peut encore prendre, elle DOIT continuer. Une même pièce ne peut pas être sautée deux fois ; les pièces prises ne sont retirées qu'à la fin de la rafle.
- La prise est OBLIGATOIRE, et il faut choisir la rafle qui prend le PLUS de pièces (dames et pions comptent pareil).
- Un pion qui TERMINE son coup sur la dernière rangée adverse devient dame (Blancs : cases 1-5 ; Noirs : cases 46-50).
- Une dame se déplace d'autant de cases libres qu'elle veut en diagonale, en avant ou en arrière. Elle prend à distance : elle saute une pièce adverse située sur sa diagonale (cases libres avant et après) et s'arrête sur n'importe quelle case libre derrière.
- On gagne quand l'adversaire n'a plus de pièce ou ne peut plus jouer. Nulle par triple répétition de la même position, ou après 25 coups de dames sans prise ni coup de pion.
- Notation : "32-28" pour un déplacement ; "27x16" pour une prise (case de départ x case d'arrivée). Si plusieurs rafles mènent au même endroit, donne tout le chemin : "27x18x9".`,

    system: (color, memory) => `Tu es un joueur de dames internationales. Tu joues les ${TEXT.fr.side(color)}.
Tu ne disposes d'aucun moteur ni d'aucune aide : seulement les règles, le plateau et ta propre réflexion, comme un joueur humain.

${TEXT.fr.rules}

${memory}

COMMENT JOUER (réponds TOUJOURS par un seul objet JSON) :
- Pour jouer : {"thinking": "<ton raisonnement, 5 phrases au plus>", "move": "<notation>", "notebook": "<ton carnet mis à jour>"}
- Pour demander la liste de tes coups légaux à l'arbitre : {"action": "legal_moves"}
Ton carnet (max 400 caractères) est ta mémoire pendant la partie : ton plan, les menaces repérées, les erreurs à ne pas refaire. Tu le relis à chaque coup.
Si ton coup est illégal, l'arbitre le refuse et t'explique pourquoi ; tu rejoues.`,

    turn: ({ color, moveNumber, board, history, lastMove, observed, notebook }) =>
      `Coup ${moveNumber} — c'est aux ${TEXT.fr.side(color)} (toi) de jouer.

${board}

Derniers coups de la partie : ${history || '(début de partie)'}
${lastMove ? `Dernier coup de l'adversaire : ${lastMove}` : ''}
${observed ? `Constat depuis ton dernier coup : ${observed}` : ''}

Ton carnet : ${notebook || '(vide)'}

À toi. Réponds par un objet JSON.`,

    observed: {
      lostPieces: (n, squares) => `l'adversaire t'a pris ${n} pièce(s) (case(s) ${squares}).`,
      tookPieces: (n) => `ton coup a pris ${n} pièce(s).`,
      promoted: 'tu as obtenu une dame.',
      oppPromoted: 'l\'adversaire a obtenu une dame.',
      quiet: 'aucune prise.',
    },

    legalMoves: list => `Arbitre — tes coups légaux : ${list}. Choisis-en un et réponds avec {"thinking", "move", "notebook"}.`,
    invalidJson: 'Arbitre — réponse incompréhensible. Réponds par un seul objet JSON : {"thinking", "move", "notebook"} ou {"action": "legal_moves"}.',
    refused: (move, why) => `Arbitre — coup "${move}" refusé : ${why} Rejoue, ou demande tes coups légaux : {"action": "legal_moves"}.`,
    why: {
      syntax: 'notation invalide (exemples : "32-28" pour un déplacement, "27x16" pour une prise).',
      square: p => `la case ${p.square} n'existe pas (cases de 1 à 50).`,
      empty: p => `la case ${p.square} est vide.`,
      enemy: p => `la pièce en ${p.square} n'est pas à toi.`,
      mustCaptureOther: p => `la prise est obligatoire (tu dois prendre ${p.max} pièce(s) au maximum), mais la pièce en ${p.square} ne peut pas faire cette prise.`,
      mustCaptureHere: p => `la prise est obligatoire : ta pièce en ${p.square} doit prendre ${p.max} pièce(s), et ce coup ne correspond pas à une telle rafle.`,
      ambiguous: p => `plusieurs rafles mènent à cette case ; précise le chemin complet (${p.options.join(' ou ')}).`,
      noCapture: 'aucune prise n\'est possible pour toi ce tour-ci.',
      blocked: p => `la pièce en ${p.square} ne peut pas bouger.`,
      occupied: p => `la case ${p.square} est occupée.`,
      notDiagonal: p => `${p.from} et ${p.to} ne sont pas sur une même diagonale.`,
      backward: 'un pion ne recule pas (sauf pour prendre).',
      tooFar: 'un pion n\'avance que d\'une case.',
      kingPath: p => `la diagonale de ${p.from} à ${p.to} n'est pas libre.`,
    },

    reflection: ({ color, result, reason, facts, notebook, moves }) =>
      `La partie est terminée : tu as ${RESULTS.fr[result]} avec les ${TEXT.fr.side(color)} (${reason}).

Ce que tu as pu observer pendant la partie :
${facts}

Ton carnet en fin de partie : ${notebook || '(vide)'}

Les coups de la partie : ${moves}

Relis ta partie comme un joueur après un match. Quelles leçons CONCRÈTES retiens-tu pour tes prochaines parties ?
Écris de 1 à 3 leçons, chacune en une phrase (max 200 caractères), précises et réutilisables
(situation à reconnaître + ce qu'il faut faire), pas des généralités.
Réponds STRICTEMENT en JSON : {"lessons": ["...", "..."]}`,

    facts: {
      none: 'Aucune pièce perdue juste après un de tes coups.',
      blunder: (h) => `- au coup ${h.moveNumber}, tu as joué ${h.notation}${h.thinking ? ` (« ${h.thinking} »)` : ''} ; l'adversaire a répondu ${h.reply} et t'a pris ${h.lost} pièce(s).`,
      illegal: (n, turns) => `Tu as proposé ${n} coup(s) illégal(aux) sur ${turns} tour(s).`,
      material: (us, them) => `Matériel final : toi ${us} pièce(s), l'adversaire ${them}.`,
    },

    memory: {
      header: 'TA MÉMOIRE (tirée de tes parties précédentes) :',
      record: s => `Bilan : ${s.games} partie(s) — ${s.wins} victoire(s), ${s.draws} nulle(s), ${s.losses} défaite(s).`,
      illegalRate: pct => `Tu proposes un coup illégal dans ${pct} % des tours : relis bien les règles, ou demande tes coups légaux à l'arbitre.`,
      ownHead: 'Tes leçons :',
      own: (l, times) => `- ${l.lesson}${times > 1 ? ` (constatée ${times}×)` : ''}`,
    },
  },

  en: {
    side: c => (c === 'w' ? 'White' : 'Black'),
    men: 'men', kings: 'kings',
    boardLegend: 'Board (top = row 10, Black\'s side; bottom = row 1, White\'s side). Each playable square: number + occupant (o = white man, O = white king, x = black man, X = black king, . = empty).',

    rules: `RULES OF INTERNATIONAL DRAUGHTS (FMJD)
- 10×10 board, played on the 50 dark squares, numbered from 1 (top left) to 50 (bottom right), row by row, 5 squares per row.
- White starts on squares 31 to 50 and moves up toward squares 1 to 5. Black starts on 1 to 20 and moves down toward 46 to 50.
- A man moves one square diagonally, forward only (White: toward lower numbers; Black: toward higher numbers), onto an empty square.
- Capture: a man captures an adjacent enemy piece diagonally by jumping over it to the empty square right behind it. It may capture forward AND backward.
- Multiple capture: after a capture, if the piece can capture again, it MUST continue. The same piece cannot be jumped twice; captured pieces are only removed at the end of the sequence.
- Capturing is MANDATORY, and you must choose the sequence that captures the MOST pieces (kings and men count the same).
- A man that ENDS its move on the opponent's back row becomes a king (White: squares 1-5; Black: squares 46-50).
- A king moves any number of empty squares diagonally, forward or backward. It captures at a distance: it jumps over an enemy piece on its diagonal (empty squares before and after) and may stop on any empty square behind it.
- You win when your opponent has no pieces left or cannot move. Draw by threefold repetition of the same position, or after 25 king moves without capture or man move.
- Notation: "32-28" for a move; "27x16" for a capture (start square x end square). If several captures lead to the same square, give the full path: "27x18x9".`,

    system: (color, memory) => `You are an international draughts player. You play ${TEXT.en.side(color)}.
You have no engine and no help: only the rules, the board and your own thinking, like a human player.

${TEXT.en.rules}

${memory}

HOW TO PLAY (ALWAYS reply with a single JSON object):
- To play: {"thinking": "<your reasoning, at most 5 sentences>", "move": "<notation>", "notebook": "<your updated notebook>"}
- To ask the arbiter for your legal moves: {"action": "legal_moves"}
Your notebook (max 400 characters) is your memory during the game: your plan, threats you spotted, mistakes not to repeat. You reread it every move.
If your move is illegal, the arbiter rejects it and explains why; you play again.`,

    turn: ({ color, moveNumber, board, history, lastMove, observed, notebook }) =>
      `Move ${moveNumber} — ${TEXT.en.side(color)} (you) to play.

${board}

Recent moves of the game: ${history || '(start of the game)'}
${lastMove ? `Opponent's last move: ${lastMove}` : ''}
${observed ? `Since your last move: ${observed}` : ''}

Your notebook: ${notebook || '(empty)'}

Your turn. Reply with a JSON object.`,

    observed: {
      lostPieces: (n, squares) => `your opponent captured ${n} of your pieces (square(s) ${squares}).`,
      tookPieces: (n) => `your move captured ${n} piece(s).`,
      promoted: 'you got a king.',
      oppPromoted: 'your opponent got a king.',
      quiet: 'no captures.',
    },

    legalMoves: list => `Arbiter — your legal moves: ${list}. Pick one and reply with {"thinking", "move", "notebook"}.`,
    invalidJson: 'Arbiter — unreadable answer. Reply with a single JSON object: {"thinking", "move", "notebook"} or {"action": "legal_moves"}.',
    refused: (move, why) => `Arbiter — move "${move}" rejected: ${why} Play again, or ask for your legal moves: {"action": "legal_moves"}.`,
    why: {
      syntax: 'invalid notation (examples: "32-28" for a move, "27x16" for a capture).',
      square: p => `square ${p.square} does not exist (squares 1 to 50).`,
      empty: p => `square ${p.square} is empty.`,
      enemy: p => `the piece on ${p.square} is not yours.`,
      mustCaptureOther: p => `capturing is mandatory (you must capture ${p.max} piece(s) at most), but the piece on ${p.square} cannot make that capture.`,
      mustCaptureHere: p => `capturing is mandatory: your piece on ${p.square} must capture ${p.max} piece(s), and this move is not such a capture.`,
      ambiguous: p => `several captures lead to that square; give the full path (${p.options.join(' or ')}).`,
      noCapture: 'no capture is possible for you this turn.',
      blocked: p => `the piece on ${p.square} cannot move.`,
      occupied: p => `square ${p.square} is occupied.`,
      notDiagonal: p => `${p.from} and ${p.to} are not on the same diagonal.`,
      backward: 'a man cannot move backward (except to capture).',
      tooFar: 'a man only moves one square.',
      kingPath: p => `the diagonal from ${p.from} to ${p.to} is not clear.`,
    },

    reflection: ({ color, result, reason, facts, notebook, moves }) =>
      `The game is over: you ${RESULTS.en[result]} as ${TEXT.en.side(color)} (${reason}).

What you could observe during the game:
${facts}

Your notebook at the end of the game: ${notebook || '(empty)'}

The moves of the game: ${moves}

Review your game like a player after a match. What CONCRETE lessons do you keep for your next games?
Write 1 to 3 lessons, one sentence each (max 200 characters), specific and reusable
(situation to recognise + what to do), not generalities.
Reply STRICTLY in JSON: {"lessons": ["...", "..."]}`,

    facts: {
      none: 'You never lost a piece right after one of your moves.',
      blunder: (h) => `- on move ${h.moveNumber}, you played ${h.notation}${h.thinking ? ` ("${h.thinking}")` : ''}; your opponent replied ${h.reply} and captured ${h.lost} of your pieces.`,
      illegal: (n, turns) => `You proposed ${n} illegal move(s) over ${turns} turn(s).`,
      material: (us, them) => `Final material: you ${us} piece(s), your opponent ${them}.`,
    },

    memory: {
      header: 'YOUR MEMORY (from your previous games):',
      record: s => `Record: ${s.games} game(s) — ${s.wins} win(s), ${s.draws} draw(s), ${s.losses} loss(es).`,
      illegalRate: pct => `You propose an illegal move in ${pct}% of turns: reread the rules carefully, or ask the arbiter for your legal moves.`,
      ownHead: 'Your lessons:',
      own: (l, times) => `- ${l.lesson}${times > 1 ? ` (seen ${times}×)` : ''}`,
    },
  },
}

export function text(lang = 'fr') {
  return TEXT[lang] || TEXT.fr
}
