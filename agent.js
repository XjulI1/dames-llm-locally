// Agent LLM enrichi : le modèle reçoit une analyse tactique pré-calculée
// (menaces, opportunités, coups classés par recherche alpha-beta) et doit
// choisir parmi des options annotées en exprimant son raisonnement.
import { Ollama } from 'ollama'
import { moveNotation, parseMove, renderBoard } from './engine.js'
import { countMaterial } from './evaluator.js'

const PRINCIPLES = `PRINCIPES GÉNÉRAUX DES DAMES INTERNATIONALES :
- La prise est obligatoire et c'est la rafle la plus longue qui doit être jouée.
- Un pion avancé vaut plus : pousse tes pions vers la promotion quand c'est sûr.
- Garde tes pions de dernière rangée le plus longtemps possible : ils empêchent l'adversaire de promouvoir.
- Contrôle le centre : les cases centrales offrent plus de mobilité.
- Évite d'abandonner un pion sans compensation (rafle plus grosse, promotion, position gagnante).
- Les dames sont très puissantes (~3 pions) : les chasser ou les cloisonner.
- En finale avec dame contre pions : tu dois activement bloquer la promotion adverse.`

// Les modèles "thinking" (qwen3, deepseek-r1…) peuvent réfléchir plusieurs minutes
// par coup. Le choix se fait parmi des candidats déjà analysés : on coupe ce mode
// par défaut (THINK=1 pour le réactiver). Ignoré par les modèles sans ce mode.
const THINK = process.env.THINK === '1'

// Client Ollama dont les requêtes s'interrompent avec `signal`
export function ollamaClient(host, signal) {
  return new Ollama({
    host,
    fetch: (url, init = {}) => fetch(url, { ...init, signal }),
  })
}

export function systemPrompt(color, lessonsText = '') {
  const name = color === 'w' ? 'Blancs' : 'Noirs'
  return `Tu es un joueur aguerri de dames internationales (règles FMJD, plateau 10×10).
Tu joues les ${name}. Tu raisonnes comme un joueur qui a des centaines de parties derrière lui.

${PRINCIPLES}

${lessonsText}

À chaque coup, une analyse tactique pré-calculée t'est fournie : menaces, opportunités, et coups
candidats évalués par une recherche de plusieurs coups à l'avance, avec la suite la plus probable.
Tu dois :
1. Lire l'analyse.
2. Préférer les coups étiquetés "excellent" ou "solide", sauf si tu vois une raison précise de jouer autre chose.
3. Répondre STRICTEMENT avec un JSON valide de la forme :
{"thinking": "<2-4 phrases de raisonnement>", "move": "<notation>", "confidence": "low|medium|high"}
Le champ "move" doit être EXACTEMENT l'une des notations listées dans "Coups légaux".`
}

function fmtScore(s) {
  if (s > 90000) return 'gain forcé'
  if (s < -90000) return 'défaite forcée'
  return (s > 0 ? '+' : '') + s
}

