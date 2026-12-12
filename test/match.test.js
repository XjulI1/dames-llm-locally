import { test, beforeEach } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'fs'
import os from 'os'
import path from 'path'

// Mémoire isolée pour les tests
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'dames-test-'))
process.env.MEMORY_FILE = path.join(tmp, 'memory.json')

const { createPlayer, parsePlayerSpec } = await import('../players.js')
const { playGame, sideStats, gameFacts, GameControl } = await import('../match.js')
const { gameToPDN } = await import('../pdn.js')
const { parseArgs, schedule, addToTable, eloDiff, formatTable } = await import('../tournament.js')
const memory = await import('../memory.js')

beforeEach(() => fs.rmSync(process.env.MEMORY_FILE, { force: true }))

test('parsePlayerSpec', () => {
  assert.deepEqual(parsePlayerSpec('random'), { kind: 'random', label: 'random' })
  assert.deepEqual(parsePlayerSpec('engine'), { kind: 'engine', depth: 6, label: 'engine:6' })
  assert.deepEqual(parsePlayerSpec('engine:3'), { kind: 'engine', depth: 3, label: 'engine:3' })
  assert.deepEqual(parsePlayerSpec('qwen2.5:3b'), { kind: 'llm', model: 'qwen2.5:3b', label: 'llm:qwen2.5:3b' })
  assert.deepEqual(parsePlayerSpec('llm:qwen2.5:3b'), parsePlayerSpec('qwen2.5:3b'))
})

test('une partie moteur contre hasard se termine et le moteur gagne', async () => {
  const events = []
  const game = await playGame({
    white: createPlayer('engine:2', { searchMs: 50 }),
    black: createPlayer('random'),
    emit: type => events.push(type),
  })
  assert.equal(game.status.winner, 'w')
  assert.equal(events[0], 'init')
  assert.equal(events.at(-1), 'end')
  assert.equal(events.filter(e => e === 'move').length, game.history.length)
  const w = sideStats(game, 'w')
  assert.equal(w.result, 'win')
  assert.equal(w.deviations, 0, 'le moteur ne s\'écarte pas de sa propre analyse')
})

test('arrêt d\'une partie via AbortSignal', async () => {
  const controller = new AbortController()
  let moves = 0
  const game = await playGame({
    white: createPlayer('random'), black: createPlayer('random'),
    signal: controller.signal,
    emit: type => { if (type === 'move' && ++moves === 5) controller.abort() },
  })
  assert.equal(game.status.aborted, true)
  assert.equal(game.history.length, 5)
})

test('pause puis pas à pas', async () => {
  const control = new GameControl()
  control.pause()
  let moves = 0
  const p = playGame({
    white: createPlayer('random'), black: createPlayer('random'), control, maxMoves: 3,
    emit: type => { if (type === 'move') moves++ },
  })
  await new Promise(r => setTimeout(r, 30))
  assert.equal(moves, 0)
  control.step()
  await new Promise(r => setTimeout(r, 30))
  assert.equal(moves, 1)
  control.resume()
  await p
  assert.ok(moves > 1)
})

test('joueur humain : coups soumis, coups illégaux refusés', async () => {
  const human = createPlayer('human', { searchMs: 50 })
  const pending = []
  const game = playGame({
    white: human, black: createPlayer('random'), maxMoves: 1,
    emit: (type, d) => { if (type === 'awaiting-human') pending.push(d) },
  })
  await new Promise(r => setTimeout(r, 20))
  assert.equal(pending.length, 1)
  assert.equal(pending[0].moves.length, 9)
  assert.match(human.submit('99-98'), /illégal/)
  assert.equal(human.submit('32-28'), null)
  const g = await game
  assert.equal(g.history[0].notation, '32-28')
  assert.equal(g.history[0].source, 'human')
})

