import { test, beforeEach } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'fs'
import os from 'os'
import path from 'path'

// Mémoire isolée pour les tests
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'dames-test-'))
process.env.MEMORY_FILE = path.join(tmp, 'memory.json')

const { createPlayer, parsePlayerSpec } = await import('../players.js')
const { playGame, sideStats, blunderCases, reflectionPrompt, recordAndReflect, GameControl } = await import('../match.js')
const { gameToPDN } = await import('../pdn.js')
const { parseArgs, schedule, addToTable, eloDiff, formatTable } = await import('../tournament.js')
const memory = await import('../memory.js')

beforeEach(() => fs.rmSync(process.env.MEMORY_FILE, { force: true }))

test('parsePlayerSpec', () => {
  assert.deepEqual(parsePlayerSpec('random'), { kind: 'random', label: 'random' })
  assert.deepEqual(parsePlayerSpec('engine'), { kind: 'engine', depth: 6, label: 'engine:6' })
  assert.deepEqual(parsePlayerSpec('engine:3'), { kind: 'engine', depth: 3, label: 'engine:3' })
  assert.deepEqual(parsePlayerSpec('qwen2.5:3b'),
    { kind: 'llm', model: 'qwen2.5:3b', label: 'llm:qwen2.5:3b', memoryKey: 'qwen2.5:3b' })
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
  assert.equal(w.agentTurns, 0)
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

// Faux modèle « joueur débutant » : demande ses coups légaux, joue le premier,
// tient un carnet, et écrit une leçon en fin de partie.
function beginnerChat(seen) {
  return () => async messages => {
    seen.push(messages.map(m => m.content).join('\n'))
    const last = messages.at(-1).content
    if (/Review your game/.test(last)) return JSON.stringify({ lessons: [
      { case: 1, lesson: 'Before pushing a man, check that the square behind it is not empty.' },
      { case: null, lesson: 'Avoid putting your king in check.' },
    ] })
    const c = last.match(/your candidate moves:\n- (\S+):/)
    if (c) return JSON.stringify({ thinking: 'je joue le premier coup envisagé', move: c[1], notebook: `coup ${seen.length}` })
    const m = last.match(/your legal moves: ([^.]*)\./)
    if (m) return JSON.stringify({ thinking: 'deux idées', candidates: m[1].split(', ').slice(0, 2) })
    return JSON.stringify({ action: 'legal_moves' })
  }
}

test('partie complète d\'un agent : carnet, observateur caché, faits observables, mémoire', async () => {
  const seen = []
  const agent = createPlayer('llm:fake', { searchMs: 30, chatFactory: beginnerChat(seen) })
  const events = []
  const game = await playGame({
    white: agent, black: createPlayer('engine:2', { searchMs: 30 }), maxMoves: 40,
    emit: (type, d) => events.push([type, d]),
  })
  const mine = game.history.filter(h => h.color === 'w')
  assert.ok(mine.length > 3)
  // Chaque tour non forcé : un appel d'outil puis un coup, carnet mis à jour
  const asked = mine.filter(h => h.steps !== null)
  assert.ok(asked.every(h => h.toolCalls === 1 && h.illegal === 0 && h.source === 'agent'))
  assert.ok(asked.every(h => h.previewed.includes(h.notation)), 'chaque coup joué a été vérifié à l\'étape 1')
  assert.match(mine.at(-1).notebook, /^coup \d+/)
  assert.ok(events.some(([t, d]) => t === 'agent-step' && d.kind === 'tool'))
  // L'observateur a noté les coups de l'agent… sans que l'agent n'en voie rien
  assert.ok(mine.every(h => h.rank !== null))
  assert.ok(seen.every(t => !/score=|excellent|suggested move|recommand/i.test(t)))
  // Le carnet du coup précédent est relu au coup suivant
  assert.ok(seen.some(t => /Your notebook: coup \d+/.test(t)))

  const st = sideStats(game, 'w')
  assert.equal(st.agentTurns, asked.length)
  assert.equal(st.firstTry, asked.length)
  assert.equal(st.toolTurns, asked.length)

  // Relecture : les coups suivis d'une prise adverse, avec la position d'avant le coup
  const cases = blunderCases(game, 'w')
  assert.ok(cases.length >= 1 && cases.length <= 3, 'le moteur prend des pièces au débutant')
  assert.match(cases[0].board, /White: men/)
  const { prompt } = reflectionPrompt(game, 'w', 'n')
  assert.match(prompt, /CASE 1 — move \d+\. Position BEFORE your move/)
  assert.match(prompt, /Final material/)
  assert.ok(!/score|engine|best move|evaluation/i.test(prompt.replace(/no engine/g, '')), 'aucune note du moteur dans la relecture')

  const lessons = await recordAndReflect(game, { white: agent, black: createPlayer('engine:2') })
  assert.equal(lessons.length, 1, 'la leçon parlant d\'échecs ("check" au sens échecs) est écartée')
  assert.match(lessons[0].example, /^move \d+: you played \S+, opponent replied \S+x/)
  const mem = memory.formatMemoryForPrompt({ model: 'fake' })
  assert.match(mem, /Record: 1 game/)
  assert.match(mem, /square behind it is not empty\. \[e\.g\. move \d+/)
  const stats = memory.getStats('fake')
  assert.equal(stats.history.length, 1)
  assert.ok(stats.history[0].bestRate !== null, 'la progression mesurée par l\'observateur est conservée')
})

test('PDN', async () => {
  const game = await playGame({
    white: createPlayer('random'), black: createPlayer('engine:2', { searchMs: 50 }), maxMoves: 30,
  })
  const h = game.history.find(x => x.color === 'b')
  Object.assign(h, { evalLoss: 150, best: '19-23', rank: 2 })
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

  const g = schedule(['a', 'b'], 2, 'ref')
  assert.deepEqual(g, [['a', 'ref'], ['ref', 'a'], ['b', 'ref'], ['ref', 'b']])
  assert.equal(parseArgs(['--players', 'x', '--vs', 'engine:6']).vs, 'engine:6')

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

test('mémoire : leçons par agent, dédoublonnage, bilan, exemple', () => {
  const a = memory.addLesson({ model: 'm1', color: 'w', result: 'loss', lesson: 'Do not advance a man next to an enemy man when the square behind it is empty.' })
  assert.equal(a.added, true)
  const b = memory.addLesson({ model: 'm1', color: 'b', result: 'loss', example: 'move 7: you played 32-28, opponent replied 23x32', lesson: 'Never advance a man next to an enemy man if the square behind it is empty!' })
  assert.equal(b.added, false, 'leçon quasi identique : renforcée, pas ajoutée')
  assert.equal(b.reinforced.reinforced, 2)
  memory.addLesson({ model: 'm2', color: 'b', result: 'win', lesson: 'Trade pieces when a man ahead.' })
  assert.equal(memory.lessonsFor('m1').length, 1, 'un agent ne voit que ses propres leçons')

  memory.recordGameStats('m1', { result: 'loss', agentTurns: 40, illegal: 12, fallbacks: 1, moves: 40, best: 10, evalLossSum: 2000, blunders: 3 })
  const mem = memory.formatMemoryForPrompt({ model: 'm1' })
  assert.match(mem, /^YOUR MEMORY/)
  assert.match(mem, /Record: 1 game\(s\) — 0 win\(s\), 0 draw\(s\), 1 loss/)
  assert.match(mem, /rejects 0\.3 of your moves per turn/)
  assert.match(mem, /seen 2×\) \[e\.g\. move 7: you played 32-28, opponent replied 23x32\]/)
  assert.ok(!/blunder|best move|engine/i.test(mem), 'les notes de l\'observateur ne sont pas montrées')
  assert.equal(memory.formatMemoryForPrompt({ model: 'inconnu' }), '')
})

test('mémoire : migration des anciens formats', () => {
  fs.writeFileSync(process.env.MEMORY_FILE, JSON.stringify({ lessons: [{ ts: '2026-01-01T00:00:00Z', color: 'w', model: 'm1', result: 'win', lesson: 'Ancienne leçon conservée.' }] }))
  const own = memory.lessonsFor('m1')
  assert.equal(own.length, 1)
  assert.equal(own[0].reinforced, 1)
})

test('erreurs de connexion Ollama reconnues (pas masquées par un fallback)', async () => {
  const { isConnectionError } = await import('../agent.js')
  assert.equal(isConnectionError(new TypeError('fetch failed')), true)
  assert.equal(isConnectionError(Object.assign(new Error('x'), { cause: { code: 'ECONNREFUSED' } })), true)
  assert.equal(isConnectionError(new Error('model "foo" not found')), false)
})

test('relecture : déroulé d\'une prise adverse (pièce qui saute, cases d\'arrivée)', async () => {
  const { captureSteps } = await import('../match.js')
  // Pion noir en 13, pions blancs en 18, 28, 29 : 13x22x33x24
  const st = captureSteps('B:W18,28,29:B13', '13x22x33x24')
  assert.deepEqual(st, { from: 13, king: false, legs: [{ over: 18, to: 22 }, { over: 28, to: 33 }, { over: 29, to: 24 }] })
})

test('mémoire : une même idée reformulée est reconnue, les anciens doublons fusionnés', () => {
  const same = [
    'Always check for adjacent enemy pieces with an empty square immediately behind them before making a move.',
    'Before moving, scan the board for potential jump captures – adjacent pieces and an empty square behind.',
    'Prioritize capturing adjacent pieces with an empty square behind, anticipating jump sequences.',
  ]
  assert.ok(memory.similarity(same[0], same[1]) >= 0.6)
  assert.ok(memory.similarity(same[0], same[2]) >= 0.6)
  // Idées différentes : restent distinctes
  assert.ok(memory.similarity(same[0], 'Keep your back row occupied as long as possible to stop enemy kings.') < 0.6)
  assert.ok(memory.similarity(same[0], 'Look for opportunities to position your pieces to intercept enemy attacks.') < 0.6)

  for (const lesson of same) memory.addLesson({ model: 'm', color: 'w', result: 'loss', lesson })
  assert.equal(memory.lessonsFor('m').length, 1)
  assert.equal(memory.lessonsFor('m')[0].reinforced, 3)

  // Mémoire écrite avec l'ancienne comparaison : les doublons sont fusionnés à la lecture
  const old = same.map((lesson, i) => ({ ts: `2026-01-0${i + 1}T00:00:00Z`, model: 'old', color: 'w', result: 'loss', lesson, reinforced: i + 1 }))
  fs.writeFileSync(process.env.MEMORY_FILE, JSON.stringify({ lessons: old }))
  const merged = memory.lessonsFor('old')
  assert.equal(merged.length, 1)
  assert.equal(merged[0].reinforced, 6)
  assert.equal(merged[0].lesson, same[2], 'la formulation la plus confirmée est gardée')
})
