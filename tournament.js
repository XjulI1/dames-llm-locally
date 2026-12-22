// Tournoi : enchaîne des parties entre plusieurs joueurs (toutes rondes,
// couleurs alternées) et mesure ce que chacun vaut vraiment, et si les agents
// progressent d'une partie à l'autre grâce à leur mémoire.
//
//   node tournament.js --players llm:qwen2.5:3b,engine:6,random --games 4
//
// Options :
//   --players a,b,c     joueurs (llm:<modèle> | <modèle> | engine[:N] | random)
//   --games N           parties par paire (couleurs alternées), défaut 2
//   --vs JOUEUR         mode « gauntlet » : chaque joueur n'affronte que cette référence
//                       (ex. : --players llm:gemma3:4b,llm:qwen3.5:4b --vs random)
//   --max-moves N       coups max par partie, défaut 150
//   --search-ms N       budget de recherche par coup en ms, défaut 500
//   --no-reflect        pas de leçon post-partie
//   --no-memory         ne pas injecter la mémoire dans les prompts (pour mesurer son effet)
//   --out FICHIER       PDN de sortie (défaut games/tournoi-<date>.pdn, + .json)
import fs from 'fs'
import path from 'path'
import { fileURLToPath } from 'url'
import chalk from 'chalk'
import { createPlayer, parsePlayerSpec } from './players.js'
import { playGame, recordAndReflect, sideStats } from './match.js'
import { appendPDN } from './pdn.js'
import { listModels } from './agent.js'

const __dirname = path.dirname(fileURLToPath(import.meta.url))

export function parseArgs(argv) {
  const opts = {
    players: ['engine:6', 'random'], games: 2, maxMoves: 150, searchMs: 500,
    reflect: true, memory: true, out: null, vs: null,
  }
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]
    const next = () => {
      if (i + 1 >= argv.length) throw new Error(`valeur manquante pour ${a}`)
      return argv[++i]
    }
    if (a === '--players') opts.players = next().split(',').map(s => s.trim()).filter(Boolean)
    else if (a === '--games') opts.games = Number(next())
    else if (a === '--max-moves') opts.maxMoves = Number(next())
    else if (a === '--search-ms') opts.searchMs = Number(next())
    else if (a === '--vs') opts.vs = next().trim()
    else if (a === '--no-reflect') opts.reflect = false
    else if (a === '--no-memory') opts.memory = false
    else if (a === '--out') opts.out = next()
    else if (a === '--help' || a === '-h') opts.help = true
    else throw new Error(`option inconnue : ${a}`)
  }
  if (opts.players.length < (opts.vs ? 1 : 2)) throw new Error('il faut au moins 2 joueurs (--players a,b), ou 1 avec --vs')
  if (!(opts.games >= 1)) throw new Error('--games doit être ≥ 1')
  for (const p of [...opts.players, ...(opts.vs ? [opts.vs] : [])]) {
    if (parsePlayerSpec(p).kind === 'human') throw new Error('"human" n\'est pas disponible en tournoi')
  }
  return opts
}

// Calendrier : chaque paire joue `games` parties, couleurs alternées.
// Avec `vs`, chaque joueur n'affronte que la référence.
export function schedule(players, games, vs = null) {
  const out = []
  if (vs) {
    for (const p of players)
      for (let g = 0; g < games; g++)
        out.push(g % 2 === 0 ? [p, vs] : [vs, p])
    return out
  }
  for (let i = 0; i < players.length; i++)
    for (let j = i + 1; j < players.length; j++)
      for (let g = 0; g < games; g++)
        out.push(g % 2 === 0 ? [players[i], players[j]] : [players[j], players[i]])
  return out
}

const SUMMED = ['turns', 'agentTurns', 'fallbacks', 'illegal', 'invalid', 'toolTurns', 'previewTurns', 'playedPreviewed', 'firstTry', 'agentTime',
  'moves', 'best', 'deviations', 'evalLossSum', 'blunders']

function emptyRow(label) {
  const row = { label, games: 0, wins: 0, draws: 0, losses: 0, points: 0, perGame: [] }
  for (const k of SUMMED) row[k] = 0
  return row
}

export function addToTable(table, game) {
  for (const color of ['w', 'b']) {
    const label = color === 'w' ? game.white : game.black
    const row = table[label] ||= emptyRow(label)
    const st = sideStats(game, color)
    row.games++
    if (st.result === 'win') { row.wins++; row.points += 2 }
    else if (st.result === 'draw') { row.draws++; row.points += 1 }
    else row.losses++
    for (const k of SUMMED) row[k] += st[k] || 0
    row.perGame.push(st)
  }
}

