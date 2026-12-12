// Évaluateur de position et recherche alpha-beta.
// Transforme les LLM en joueurs "expérimentés" en leur évitant
// les calculs tactiques qu'ils ne savent pas faire.
import {
  EMPTY, WHITE, BLACK, WKING, BKING,
  legalMoves, applyMove, moveNotation, rcToNum, countPieces,
  endgameLimit, NO_PROGRESS_LIMIT,
} from './engine.js'

export const WIN = 100000
const PAWN = 100
const KING = 320

// Bonus positionnels (petits par rapport au matériel)
const ADVANCE_BONUS = 4         // par rangée vers la promotion
const CENTER_BONUS = 3          // pièce dans la zone centrale
const BACK_RANK_BONUS = 6       // pion gardant sa dernière rangée (hors finale)
const EDGE_PENALTY = 2          // pion collé aux colonnes a ou j
const SUPPORT_BONUS = 3         // pion soutenu par un pion ami derrière lui
const LONG_DIAG_BONUS = 10      // dame sur la grande diagonale (46-5)
const KING_MOBILITY = 1         // par case accessible pour une dame

// ===== Évaluation statique (point de vue "Blancs positif") =====
export function evaluate(state) {
  const b = state.board
  const counts = state.counts || countPieces(b)
  const total = counts.wp + counts.wk + counts.bp + counts.bk
  const endgame = total < 14
  const advance = endgame ? ADVANCE_BONUS * 2 : ADVANCE_BONUS

  let score = 0
  for (let r = 0; r < 10; r++) {
    for (let c = (r % 2 === 0 ? 1 : 0); c < 10; c += 2) {
      const p = b[r][c]
      if (p === EMPTY) continue
      const onEdge = (c === 0 || c === 9)
      const inCenter = r >= 3 && r <= 6 && c >= 2 && c <= 7

      if (p === WHITE) {
        score += PAWN + (9 - r) * advance
        if (inCenter) score += CENTER_BONUS
        if (r === 9 && !endgame) score += BACK_RANK_BONUS
        if (onEdge) score -= EDGE_PENALTY
        if (r < 9 && ((c > 0 && b[r + 1][c - 1] === WHITE) || (c < 9 && b[r + 1][c + 1] === WHITE))) score += SUPPORT_BONUS
      } else if (p === BLACK) {
        score -= PAWN + r * advance
        if (inCenter) score -= CENTER_BONUS
        if (r === 0 && !endgame) score -= BACK_RANK_BONUS
        if (onEdge) score += EDGE_PENALTY
        if (r > 0 && ((c > 0 && b[r - 1][c - 1] === BLACK) || (c < 9 && b[r - 1][c + 1] === BLACK))) score -= SUPPORT_BONUS
      } else {
        const sign = p === WKING ? 1 : -1
        let v = KING + kingMobility(b, r, c) * KING_MOBILITY
        if (r + c === 9) v += LONG_DIAG_BONUS
        if (inCenter) v += CENTER_BONUS * 2
        score += sign * v
      }
    }
  }

  // Finales à règle de nulle (≤3 pièces contre une dame seule) : quasi nulles
  if (endgameLimit(counts) > 0) score = Math.round(score / 4)
  return score
}

function kingMobility(b, r, c) {
  let n = 0
  for (const [dr, dc] of [[-1, -1], [-1, 1], [1, -1], [1, 1]]) {
    let rr = r + dr, cc = c + dc
    while (rr >= 0 && rr <= 9 && cc >= 0 && cc <= 9 && b[rr][cc] === EMPTY) {
      n++; rr += dr; cc += dc
    }
  }
  return n
}

// Score du point de vue du joueur au trait
const evalForMover = state => (state.turn === 'w' ? 1 : -1) * evaluate(state)

export function countMaterial(state) {
  const { wp, wk, bp, bk } = state.counts || countPieces(state.board)
  return { wp, wk, bp, bk, wTotal: wp + wk, bTotal: bp + bk }
}

export function gamePhase(state) {
  const m = countMaterial(state)
  const total = m.wTotal + m.bTotal
  if (total >= 32) return 'ouverture'
  if (total >= 14) return 'milieu'
  return 'finale'
}

// ===== Recherche alpha-beta (negamax) =====
// La prise étant obligatoire, la quiescence est naturelle : à profondeur 0,
// on continue tant que le joueur au trait doit prendre, et on évalue
// seulement les positions calmes. Cela supprime l'effet d'horizon
// "il prend, je reprends" qui faussait l'ancienne recherche à 1 coup.

class Timeout extends Error {}

const MAX_PLY = 64

function search(state, depth, alpha, beta, ply, ctx, pvOut) {
  if ((++ctx.nodes & 1023) === 0 && Date.now() > ctx.deadline) throw new Timeout()
  pvOut.length = 0

  // Nulles réglementaires
  if (state.plyNoProgress >= NO_PROGRESS_LIMIT) return 0
  const egl = endgameLimit(state.counts)
  if (egl > 0 && state.endgamePly >= egl) return 0

  const moves = legalMoves(state)
  if (moves.length === 0) return -WIN + ply // pas de coup : défaite

  const forced = moves[0].captured.length > 0
  if (depth <= 0 && (!forced || ply >= MAX_PLY)) {
    return evalForMover(state)
  }

  // Ordre des coups : coup "killer" de ce ply en premier
  const killer = ctx.killers[ply]
  if (killer && moves.length > 1) {
    const i = moves.findIndex(m => moveNotation(m) === killer)
    if (i > 0) moves.unshift(moves.splice(i, 1)[0])
  }

  let best = -Infinity
  const childPv = []
  for (const m of moves) {
    // Un coup forcé unique ne consomme pas de profondeur (extension)
    const nextDepth = moves.length === 1 && ply < 32 ? depth : depth - 1
    const score = -search(applyMove(state, m), nextDepth, -beta, -alpha, ply + 1, ctx, childPv)
    if (score > best) {
      best = score
      pvOut.length = 0
      pvOut.push(m, ...childPv)
    }
    if (score > alpha) alpha = score
    if (alpha >= beta) {
      if (!forced) ctx.killers[ply] = moveNotation(m)
      break
    }
  }
  return best
}

