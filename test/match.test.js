import { test, beforeEach } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'fs'
import os from 'os'
import path from 'path'

// Mémoire isolée pour les tests
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'dames-test-'))
process.env.MEMORY_FILE = path.join(tmp, 'memory.json')

const { createPlayer, parsePlayerSpec } = await import('../players.js')
const { playGame, sideStats, observableFacts, recordAndReflect, GameControl } = await import('../match.js')
const { gameToPDN } = await import('../pdn.js')
const { parseArgs, schedule, addToTable, eloDiff, formatTable } = await import('../tournament.js')
const memory = await import('../memory.js')

beforeEach(() => fs.rmSync(process.env.MEMORY_FILE, { force: true }))

test('parsePlayerSpec', () => {
  assert.deepEqual(parsePlayerSpec('random'), { kind: 'random', label: 'random' })
  assert.deepEqual(parsePlayerSpec('engine'), { kind: 'engine', depth: 6, label: 'engine:6' })
  assert.deepEqual(parsePlayerSpec('engine:3'), { kind: 'engine', depth: 3, label: 'engine:3' })
  assert.deepEqual(parsePlayerSpec('qwen2.5:3b'),
    { kind: 'llm', model: 'qwen2.5:3b', lang: 'fr', label: 'llm:qwen2.5:3b', memoryKey: 'qwen2.5:3b' })
  assert.deepEqual(parsePlayerSpec('llm:qwen2.5:3b'), parsePlayerSpec('qwen2.5:3b'))
})

test('langue du joueur : suffixes @en / @fr', () => {
  assert.deepEqual(parsePlayerSpec('llm:gemma3:4b@en'),
    { kind: 'llm', model: 'gemma3:4b', lang: 'en', label: 'llm:gemma3:4b@en', memoryKey: 'gemma3:4b@en' })
  const fr = parsePlayerSpec('gemma3:4b@fr')
  assert.equal(fr.lang, 'fr')
  assert.equal(fr.label, 'llm:gemma3:4b@fr')
  assert.equal(fr.memoryKey, 'gemma3:4b', 'le français garde la mémoire historique du modèle')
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
    if (/leçons CONCRÈTES/.test(last)) return JSON.stringify({ lessons: ['Avant de pousser un pion, vérifier la case derrière lui.'] })
    const m = last.match(/coups légaux : ([^.]*)\./)
    if (m) return JSON.stringify({ thinking: 'je joue le premier coup', move: m[1].split(', ')[0], notebook: `coup ${seen.length}` })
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
  assert.match(mine.at(-1).notebook, /^coup \d+/)
  assert.ok(events.some(([t, d]) => t === 'agent-step' && d.kind === 'tool'))
  // L'observateur a noté les coups de l'agent… sans que l'agent n'en voie rien
  assert.ok(mine.every(h => h.rank !== null))
  assert.ok(seen.every(t => !/score=|excellent|candidat|recommand/i.test(t)))
  // Le carnet du coup précédent est relu au coup suivant
  assert.ok(seen.some(t => /Ton carnet : coup \d+/.test(t)))

  const st = sideStats(game, 'w')
  assert.equal(st.agentTurns, asked.length)
  assert.equal(st.firstTry, asked.length)
  assert.equal(st.toolTurns, asked.length)

  const facts = observableFacts(game, 'w')
  assert.match(facts, /Matériel final/)
  assert.ok(!/moteur|observateur|meilleur coup/.test(facts), 'les faits de l\'agent ne contiennent aucune note du moteur')

  const lessons = await recordAndReflect(game, { white: agent, black: createPlayer('engine:2') })
  assert.equal(lessons.length, 1)
  const mem = memory.formatMemoryForPrompt({ model: 'fake' })
  assert.match(mem, /Bilan : 1 partie/)
  assert.match(mem, /vérifier la case derrière/)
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

  const g = schedule(['a@fr', 'a@en'], 2, 'ref')
  assert.deepEqual(g, [['a@fr', 'ref'], ['ref', 'a@fr'], ['a@en', 'ref'], ['ref', 'a@en']])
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

test('mémoire : leçons par agent, dédoublonnage, bilan, langues séparées', () => {
  const a = memory.addLesson({ model: 'm1', color: 'w', result: 'loss', lesson: 'Ne pas avancer le pion 27 quand la case 22 est attaquée par une rafle.' })
  assert.equal(a.added, true)
  const b = memory.addLesson({ model: 'm1', color: 'b', result: 'loss', lesson: 'Ne jamais avancer le pion 27 si la case 22 est attaquée par une rafle !' })
  assert.equal(b.added, false, 'leçon quasi identique : renforcée, pas ajoutée')
  assert.equal(b.reinforced.reinforced, 2)
  memory.addLesson({ model: 'm2', color: 'b', result: 'win', lesson: 'Échanger quand on a un pion de plus simplifie la finale.' })
  memory.addLesson({ model: 'm1@en', lang: 'en', color: 'w', result: 'win', lesson: 'Trade pieces when a man ahead.' })

  assert.equal(memory.lessonsFor('m1').length, 1, 'un agent ne voit que ses propres leçons')
  assert.equal(memory.lessonsFor('m1@en').length, 1)

  memory.recordGameStats('m1', { result: 'loss', agentTurns: 40, illegal: 12, fallbacks: 1, moves: 40, best: 10, evalLossSum: 2000, blunders: 3 })
  const fr = memory.formatMemoryForPrompt({ model: 'm1' })
  assert.match(fr, /^TA MÉMOIRE/)
  assert.match(fr, /Bilan : 1 partie\(s\) — 0 victoire\(s\), 0 nulle\(s\), 1 défaite/)
  assert.match(fr, /30 % des tours/)
  assert.match(fr, /constatée 2×/)
  assert.ok(!/gaffe|meilleur|moteur/i.test(fr), 'les notes de l\'observateur ne sont pas montrées')
  assert.match(memory.formatMemoryForPrompt({ model: 'm1@en', lang: 'en' }), /^YOUR MEMORY/)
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