// Écart Elo estimé à partir du score moyen (borné pour éviter ±∞)
export function eloDiff(points, games) {
  if (games === 0) return 0
  const p = Math.min(0.99, Math.max(0.01, points / (2 * games)))
  return Math.round(-400 * Math.log10(1 / p - 1)) || 0
}

const pct = (a, b) => b ? `${Math.round(100 * a / b)}%` : '—'

export function formatTable(table) {
  const rows = Object.values(table).sort((a, b) => b.points / b.games - a.points / a.games)
  const head = ['Joueur', 'Parties', 'V', 'N', 'D', 'Score', 'Elo±',
    '1er essai', 'Illégaux/tour', 'Outil', 'Aperçu', 'Vérifié', 'Hasard', 's/coup',
    'Meilleur coup*', 'Perte moy.*', 'Gaffes/partie*']
  const body = rows.map(r => {
    const agent = r.agentTurns > 0
    return [
      r.label, r.games, r.wins, r.draws, r.losses,
      pct(r.points, 2 * r.games),
      (d => (d > 0 ? '+' : '') + d)(eloDiff(r.points, r.games)),
      agent ? pct(r.firstTry, r.agentTurns) : '—',
      agent ? (r.illegal / r.agentTurns).toFixed(2) : '—',
      agent ? pct(r.toolTurns, r.agentTurns) : '—',
      agent ? pct(r.previewTurns, r.agentTurns) : '—',
      agent ? pct(r.playedPreviewed, r.agentTurns) : '—',
      agent ? pct(r.fallbacks, r.agentTurns) : '—',
      agent ? (r.agentTime / r.agentTurns).toFixed(1) : '—',
      r.moves && !r.label.startsWith('engine') ? pct(r.best, r.moves) : '—',
      r.moves && !r.label.startsWith('engine') ? Math.round(r.evalLossSum / r.moves) : '—',
      r.moves && !r.label.startsWith('engine') ? (r.blunders / r.games).toFixed(1) : '—',
    ].map(String)
  })
  const widths = head.map((h, i) => Math.max(h.length, ...body.map(r => r[i].length)))
  const fmt = r => r.map((c, i) => i === 0 ? c.padEnd(widths[i]) : c.padStart(widths[i])).join('  ')
  return [fmt(head), widths.map(w => '─'.repeat(w)).join('  '), ...body.map(fmt)].join('\n')
}

// Progression des agents : première moitié de leurs parties contre seconde moitié
export function formatProgress(table) {
  const lines = []
  for (const r of Object.values(table)) {
    if (r.agentTurns === 0 || r.perGame.length < 2) continue
    const half = Math.floor(r.perGame.length / 2)
    const sum = (games, k) => games.reduce((s, g) => s + (g[k] || 0), 0)
    const describe = games => {
      const turns = sum(games, 'agentTurns'), moves = sum(games, 'moves')
      return `illégaux/tour ${turns ? (sum(games, 'illegal') / turns).toFixed(2) : '—'}, ` +
        `vérifié ${pct(sum(games, 'playedPreviewed'), turns)}, ` +
        `meilleur coup ${pct(sum(games, 'best'), moves)}, ` +
        `gaffes/partie ${(sum(games, 'blunders') / games.length).toFixed(1)}, ` +
        `score ${pct(games.filter(g => g.result === 'win').length * 2 + games.filter(g => g.result === 'draw').length, 2 * games.length)}`
    }
    lines.push(`${r.label}\n  parties 1-${half}      : ${describe(r.perGame.slice(0, half))}\n` +
      `  parties ${half + 1}-${r.perGame.length}${' '.repeat(Math.max(0, 5 - String(r.perGame.length).length))} : ${describe(r.perGame.slice(half))}`)
  }
  return lines.join('\n')
}