// Seuil en dessous duquel un coup est simplement "mauvais" : on ne cherche
// pas son score exact (fenêtre réduite = beaucoup plus rapide).
const BAD_MARGIN = 150

// Classe tous les coups légaux, meilleur en premier, avec un score du point
// de vue du joueur au trait (positif = bon pour lui).
// Approfondissement itératif jusqu'à `depth` ou jusqu'à `timeMs`.
export function rankMoves(state, legal = legalMoves(state), { depth = 6, timeMs = 1500 } = {}) {
  const ctx = { nodes: 0, deadline: Date.now() + timeMs, killers: [] }
  const children = legal.map(move => ({ move, notation: moveNotation(move), after: applyMove(state, move) }))

  let results = null
  let reached = 0
  for (let d = 1; d <= depth; d++) {
    try {
      const iter = []
      let bestSoFar = -Infinity
      // Ordre : meilleur coup de l'itération précédente en premier
      const order = results ? results.map(r => children.find(c => c.notation === r.notation)) : children
      for (const ch of order) {
        const alpha = bestSoFar === -Infinity ? -WIN - 1 : bestSoFar - BAD_MARGIN
        const pv = []
        const score = -search(ch.after, d - 1, -(WIN + 1), -alpha, 1, ctx, pv)
        if (score > bestSoFar) bestSoFar = score
        iter.push({ ...ch, score, bound: score <= alpha ? 'upper' : 'exact', pv })
      }
      iter.sort((a, b) => b.score - a.score)
      results = iter
      reached = d
      if (Math.abs(results[0].score) > WIN - 1000) break // mat trouvé
    } catch (e) {
      if (!(e instanceof Timeout)) throw e
      break
    }
    if (legal.length === 1) break
  }

  const ranked = results.map(r => {
    const reply = r.pv[0] || null
    const line = [r.notation, ...r.pv.slice(0, 5).map(moveNotation)]
    return {
      move: r.move,
      notation: r.notation,
      score: r.score,
      bound: r.bound,
      immediateGain: r.move.captured.length,
      bestReply: reply ? moveNotation(reply) : null,
      bestReplyCaptures: reply ? reply.captured.length : 0,
      line,
    }
  })

  // Verdicts relatifs au meilleur coup
  const best = ranked[0].score
  for (const m of ranked) {
    const delta = m.score - best
    if (best > WIN - 1000 && delta === 0) m.verdict = 'gain forcé'
    else if (m.score < -WIN + 1000) m.verdict = 'perdant (défaite forcée)'
    else if (delta >= -10) m.verdict = 'excellent'
    else if (delta >= -40) m.verdict = 'solide'
    else if (delta >= -100) m.verdict = 'discutable'
    else m.verdict = 'mauvais (perte probable)'
  }
  ranked.depth = reached
  ranked.nodes = ctx.nodes
  return ranked
}

// Meilleur coup seul (joueur "moteur")
export function bestMove(state, opts) {
  return rankMoves(state, legalMoves(state), opts)[0]
}

// ===== Menaces immédiates contre le joueur au trait =====
// "Si je passe mon tour, que peut capturer l'adversaire ?"
export function detectThreats(state) {
  const passed = { ...state, turn: state.turn === 'w' ? 'b' : 'w' }
  const oppMoves = legalMoves(passed)
  const captures = oppMoves.filter(m => m.captured.length > 0)
  const targetSet = new Set()
  for (const m of captures) {
    for (const [r, c] of m.captured) targetSet.add(rcToNum(r, c))
  }
  const targets = [...targetSet].sort((a, b) => a - b)
  const worst = captures.reduce((max, m) => Math.max(max, m.captured.length), 0)
  return { captures, targets, worst }
}

// ===== Captures disponibles pour nous =====
export function detectOpportunities(state, moves = legalMoves(state)) {
  const caps = moves.filter(m => m.captured.length > 0)
  const maxLen = caps.reduce((max, m) => Math.max(max, m.captured.length), 0)
  return { captures: caps, maxLen }
}

// Analyse complète d'une position, partagée par tous les types de joueurs
export function analyzePosition(state, legal = legalMoves(state), opts = {}) {
  const ranked = rankMoves(state, legal, opts)
  return {
    ranked,
    threats: detectThreats(state),
    opportunities: detectOpportunities(state, legal),
    phase: gamePhase(state),
    staticScore: evaluate(state),
  }
}

// Résumé sérialisable (pour l'interface, les logs et la mémoire)
export function summarizeAnalysis(a) {
  return {
    phase: a.phase,
    staticScore: a.staticScore,
    depth: a.ranked.depth,
    nodes: a.ranked.nodes,
    topCandidates: a.ranked.slice(0, 5).map(r => ({
      notation: r.notation,
      score: r.score,
      verdict: r.verdict,
      immediateGain: r.immediateGain,
      bestReply: r.bestReply,
      line: r.line,
    })),
    threats: { count: a.threats.captures.length, worst: a.threats.worst, targets: a.threats.targets },
    opportunities: { count: a.opportunities.captures.length, maxLen: a.opportunities.maxLen },
  }
}
