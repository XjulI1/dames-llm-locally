// Agent joueur : un LLM qui ne connaît que les règles, le plateau, l'historique
// de la partie, son carnet et sa mémoire. Aucun moteur ne l'aide.
//
// Protocole d'un tour (JSON, compatible avec tous les modèles Ollama) :
//   {"action": "legal_moves"}                               → l'arbitre donne la liste
//   {"action": "preview", "move": "32-28"}                  → l'arbitre dit ce que l'adversaire
//                                                             serait obligé de prendre après ce coup
//   {"thinking": "...", "move": "32-28", "notebook": "..."} → l'arbitre valide ou refuse
// Un coup refusé est expliqué ; l'agent rejoue. Au bout de `maxSteps` échanges sans
// coup légal, l'arbitre joue un coup légal AU HASARD (jamais un coup de moteur).
import { Ollama } from 'ollama'
import { moveNotation } from './engine.js'
import { judgeMove, previewMove } from './arbiter.js'
import { AGENT, WHY_FR, explain, isChessy, agentBoard } from './prompts.js'

// Les modèles "thinking" (qwen3, deepseek-r1…) peuvent réfléchir plusieurs minutes
// par coup : désactivé par défaut (THINK=1 pour l'activer).
const THINK = process.env.THINK === '1'
// Taille du contexte : un tour tient en ~3 000 tokens ; 8192 laisse de la marge
// pour les échanges avec l'arbitre sans gonfler la mémoire (16 Go).
const NUM_CTX = Number(process.env.NUM_CTX) || 8192
const MAX_PREVIEWS = 4   // aperçus par tour (outil « que prendrait l'adversaire ? »)
const MAX_CANDIDATES = 3 // coups envisagés vérifiés par l'arbitre à l'étape 1
// Étape « coups envisagés » (CANDIDATES=0 pour la désactiver et comparer)
const CANDIDATES = process.env.CANDIDATES !== '0'
const NUM_PREDICT = Number(process.env.NUM_PREDICT) || 1024   // plafond de longueur de réponse

export const MAX_STEPS = 8

// Ollama injoignable (serveur arrêté, redémarrage…) : ce n'est pas une erreur du
// modèle, on ne doit pas la masquer par un coup au hasard qui fausserait les mesures.
export class OllamaUnavailableError extends Error {
  constructor(host, cause) {
    super(`Ollama injoignable (${host || 'http://127.0.0.1:11434'}) : ${cause}. Vérifiez qu'Ollama est lancé.`)
    this.name = 'OllamaUnavailableError'
  }
}

export function isConnectionError(err) {
  const code = err?.cause?.code || err?.code
  return ['ECONNREFUSED', 'ECONNRESET', 'ENOTFOUND', 'EHOSTUNREACH', 'UND_ERR_SOCKET', 'UND_ERR_CONNECT_TIMEOUT'].includes(code)
    || /fetch failed/i.test(err?.message || '')
}

// Client Ollama dont les requêtes s'interrompent avec `signal`
export function ollamaClient(host, signal) {
  return new Ollama({
    host,
    fetch: (url, init = {}) => fetch(url, { ...init, signal }),
  })
}

// Fonction d'appel au modèle : (messages, temperature) → texte. Injectable pour les tests.
export function ollamaChat({ model, host, signal }) {
  const client = ollamaClient(host, signal)
  return async (messages, temperature = 0.6) => {
    const res = await client.chat({
      model, messages, format: 'json', think: THINK,
      options: { temperature, num_ctx: NUM_CTX, num_predict: NUM_PREDICT },
    })
    return res.message?.content ?? ''
  }
}

export function systemPrompt(color, memoryText = '', candidates = CANDIDATES) {
  return AGENT.system(color, memoryText, candidates)
}

// Historique lisible : "12. 32-28 19-23 13. 38-32 …" (les 24 derniers demi-coups)
export function formatHistory(history, limit = 24) {
  const parts = []
  for (const h of history.slice(-limit)) {
    if (h.color === 'w') parts.push(`${h.moveNumber}. ${h.pdn}`)
    else parts.push(parts.length === 0 ? `${h.moveNumber}... ${h.pdn}` : h.pdn)
  }
  return parts.join(' ')
}

