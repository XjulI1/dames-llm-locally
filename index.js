// Mode terminal : une partie entre deux joueurs (agent LLM, moteur ou hasard).
import chalk from 'chalk'
import path from 'path'
import { fileURLToPath } from 'url'
import { renderBoard, stateFromBoard } from './engine.js'
import { createPlayer } from './players.js'
import { playGame, recordAndReflect } from './match.js'
import { appendPDN } from './pdn.js'

const __dirname = path.dirname(fileURLToPath(import.meta.url))

const CONFIG = {
  white: process.env.WHITE || process.env.WHITE_MODEL || 'llama3.2:3b',
  black: process.env.BLACK || process.env.BLACK_MODEL || 'qwen2.5:3b',
  host: process.env.OLLAMA_HOST || undefined,
  searchMs: Number(process.env.SEARCH_MS) || 1000,
  reflect: process.env.REFLECT !== '0',
  fen: process.env.FEN || null,
}

const h = t => chalk.bold.cyan(`\n═══ ${t} ═══`)

async function main() {
  if (CONFIG.white === 'human' || CONFIG.black === 'human') {
    throw new Error('le joueur "human" n\'est disponible que dans l\'interface web (npm run web)')
  }
  const white = createPlayer(CONFIG.white, CONFIG)
  const black = createPlayer(CONFIG.black, CONFIG)

  console.log(h('Dames internationales — duel'))
  console.log(`Blancs : ${chalk.green(white.label)}`)
  console.log(`Noirs  : ${chalk.red(black.label)}`)

  const controller = new AbortController()
  process.on('SIGINT', () => { console.log(chalk.yellow('\nInterruption…')); controller.abort() })

  let board = null
  const emit = (type, d) => {
    switch (type) {
      case 'state':
        board = d.board
        break
      case 'thinking':
        console.log(h(`${d.color === 'w' ? 'Blancs' : 'Noirs'} (${d.player})`))
        console.log(renderBoard(stateFromBoard(board, d.color)))
        break
      case 'agent-step':
        if (d.kind === 'tool') console.log(chalk.cyan('  ⟳ demande ses coups légaux à l\'arbitre'))
        else if (d.kind === 'illegal') console.log(chalk.yellow(`  ✗ ${d.move} refusé : ${d.reason}`))
        else if (d.kind === 'invalid') console.log(chalk.yellow('  ✗ réponse illisible'))
        else if (d.kind === 'preview') console.log(chalk.cyan(`  👁 aperçu ${d.move} : ${d.refused ? `impossible (${d.refused})` : d.lost ? `l'adversaire prendrait ${d.lost} pièce(s)` : 'aucune prise adverse'}`))
        break
      case 'move': {
        const tag = d.color === 'w' ? chalk.green('o') : chalk.red('x')
        const src = d.source === 'fallback' ? chalk.red(' [hasard : aucun coup légal proposé]') : ''
        // Note de l'observateur caché (affichée au spectateur, jamais à l'agent)
        const loss = d.evalLoss >= 100 ? chalk.red(' ??') : d.evalLoss >= 40 ? chalk.yellow(' ?') : ''
        const obs = d.evalLoss >= 40 && d.best ? chalk.gray(` (observateur : ${d.best})`) : ''
        console.log(`${tag} ${chalk.bold(d.notation)}${loss} (${d.time}s)${src}${obs}`)
        if (d.thinking) console.log(chalk.gray(`  → « ${d.thinking} »`))
        if (d.notebook) console.log(chalk.gray(`  carnet : ${d.notebook}`))
        break
      }
      case 'reflecting':
        console.log(chalk.gray(`Réflexion post-partie de ${d.player}…`))
        break
      case 'lesson': {
        const side = d.color === 'w' ? chalk.green('Blancs') : chalk.red('Noirs')
        const again = d.reinforced ? chalk.gray(` (déjà connue, renforcée ×${d.reinforced})`) : ''
        const ex = d.example ? chalk.gray(` — tirée de : ${d.example}`) : ''
        console.log(`${side} (${d.result}) : « ${d.lesson} »${ex}${again}`)
        break
      }
    }
  }

  const game = await playGame({ white, black, emit, signal: controller.signal, startFEN: CONFIG.fen })

  console.log(h('Partie terminée'))
  console.log(renderBoard(game.finalState))
  const st = game.status
  if (st.winner) console.log(`Victoire des ${st.winner === 'w' ? chalk.green('Blancs') : chalk.red('Noirs')} (${st.reason}).`)
  else console.log(`Nulle : ${st.reason}.`)
  const m = game.finalState.counts
  console.log(chalk.gray(`Matériel final : Blancs ${m.wp}p + ${m.wk}D, Noirs ${m.bp}p + ${m.bk}D`))

  if (!st.aborted) {
    if (CONFIG.reflect) console.log(h('Réflexions post-partie'))
    await recordAndReflect(game, { white, black }, { reflect: CONFIG.reflect, emit, signal: controller.signal })
    const file = path.join(__dirname, 'games', 'parties.pdn')
    appendPDN(file, game)
    console.log(chalk.gray(`\nPartie ajoutée à ${path.relative(process.cwd(), file)}`))
  }

  console.log(h('Notation de la partie'))
  const lines = []
  for (let i = 0; i < game.history.length; i += 2) {
    const w = game.history[i], b = game.history[i + 1]
    lines.push(`${w.moveNumber}. ${w.pdn}${b ? '  ' + b.pdn : ''}`)
  }
  console.log(lines.join('\n'))
}

main().catch(e => { console.error(chalk.red('Erreur :'), e.message); process.exit(1) })
