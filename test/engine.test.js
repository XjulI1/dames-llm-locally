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
  const fen = 'B:W28,K46:B7,8,K3'
  assert.equal(toFEN(parseFEN(fen)), 'B:W28,K46:B3,7,8'.replace('B3', 'BK3'))
  const init = initialPosition()
  assert.equal(toFEN(parseFEN(toFEN(init))), toFEN(init))
})

test('prise en arrière du pion', () => {
  const s = parseFEN('W:W28:B33')
  assert.deepEqual(notations(s), ['28x37'])
})

test('prise majoritaire obligatoire', () => {
  // 12 peut prendre 2 pièces, 31 n'en prend qu'une : seule la rafle de 2 est légale
  const s = parseFEN('W:W12,31:B7,8,26')
  const moves = legalMoves(s)
  assert.equal(moves.length, 1)
  assert.equal(moves[0].captured.length, 2)
  assert.equal(moveNotation(moves[0]), '12x3x14')
})

test('pas de promotion si le pion ne fait que traverser la dernière rangée', () => {
  const s = parseFEN('W:W12:B7,8')
  const after = applyMove(s, legalMoves(s)[0])
  assert.equal(pieceAt(after, 14), WHITE)
  assert.equal(after.counts.wk, 0)
})

test('promotion en fin de coup', () => {
  const s = parseFEN('W:W6:B45')
  const m = parseMove('6-1', legalMoves(s))
  const after = applyMove(s, m)
  assert.equal(pieceAt(after, 1), WKING)
  assert.deepEqual(after.counts, { wp: 0, wk: 1, bp: 1, bk: 0 })
})

test('dame volante : toutes les cases d\'arrivée derrière la pièce prise', () => {
  const s = parseFEN('W:WK46:B33')
  assert.deepEqual(notations(s), ['46x10', '46x15', '46x19', '46x24', '46x28'].sort())
})

test('rafle circulaire : chaque pièce n\'est prise qu\'une fois, retour sur la case de départ, doublons fusionnés', () => {
  const s = parseFEN('W:W28:B13,14,23,24')
  const moves = legalMoves(s)
  assert.equal(moves.length, 1, 'les deux sens de rotation sont un seul coup')
  assert.equal(moves[0].captured.length, 4)
  const after = applyMove(s, moves[0])
  assert.equal(pieceAt(after, 28), WHITE)
  assert.equal(after.counts.bp, 0)
})

test('coup turc : les pièces prises restent sur le plateau jusqu\'à la fin de la rafle', () => {
  // La dame en 46 prend 37 puis ne peut pas repasser par-dessus 37 (bloque).
  const s = parseFEN('W:WK46:B37,28')
  for (const m of legalMoves(s)) {
    const caps = m.captured.map(([r, c]) => rcToNum(r, c))
    assert.equal(new Set(caps).size, caps.length)
  }
})

test('parseMove : notation complète ou courte', () => {
  const s = parseFEN('W:W12:B7,8')
  const legal = legalMoves(s)
  assert.ok(parseMove('12x3x14', legal))
  assert.ok(parseMove('12x14', legal))
  assert.ok(parseMove(' 12 x 14 ', legal))
  assert.equal(parseMove('12-17', legal), null)
  assert.equal(parseMove('n\'importe quoi', legal), null)
  assert.equal(shortNotation(legal[0], legal), '12x14')
})

test('fin de partie : plus de coup légal', () => {
  const s = parseFEN('B:W28:B')
  assert.deepEqual(isGameOver(s), { over: true, winner: 'w', reason: 'pas de coup légal' })
})

test('nulle par triple répétition', () => {
  let s = parseFEN('W:WK46:BK5,1')
  const history = [positionKey(s)]
  const seq = ['46-41', '5-10', '41-46', '10-5', '46-41', '5-10', '41-46', '10-5']
  for (const n of seq) {
    s = applyMove(s, parseMove(n, legalMoves(s)))
    history.push(positionKey(s))
  }
  const status = isGameOver(s, { positionHistory: history })
  assert.equal(status.over, true)
  assert.match(status.reason, /répétition/)
})

test('règle des 25 coups de dames', () => {
  const s = { ...parseFEN('W:WK46,K47:BK5,K4'), plyNoProgress: 50 }
  assert.equal(isGameOver(s).over, true)
})

test('règle des finales FMJD', () => {
  assert.equal(endgameLimit({ wp: 0, wk: 3, bp: 0, bk: 1 }), 32)
  assert.equal(endgameLimit({ wp: 1, wk: 1, bp: 0, bk: 1 }), 10)
  assert.equal(endgameLimit({ wp: 0, wk: 1, bp: 0, bk: 1 }), 10)
  assert.equal(endgameLimit({ wp: 2, wk: 2, bp: 0, bk: 1 }), 0)
  assert.equal(endgameLimit({ wp: 3, wk: 0, bp: 0, bk: 1 }), 0)

  let s = parseFEN('W:WK46:BK5')
  const shuffle = ['46-41', '5-10', '41-46', '10-5']
  for (let i = 0; i < 10; i++) {
    assert.equal(isGameOver(s).over, false, `pas encore nul au demi-coup ${i}`)
    s = applyMove(s, parseMove(shuffle[i % 4], legalMoves(s)))
  }
  const status = isGameOver(s)
  assert.equal(status.over, true)
  assert.match(status.reason, /finale/)
})
