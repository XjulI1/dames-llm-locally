// Tout ce que lisent les agents, en anglais (les petits modèles suivent mieux
// des consignes en anglais). Tout ce qui est affiché à l'humain reste en français :
// seul WHY_FR, plus bas, sert à l'affichage des refus de l'arbitre.
//
// Un agent ne reçoit QUE : les règles, le plateau, l'historique de la partie,
// son propre carnet et sa mémoire des parties précédentes. Jamais d'évaluation,
// de suggestion ni de coup candidat.
import { EMPTY, WHITE, BLACK, WKING, BKING, rcToNum, numToRc } from './engine.js'

// ===== Vue du plateau pour un agent =====
// Grille 10×10 où chaque case jouable affiche son numéro et son occupant
// ("32o" = pion blanc en 32), puis la liste des pièces de chaque camp.
const GLYPH = { [EMPTY]: '.', [WHITE]: 'o', [WKING]: 'O', [BLACK]: 'x', [BKING]: 'X' }

export const side = c => (c === 'w' ? 'White' : 'Black')

export function agentBoard(state) {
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
  return `Board (top = row 10, Black's side; bottom = row 1, White's side). Each playable square: number + occupant (o = white man, O = white king, x = black man, X = black king, . = empty).
${rows.join('\n')}

White: men ${fmt(list.w)}; kings ${fmt(list.W)}
Black: men ${fmt(list.b)}; kings ${fmt(list.B)}`
}

export const RULES = `RULES OF INTERNATIONAL DRAUGHTS (FMJD)
- 10×10 board, played on the 50 dark squares, numbered from 1 (top left) to 50 (bottom right), row by row, 5 squares per row.
- White starts on squares 31 to 50 and moves up toward squares 1 to 5. Black starts on 1 to 20 and moves down toward 46 to 50.
- A man moves one square diagonally, forward only (White: toward lower numbers; Black: toward higher numbers), onto an empty square.
- Capture: a man captures an adjacent enemy piece diagonally by jumping over it to the empty square right behind it. It may capture forward AND backward.
- Multiple capture: after a capture, if the piece can capture again, it MUST continue. The same piece cannot be jumped twice; captured pieces are only removed at the end of the sequence.
- Capturing is MANDATORY, and you must choose the sequence that captures the MOST pieces (kings and men count the same).
- A man that ENDS its move on the opponent's back row becomes a king (White: squares 1-5; Black: squares 46-50).
- A king moves any number of empty squares diagonally, forward or backward. It captures at a distance: it jumps over an enemy piece on its diagonal (empty squares before and after) and may stop on any empty square behind it.
- You win when your opponent has no pieces left or cannot move. Draw by threefold repetition of the same position, or after 25 king moves without capture or man move.
- Notation: "32-28" for a move; "27x16" for a capture (start square x end square). If several captures lead to the same square, give the full path: "27x18x9".`

const RESULT = { win: 'won', loss: 'lost', draw: 'drew' }

// Motif de fin de partie, par code (engine.isGameOver / match.playGame)
export const END_REASON = {
  noMoves: 'one side had no legal move left',
  kingMoves: 'draw: 25 king moves without capture or man move',
  endgame: 'draw: endgame not concluded in time',
  repetition: 'draw: threefold repetition',
  maxMoves: 'game stopped: move limit reached',
}

const HOW_TO_PLAY_STEPS = `HOW TO PLAY (ALWAYS reply with a single JSON object). Each turn has two steps, like a careful player:
1. Name the 2 or 3 moves you are considering: {"thinking": "<your reasoning, at most 5 sentences>", "candidates": ["32-28", "33-29"]}. The arbiter tells you, for each one, whether you would lose pieces right after it (what your opponent could capture).
2. Then play: {"thinking": "<at most 5 sentences>", "move": "<notation>", "notebook": "<your updated notebook>"}. Any legal move is allowed, not only your candidates.
Tools you may use at any time: {"action": "legal_moves"} for the list of your legal moves; {"action": "preview", "move": "<notation>"} to check one more move (up to 4 per turn).`

const HOW_TO_PLAY_DIRECT = `HOW TO PLAY (ALWAYS reply with a single JSON object):
- To play: {"thinking": "<your reasoning, at most 5 sentences>", "move": "<notation>", "notebook": "<your updated notebook>"}
- To ask the arbiter for your legal moves: {"action": "legal_moves"}
- To check a move BEFORE playing it: {"action": "preview", "move": "<notation>"}. The arbiter tells you whether you would lose pieces right after it (what your opponent could capture) (the move is not played; up to 4 previews per turn).`

