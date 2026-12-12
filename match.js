// Boucle de partie commune au mode terminal, au serveur web et au tournoi.
// Tout passe par des événements `emit(type, data)` : chaque interface
// décide comment les afficher.
import {
  initialPosition, parseFEN, toFEN, legalMoves, applyMove, isGameOver,
  materialCount, moveNotation, shortNotation, positionKey,
} from './engine.js'
import { analyzePosition, summarizeAnalysis, WIN } from './evaluator.js'
import { postGameReflection } from './agent.js'
import { addLesson, recordGameStats } from './memory.js'
import { text } from './prompts.js'

export const BLUNDER_LOSS = 100   // un coup qui coûte ≥ 1 pion selon le moteur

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

  let status = null
  for (let ply = 0; ply < maxMoves * 2; ply++) {
    if (control) await control.waitTurn(signal)
    if (signal?.aborted) { status = { over: true, winner: null, aborted: true, reason: 'partie interrompue' }; break }

    const legal = legalMoves(state)
    const s = isGameOver(state, { positionHistory: positions, legal })
    if (s.over) { status = s; break }

    const color = state.turn
    const player = players[color]
    emit('thinking', { color, player: player.label, kind: player.kind })
    await tick() // laisse passer les événements réseau avant la recherche (synchrone)

    const t0 = Date.now()
    const analysis = player.analysisOpts ? analyzePosition(state, legal, player.analysisOpts) : null
    let result
    try {
      result = await player.choose({ state, legal, color, analysis, emit, signal })
    } catch (e) {
      if (signal?.aborted) { status = { over: true, winner: null, aborted: true, reason: 'partie interrompue' }; break }
      throw e
    }
    const time = ((Date.now() - t0) / 1000).toFixed(1)
    const move = result.move
    const notation = moveNotation(move)

    // Écart au moteur : rang du coup joué et perte d'évaluation estimée
    let rank = null, evalLoss = null, best = null
    if (analysis) {
      const ranked = analysis.ranked
      const chosen = ranked.find(r => r.notation === notation)
      // Rang = nombre de coups strictement meilleurs (les égalités ne sont pas des écarts)
      rank = ranked.filter(r => r.score > chosen.score).length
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
      captured: move.captured.length,
      thinking: result.thinking,
      confidence: result.confidence,
      source: result.source,
      time,
      rank, evalLoss, best,
      forced: legal.length === 1,
      attempts: result.attempts ?? null,   // appels au LLM pour obtenir ce coup (1 = valide du premier coup)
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
      lastMove: { from: move.path[0], to: move.path[move.path.length - 1], captured: move.captured },
    })
  }

  status ||= { over: true, winner: null, reason: `arrêt après ${maxMoves} coups` }
  emit('end', status)
  return { status, history, finalState: state, startFEN: fen0, white: white.label, black: black.label }
}

export function resultFor(status, color) {
  if (status.winner === color) return 'win'
  if (status.winner === null) return 'draw'
  return 'loss'
}

// Statistiques d'un camp sur une partie (coups non forcés uniquement)
export function sideStats(game, color) {
  const mine = game.history.filter(h => h.color === color && !h.forced)
  const measured = mine.filter(h => h.rank !== null)
  const deviations = measured.filter(h => h.rank > 0)
  return {
    result: resultFor(game.status, color),
    moves: measured.length,
    fallbacks: mine.filter(h => h.source === 'fallback').length,
    llmCalls: mine.filter(h => h.attempts).length,
    retries: mine.reduce((s, h) => s + (h.attempts ? h.attempts - 1 : 0), 0),
    llmTime: mine.filter(h => h.attempts).reduce((s, h) => s + Number(h.time), 0),
    deviations: deviations.length,
    evalLossSum: deviations.reduce((s, h) => s + h.evalLoss, 0),
    blunders: measured.filter(h => h.evalLoss >= BLUNDER_LOSS).length,
  }
}

// Faits objectifs d'une partie pour un camp, donnés au modèle pour sa leçon
export function gameFacts(game, color, lang = 'fr') {
  const F = text(lang).facts
  const st = sideStats(game, color)
  const lines = [F.result(st.result, game.status.reason)]
  if (st.moves > 0) lines.push(F.deviations(st.moves, st.moves - st.deviations, st.deviations))
  if (st.fallbacks > 0) lines.push(F.fallbacks(st.fallbacks))
  const worst = game.history
    .filter(h => h.color === color && h.evalLoss >= 40)
    .sort((a, b) => b.evalLoss - a.evalLoss)
    .slice(0, 3)
  if (worst.length === 0) {
    lines.push(F.none)
  } else {
    lines.push(F.worstHead)
    for (const h of worst) {
      lines.push(F.worst(h, h.evalLoss >= BLUNDER_LOSS) + (h.thinking ? F.thought(h.thinking.slice(0, 120)) : ''))
    }
  }
  return lines.join('\n')
}

// Fin de partie : statistiques + leçon de chaque LLM en mémoire
export async function recordAndReflect(game, { white, black }, { host, reflect = true, emit = () => {}, signal = null } = {}) {
  const out = []
  if (game.status.aborted) return out
  for (const [color, player] of [['w', white], ['b', black]]) {
    if (player.kind !== 'llm') continue
    const stats = sideStats(game, color)
    recordGameStats(player.memoryKey, stats)
    if (!reflect || signal?.aborted) continue
    emit('reflecting', { color, player: player.label })
    const facts = gameFacts(game, color, player.lang)
    const lesson = await postGameReflection({
      model: player.model, host, color, result: stats.result,
      history: game.history, finalState: game.finalState, facts, signal, lang: player.lang,
    })
    if (!lesson) continue
    const saved = addLesson({ color, model: player.memoryKey, lang: player.lang, result: stats.result, lesson, facts })
    const msg = { color, model: player.model, result: stats.result, lesson, reinforced: saved.added ? 0 : saved.reinforced.reinforced }
    out.push(msg)
    emit('lesson', msg)
  }
  return out
}

export { WIN }
