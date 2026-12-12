// Agent LLM enrichi : le modèle reçoit une analyse tactique pré-calculée
// (menaces, opportunités, coups classés par recherche alpha-beta) et doit
// choisir parmi des options annotées en exprimant son raisonnement.
// Les textes envoyés au modèle sont dans prompts.js (français ou anglais).
import { Ollama } from 'ollama'
import { moveNotation, parseMove, renderBoard } from './engine.js'
import { countMaterial } from './evaluator.js'
import { text } from './prompts.js'

// Les modèles "thinking" (qwen3, deepseek-r1…) peuvent réfléchir plusieurs minutes
// par coup. Le choix se fait parmi des candidats déjà analysés : on coupe ce mode
// par défaut (THINK=1 pour le réactiver). Ignoré par les modèles sans ce mode.
const THINK = process.env.THINK === '1'

// Ollama injoignable (serveur arrêté, redémarrage…) : ce n'est pas une erreur du
// modèle, on ne doit pas la masquer par un fallback qui fausserait les mesures.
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

export function systemPrompt(color, lessonsText = '', lang = 'fr') {
  return text(lang).system(color, lessonsText)
}

export function buildUserPrompt(state, legal, analysis, previousError = null, lang = 'fr') {
  const T = text(lang)
  const { ranked, threats, opportunities, phase, staticScore } = analysis

  const threatLines = threats.captures.length === 0
    ? T.noThreat
    : T.threats(
        threats.captures.slice(0, 6).map(moveNotation).join(', '),
        threats.captures.length > 6,
        threats.targets.join(', '),
        threats.worst,
      )
  const oppLines = opportunities.captures.length === 0
    ? T.noCapture
    : T.captures(opportunities.captures.length, opportunities.maxLen)

  return T.user({
    phase: T.phase(phase),
    board: renderBoard(state, lang),
    mat: countMaterial(state),
    staticScore,
    us: T.side(state.turn),
    threatLines,
    oppLines,
    depth: ranked.depth,
    candidates: ranked.slice(0, 6).map((r, i) => T.candidate(i, r, lang)).join('\n'),
    legal: legal.map(moveNotation).join(', '),
    errBlock: previousError ? T.error(previousError) : '',
  })
}

export async function chooseMove({ model, host, state, legal, analysis, system, signal, lang = 'fr', retries = 3 }) {
  const client = ollamaClient(host, signal)
  let lastErr = null
  for (let attempt = 0; attempt < retries; attempt++) {
    if (signal?.aborted) break
    try {
      const res = await client.chat({
        model,
        messages: [
          { role: 'system', content: system },
          { role: 'user', content: buildUserPrompt(state, legal, analysis, lastErr, lang) },
        ],
        format: 'json',
        think: THINK,
        options: { temperature: 0.4 + attempt * 0.2 },
      })
      const parsed = safeParse(res.message?.content ?? '')
      const E = text(lang).errors
      if (!parsed) { lastErr = E.json; continue }
      if (typeof parsed.move !== 'string') { lastErr = E.field; continue }
      const found = parseMove(parsed.move, legal)
      if (!found) { lastErr = E.illegal(parsed.move); continue }
      return {
        move: found,
        thinking: String(parsed.thinking || '').slice(0, 400),
        confidence: ['low', 'medium', 'high'].includes(parsed.confidence) ? parsed.confidence : 'medium',
        source: 'model',
        attempts: attempt + 1,
      }
    } catch (err) {
      if (signal?.aborted) break
      if (isConnectionError(err)) {
        // Laisse une chance à un redémarrage rapide, puis abandonne la partie
        if (attempt === retries - 1) throw new OllamaUnavailableError(host, err.cause?.code || err.message)
        await new Promise(r => setTimeout(r, 2000))
        continue
      }
      lastErr = err.message
      console.error(`[${model}] Ollama erreur (tentative ${attempt + 1}) :`, err.message)
    }
  }

  // Fallback : meilleur coup de la recherche (pas du hasard)
  return {
    move: analysis.ranked[0].move,
    thinking: `(fallback moteur — le modèle n'a pas répondu correctement : ${lastErr})`,
    confidence: 'low',
    source: 'fallback',
    attempts: retries,
  }
}

// Leçon de fin de partie, ancrée sur les faits mesurés pendant la partie.
export async function postGameReflection({ model, host, color, result, history, finalState, facts, signal, lang = 'fr' }) {
  const client = ollamaClient(host, signal)
  const hist = history
    .filter(h => h.color === color)
    .slice(-15)
    .map(h => `${h.moveNumber}. ${h.notation} — ${h.thinking || ''}`)
    .join('\n')

  const prompt = text(lang).reflection({ result, color, facts, hist, board: renderBoard(finalState, lang) })

  try {
    const res = await client.chat({
      model,
      messages: [{ role: 'user', content: prompt }],
      format: 'json',
      think: THINK,
      options: { temperature: 0.5 },
    })
    const parsed = safeParse(res.message?.content ?? '')
    if (parsed && typeof parsed.lesson === 'string' && parsed.lesson.trim()) {
      return parsed.lesson.trim().slice(0, 300)
    }
  } catch (e) {
    if (!signal?.aborted) console.error(`[${model}] réflexion post-partie échouée :`, e.message)
  }
  return null
}

export async function listModels(host) {
  try {
    const res = await new Ollama({ host }).list()
    return res.models.map(m => m.name).sort()
  } catch {
    return []
  }
}

function safeParse(s) {
  if (!s) return null
  try { return JSON.parse(s) } catch {}
  const m = s.match(/\{[\s\S]*\}/)
  if (m) { try { return JSON.parse(m[0]) } catch {} }
  return null
}
