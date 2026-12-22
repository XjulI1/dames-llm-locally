import { test } from 'node:test'
import assert from 'node:assert/strict'
import { initialPosition, legalMoves, parseFEN, moveNotation } from '../engine.js'
import { judgeMove } from '../arbiter.js'
import { playTurn, observedSince, formatHistory, systemPrompt, parseReply } from '../agent.js'
import { agentBoard, AGENT, WHY_FR } from '../prompts.js'

const judge = (fen, move) => { const s = parseFEN(fen); return judgeMove(s, move, legalMoves(s)) }

// Faux modèle : renvoie les réponses prévues dans l'ordre, et garde les messages reçus
function scriptedChat(replies) {
  const calls = []
  const chat = async messages => {
    calls.push(messages.map(m => ({ ...m })))
    const r = replies[Math.min(calls.length - 1, replies.length - 1)]
    return typeof r === 'string' ? r : JSON.stringify(r)
  }
  chat.calls = calls
  return chat
}

test('arbitre : accepte les coups légaux, notation courte ou complète', () => {
  assert.equal(judge('W:W32:B5', '32-28').ok, true)
  assert.equal(judge('W:W32:B5', '32 - 27').ok, true)
  assert.equal(judge('W:W28:B23,5', '28x19').ok, true)
})

test('arbitre : explique chaque type de refus', () => {
  const init = 'W:W31,32,33,34,35,36,37,38,39,40,41,42,43,44,45,46,47,48,49,50:B1,2,3,4,5,6,7,8,9,10,11,12,13,14,15,16,17,18,19,20'
  assert.equal(judge(init, 'n\'importe quoi').code, 'syntax')
  assert.equal(judge(init, '32-60').code, 'square')
  assert.equal(judge(init, '27-22').code, 'empty')
  assert.equal(judge(init, '19-23').code, 'enemy')
  assert.equal(judge(init, '42-37').code, 'blocked')
  assert.equal(judge(init, '32-26').code, 'notDiagonal')
  assert.equal(judge(init, '32x23').code, 'noCapture')
  assert.equal(judge('W:W32:B5', '32-37').code, 'backward')
  assert.equal(judge('W:W32:B5', '32-23').code, 'tooFar')
  assert.equal(judge('W:W32,28:B5', '32-28').code, 'occupied')
  // Prise obligatoire : 28 doit prendre 23 ; jouer 32 ou un déplacement de 28 est refusé
  assert.equal(judge('W:W28,32:B23,5', '32-27').code, 'mustCaptureOther')
  assert.equal(judge('W:W28,32:B23,5', '28-22').code, 'mustCaptureHere')
  // Dame : diagonale barrée par sa propre pièce
  assert.equal(judge('W:WK46,37:B5', '46-28').code, 'kingPath')
})

test('les messages de l\'arbitre existent pour chaque code : anglais pour l\'agent, français pour l\'affichage', () => {
  const codes = ['syntax', 'square', 'empty', 'enemy', 'mustCaptureOther', 'mustCaptureHere', 'ambiguous',
    'noCapture', 'blocked', 'occupied', 'notDiagonal', 'backward', 'tooFar', 'kingPath']
  for (const [lang, table] of [['en', AGENT.why], ['fr', WHY_FR]]) {
    for (const code of codes) {
      const w = table[code]
      const msg = typeof w === 'function' ? w({ square: 1, max: 2, from: 1, to: 2, options: ['a', 'b'] }) : w
      assert.ok(typeof msg === 'string' && msg.length > 5, `${lang}.${code}`)
    }
  }
})

test('tour d\'agent : outil, coup refusé, puis coup légal ; le carnet est conservé', async () => {
  const state = initialPosition()
  const legal = legalMoves(state)
  const chat = scriptedChat([
    { action: 'legal_moves' },
    { thinking: 'je recule', move: '32-37', notebook: 'x' },
    { thinking: 'ouverture centrale', move: '32-28', notebook: 'Plan : tenir le centre.' },
  ])
  const steps = []
  const r = await playTurn({
    chat, system: systemPrompt('w', ''), state, legal, history: [], notebook: '', color: 'w', candidates: false,
    onStep: (kind, d) => steps.push([kind, d.reason || '']),
  })
  assert.equal(moveNotation(r.move), '32-28')
  assert.equal(r.source, 'agent')
  assert.equal(r.toolCalls, 1)
  assert.equal(r.illegal, 1)
  assert.equal(r.notebook, 'Plan : tenir le centre.')
  assert.deepEqual(steps.map(s => s[0]), ['tool', 'illegal'])
  // L'agent a bien reçu la liste des coups légaux, puis l'explication du refus
  const last = chat.calls.at(-1)
  assert.match(last[3].content, /your legal moves: 31-26, 31-27/)
  assert.match(last[5].content, /rejected: square 37 is occupied/)
  // …et l'interface reçoit le refus en français
  assert.equal(steps[1][1], 'la case 37 est occupée')
})

