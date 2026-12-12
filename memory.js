// Mémoire persistante entre parties, par modèle.
//  - Leçons : écrites par chaque modèle en fin de partie, ancrées sur des faits
//    mesurés par le moteur, dédoublonnées (une leçon redite est "renforcée").
//  - Statistiques : bilan mesuré de chaque modèle (résultats, écarts au moteur,
//    gaffes), réinjecté dans le prompt comme retour objectif.
import fs from 'fs'
import path from 'path'
import { fileURLToPath } from 'url'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const MAX_PER_MODEL = 30   // leçons conservées par modèle
const INJECT_OWN = 8       // leçons du modèle injectées dans le prompt
const INJECT_OTHER = 3     // leçons d'autres modèles injectées
const SIMILARITY = 0.5     // seuil de Jaccard au-delà duquel deux leçons sont "la même"

export function memoryFile() {
  return process.env.MEMORY_FILE || path.join(__dirname, 'memory.json')
}

function load() {
  try {
    const data = JSON.parse(fs.readFileSync(memoryFile(), 'utf8'))
    const lessons = Array.isArray(data.lessons) ? data.lessons : []
    // Migration v1 : leçons sans compteur de renforcement
    for (const l of lessons) {
      l.reinforced ??= 1
      l.lastSeen ??= l.ts
      l.model ??= 'inconnu'
    }
    return { version: 2, lessons, stats: data.stats || {} }
  } catch {
    return { version: 2, lessons: [], stats: {} }
  }
}

function save(data) {
  fs.writeFileSync(memoryFile(), JSON.stringify(data, null, 2))
}

// ===== Similarité des leçons =====

const STOP = new Set(('les des une pour dans avec sans plus mais être avoir faire quand comme cette ' +
  'tout tous toujours jamais leur leurs elle elles ils sont doit dois peut peux entre vers ' +
  'pièce pièces pion pions coup coups partie adversaire adverse').split(' '))

export function tokens(text) {
  return new Set(String(text)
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

export function addLesson({ color, model, result, lesson, facts = null }) {
  const data = load()
  const text = String(lesson).trim().slice(0, 300)
  const now = new Date().toISOString()

  const twin = data.lessons.find(l => l.model === model && similarity(l.lesson, text) >= SIMILARITY)
  if (twin) {
    twin.reinforced++
    twin.lastSeen = now
    save(data)
    return { added: false, reinforced: twin }
  }

  const entry = { ts: now, lastSeen: now, color, model, result, lesson: text, facts, reinforced: 1 }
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

// Leçons les plus utiles : renforcées, récentes, et du même camp de préférence
export function recentLessons({ model, color }) {
  const { lessons } = load()
  const rank = l => l.reinforced * 2 + (l.color === color ? 1 : 0) + Date.parse(l.lastSeen) / 1e13
  const own = lessons.filter(l => l.model === model).sort((a, b) => rank(b) - rank(a)).slice(0, INJECT_OWN)
  const other = lessons.filter(l => l.model !== model).sort((a, b) => rank(b) - rank(a)).slice(0, INJECT_OTHER)
  return { own, other }
}

// ===== Statistiques par modèle =====

export function recordGameStats(model, s) {
  const data = load()
  const cur = data.stats[model] ||= {
    games: 0, wins: 0, draws: 0, losses: 0,
    moves: 0, fallbacks: 0, deviations: 0, blunders: 0, evalLossSum: 0,
  }
  cur.games++
  if (s.result === 'win') cur.wins++
  else if (s.result === 'loss') cur.losses++
  else cur.draws++
  for (const k of ['moves', 'fallbacks', 'deviations', 'blunders', 'evalLossSum']) cur[k] += s[k] || 0
  save(data)
  return cur
}

export function getStats(model) {
  return load().stats[model] || null
}

export function formatLessonsForPrompt({ model, color }) {
  const { own, other } = recentLessons({ model, color })
  const stats = getStats(model)
  const lines = []

  if (stats && stats.games > 0) {
    const pct = (a, b) => b ? Math.round(100 * a / b) : 0
    lines.push(`TON BILAN MESURÉ (${stats.games} partie(s)) : ${stats.wins} victoire(s), ${stats.draws} nulle(s), ${stats.losses} défaite(s).`)
    if (stats.moves > 0) {
      lines.push(`Tu t'écartes du meilleur coup du moteur dans ${pct(stats.deviations, stats.moves)} % des cas ; ` +
        `${stats.blunders} gaffe(s) au total (coup coûtant ≥ 1 pion). ` +
        (stats.deviations > 0 && stats.evalLossSum / stats.deviations > 40
          ? 'Tes écarts coûtent cher en moyenne : fais davantage confiance aux coups "excellent".'
          : 'Tes écarts sont en moyenne peu coûteux.'))
    }
  }
  if (own.length > 0) {
    lines.push('TES LEÇONS DES PARTIES PRÉCÉDENTES :')
    for (const l of own) {
      const times = l.reinforced > 1 ? ` (retenue ${l.reinforced}×)` : ''
      lines.push(`- [${l.result} avec les ${l.color === 'w' ? 'Blancs' : 'Noirs'}]${times} ${l.lesson}`)
    }
  }
  if (other.length > 0) {
    lines.push('LEÇONS D\'AUTRES JOUEURS :')
    for (const l of other) lines.push(`- ${l.lesson}`)
  }
  return lines.length ? 'EXPÉRIENCE ACCUMULÉE :\n' + lines.join('\n') : ''
}
