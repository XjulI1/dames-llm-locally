// Boucle de partie commune au mode terminal, au serveur web et au tournoi.
// Tout passe par des événements `emit(type, data)` : chaque interface
// décide comment les afficher.
//
// Le moteur n'est ici qu'un OBSERVATEUR : il note chaque coup (écart au meilleur
// coup, gaffes) pour les statistiques. Ces notes ne sont jamais montrées aux agents,
// ni pendant la partie, ni dans leur mémoire.
import {
  initialPosition, parseFEN, toFEN, legalMoves, applyMove, isGameOver,
  materialCount, moveNotation, shortNotation, positionKey, rcToNum, numToRc, isKing, EMPTY,
} from './engine.js'
import { analyzePosition, summarizeAnalysis, WIN } from './evaluator.js'
import { postGameReflection, formatHistory } from './agent.js'
import { addLesson, recordGameStats } from './memory.js'
import { AGENT, END_REASON, agentBoard, lessonExample } from './prompts.js'

export const BLUNDER_LOSS = 100   // un coup qui coûte ≥ 1 pion selon l'observateur

// Pause / reprise / pas à pas
export class GameControl {
  constructor() { this.paused = false; this.stepsLeft = 0; this.waiters = [] }
  pause() { this.paused = true }
  resume() { this.paused = false; this.#wake() }
  step() { this.paused = true; this.stepsLeft = 1; this.#wake() }
  #wake() { const w = this.waiters; this.waiters = []; w.forEach(f => f()) }
  async waitTurn(signal) {
    while (this.paused && this.stepsLeft === 0 && !signal?.aborted) {
      await new Promise(resolve => {
        this.waiters.push(resolve)
        signal?.addEventListener('abort', resolve, { once: true })
      })
    }
    if (this.stepsLeft > 0) this.stepsLeft--
  }
}

const tick = () => new Promise(resolve => setImmediate(resolve))

const clampScore = s => Math.max(-2000, Math.min(2000, s)) // les scores de mat écrasent les moyennes

export async function playGame({
  white, black,
  emit = () => {},
  signal = null,
  control = null,
  maxMoves = 200,          // en coups complets (Blancs + Noirs)
  startFEN = null,
}) {
  let state = startFEN ? parseFEN(startFEN) : initialPosition()
  const fen0 = toFEN(state)
  const players = { w: white, b: black }
  const history = []
  const positions = [positionKey(state)]

  for (const color of ['w', 'b']) players[color].startGame({ color })

  emit('init', { white: white.label, black: black.label, fen: fen0 })
  emit('state', { board: state.board, turn: state.turn, moveNumber: state.moveNumber, material: materialCount(state) })

  const abortedStatus = { over: true, winner: null, aborted: true, reason: 'partie interrompue', code: 'aborted' }
  let status = null
  for (let ply = 0; ply < maxMoves * 2; ply++) {
    if (control) await control.waitTurn(signal)
    if (signal?.aborted) { status = abortedStatus; break }

    const legal = legalMoves(state)
    const s = isGameOver(state, { positionHistory: positions, legal })
    if (s.over) { status = s; break }

    const color = state.turn
    const player = players[color]
    emit('thinking', { color, player: player.label, kind: player.kind })
    await tick() // laisse passer les événements réseau avant la recherche (synchrone)

    const t0 = Date.now()
    const analysis = player.analysisOpts ? analyzePosition(state, legal, player.analysisOpts) : null
    const tAnalysis = Date.now() - t0
    let result
    try {
      result = await player.choose({
        state, legal, color, history, emit, signal,
        analysis: player.usesAnalysis ? analysis : null,   // un agent ne la reçoit jamais
      })
    } catch (e) {
      if (signal?.aborted) { status = abortedStatus; break }
      throw e
    }
    // Temps de décision du joueur seul (hors observateur)
    const time = ((Date.now() - t0 - (player.usesAnalysis ? 0 : tAnalysis)) / 1000).toFixed(1)
    const move = result.move
    const notation = moveNotation(move)
    const [fr, fc] = move.path[0]
    const [tr, tc] = move.path.at(-1)
    const promoted = !isKing(state.board[fr][fc]) && (color === 'w' ? tr === 0 : tr === 9)

    // Note de l'observateur : rang du coup joué et perte d'évaluation estimée
    let rank = null, evalLoss = null, best = null
    if (analysis) {
      const ranked = analysis.ranked
      const chosen = ranked.find(r => r.notation === notation)
      rank = ranked.filter(r => r.score > chosen.score).length // les égalités ne sont pas des écarts
      best = ranked[0].notation
      evalLoss = Math.max(0, clampScore(ranked[0].score) - clampScore(chosen.score))
    }

    const record = {
      ply: history.length,
      moveNumber: state.moveNumber,
      color,
      player: player.label,
      notation,
      pdn: shortNotation(move, legal),
      fenBefore: toFEN(state),   // position avant le coup (relecture de fin de partie)
      captured: move.captured.length,
      capturedSquares: move.captured.map(([r, c]) => rcToNum(r, c)),
      promoted,
      thinking: result.thinking,
      notebook: result.notebook ?? null,
      source: result.source,
      time,
      forced: legal.length === 1,
      // Agent : échanges du tour
      steps: result.steps ?? null,
      toolCalls: result.toolCalls ?? 0,
      previews: result.previews ?? 0,
      previewed: result.previewed ?? [],   // coups vérifiés avec l'aperçu avant de jouer
      illegal: result.illegal ?? 0,
      invalid: result.invalid ?? 0,
      // Observateur caché
      rank, evalLoss, best,
    }
    history.push(record)
    emit('move', { ...record, analysis: analysis ? summarizeAnalysis(analysis) : null })

    state = applyMove(state, move)
    positions.push(positionKey(state))
    emit('state', {
      board: state.board,
      turn: state.turn,
      moveNumber: state.moveNumber,
      material: materialCount(state),
      lastMove: { from: move.path[0], to: move.path.at(-1), captured: move.captured },
    })
  }

  status ||= { over: true, winner: null, reason: `arrêt après ${maxMoves} coups`, code: 'maxMoves' }
  emit('end', status)
  return { status, history, finalState: state, startFEN: fen0, white: white.label, black: black.label }
}

export function resultFor(status, color) {
  if (status.winner === color) return 'win'
  if (status.winner === null) return 'draw'
  return 'loss'
}

// Statistiques d'un camp sur une partie
export function sideStats(game, color) {
  const all = game.history.filter(h => h.color === color)
  const free = all.filter(h => !h.forced)
  const measured = free.filter(h => h.rank !== null)
  const deviations = measured.filter(h => h.rank > 0)
  const asked = all.filter(h => h.steps !== null)   // tours où un agent a été interrogé
  return {
    result: resultFor(game.status, color),
    turns: all.length,
    // Agent
    agentTurns: asked.length,
    fallbacks: all.filter(h => h.source === 'fallback').length,
    illegal: all.reduce((s, h) => s + h.illegal, 0),
    invalid: all.reduce((s, h) => s + h.invalid, 0),
    toolTurns: all.filter(h => h.toolCalls > 0).length,
    previewTurns: all.filter(h => h.previews > 0).length,
    // Coups joués après les avoir vérifiés avec l'aperçu
    playedPreviewed: all.filter(h => h.previewed?.includes(h.notation)).length,
    firstTry: asked.filter(h => h.illegal === 0 && h.invalid === 0 && h.source !== 'fallback').length,
    agentTime: asked.reduce((s, h) => s + Number(h.time), 0),
    // Observateur caché (coups non forcés)
    moves: measured.length,
    best: measured.length - deviations.length,
    deviations: deviations.length,
    evalLossSum: measured.reduce((s, h) => s + h.evalLoss, 0),
    blunders: measured.filter(h => h.evalLoss >= BLUNDER_LOSS).length,
  }
}

// Ce qu'un joueur peut constater lui-même en relisant sa partie (aucune note du moteur) :
// les coups après lesquels l'adversaire lui a pris des pièces, avec la position
// d'avant son coup. Les plus coûteux d'abord, `limit` au plus.
// Ce que l'on voit en rejouant la prise adverse : quelle pièce a sauté, par-dessus
// quelles pièces, vers quelles cases (vides au moment de la prise).
// `fen` : position juste avant la prise ; `notation` : chemin complet "13x22x33x24".
export function captureSteps(fen, notation) {
  const state = parseFEN(fen)
  const squares = notation.split('x').map(Number)
  const [r0, c0] = numToRc(squares[0])
  const jumper = state.board[r0][c0]
  const legs = []
  for (let i = 0; i + 1 < squares.length; i++) {
    const [ra, ca] = numToRc(squares[i]), [rb, cb] = numToRc(squares[i + 1])
    const dr = Math.sign(rb - ra), dc = Math.sign(cb - ca)
    let over = null
    for (let r = ra + dr, c = ca + dc; r !== rb; r += dr, c += dc) {
      if (state.board[r][c] !== EMPTY && !(r === r0 && c === c0)) { over = rcToNum(r, c); break }
    }
    legs.push({ over, to: squares[i + 1] })
  }
  return { from: squares[0], king: isKing(jumper), legs }
}

export function blunderCases(game, color, limit = 3) {
  const h = game.history
  const cases = []
  for (let i = 0; i < h.length - 1; i++) {
    if (h[i].color !== color || h[i + 1].captured === 0 || !h[i].fenBefore) continue
    cases.push({
      moveNumber: h[i].moveNumber,
      board: agentBoard(parseFEN(h[i].fenBefore)),
      move: h[i].notation,
      thinking: h[i].source === 'agent' ? (h[i].thinking || '').slice(0, 200) : '',
      reply: h[i + 1].notation,
      lost: h[i + 1].captured,
      lostSquares: h[i + 1].capturedSquares.join(', '),
      previewed: h[i].steps !== null ? Boolean(h[i].previewed?.includes(h[i].notation)) : null,
      // Pièce que l'agent venait de jouer, et déroulé de la prise qui a suivi
      movedTo: Number(h[i].notation.split(/[-x]/).at(-1)),
      steps: h[i + 1].fenBefore ? captureSteps(h[i + 1].fenBefore, h[i + 1].notation) : null,
    })
  }
  return cases
    .map((c, order) => ({ c, order }))
    .sort((a, b) => b.c.lost - a.c.lost || a.order - b.order)
    .slice(0, limit)
    .sort((a, b) => a.order - b.order)
    .map(x => x.c)
}

// Prompt complet de relecture, et les cas qu'il contient (pour rattacher les exemples)
export function reflectionPrompt(game, color, notebook) {
  const cases = blunderCases(game, color)
  const st = sideStats(game, color)
  const extra = []
  if (st.agentTurns > 0) extra.push(AGENT.extra.illegal(st.illegal, st.agentTurns))
  const c = game.finalState.counts
  const us = color === 'w' ? c.wp + c.wk : c.bp + c.bk
  const them = color === 'w' ? c.bp + c.bk : c.wp + c.wk
  extra.push(AGENT.extra.material(us, them))
  const prompt = AGENT.reflection({
    color,
    result: st.result,
    reason: END_REASON[game.status.code] || game.status.reason,
    cases: cases.map((k, i) => AGENT.case(i + 1, k)),
    extra: extra.join('\n'),
    notebook,
    moves: formatHistory(game.history, 400),
  })
  return { prompt, cases }
}

// Fin de partie : statistiques + leçons de chaque agent dans sa mémoire
export async function recordAndReflect(game, { white, black }, { reflect = true, emit = () => {}, signal = null } = {}) {
  const out = []
  if (game.status.aborted) return out
  for (const [color, player] of [['w', white], ['b', black]]) {
    if (player.kind !== 'llm') continue
    const stats = sideStats(game, color)
    recordGameStats(player.memoryKey, stats)
    if (!reflect || signal?.aborted) continue
    emit('reflecting', { color, player: player.label })
    const { prompt, cases } = reflectionPrompt(game, color, player.notebook)
    const lessons = await postGameReflection({ chat: player.chat(signal), prompt, signal })
    for (const { lesson, caseIndex } of lessons) {
      const k = cases[caseIndex - 1]
      const example = k ? lessonExample(k) : null
      const saved = addLesson({ color, model: player.memoryKey, result: stats.result, lesson, example })
      const msg = { color, model: player.label, result: stats.result, lesson, example, reinforced: saved.added ? 0 : saved.reinforced.reinforced }
      out.push(msg)
      emit('lesson', msg)
    }
  }
  return out
}

export { WIN }