test('tour d\'agent : jamais aucune évaluation ni suggestion du moteur dans ce qu\'il reçoit', async () => {
  const state = initialPosition()
  const chat = scriptedChat([{ move: '32-28', thinking: '', notebook: '' }])
  await playTurn({ chat, system: systemPrompt('w', ''), state, legal: legalMoves(state), history: [], notebook: '', color: 'w' })
  const seen = chat.calls[0].map(m => m.content).join('\n')
  for (const word of ['score', 'excellent', 'suggested move', 'best move', 'evaluation', 'engine recommend']) {
    assert.ok(!seen.toLowerCase().includes(word), `"${word}" ne doit pas apparaître`)
  }
})

test('tour d\'agent : sans coup légal après N essais, l\'arbitre joue au hasard', async () => {
  const state = initialPosition()
  const legal = legalMoves(state)
  const chat = scriptedChat(['pas du json', { move: '99-98' }])
  const r = await playTurn({ chat, system: '', state, legal, history: [], notebook: 'n', color: 'w', maxSteps: 4, candidates: false })
  assert.equal(r.source, 'fallback')
  assert.equal(r.invalid, 1)
  assert.equal(r.illegal, 3)
  assert.ok(legal.includes(r.move))
  assert.equal(r.notebook, 'n')
})

test('constat depuis le dernier coup : prises subies et réalisées', () => {
  const h = [
    { color: 'w', moveNumber: 5, pdn: '32-28', captured: 0, capturedSquares: [] },
    { color: 'b', moveNumber: 5, pdn: '23x32', captured: 1, capturedSquares: [28] },
  ]
  assert.match(observedSince(h, 'w'), /captured 1 of your pieces \(square\(s\) 28\)/)
  assert.equal(observedSince([], 'w'), '')
  assert.equal(formatHistory(h), '5. 32-28 23x32')
})

test('vue du plateau et prompts : tout en anglais pour l\'agent', () => {
  const s = initialPosition()
  const board = agentBoard(s)
  assert.match(board, /32o/)
  assert.match(board, /01x/)
  assert.match(board, /White: men 31, 32/)
  assert.match(systemPrompt('b', ''), /You play Black/)
  assert.ok(!/Noirs|Blancs|pion|coup/.test(systemPrompt('b', '') + board), 'aucun français dans ce que lit l\'agent')
  assert.deepEqual(parseReply('blabla {"move": "32-28"} fin'), { move: '32-28' })
})

test('tour d\'agent : une génération interrompue par Ollama compte comme réponse illisible', async () => {
  const state = initialPosition()
  let n = 0
  const chat = async () => {
    if (n++ === 0) { const e = new Error('prediction aborted, token repeat limit reached'); e.status_code = 500; throw e }
    return JSON.stringify({ move: '32-28', thinking: '', notebook: '' })
  }
  const r = await playTurn({ chat, system: '', state, legal: legalMoves(state), history: [], notebook: '', color: 'w' })
  assert.equal(moveNotation(r.move), '32-28')
  assert.equal(r.source, 'agent')
  assert.equal(r.invalid, 1)
})

test('arbitre : aperçu d\'un coup = prises que l\'adversaire serait obligé de faire', async () => {
  const { previewMove } = await import('../arbiter.js')
  const s = parseFEN('W:W32,37:B23')
  const legal = legalMoves(s)
  const bad = previewMove(s, '32-28', legal)
  assert.deepEqual(bad.captures, [{ notation: '23x32x41', squares: [28, 37] }])
  assert.equal(bad.max, 2)
  assert.deepEqual(previewMove(s, '32-27', legal).captures, [])
  assert.equal(previewMove(s, '32-37', legal).code, 'occupied')
})

