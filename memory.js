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
const SIMILARITY = 0.6     // seuil de ressemblance (Dice sur les notions) : au-delà, deux leçons sont "la même"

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
      l.ts ??= l.lastSeen || ''
      l.model ??= 'inconnu'
    }
    return { version: 3, lessons: mergeDuplicates(lessons), stats: data.stats || {} }
  } catch {
    return { version: 3, lessons: [], stats: {} }
  }
}

function save(data) {
  fs.writeFileSync(memoryFile(), JSON.stringify(data, null, 2))
}

// ===== Similarité des leçons =====
// Deux leçons sont comparées par les NOTIONS qu'elles contiennent, pas par leurs mots :
// racine commune (captures/capturing → captur), synonymes ramenés à une notion
// (scan/look/assess → check, jump → capture, open → empty…), mots creux ignorés
// (always, prioritize, opportunities…). Score de Dice sur ces notions.

const STOP = new Set(('always before after when then than that this with your you have from they will must should make making ' +
  'move moves moving piece pieces opponent enemy board game prioritize priority look opportunity opportunities potential ' +
  'immediate immediately directly constantly quickly crucial element important ensure consider create develop seemingly ' +
  'every each other into onto them their there these those what which while where also just only more most very ' +
  'can could would may might like any all the for and itself whenever present tactical one way keep try sure good').split(' '))

// Notion canonique, indexée par racine (après stem)
const CONCEPT = {
  scan: 'check', look: 'check', asses: 'check', verify: 'check', watch: 'check', examin: 'check', evaluat: 'check', anticipat: 'check',
  jump: 'capture', captur: 'capture', tak: 'capture',
  open: 'empty', fre: 'empty', vacant: 'empty', spac: 'square', squar: 'square',
  next: 'adjacent', adjacent: 'adjacent', neighbour: 'adjacent', neighbor: 'adjacent', touch: 'adjacent',
  sequenc: 'chain', connect: 'chain', multipl: 'chain', multi: 'chain', rafl: 'chain',
  threat: 'attack', threaten: 'attack', attack: 'attack',
  protect: 'defend', guard: 'defend', support: 'defend', cover: 'defend',
}

const stem = w => w.replace(/ies$/, 'y').replace(/(ing|ed)$/, '').replace(/s$/, '').replace(/e$/, '')

export function concepts(s) {
  const out = new Set()
  for (const word of String(s).toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').split(/[^a-z]+/)) {
    if (word.length < 3 || STOP.has(word)) continue
    const st = stem(word)
    if (st.length < 3 || STOP.has(st)) continue
    out.add(CONCEPT[st] || st)
  }
  return out
}

export function similarity(a, b) {
  const A = concepts(a), B = concepts(b)
  if (A.size === 0 || B.size === 0) return 0
  let inter = 0
  for (const w of A) if (B.has(w)) inter++
  return 2 * inter / (A.size + B.size)
}

// Fusionne les doublons déjà présents (mémoires écrites avec l'ancienne comparaison).
// Les leçons les plus confirmées absorbent leurs reformulations ; idempotent.
export function mergeDuplicates(lessons) {
  const order = lessons.slice().sort((a, b) => b.reinforced - a.reinforced || a.ts.localeCompare(b.ts))
  const kept = []
  for (const l of order) {
    const twin = kept.find(k => k.model === l.model && similarity(k.lesson, l.lesson) >= SIMILARITY)
    if (!twin) { kept.push(l); continue }
    twin.reinforced += l.reinforced
    if (l.lastSeen > twin.lastSeen) twin.lastSeen = l.lastSeen
    twin.example ||= l.example
  }
  return lessons.filter(l => kept.includes(l))   // ordre d'origine conservé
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
    previewedRate: s.agentTurns ? +((s.playedPreviewed || 0) / s.agentTurns).toFixed(2) : null,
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
    // Coups refusés par tour (peut dépasser 1 : plusieurs refus dans un même tour)
    const perTurn = stats.agentTurns ? stats.illegal / stats.agentTurns : 0
    if (perTurn >= 0.1) lines.push(M.illegalRate(perTurn.toFixed(1)))
  }
  if (lessons.length) {
    lines.push(M.ownHead)
    for (const l of lessons) lines.push(M.own(l))
  }
  return lines.length ? M.header + '\n' + lines.join('\n') : ''
}