// Ce qu'un joueur constate par lui-même depuis son dernier coup
export function observedSince(history, color) {
  const O = AGENT.observed
  let mine = -1
  for (let i = history.length - 1; i >= 0; i--) if (history[i].color === color) { mine = i; break }
  if (mine < 0) return ''
  const out = []
  const my = history[mine]
  if (my.captured > 0) out.push(O.tookPieces(my.captured))
  if (my.promoted) out.push(O.promoted)
  for (const h of history.slice(mine + 1)) {
    if (h.captured > 0) out.push(O.lostPieces(h.captured, h.capturedSquares.join(', ')))
    if (h.promoted) out.push(O.oppPromoted)
  }
  return out.length ? out.join(' ') : O.quiet
}

export function parseReply(s) {
  if (!s) return null
  try { return JSON.parse(s) } catch {}
  const m = s.match(/\{[\s\S]*\}/)
  if (m) { try { return JSON.parse(m[0]) } catch {} }
  return null
}

// Joue un tour complet. `onStep(kind, detail)` signale chaque échange (pour l'interface).
export async function playTurn({
  chat, system, state, legal, history, notebook, color,
  maxSteps = MAX_STEPS, onStep = () => {}, signal = null, host = null, candidates = CANDIDATES,
}) {
  const T = AGENT
  const last = history.at(-1)
  const messages = [
    { role: 'system', content: system },
    {
      role: 'user',
      content: T.turn({
        color,
        moveNumber: state.moveNumber,
        board: agentBoard(state),
        history: formatHistory(history),
        lastMove: last && last.color !== color ? last.pdn : null,
        observed: observedSince(history, color),
        notebook,
        candidates,
      }),
    },
  ]
  // Étape 1 terminée dès qu'au moins un coup envisagé légal a été vérifié
  let checked = !candidates
  const stats = { steps: 0, toolCalls: 0, previews: 0, candidates: 0, previewed: [], illegal: 0, invalid: 0, illegalReasons: [] }
  let connectionFailures = 0

  for (let step = 0; step < maxSteps; step++) {
    if (signal?.aborted) break
    let raw
    try {
      raw = await chat(messages, 0.6 + Math.min(step, 4) * 0.05)
    } catch (err) {
      if (signal?.aborted) break
      if (isConnectionError(err)) {
        // Laisse une chance à un redémarrage rapide, puis abandonne la partie
        if (++connectionFailures >= 3) throw new OllamaUnavailableError(host, err.cause?.code || err.message)
        step--
        await new Promise(r => setTimeout(r, 2000))
        continue
      }
      // Génération interrompue par Ollama (boucle de répétition, sortie dégénérée…) :
      // c'est une réponse ratée du modèle, comptée comme illisible, pas une panne.
      if (!(err?.status_code >= 500)) throw err
      raw = ''
    }
    stats.steps++
    messages.push({ role: 'assistant', content: raw })
    const reply = parseReply(raw)

    // Outil « aperçu » : ne consomme pas d'essai, dans la limite de MAX_PREVIEWS
    if (reply && reply.action === 'preview') {
      step--
      if (stats.previews >= MAX_PREVIEWS) {
        step++   // au-delà de la limite, l'échange compte comme un essai
        messages.push({ role: 'user', content: T.noMorePreviews })
        continue
      }
      stats.previews++
      const p = previewMove(state, String(reply.move ?? ''), legal)
      if (!p.ok) {
        onStep('preview', { move: String(reply.move ?? ''), refused: explain(WHY_FR, p) })
        messages.push({ role: 'user', content: T.previewRefused(String(reply.move ?? ''), explain(T.why, p)) })
        continue
      }
      stats.previewed.push(p.notation)
      onStep('preview', { move: p.notation, lost: p.max })
      messages.push({ role: 'user', content: T.preview(p.notation, p) })
      continue
    }
    if (reply && reply.action === 'legal_moves' && typeof reply.move !== 'string') {
      stats.toolCalls++
      onStep('tool', {})
      messages.push({ role: 'user', content: T.legalMoves(legal.map(moveNotation).join(', ')) })
      continue
    }
    // Étape 1 — coups envisagés : l'arbitre dit, pour chacun, ce que l'adversaire serait
    // obligé de prendre. Un coup proposé directement est d'abord traité comme envisagé.
    if (!checked && reply && (Array.isArray(reply.candidates) || typeof reply.move === 'string')) {
      const list = (Array.isArray(reply.candidates) && reply.candidates.length ? reply.candidates : [reply.move])
        .filter(c => c != null).map(String).slice(0, MAX_CANDIDATES)
      const report = []
      for (const cand of list) {
        const p = previewMove(state, cand, legal)
        if (!p.ok) {
          stats.illegal++
          stats.illegalReasons.push(p.code)
          onStep('illegal', { move: cand, reason: explain(WHY_FR, p) })
          report.push(T.candidateRefused(cand, explain(T.why, p)))
          continue
        }
        stats.candidates++
        stats.previewed.push(p.notation)
        onStep('preview', { move: p.notation, lost: p.max, candidate: true })
        report.push(T.candidateLine(p.notation, p))
        checked = true
      }
      messages.push({ role: 'user', content: checked ? T.candidatesReport(report) : T.noValidCandidate(report) })
      continue
    }
    if (!reply || typeof reply.move !== 'string') {
      stats.invalid++
      onStep('invalid', {})
      messages.push({ role: 'user', content: T.invalidJson })
      continue
    }
    const verdict = judgeMove(state, reply.move, legal)
    if (!verdict.ok) {
      stats.illegal++
      stats.illegalReasons.push(verdict.code)
      const why = explain(T.why, verdict)
      // L'agent lit l'explication en anglais ; l'interface l'affiche en français
      onStep('illegal', { move: reply.move, reason: explain(WHY_FR, verdict) })
      messages.push({ role: 'user', content: T.refused(reply.move, why) })
      continue
    }
    return {
      move: verdict.move,
      thinking: String(reply.thinking || '').slice(0, 500),
      notebook: String(reply.notebook ?? notebook ?? '').slice(0, 400),
      source: 'agent',
      ...stats,
    }
  }

  // L'agent n'a pas trouvé de coup légal : l'arbitre joue au hasard
  return {
    move: legal[Math.floor(Math.random() * legal.length)],
    thinking: '(aucun coup légal proposé — coup joué au hasard par l\'arbitre)',
    notebook: notebook || '',
    source: 'fallback',
    ...stats,
  }
}