test('tour d\'agent : aperçus (sans consommer d\'essai), puis coup vérifié', async () => {
  const state = parseFEN('W:W32,37:B23')
  const legal = legalMoves(state)
  const chat = scriptedChat([
    { action: 'preview', move: '32-28' },
    { action: 'preview', move: '32-27' },
    { thinking: '32-27 is safe', move: '32-27', notebook: '' },
  ])
  const steps = []
  const r = await playTurn({ chat, system: '', state, legal, history: [], notebook: '', color: 'w', maxSteps: 1, candidates: false,
    onStep: (kind, d) => steps.push([kind, d]) })
  assert.equal(r.source, 'agent', 'les aperçus ne consomment pas les essais')
  assert.equal(moveNotation(r.move), '32-27')
  assert.equal(r.previews, 2)
  assert.deepEqual(r.previewed, ['32-28', '32-27'])
  const seen = chat.calls.at(-1).map(m => m.content).join('\n')
  assert.match(seen, /preview of 32-28 \(not played\): you would LOSE 2 piece\(s\) — your opponent could then capture 23x32x41 \(taking your piece\(s\) on 28, 37\)/)
  assert.match(seen, /preview of 32-27 \(not played\): you would lose nothing right away/)
  assert.deepEqual(steps.map(([k, d]) => [k, d.lost]), [['preview', 2], ['preview', 0]])
})

test('tour d\'agent : aperçus limités à 4 par tour', async () => {
  const state = initialPosition()
  const chat = scriptedChat([
    ...Array(6).fill({ action: 'preview', move: '32-28' }),
    { move: '32-28', thinking: '', notebook: '' },
  ])
  const r = await playTurn({ chat, system: '', state, legal: legalMoves(state), history: [], notebook: '', color: 'w' })
  assert.equal(r.previews, 4)
  assert.equal(r.source, 'agent')
  assert.match(chat.calls.at(-1).map(m => m.content).join('\n'), /no more previews this turn/)
})

test('tour d\'agent : étape 1 « coups envisagés » vérifiés par l\'arbitre, puis coup joué', async () => {
  const state = parseFEN('W:W32,37:B23')
  const legal = legalMoves(state)
  const chat = scriptedChat([
    { thinking: 'two ideas', candidates: ['32-28', '32-27', '32-37'] },
    { thinking: '32-28 loses two pieces', move: '32-27', notebook: 'watch 23' },
  ])
  const steps = []
  const r = await playTurn({ chat, system: systemPrompt('w', ''), state, legal, history: [], notebook: '', color: 'w',
    candidates: true, onStep: (kind, d) => steps.push([kind, d.move, d.lost ?? d.reason]) })
  assert.equal(moveNotation(r.move), '32-27')
  assert.equal(r.candidates, 2)
  assert.equal(r.illegal, 1, 'le coup envisagé illégal est compté')
  assert.deepEqual(r.previewed, ['32-28', '32-27'])
  const report = chat.calls[1].at(-1).content
  assert.match(report, /- 32-28: you would LOSE 2 piece\(s\) — your opponent could then capture 23x32x41 \(taking your piece\(s\) on 28, 37\)/)
  assert.match(report, /- 32-27: you would lose nothing right away/)
  assert.match(report, /- 32-37: illegal — square 37 is occupied/)
  assert.match(report, /Step 2: play your move/)
  assert.match(chat.calls[0][1].content, /Step 1: reply with the moves you are considering/)
  assert.deepEqual(steps.map(s => s[0]), ['preview', 'preview', 'illegal'])
})

test('tour d\'agent : un coup joué directement est d\'abord vérifié comme coup envisagé', async () => {
  const state = parseFEN('W:W32,37:B23')
  const chat = scriptedChat([{ thinking: '', move: '32-28', notebook: '' }, { thinking: 'oops', move: '32-27', notebook: '' }])
  const r = await playTurn({ chat, system: '', state, legal: legalMoves(state), history: [], notebook: '', color: 'w', candidates: true })
  assert.equal(moveNotation(r.move), '32-27', 'l\'agent a vu la prise adverse et changé d\'avis')
  assert.match(chat.calls[1].at(-1).content, /- 32-28: you would LOSE 2 piece/)
})
