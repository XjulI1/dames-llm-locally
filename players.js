// Types de joueurs, tous interchangeables dans la boucle de partie :
//   llm:<modèle>[@en|@fr]  (ou <modèle>) — agent autonome : règles + plateau + carnet + mémoire
//   engine[:N]             — moteur alpha-beta, profondeur N (défaut 6) : adversaire de référence
//   random                 — coup légal au hasard (référence basse)
//   human                  — coups saisis depuis l'interface web
//
// Chaque joueur expose :
//   label, kind
//   analysisOpts  → si présent, la boucle calcule l'avis du moteur sur ses coups.
//                   Pour un agent, c'est un OBSERVATEUR CACHÉ : statistiques seulement,
//                   jamais transmis à l'agent.
//   usesAnalysis  → la boucle lui transmet cette analyse (seul le joueur "engine")
//   startGame({ color }), choose({ state, legal, color, history, analysis, emit, signal })
import { moveNotation, rcToNum } from './engine.js'
import { playTurn, ollamaChat, systemPrompt } from './agent.js'
import { formatMemoryForPrompt } from './memory.js'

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
    // Le suffixe n'apparaît que s'il a été demandé (lisibilité des A/B)
    label: `llm:${model}${langMatch ? '@' + lang : ''}`,
    // Clé mémoire : leçons et bilans séparés par langue
    memoryKey: lang === 'en' ? `${model}@en` : model,
  }
}

// `chatFactory(signal)` remplace l'appel à Ollama (tests, autres fournisseurs)
export function createPlayer(spec, { host, searchMs = DEFAULT_SEARCH_MS, useMemory = true, observe = true, chatFactory = null } = {}) {
  const p = parsePlayerSpec(spec)
  const observerOpts = { depth: DEFAULT_DEPTH, timeMs: searchMs }

  if (p.kind === 'random') {
    return {
      ...p, usesAnalysis: false, analysisOpts: null,
      startGame() {},
      async choose({ legal }) {
        return { move: legal[Math.floor(Math.random() * legal.length)], thinking: '', source: 'random' }
      },
    }
  }

  if (p.kind === 'engine') {
    return {
      ...p, usesAnalysis: true,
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
          source: 'engine',
        }
      },
    }
  }

  if (p.kind === 'human') return createHumanPlayer(p, observerOpts)

  // Agent LLM autonome : son carnet vit le temps d'une partie
  let system = ''
  let notebook = ''
  return {
    ...p, usesAnalysis: false, analysisOpts: observe ? observerOpts : null,
    get notebook() { return notebook },
    startGame({ color }) {
      notebook = ''
      const memory = useMemory ? formatMemoryForPrompt({ model: p.memoryKey, lang: p.lang }) : ''
      system = systemPrompt(color, memory, p.lang)
    },
    async choose({ state, legal, color, history, emit, signal }) {
      if (!system) this.startGame({ color })
      const result = await playTurn({
        chat: this.chat(signal),
        system, lang: p.lang, state, legal, history, notebook, color, signal, host,
        onStep: (kind, detail) => emit('agent-step', { color, kind, ...detail }),
      })
      notebook = result.notebook
      return result
    },
    chat(signal) { return chatFactory ? chatFactory(signal) : ollamaChat({ model: p.model, host, signal }) },
  }
}

// Joueur humain : la partie attend qu'un coup soit soumis via submit().
function createHumanPlayer(p, observerOpts) {
  let pending = null
  return {
    ...p, usesAnalysis: false, analysisOpts: observerOpts,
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
      pending.resolve({ move, thinking: '', source: 'human' })
      return null
    },
  }
}