test('faits de partie et PDN', async () => {
  const game = await playGame({
    white: createPlayer('random'), black: createPlayer('engine:2', { searchMs: 50 }), maxMoves: 30,
  })
  // Injecte une gaffe fictive pour vérifier le rendu
  const h = game.history.find(x => x.color === 'b')
  Object.assign(h, { evalLoss: 150, best: '19-23', rank: 2 })
  const facts = gameFacts(game, 'b')
  assert.match(facts, /gaffe/)
  assert.match(facts, /19-23/)

  const pdn = gameToPDN(game, { date: new Date(2026, 0, 2) })
  assert.match(pdn, /\[Date "2026\.01\.02"\]/)
  assert.match(pdn, /\[White "random"\]/)
  assert.match(pdn, /\[GameType "20"\]/)
  assert.match(pdn, /^1\. \d+[-x]\d+/m)
  assert.match(pdn, /\?\? \{moteur : 19-23\}/)
})

test('tournoi : arguments, calendrier, tableau', () => {
  const o = parseArgs(['--players', 'engine:2,random', '--games', '3', '--no-reflect'])
  assert.deepEqual(o.players, ['engine:2', 'random'])
  assert.equal(o.games, 3)
  assert.equal(o.reflect, false)
  assert.throws(() => parseArgs(['--players', 'random']))
  assert.throws(() => parseArgs(['--players', 'human,random']))

  const plan = schedule(['a', 'b', 'c'], 2)
  assert.equal(plan.length, 6)
  assert.deepEqual(plan[0], ['a', 'b'])
  assert.deepEqual(plan[1], ['b', 'a'])

  assert.equal(eloDiff(2, 1), 798)
  assert.equal(eloDiff(2, 2), 0)

  const table = {}
  const fake = (winner) => ({ white: 'x', black: 'y', status: { winner, reason: '' }, history: [] })
  addToTable(table, fake('w'))
  addToTable(table, fake(null))
  assert.equal(table.x.points, 3)
  assert.equal(table.y.points, 1)
  assert.match(formatTable(table), /x\s+2\s+1\s+1\s+0\s+75%/)
})

test('mémoire : leçons par modèle, dédoublonnage, bilan', () => {
  const a = memory.addLesson({ model: 'm1', color: 'w', result: 'loss', lesson: 'Ne pas avancer le pion 27 quand la case 22 est attaquée par une rafle.' })
  assert.equal(a.added, true)
  const b = memory.addLesson({ model: 'm1', color: 'b', result: 'loss', lesson: 'Ne jamais avancer le pion 27 si la case 22 est attaquée par une rafle !' })
  assert.equal(b.added, false, 'leçon quasi identique : renforcée, pas ajoutée')
  assert.equal(b.reinforced.reinforced, 2)
  memory.addLesson({ model: 'm2', color: 'b', result: 'win', lesson: 'Échanger quand on a un pion de plus simplifie la finale.' })

  const { own, other } = memory.recentLessons({ model: 'm1', color: 'w' })
  assert.equal(own.length, 1)
  assert.equal(other.length, 1)
  assert.equal(other[0].model, 'm2')

  memory.recordGameStats('m1', { result: 'loss', moves: 40, fallbacks: 1, deviations: 10, evalLossSum: 800, blunders: 3 })
  const prompt = memory.formatLessonsForPrompt({ model: 'm1', color: 'w' })
  assert.match(prompt, /1 partie/)
  assert.match(prompt, /25 %/)
  assert.match(prompt, /retenue 2×/)
  assert.match(prompt, /fais davantage confiance/)
  assert.equal(memory.formatLessonsForPrompt({ model: 'inconnu', color: 'w' }).includes('TON BILAN'), false)
})

test('mémoire : migration du format v1', () => {
  fs.writeFileSync(process.env.MEMORY_FILE, JSON.stringify({ lessons: [{ ts: '2026-01-01T00:00:00Z', color: 'w', model: 'm1', result: 'win', lesson: 'Ancienne leçon conservée.' }] }))
  const { own } = memory.recentLessons({ model: 'm1', color: 'w' })
  assert.equal(own.length, 1)
  assert.equal(own[0].reinforced, 1)
})
