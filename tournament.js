// Tournoi : enchaîne des parties entre plusieurs joueurs (toutes rondes,
// couleurs alternées) et mesure ce que chacun vaut vraiment.
//
//   node tournament.js --players llm:qwen2.5:3b,engine:6,random --games 4
//
// Options :
//   --players a,b,c     joueurs (llm:<modèle> | <modèle> | engine[:N] | random)
//   --games N           parties par paire (couleurs alternées), défaut 2
//   --vs JOUEUR         mode « gauntlet » : chaque joueur n'affronte que cette référence
//                       (ex. A/B de langue : --players llm:m@fr,llm:m@en --vs engine:6)
//   --max-moves N       coups max par partie, défaut 150
//   --search-ms N       budget de recherche par coup en ms, défaut 500
//   --no-reflect        pas de leçon post-partie
//   --no-memory         ne pas injecter les leçons dans les prompts (pour mesurer leur effet)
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

function emptyRow(label) {
  return { label, games: 0, wins: 0, draws: 0, losses: 0, points: 0, plies: 0,
    moves: 0, fallbacks: 0, deviations: 0, evalLossSum: 0, blunders: 0,
    llmCalls: 0, retries: 0, llmTime: 0 }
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
    row.plies += game.history.filter(h => h.color === color).length
    for (const k of ['moves', 'fallbacks', 'deviations', 'evalLossSum', 'blunders', 'llmCalls', 'retries', 'llmTime']) row[k] += st[k] || 0
  }
}

// Écart Elo estimé à partir du score moyen (borné pour éviter ±∞)
export function eloDiff(points, games) {
  if (games === 0) return 0
  const p = Math.min(0.99, Math.max(0.01, points / (2 * games)))
  return Math.round(-400 * Math.log10(1 / p - 1)) || 0
}

export function formatTable(table) {
  const rows = Object.values(table).sort((a, b) => b.points / b.games - a.points / a.games)
  const pct = (a, b) => b ? `${Math.round(100 * a / b)}%` : '—'
  const head = ['Joueur', 'Parties', 'V', 'N', 'D', 'Score', 'Elo±', 'Fallback', 'Réessais', 's/coup', 'Écart moteur', 'Perte/écart', 'Gaffes/partie']
  const body = rows.map(r => [
    r.label, r.games, r.wins, r.draws, r.losses,
    pct(r.points, 2 * r.games),
    (d => (d > 0 ? '+' : '') + d)(eloDiff(r.points, r.games)),
    r.label.startsWith('llm:') ? pct(r.fallbacks, r.plies) : '—',
    r.llmCalls ? pct(r.retries, r.llmCalls) : '—',
    r.llmCalls ? (r.llmTime / r.llmCalls).toFixed(1) : '—',
    r.moves ? pct(r.deviations, r.moves) : '—',
    r.deviations ? Math.round(r.evalLossSum / r.deviations) : '—',
    r.moves ? (r.blunders / r.games).toFixed(1) : '—',
  ].map(String))
  const widths = head.map((h, i) => Math.max(h.length, ...body.map(r => r[i].length)))
  const fmt = r => r.map((c, i) => i === 0 ? c.padEnd(widths[i]) : c.padStart(widths[i])).join('  ')
  return [fmt(head), widths.map(w => '─'.repeat(w)).join('  '), ...body.map(fmt)].join('\n')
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

    await recordAndReflect(game, { white, black }, { host, reflect: opts.reflect, signal: controller.signal })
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
Réessais : appels supplémentaires dus à une réponse invalide, rapportés aux coups demandés au LLM.
s/coup : temps moyen par coup demandé au LLM (analyse moteur comprise).
Écart moteur : coups non forcés où le joueur n'a pas joué le premier choix de la recherche.
Perte/écart : coût moyen d'un écart (100 = 1 pion). Gaffe : coup coûtant ≥ 1 pion.`))
  fs.writeFileSync(out.replace(/\.pdn$/, '') + '.json', JSON.stringify({ opts, table, games }, null, 2))
  console.log(chalk.gray(`\nParties : ${path.relative(process.cwd(), out)} (+ .json)`))
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  main().catch(e => { console.error(chalk.red('Erreur :'), e.message); process.exit(1) })
}
