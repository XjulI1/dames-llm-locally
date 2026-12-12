// Export PDN (Portable Draughts Notation) d'une partie jouée par match.js
import fs from 'fs'
import path from 'path'

const RESULT = { w: '2-0', b: '0-2', draw: '1-1', unknown: '*' }

export function gameToPDN(game, { event = 'Dames LLM', round = null, date = new Date() } = {}) {
  const d = `${date.getFullYear()}.${String(date.getMonth() + 1).padStart(2, '0')}.${String(date.getDate()).padStart(2, '0')}`
  const res = game.status.aborted ? RESULT.unknown
    : game.status.winner ? RESULT[game.status.winner] : RESULT.draw
  const initialFEN = 'W:W31,32,33,34,35,36,37,38,39,40,41,42,43,44,45,46,47,48,49,50:B1,2,3,4,5,6,7,8,9,10,11,12,13,14,15,16,17,18,19,20'

  const tags = [
    ['Event', event],
    ['Date', d],
    ...(round !== null ? [['Round', String(round)]] : []),
    ['White', game.white],
    ['Black', game.black],
    ['Result', res],
    ['GameType', '20'],
    ...(game.startFEN !== initialFEN ? [['FEN', game.startFEN]] : []),
    ['Termination', game.status.reason],
  ]

  // Corps : "1. 32-28 19-23 2. ..." avec commentaires { } pour les écarts au moteur
  const tokens = []
  for (const h of game.history) {
    if (h.color === 'w') tokens.push(`${h.moveNumber}.`)
    else if (tokens.length === 0) tokens.push(`${h.moveNumber}...`)
    let t = h.pdn
    if (h.evalLoss >= 100) t += '??'
    else if (h.evalLoss >= 40) t += '?'
    tokens.push(t)
    if (h.evalLoss >= 40 && h.best) tokens.push(`{moteur : ${h.best}}`)
  }
  tokens.push(res)

  // Retour à la ligne vers 80 colonnes
  const lines = []
  let line = ''
  for (const t of tokens) {
    if (line && line.length + 1 + t.length > 80) { lines.push(line); line = t }
    else line = line ? `${line} ${t}` : t
  }
  if (line) lines.push(line)

  return tags.map(([k, v]) => `[${k} "${String(v).replace(/"/g, "'")}"]`).join('\n') + '\n\n' + lines.join('\n') + '\n'
}

export function appendPDN(file, game, opts) {
  fs.mkdirSync(path.dirname(file), { recursive: true })
  fs.appendFileSync(file, gameToPDN(game, opts) + '\n')
}
