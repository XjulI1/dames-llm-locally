import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  initialPosition, legalMoves, applyMove, isGameOver, parseFEN, toFEN,
  moveNotation, shortNotation, parseMove, positionKey, rcToNum, numToRc,
  WHITE, WKING, endgameLimit,
} from '../engine.js'

const notations = s => legalMoves(s).map(moveNotation).sort()
const pieceAt = (s, n) => { const [r, c] = numToRc(n); return s.board[r][c] }

function perft(s, d) {
  if (d === 0) return 1
  let n = 0
  for (const m of legalMoves(s)) n += perft(applyMove(s, m), d - 1)
  return n
}

test('perft depuis la position initiale (valeurs de référence)', () => {
  const expected = [1, 9, 81, 658, 4265, 27117]
  expected.forEach((n, d) => assert.equal(perft(initialPosition(), d), n, `perft(${d})`))
})

test('numérotation FMJD aller-retour', () => {
  for (let n = 1; n <= 50; n++) assert.equal(rcToNum(...numToRc(n)), n)
})

test('FEN aller-retour', () => {
  const fen = 'B:W28,K50:B9,8,K3'
  assert.equal(toFEN(parseFEN(fen)), 'B:W28,K50:BK3,8,9')
  const init = initialPosition()
  assert.equal(toFEN(parseFEN(toFEN(init))), toFEN(init))
})

test('prise en arrière du pion', () => {
  const s = parseFEN('W:W28:B33')
  assert.deepEqual(notations(s), ['28x39'])
})

test('prise majoritaire obligatoire', () => {
  // 14 peut prendre 2 pièces, 35 n'en prend qu'une : seule la rafle de 2 est légale
  const s = parseFEN('W:W14,35:B9,8,30')
  const moves = legalMoves(s)
  assert.equal(moves.length, 1)
  assert.equal(moves[0].captured.length, 2)
  assert.equal(moveNotation(moves[0]), '14x3x12')
})

test('pas de promotion si le pion ne fait que traverser la dernière rangée', () => {
  const s = parseFEN('W:W14:B9,8')
  const after = applyMove(s, legalMoves(s)[0])
  assert.equal(pieceAt(after, 12), WHITE)
  assert.equal(after.counts.wk, 0)
})

test('promotion en fin de coup', () => {
  const s = parseFEN('W:W10:B41')
  const m = parseMove('10-5', legalMoves(s))
  const after = applyMove(s, m)
  assert.equal(pieceAt(after, 5), WKING)
  assert.deepEqual(after.counts, { wp: 0, wk: 1, bp: 1, bk: 0 })
})

test('dame volante : toutes les cases d\'arrivée derrière la pièce prise', () => {
  const s = parseFEN('W:WK50:B33')
  assert.deepEqual(notations(s), ['50x6', '50x11', '50x17', '50x22', '50x28'].sort())
})

test('rafle circulaire : chaque pièce n\'est prise qu\'une fois, retour sur la case de départ, doublons fusionnés', () => {
  const s = parseFEN('W:W28:B13,12,23,22')
  const moves = legalMoves(s)
  assert.equal(moves.length, 1, 'les deux sens de rotation sont un seul coup')
  assert.equal(moves[0].captured.length, 4)
  const after = applyMove(s, moves[0])
  assert.equal(pieceAt(after, 28), WHITE)
  assert.equal(after.counts.bp, 0)
})

test('coup turc : les pièces prises restent sur le plateau jusqu\'à la fin de la rafle', () => {
  // La dame en 50 prend 39 puis ne peut pas repasser par-dessus 39 (bloque).
  const s = parseFEN('W:WK50:B39,28')
  for (const m of legalMoves(s)) {
    const caps = m.captured.map(([r, c]) => rcToNum(r, c))
    assert.equal(new Set(caps).size, caps.length)
  }
})

test('parseMove : notation complète ou courte', () => {
  const s = parseFEN('W:W14:B9,8')
  const legal = legalMoves(s)
  assert.ok(parseMove('14x3x12', legal))
  assert.ok(parseMove('14x12', legal))
  assert.ok(parseMove(' 14 x 12 ', legal))
  assert.equal(parseMove('14-19', legal), null)
  assert.equal(parseMove('n\'importe quoi', legal), null)
  assert.equal(shortNotation(legal[0], legal), '14x12')
})

test('fin de partie : plus de coup légal', () => {
  const s = parseFEN('B:W28:B')
  assert.deepEqual(isGameOver(s), { over: true, winner: 'w', reason: 'pas de coup légal', code: 'noMoves' })
})

test('nulle par triple répétition', () => {
  let s = parseFEN('W:WK50:BK1,5')
  const history = [positionKey(s)]
  const seq = ['50-45', '1-6', '45-50', '6-1', '50-45', '1-6', '45-50', '6-1']
  for (const n of seq) {
    s = applyMove(s, parseMove(n, legalMoves(s)))
    history.push(positionKey(s))
  }
  const status = isGameOver(s, { positionHistory: history })
  assert.equal(status.over, true)
  assert.match(status.reason, /répétition/)
})

test('règle des 25 coups de dames', () => {
  const s = { ...parseFEN('W:WK50,K49:BK1,K2'), plyNoProgress: 50 }
  assert.equal(isGameOver(s).over, true)
})

test('règle des finales FMJD', () => {
  assert.equal(endgameLimit({ wp: 0, wk: 3, bp: 0, bk: 1 }), 32)
  assert.equal(endgameLimit({ wp: 1, wk: 1, bp: 0, bk: 1 }), 10)
  assert.equal(endgameLimit({ wp: 0, wk: 1, bp: 0, bk: 1 }), 10)
  assert.equal(endgameLimit({ wp: 2, wk: 2, bp: 0, bk: 1 }), 0)
  assert.equal(endgameLimit({ wp: 3, wk: 0, bp: 0, bk: 1 }), 0)

  let s = parseFEN('W:WK50:BK1')
  const shuffle = ['50-45', '1-6', '45-50', '6-1']
  for (let i = 0; i < 10; i++) {
    assert.equal(isGameOver(s).over, false, `pas encore nul au demi-coup ${i}`)
    s = applyMove(s, parseMove(shuffle[i % 4], legalMoves(s)))
  }
  const status = isGameOver(s)
  assert.equal(status.over, true)
  assert.match(status.reason, /finale/)
})

test('géométrie FMJD standard : 46 = a1 (jouable), 5 = j10, premiers coups blancs', () => {
  assert.deepEqual(numToRc(46), [9, 0])
  assert.deepEqual(numToRc(5), [0, 9])
  assert.deepEqual(numToRc(1), [0, 1])
  assert.deepEqual(notations(initialPosition()),
    ['31-26', '31-27', '32-27', '32-28', '33-28', '33-29', '34-29', '34-30', '35-30'])
})