// Fin de partie : l'agent relit sa partie (prompt construit par match.reflectionPrompt)
// et écrit 1 à 3 leçons. Renvoie [{ lesson, caseIndex }] ; les leçons hors sujet
// (vocabulaire des échecs) ou trop courtes sont écartées.
export async function postGameReflection({ chat, prompt, signal }) {
  try {
    const parsed = parseReply(await chat([{ role: 'user', content: prompt }], 0.5))
    const raw = Array.isArray(parsed?.lessons) ? parsed.lessons
      : typeof parsed?.lesson === 'string' ? [parsed.lesson] : []
    return raw
      .map(l => typeof l === 'string' ? { lesson: l } : { lesson: l?.lesson, caseIndex: Number(l?.case) || null })
      .filter(l => typeof l.lesson === 'string' && l.lesson.trim().length >= 20 && !isChessy(l.lesson))
      .map(l => ({ ...l, lesson: l.lesson.trim().slice(0, 240) }))
      .slice(0, 3)
  } catch (e) {
    if (!signal?.aborted) console.error('réflexion post-partie échouée :', e.message)
    return []
  }
}

export async function listModels(host) {
  try {
    const res = await new Ollama({ host }).list()
    return res.models.map(m => m.name).sort()
  } catch {
    return []
  }
}
