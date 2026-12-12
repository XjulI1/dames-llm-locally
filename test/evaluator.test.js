import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  initialPosition, legalMoves, applyMove, parseFEN, stateFromBoard,
  EMPTY, WHITE, BLACK, WKING, BKING,
} from '../engine.js'
import { evaluate, rankMoves, detectThreats, WIN } from '../evaluator.js'

// Retourne le plateau de 180° et inverse les couleurs
function mirror(state) {
  const swap = { [WHITE]: BLACK, [BLACK]: WHITE, [WKING]: BKING, [BKING]: WKING, [EMPTY]: EMPTY }
  const board = state.board.map((row, r) => row.map((_, c) => swap[state.board[9 - r][9 - c]]))
  return stateFromBoard(board, state.turn === 'w' ? 'b' : 'w')
}

test('évaluation symétrique', () => {
  assert.equal(evaluate(initialPosition()), 0)
  let s = initialPosition()
  for (let i = 0; i < 12; i++) {
    const moves = legalMoves(s)
    s = applyMove(s, moves[(i * 7) % moves.length])
    assert.equal(evaluate(mirror(s)), -evaluate(s))
  }
})

test('rankMoves classe tous les coups légaux, scores décroissants', () => {
  const s = initialPosition()
  const ranked = rankMoves(s, legalMoves(s), { depth: 4, timeMs: 2000 })
  assert.equal(ranked.length, 9)
  for (let i = 1; i < ranked.length; i++) assert.ok(ranked[i - 1].score >= ranked[i].score)
  assert.ok(ranked.depth >= 1)
  assert.ok(Array.isArray(ranked[0].line))
})

test('voit une victoire immédiate', () => {
  const s = parseFEN('W:W28:B23')
  const [best] = rankMoves(s, legalMoves(s), { depth: 3 })
  assert.ok(best.score > WIN - 1000)
  assert.equal(best.verdict, 'gain forcé')
})

test('ne suspend pas un pion : évite la case où il serait pris sans reprise', () => {
  // Blanc 33 peut aller en 29 (pris par 24 sans compensation) ou en 28 (sûr).
  const s = parseFEN('W:W33:B24,1')
  const ranked = rankMoves(s, legalMoves(s), { depth: 4 })
  assert.equal(ranked[0].notation, '33-28')
  assert.match(ranked.find(r => r.notation === '33-29').verdict, /mauvais|perdant/)
})

test('voit au-delà de l\'échange : la reprise compte (pas d\'effet d\'horizon)', () => {
  // 34-29 offre un pion que 23 doit prendre (23x34), puis 39x30 reprend : échange égal.
  // L'ancienne recherche à 4 demi-coups voyait seulement la perte du pion.
  const s = parseFEN('W:W34,39,43:B23,3')
  const ranked = rankMoves(s, legalMoves(s), { depth: 4 })
  const offer = ranked.find(r => r.notation === '34-29')
  assert.ok(offer, '34-29 est légal')
  assert.ok(offer.score > -60, `l'échange ne doit pas être vu comme une perte sèche (score ${offer.score})`)
})

test('détection de menaces', () => {
  const s = parseFEN('W:W28:B23,1')
  // Si les Blancs passaient, 23 prendrait 28
  assert.deepEqual(detectThreats(s).targets, [28])
})

test('respecte le budget de temps', () => {
  const s = initialPosition()
  const t0 = Date.now()
  rankMoves(s, legalMoves(s), { depth: 30, timeMs: 300 })
  assert.ok(Date.now() - t0 < 1500)
})