export function buildUserPrompt(state, legal, analysis, previousError = null) {
  const { ranked, threats, opportunities, phase, staticScore } = analysis
  const mat = countMaterial(state)
  const us = state.turn === 'w' ? 'Blancs' : 'Noirs'

  const threatLines = threats.captures.length === 0
    ? 'Aucune menace directe contre tes pièces.'
    : `Si tu ne joues pas, l'adversaire peut capturer : ${threats.captures
        .map(c => moveNotation(c))
        .slice(0, 6)
        .join(', ')}${threats.captures.length > 6 ? '...' : ''}\n` +
      `Pièces tiennes menacées (cases) : ${threats.targets.join(', ')}\n` +
      `Rafle adverse max : ${threats.worst} pièce(s).`

  const oppLines = opportunities.captures.length === 0
    ? 'Aucune prise disponible ce tour (attention à ne pas offrir de prise à l\'adversaire).'
    : `Tu as ${opportunities.captures.length} coup(s) de prise disponible(s), rafle max ${opportunities.maxLen} pièce(s). ` +
      `(Rappel : la prise la plus longue est obligatoire.)`

  const candidates = ranked.slice(0, 6).map((r, i) => {
    const gain = r.immediateGain > 0 ? ` prend ${r.immediateGain}` : ''
    const line = r.line.length > 1 ? ` — suite probable : ${r.line.join(' ')}` : ''
    return `${i + 1}. ${r.notation.padEnd(14)} [${r.verdict}] score=${fmtScore(r.score)}${gain}${line}`
  }).join('\n')

  const errBlock = previousError
    ? `\n[!] Ta dernière réponse était invalide : ${previousError}\nCorrige-toi et renvoie un JSON valide avec un coup de la liste.\n`
    : ''

  return `Position actuelle (phase : ${phase}) :
${renderBoard(state)}

MATÉRIEL : Blancs ${mat.wp}p + ${mat.wk}D   vs   Noirs ${mat.bp}p + ${mat.bk}D
ÉVALUATION STATIQUE : ${staticScore > 0 ? '+' : ''}${staticScore} (positif = avantage Blancs)

MENACES CONTRE TOI (${us}) :
${threatLines}

TES OPPORTUNITÉS :
${oppLines}

COUPS CANDIDATS (meilleur en tête, recherche à ${ranked.depth} demi-coups ; score de TON point de vue, positif = bon pour toi) :
${candidates}

Coups légaux (liste complète) :
${legal.map(moveNotation).join(', ')}
${errBlock}
Choisis maintenant. Réponds uniquement avec le JSON requis.`
}

export async function chooseMove({ model, host, state, legal, analysis, system, signal, retries = 3 }) {
  const client = ollamaClient(host, signal)
  let lastErr = null
  for (let attempt = 0; attempt < retries; attempt++) {
    if (signal?.aborted) break
    try {
      const res = await client.chat({
        model,
        messages: [
          { role: 'system', content: system },
          { role: 'user', content: buildUserPrompt(state, legal, analysis, lastErr) },
        ],
        format: 'json',
        think: THINK,
        options: { temperature: 0.4 + attempt * 0.2 },
      })
      const parsed = safeParse(res.message?.content ?? '')
      if (!parsed) { lastErr = 'JSON non parsable'; continue }
      if (typeof parsed.move !== 'string') { lastErr = 'champ "move" manquant ou non-string'; continue }
      const found = parseMove(parsed.move, legal)
      if (!found) { lastErr = `coup "${parsed.move}" absent de la liste légale`; continue }
      return {
        move: found,
        thinking: String(parsed.thinking || '').slice(0, 400),
        confidence: ['low', 'medium', 'high'].includes(parsed.confidence) ? parsed.confidence : 'medium',
        source: 'model',
      }
    } catch (err) {
      if (signal?.aborted) break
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
  }
}

// Leçon de fin de partie, ancrée sur les faits mesurés pendant la partie.
export async function postGameReflection({ model, host, color, result, history, finalState, facts, signal }) {
  const client = ollamaClient(host, signal)
  const colorName = color === 'w' ? 'Blancs' : 'Noirs'
  const resultText = result === 'win' ? 'gagné' : result === 'loss' ? 'perdu' : 'fait nulle'

  const hist = history
    .filter(h => h.color === color)
    .slice(-15)
    .map(h => `${h.moveNumber}. ${h.notation} — ${h.thinking || ''}`)
    .join('\n')

  const prompt = `Tu viens de ${resultText} une partie de dames internationales avec les ${colorName}.

FAITS MESURÉS PAR LE MOTEUR D'ANALYSE (fiables, à utiliser en priorité) :
${facts || '(aucun)'}

Tes derniers coups et pensées :
${hist}

Position finale :
${renderBoard(finalState)}

En une ou deux phrases (max 250 caractères), quelle leçon CONCRÈTE retiens-tu pour les prochaines parties ?
Appuie-toi sur les faits ci-dessus (erreurs précises, type de situation), pas sur des généralités
comme "contrôler le centre".
Réponds STRICTEMENT en JSON : {"lesson": "<ta leçon, concise et actionnable>"}`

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
