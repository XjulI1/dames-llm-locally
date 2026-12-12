// Types de joueurs, tous interchangeables dans la boucle de partie :
//   llm:<modèle>  (ou simplement <modèle>) — LLM Ollama guidé par l'analyse
//                 suffixe @en / @fr pour la langue du dialogue (défaut : français)
//   engine[:N]    — moteur alpha-beta seul, profondeur N (défaut 6)
//   random        — coup légal au hasard (référence basse)
//   human         — coups saisis depuis l'interface web
import { moveNotation, rcToNum } from './engine.js'
import { chooseMove, systemPrompt } from './agent.js'
import { formatLessonsForPrompt } from './memory.js'

export const DEFAULT_DEPTH = 6
export const DEFAULT_SEARCH_MS = 1000

export function parsePlayerSpec(spec) {
  const s = String(spec || '').trim()
  if (s === 'random') return { kind: 'random', label: 'random' }
  if (s === 'human') return { kind: 'human', label: 'human' }
  const eng = s.match(/^engine(?::(\d+))?$/)
  if (eng) {
    const depth = eng[1] ? Number(eng[1]) : DEFAULT_DEPTH
    return { kind: 'engine', depth, label: `engine:${depth}` }
  }
  let model = s.startsWith('llm:') ? s.slice(4) : s
  const langMatch = model.match(/@(en|fr)$/)
  const lang = langMatch ? langMatch[1] : 'fr'
  if (langMatch) model = model.slice(0, -3)
  if (!model) throw new Error(`joueur invalide : "${spec}"`)
  return {
    kind: 'llm', model, lang,
    // Le suffixe n'apparaît que s'il a été demandé (compatibilité, et lisibilité des A/B)
    label: `llm:${model}${langMatch ? '@' + lang : ''}`,
    // Clé mémoire : leçons et bilans séparés par langue
    memoryKey: lang === 'en' ? `${model}@en` : model,
  }
}

// Chaque joueur expose :
//   label, kind, analysisOpts (null = pas besoin d'analyse),
//   startGame({ color })  — appelé une fois en début de partie
//   choose({ state, legal, color, analysis, emit, signal }) → { move, thinking, confidence, source }
export function createPlayer(spec, { host, searchMs = DEFAULT_SEARCH_MS, useMemory = true } = {}) {
  const p = parsePlayerSpec(spec)

  if (p.kind === 'random') {
    return {
      ...p,
      analysisOpts: null,
      startGame() {},
      async choose({ legal }) {
        return { move: legal[Math.floor(Math.random() * legal.length)], thinking: '', confidence: 'low', source: 'random' }
      },
    }
  }

  if (p.kind === 'engine') {
    return {
      ...p,
      analysisOpts: { depth: p.depth, timeMs: Math.max(searchMs, 200) * (p.depth > DEFAULT_DEPTH ? 3 : 1) },
      startGame() {},
      async choose({ analysis }) {
        // Tirage parmi les coups à égalité stricte : des parties répétées restent variées
        const top = analysis.ranked[0].score
        const ties = analysis.ranked.filter(r => r.score === top && r.bound === 'exact')
        const best = ties.length ? ties[Math.floor(Math.random() * ties.length)] : analysis.ranked[0]
        return {
          move: best.move,
          thinking: best.line.length > 1 ? `suite calculée : ${best.line.join(' ')}` : '',
          confidence: 'high',
          source: 'engine',
        }
      },
    }
  }

  if (p.kind === 'human') return createHumanPlayer(p, searchMs)

  // LLM
  let system = ''
  return {
    ...p,
    analysisOpts: { depth: DEFAULT_DEPTH, timeMs: searchMs },
    startGame({ color }) {
      // Les leçons ne changent pas pendant une partie : prompt système calculé une fois
      const lessons = useMemory ? formatLessonsForPrompt({ model: p.memoryKey, color, lang: p.lang }) : ''
      system = systemPrompt(color, lessons, p.lang)
    },
    async choose({ state, legal, color, analysis, signal }) {
      // Coup unique (prise forcée) : inutile d'interroger le modèle
      if (legal.length === 1) return { move: legal[0], thinking: '', confidence: 'high', source: 'forced' }
      if (!system) this.startGame({ color })
      return chooseMove({ model: p.model, host, state, legal, analysis, system, signal, lang: p.lang })
    },
  }
}

// Joueur humain : la partie attend qu'un coup soit soumis via submit().
function createHumanPlayer(p, searchMs) {
  let pending = null
  return {
    ...p,
    // L'analyse sert à afficher l'avis du moteur après coup (et aux statistiques)
    analysisOpts: { depth: DEFAULT_DEPTH, timeMs: searchMs },
    startGame() {},
    get waiting() { return pending !== null },
    choose({ legal, color, emit, signal }) {
      emit('awaiting-human', {
        color,
        moves: legal.map(m => ({
          notation: moveNotation(m),
          path: m.path.map(([r, c]) => rcToNum(r, c)),
          captured: m.captured.map(([r, c]) => rcToNum(r, c)),
        })),
      })
      return new Promise((resolve, reject) => {
        const onAbort = () => { pending = null; reject(new Error('partie interrompue')) }
        signal?.addEventListener('abort', onAbort, { once: true })
        pending = { legal, resolve: v => { signal?.removeEventListener('abort', onAbort); pending = null; resolve(v) } }
      })
    },
    // Renvoie null si le coup est accepté, sinon un message d'erreur
    submit(notation) {
      if (!pending) return 'ce n\'est pas à vous de jouer'
      const move = pending.legal.find(m => moveNotation(m) === notation)
      if (!move) return `coup illégal : ${notation}`
      pending.resolve({ move, thinking: '', confidence: 'high', source: 'human' })
      return null
    },
  }
}
