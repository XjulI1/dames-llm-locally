// Serveur HTTP + Server-Sent Events.
//   GET  /                     interface web
//   GET  /api/players          joueurs disponibles (modèles Ollama installés + joueurs intégrés)
//   GET  /stream?white=&black= lance une partie et diffuse ses événements
//   POST /api/control          {action: "pause" | "resume" | "step" | "stop"}
//   POST /api/move             {notation} — coup d'un joueur humain
// Une seule partie à la fois : en lancer une nouvelle interrompt la précédente,
// et fermer l'onglet interrompt la partie en cours.
import http from 'http'
import fs from 'fs'
import path from 'path'
import { fileURLToPath } from 'url'
import { createPlayer, parsePlayerSpec } from './players.js'
import { playGame, recordAndReflect, GameControl } from './match.js'
import { listModels } from './agent.js'
import { appendPDN } from './pdn.js'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const PORT = Number(process.env.PORT) || 3000

const CONFIG = {
  white: process.env.WHITE || process.env.WHITE_MODEL || 'llama3.2:3b',
  black: process.env.BLACK || process.env.BLACK_MODEL || 'qwen2.5:3b',
  host: process.env.OLLAMA_HOST || undefined,
  searchMs: Number(process.env.SEARCH_MS) || 1000,
  reflect: process.env.REFLECT !== '0',
}
const BUILTIN = ['human', 'engine:6', 'engine:4', 'engine:2', 'random']

let current = null // { id, controller, control, players }
let nextId = 1

function send(res, type, data = {}) {
  if (!res.writableEnded) res.write(`data: ${JSON.stringify({ type, ...data })}\n\n`)
}

function json(res, status, data) {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' })
  res.end(JSON.stringify(data))
}

async function readJson(req) {
  let body = ''
  for await (const chunk of req) {
    body += chunk
    if (body.length > 10_000) throw new Error('corps trop long')
  }
  return body ? JSON.parse(body) : {}
}

async function handleStream(req, res, url) {
  const whiteSpec = url.searchParams.get('white') || CONFIG.white
  const blackSpec = url.searchParams.get('black') || CONFIG.black
  const reflect = url.searchParams.has('reflect') ? url.searchParams.get('reflect') !== '0' : CONFIG.reflect

  let white, black
  try {
    white = createPlayer(whiteSpec, CONFIG)
    black = createPlayer(blackSpec, CONFIG)
  } catch (e) {
    json(res, 400, { error: e.message })
    return
  }

  // Interrompt la partie précédente éventuelle
  current?.controller.abort()
  const session = { id: nextId++, controller: new AbortController(), control: new GameControl(), players: { w: white, b: black } }
  current = session
  const { signal } = session.controller

  res.writeHead(200, {
    'Content-Type': 'text/event-stream',
    'Cache-Control': 'no-cache',
    Connection: 'keep-alive',
  })
  // Onglet fermé ou nouvelle partie : on arrête tout (y compris l'appel Ollama en cours)
  res.on('close', () => session.controller.abort())
  const keepAlive = setInterval(() => { if (!res.writableEnded) res.write(': ping\n\n') }, 15000)

  const emit = (type, data) => send(res, type, data)
  try {
    const game = await playGame({ white, black, emit, signal, control: session.control })
    if (!game.status.aborted) {
      appendPDN(path.join(__dirname, 'games', 'parties.pdn'), game)
      await recordAndReflect(game, { white, black }, { host: CONFIG.host, reflect, emit, signal })
    }
  } catch (e) {
    if (!signal.aborted) {
      console.error('Erreur de partie :', e)
      send(res, 'error', { message: e.message })
    }
  } finally {
    clearInterval(keepAlive)
    if (current === session) current = null
    send(res, 'close')
    res.end()
  }
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, `http://${req.headers.host || 'localhost'}`)
  try {
    if (req.method === 'GET' && (url.pathname === '/' || url.pathname === '/index.html')) {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' })
      res.end(fs.readFileSync(path.join(__dirname, 'public', 'index.html')))
      return
    }
    if (req.method === 'GET' && url.pathname === '/api/players') {
      const models = await listModels(CONFIG.host)
      json(res, 200, {
        builtin: BUILTIN,
        // Chaque modèle en français (défaut) et en anglais
        models: models.flatMap(m => [`llm:${m}`, `llm:${m}@en`]),
        defaults: { white: parsePlayerSpec(CONFIG.white).label, black: parsePlayerSpec(CONFIG.black).label },
        ollama: models.length > 0,
      })
      return
    }
    if (req.method === 'GET' && url.pathname === '/stream') {
      await handleStream(req, res, url)
      return
    }
    if (req.method === 'POST' && url.pathname === '/api/control') {
      const { action } = await readJson(req)
      if (!current) return json(res, 409, { error: 'aucune partie en cours' })
      if (action === 'pause') current.control.pause()
      else if (action === 'resume') current.control.resume()
      else if (action === 'step') current.control.step()
      else if (action === 'stop') current.controller.abort()
      else return json(res, 400, { error: `action inconnue : ${action}` })
      return json(res, 200, { ok: true, paused: current?.control.paused ?? false })
    }
    if (req.method === 'POST' && url.pathname === '/api/move') {
      const { notation } = await readJson(req)
      if (!current) return json(res, 409, { error: 'aucune partie en cours' })
      const human = Object.values(current.players).find(p => p.kind === 'human' && p.waiting)
      if (!human) return json(res, 409, { error: 'aucun joueur humain n\'attend de coup' })
      const err = human.submit(String(notation || ''))
      return err ? json(res, 400, { error: err }) : json(res, 200, { ok: true })
    }
    res.writeHead(404)
    res.end('Not found')
  } catch (e) {
    if (!res.headersSent) json(res, 400, { error: e.message })
  }
})

server.listen(PORT, () => {
  console.log(`\n  Dames LLM — interface web`)
  console.log(`  Blancs par défaut : ${CONFIG.white}`)
  console.log(`  Noirs par défaut  : ${CONFIG.black}`)
  console.log(`  Mémoire : ${CONFIG.reflect ? 'activée' : 'désactivée'}`)
  console.log(`  → http://localhost:${PORT}\n`)
})