export const AGENT = {
  system: (color, memory, candidates = true) => `You are an international draughts player. You play ${side(color)}.
You have no engine and no help: only the rules, the board and your own thinking, like a human player.

${RULES}

${memory}

${candidates ? HOW_TO_PLAY_STEPS : HOW_TO_PLAY_DIRECT}
Your notebook (max 400 characters) is your memory during the game: your plan, threats you spotted, mistakes not to repeat. You reread it every move.
If your move is illegal, the arbiter rejects it and explains why; you play again.`,

  turn: ({ color, moveNumber, board, history, lastMove, observed, notebook, candidates = true }) =>
    `Move ${moveNumber} — ${side(color)} (you) to play.

${board}

Recent moves of the game: ${history || '(start of the game)'}
${lastMove ? `Opponent's last move: ${lastMove}` : ''}
${observed ? `Since your last move: ${observed}` : ''}

Your notebook: ${notebook || '(empty)'}

${candidates
    ? 'Step 1: reply with the moves you are considering: {"thinking": "...", "candidates": ["...", "..."]}.'
    : 'Your turn. Reply with a JSON object: play a move, or first use a tool ({"action": "legal_moves"}, or {"action": "preview", "move": "..."} to see what your opponent could capture after it).'}`,

  observed: {
    lostPieces: (n, squares) => `your opponent captured ${n} of your pieces (square(s) ${squares}).`,
    tookPieces: (n) => `your move captured ${n} piece(s).`,
    promoted: 'you got a king.',
    oppPromoted: 'your opponent got a king.',
    quiet: 'no captures.',
  },

  legalMoves: list => `Arbiter — your legal moves: ${list}. Pick one and reply with {"thinking", "move", "notebook"}.`,
  invalidJson: 'Arbiter — unreadable answer. Reply with a single JSON object: {"thinking", "move", "notebook"} or {"action": "legal_moves"}.',
  preview: (move, p) => p.captures.length === 0
    ? `Arbiter — preview of ${move} (not played): you would lose nothing right away — your opponent would have no capture.`
    : `Arbiter — preview of ${move} (not played): you would LOSE ${p.max} piece(s) — your opponent could then capture ${p.captures.slice(0, 5).map(c => `${c.notation} (taking your piece(s) on ${c.squares.join(', ')})`).join(' or ')}${p.captures.length > 5 ? ' or …' : ''}.`,
  candidateLine: (move, p) => p.captures.length === 0
    ? `- ${move}: you would lose nothing right away — your opponent would have no capture.`
    : `- ${move}: you would LOSE ${p.max} piece(s) — your opponent could then capture ${p.captures.slice(0, 3).map(c => `${c.notation} (taking your piece(s) on ${c.squares.join(', ')})`).join(' or ')}${p.captures.length > 3 ? ' or …' : ''}.`,
  candidateRefused: (move, why) => `- ${move}: illegal — ${why}`,
  candidatesReport: lines => `Arbiter — your candidate moves:\n${lines.join('\n')}\nStep 2: play your move: {"thinking": "...", "move": "<notation>", "notebook": "<your updated notebook>"}.`,
  noValidCandidate: lines => `Arbiter — none of your candidates is legal:\n${lines.join('\n')}\nName other candidates, or ask for your legal moves: {"action": "legal_moves"}.`,
  previewRefused: (move, why) => `Arbiter — cannot preview "${move}": ${why}`,
  noMorePreviews: 'Arbiter — no more previews this turn. Play your move now.',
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

  // ===== Relecture de fin de partie =====
  // Chaque "cas" est un coup de l'agent suivi d'une prise adverse : on lui remontre
  // la position exacte d'avant son coup. Ce sont des faits qu'il a vus lui-même.
  case: (i, c) => `CASE ${i} — move ${c.moveNumber}. Position BEFORE your move:
${c.board}
You played ${c.move}${c.thinking ? ` (your reasoning then: "${c.thinking}")` : ''}.
Your opponent answered ${c.reply} and captured ${c.lost} of your pieces (square(s) ${c.lostSquares}).${c.previewed === null ? '' : c.previewed
    ? ' You HAD checked this move with the preview tool before playing it.'
    : ' You had NOT checked this move with the preview tool before playing it.'}${c.steps ? `
What happened: ${captureStory(c)}` : ''}`,

  reflection: ({ color, result, reason, cases, extra, notebook, moves }) =>
    `The game is over: you ${RESULT[result]} as ${side(color)} (${reason}).

${cases.length ? `Below are the moments where you lost pieces right after one of your moves.

${cases.join('\n\n')}` : 'You never lost a piece right after one of your moves.'}

${extra}
Your notebook at the end of the game: ${notebook || '(empty)'}
All moves of the game: ${moves}

Review your game like a draughts player after a match.
For each case (at most 3), answer in two steps:
1. "why_possible": look at the position before your move and the capture that followed. Say what was true on the board that made the capture possible (which of your pieces stood right next to the enemy piece, and which square behind it was empty).
2. "lesson": turn it into a CHECK you will do before every move, so that it never happens again. One sentence, at most 200 characters. Describe the board pattern (adjacent pieces, empty squares behind), not this game's square numbers. Draughts only, no chess ideas.
Reply STRICTLY in JSON: {"lessons": [{"case": <case number or null>, "why_possible": "...", "lesson": "..."}]}`,

  extra: {
    illegal: (n, turns) => `You proposed ${n} illegal move(s) over ${turns} turn(s).`,
    material: (us, them) => `Final material: you ${us} piece(s), your opponent ${them}.`,
  },

  memory: {
    header: 'YOUR MEMORY (written by you after your previous games):',
    record: s => `Record: ${s.games} game(s) — ${s.wins} win(s), ${s.draws} draw(s), ${s.losses} loss(es).`,
    illegalRate: perTurn => `On average the arbiter rejects ${perTurn} of your moves per turn: reread the rules carefully, or ask the arbiter for your legal moves.`,
    ownHead: 'Your lessons (check them before each move):',
    own: (l) => `- ${l.lesson}${l.reinforced > 1 ? ` (seen ${l.reinforced}×)` : ''}${l.example ? ` [e.g. ${l.example}]` : ''}`,
  },
}

// Déroulé d'une prise, tel qu'un joueur le voit en la rejouant
function captureStory(c) {
  const { from, king, legs } = c.steps
  const hops = legs.map((l, i) => `${i ? 'then ' : ''}over your piece on ${l.over} onto ${l.to}`).join(', ')
  const own = c.lostSquares.split(', ').map(Number).includes(c.movedTo)
    ? ` The piece you had just moved to ${c.movedTo} was captured.` : ''
  return `the enemy ${king ? 'king' : 'man'} on ${from} jumped ${hops}. Landing square(s) ${legs.map(l => l.to).join(', ')} were empty.${own}`
}

// Exemple concret attaché à une leçon : "move 12: you played 32-28, opponent replied 23x32"
export const lessonExample = c => `move ${c.moveNumber}: you played ${c.move}, opponent replied ${c.reply}`

// ===== Affichage (français) des refus de l'arbitre =====
export const WHY_FR = {
  syntax: 'notation invalide',
  square: p => `la case ${p.square} n'existe pas`,
  empty: p => `la case ${p.square} est vide`,
  enemy: p => `la pièce en ${p.square} n'est pas à lui`,
  mustCaptureOther: p => `prise obligatoire (${p.max} pièce(s)), impossible avec la pièce en ${p.square}`,
  mustCaptureHere: p => `prise obligatoire : la pièce en ${p.square} doit prendre ${p.max} pièce(s)`,
  ambiguous: p => `plusieurs rafles possibles, chemin à préciser (${p.options.join(' ou ')})`,
  noCapture: 'aucune prise possible',
  blocked: p => `la pièce en ${p.square} ne peut pas bouger`,
  occupied: p => `la case ${p.square} est occupée`,
  notDiagonal: p => `${p.from} et ${p.to} ne sont pas sur une même diagonale`,
  backward: 'un pion ne recule pas (sauf pour prendre)',
  tooFar: 'un pion n\'avance que d\'une case',
  kingPath: p => `la diagonale de ${p.from} à ${p.to} n'est pas libre`,
}

export function explain(table, verdict) {
  const w = table[verdict.code]
  return typeof w === 'function' ? w(verdict) : w
}

// Vocabulaire des échecs : une leçon qui en contient est confuse, on l'écarte
// ("check" seul reste permis : c'est le verbe "vérifier" que la consigne demande)
const CHESS = /\b(checkmate|mate|stalemate|in check|bishops?|rooks?|queens?|knights?|castl\w*|en passant)\b/i
export const isChessy = s => CHESS.test(s)