async function main() {
  const opts = parseArgs(process.argv.slice(2))
  if (opts.help) {
    console.log(fs.readFileSync(fileURLToPath(import.meta.url), 'utf8').split('\n').filter(l => l.startsWith('//')).map(l => l.slice(3)).join('\n'))
    return
  }
  const host = process.env.OLLAMA_HOST || undefined

  // Vérification préalable : Ollama joignable et modèles installés
  const needed = [...new Set([...opts.players, ...(opts.vs ? [opts.vs] : [])]
    .map(parsePlayerSpec).filter(p => p.kind === 'llm').map(p => p.model))]
  if (needed.length > 0) {
    const installed = await listModels(host)
    if (installed.length === 0) throw new Error('Ollama injoignable ou aucun modèle installé : lancez Ollama puis réessayez.')
    const missing = needed.filter(m => !installed.includes(m) && !installed.includes(`${m}:latest`))
    if (missing.length) throw new Error(`modèle(s) non installé(s) : ${missing.join(', ')} (ollama pull <modèle>)`)
  }
  const stamp = new Date().toISOString().replace(/[:T]/g, '-').slice(0, 19)
  const out = opts.out || path.join(__dirname, 'games', `tournoi-${stamp}.pdn`)
  const plan = schedule(opts.players, opts.games, opts.vs)

  console.log(chalk.bold.cyan(`Tournoi : ${opts.players.join(' · ')}${opts.vs ? ` contre ${opts.vs}` : ''} — ${plan.length} parties`))
  console.log(chalk.gray(`recherche ${opts.searchMs} ms/coup, ${opts.maxMoves} coups max, ` +
    `réflexion ${opts.reflect ? 'oui' : 'non'}, mémoire ${opts.memory ? 'oui' : 'non'}\n`))

  const controller = new AbortController()
  process.on('SIGINT', () => { console.log(chalk.yellow('\nInterruption : fin après la partie en cours…')); controller.abort() })

  const table = {}
  const games = []
  for (let i = 0; i < plan.length; i++) {
    if (controller.signal.aborted) break
    const [ws, bs] = plan[i]
    const playerOpts = { host, searchMs: opts.searchMs, useMemory: opts.memory }
    const white = createPlayer(ws, playerOpts)
    const black = createPlayer(bs, playerOpts)
    const t0 = Date.now()
    process.stdout.write(`${String(i + 1).padStart(3)}/${plan.length}  ${white.label} – ${black.label}  `)

    let plies = 0
    let game
    try {
      game = await playGame({
        white, black, maxMoves: opts.maxMoves, signal: controller.signal,
        emit: type => { if (type === 'move' && ++plies % 10 === 0) process.stdout.write('.') },
      })
    } catch (e) {
      // Partie inexploitable (Ollama tombé…) : on l'écarte et on arrête proprement
      console.log(chalk.red(` abandonnée : ${e.message}`))
      console.log(chalk.yellow('Tournoi arrêté : les parties terminées restent comptées ci-dessous.'))
      break
    }
    if (game.status.aborted) { console.log(chalk.yellow(' interrompue')); break }

    await recordAndReflect(game, { white, black }, { reflect: opts.reflect, signal: controller.signal })
    addToTable(table, game)
    appendPDN(out, game, { event: 'Tournoi Dames LLM', round: i + 1 })
    games.push({
      round: i + 1, white: game.white, black: game.black, status: game.status,
      plies: game.history.length, stats: { w: sideStats(game, 'w'), b: sideStats(game, 'b') },
    })

    const res = game.status.winner === 'w' ? chalk.green('1-0') : game.status.winner === 'b' ? chalk.red('0-1') : chalk.yellow('½-½')
    console.log(` ${res}  ${game.history.length} demi-coups, ${((Date.now() - t0) / 1000).toFixed(0)} s — ${game.status.reason}`)
  }

  if (games.length === 0) return
  console.log('\n' + formatTable(table))
  console.log(chalk.gray(`
Score : points FMJD (victoire 2, nulle 1). Elo± : écart estimé contre le reste du plateau.
Agents — 1er essai : tours joués sans aucun refus de l'arbitre. Illégaux/tour : coups refusés par tour.
Outil : tours où l'agent a demandé ses coups légaux. Aperçu : tours où il a vérifié au moins un coup
avant de jouer ; Vérifié : tours où le coup joué avait été vérifié. Hasard : l'arbitre a dû jouer au hasard.
* Notes de l'observateur caché (moteur), jamais montrées aux agents : part des coups égaux au
  meilleur coup, perte moyenne par coup (100 = 1 pion), gaffes (coup coûtant ≥ 1 pion).`))
  const progress = formatProgress(table)
  if (progress) console.log('\n' + chalk.bold('Progression des agents au fil des parties') + '\n' + progress)
  fs.writeFileSync(out.replace(/\.pdn$/, '') + '.json', JSON.stringify({ opts, table, games }, null, 2))
  console.log(chalk.gray(`\nParties : ${path.relative(process.cwd(), out)} (+ .json)`))
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  main().catch(e => { console.error(chalk.red('Erreur :'), e.message); process.exit(1) })
}
