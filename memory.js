// Mémoire persistante des agents entre les parties.
//  - Leçons : écrites par l'agent lui-même en fin de partie, à partir de ce qu'il a
//    pu observer (aucune note du moteur). Dédoublonnées : une leçon redite est
//    "renforcée" plutôt que dupliquée, et les plus renforcées passent en premier.
//  - Bilan : résultats et coups refusés par l'arbitre (montrés à l'agent), plus les
//    notes de l'observateur caché (jamais montrées : elles servent à mesurer si
//    l'agent progresse au fil des parties).
// `model` est la clé mémoire du joueur : le nom du modèle.
// Chaque leçon garde un exemple concret (le coup de la partie dont elle est tirée).
import fs from 'fs'
import path from 'path'
import { fileURLToPath } from 'url'
import { AGENT } from './prompts.js'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const MAX_PER_MODEL = 30   // leçons conservées par agent
const INJECT = 10          // leçons injectées dans le prompt
const SIMILARITY = 0.45    // seuil de Jaccard au-delà duquel deux leçons sont "la même"

export function memoryFile() {
  return process.env.MEMORY_FILE || path.join(__dirname, 'memory.json')
}

function load() {
  try {
    const data = JSON.parse(fs.readFileSync(memoryFile(), 'utf8'))
    const lessons = Array.isArray(data.lessons) ? data.lessons : []
    for (const l of lessons) {   // migration des anciens formats
      l.reinforced ??= 1
      l.lastSeen ??= l.ts
      l.model ??= 'inconnu'
    }
    return { version: 3, lessons, stats: data.stats || {} }
  } catch {
    return { version: 3, lessons: [], stats: {} }
  }
}

function save(data) {
  fs.writeFileSync(memoryFile(), JSON.stringify(data, null, 2))
}

// ===== Similarité des leçons =====

const STOP = new Set(('les des une pour dans avec sans plus mais être avoir faire quand comme cette ' +
  'tout tous toujours jamais leur leurs elle elles ils sont doit dois peut peux entre vers ' +
  'pièce pièces pion pions coup coups partie adversaire adverse ' +
  'the and that this with when your you have from they will must should piece pieces move moves opponent').split(' '))

export function tokens(s) {
  return new Set(String(s)
    .toLowerCase()
    .normalize('NFD').replace(/[̀-ͯ]/g, '')
    .split(/[^a-z0-9]+/)
    .filter(w => w.length >= 4 && !STOP.has(w)))
}

export function similarity(a, b) {
  const A = tokens(a), B = tokens(b)
  if (A.size === 0 || B.size === 0) return 0
  let inter = 0
  for (const w of A) if (B.has(w)) inter++
  return inter / (A.size + B.size - inter)
}

// ===== Leçons =====

export function addLesson({ color, model, result, lesson, example = null }) {
  const data = load()
  const lessonText = String(lesson).trim().slice(0, 300)
  const now = new Date().toISOString()

  const twin = data.lessons.find(l => l.model === model && similarity(l.lesson, lessonText) >= SIMILARITY)
  if (twin) {
    twin.reinforced++
    twin.lastSeen = now
    twin.example ||= example
    save(data)
    return { added: false, reinforced: twin }
  }

  const entry = { ts: now, lastSeen: now, color, model, result, lesson: lessonText, example, reinforced: 1 }
  data.lessons.push(entry)

  // Élagage : on retire d'abord les leçons les moins renforcées puis les plus anciennes
  const mine = data.lessons.filter(l => l.model === model)
  if (mine.length > MAX_PER_MODEL) {
    const drop = new Set(mine
      .slice()
      .sort((a, b) => a.reinforced - b.reinforced || a.lastSeen.localeCompare(b.lastSeen))
      .slice(0, mine.length - MAX_PER_MODEL))
    data.lessons = data.lessons.filter(l => !drop.has(l))
  }
  save(data)
  return { added: true, entry }
}

// Leçons les plus utiles d'un agent : renforcées d'abord, puis récentes
export function lessonsFor(model) {
  const rank = l => l.reinforced * 10 + Date.parse(l.lastSeen) / 1e13
  return load().lessons.filter(l => l.model === model).sort((a, b) => rank(b) - rank(a))
}

// ===== Bilan par agent =====

export function recordGameStats(model, s) {
  const data = load()
  const cur = data.stats[model] ||= { games: 0, wins: 0, draws: 0, losses: 0, agentTurns: 0, illegal: 0, fallbacks: 0, history: [] }
  cur.history ||= []
  cur.games++
  if (s.result === 'win') cur.wins++
  else if (s.result === 'loss') cur.losses++
  else cur.draws++
  for (const k of ['agentTurns', 'illegal', 'fallbacks']) cur[k] = (cur[k] || 0) + (s[k] || 0)
  // Courbe de progression (notes de l'observateur caché incluses)
  cur.history.push({
    ts: new Date().toISOString(),
    result: s.result,
    illegalPerTurn: s.agentTurns ? +(s.illegal / s.agentTurns).toFixed(2) : null,
    bestRate: s.moves ? +(s.best / s.moves).toFixed(2) : null,
    blunders: s.blunders ?? null,
    avgLoss: s.moves ? Math.round(s.evalLossSum / s.moves) : null,
  })
  cur.history = cur.history.slice(-200)
  save(data)
  return cur
}

export function getStats(model) {
  return load().stats[model] || null
}

// Ce que l'agent relit avant chaque partie
export function formatMemoryForPrompt({ model }) {
  const M = AGENT.memory
  const stats = getStats(model)
  const lessons = lessonsFor(model).slice(0, INJECT)
  const lines = []
  if (stats && stats.games > 0) {
    lines.push(M.record(stats))
    const rate = stats.agentTurns ? Math.round(100 * stats.illegal / stats.agentTurns) : 0
    if (rate >= 10) lines.push(M.illegalRate(rate))
  }
  if (lessons.length) {
    lines.push(M.ownHead)
    for (const l of lessons) lines.push(M.own(l))
  }
  return lines.length ? M.header + '\n' + lines.join('\n') : ''
}
