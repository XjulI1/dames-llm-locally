// Moteur de dames internationales (10x10, règles FMJD)
// Représentation : grille 10x10, (r=0 en haut, c=0 à gauche).
// Cases jouables = cases sombres = (r+c) % 2 === 1 (a1, en bas à gauche, est jouable).
// Numérotation FMJD 1-50 : case 1 = (0,1) = b10, case 46 = (9,0) = a1, lecture gauche->droite, haut->bas.

export const EMPTY = '.'
export const WHITE = 'w'   // pion blanc
export const BLACK = 'b'   // pion noir
export const WKING = 'W'   // dame blanche
export const BKING = 'B'   // dame noire

export const isWhite = p => p === WHITE || p === WKING
export const isBlack = p => p === BLACK || p === BKING
export const isKing  = p => p === WKING || p === BKING
export const ownerOf = p => (isWhite(p) ? 'w' : isBlack(p) ? 'b' : null)
const isDark = (r, c) => (r + c) % 2 === 1
const DIRS = [[-1, -1], [-1, 1], [1, -1], [1, 1]]

// Limites des règles de nulle FMJD
export const NO_PROGRESS_LIMIT = 50   // 25 coups (50 demi-coups) de dames seules sans prise
export const REPETITION_LIMIT = 3     // même position, même trait, 3 fois

// ===== Construction d'états =====

export function countPieces(board) {
  let wp = 0, wk = 0, bp = 0, bk = 0
  for (const row of board) for (const p of row) {
    if (p === WHITE) wp++
    else if (p === WKING) wk++
    else if (p === BLACK) bp++
    else if (p === BKING) bk++
  }
  return { wp, wk, bp, bk }
}

export function stateFromBoard(board, turn = 'w', extra = {}) {
  return {
    board,
    turn,
    plyNoProgress: 0,
    moveNumber: 1,
    counts: countPieces(board),
    endgamePly: 0,
    ...extra,
  }
}

export function initialPosition() {
  const board = Array.from({ length: 10 }, () => Array(10).fill(EMPTY))
  for (let r = 0; r < 4; r++)
    for (let c = 0; c < 10; c++)
      if (isDark(r, c)) board[r][c] = BLACK
  for (let r = 6; r < 10; r++)
    for (let c = 0; c < 10; c++)
      if (isDark(r, c)) board[r][c] = WHITE
  return stateFromBoard(board, 'w')
}

// (r, c) -> numéro FMJD (1..50)
export function rcToNum(r, c) {
  if (!isDark(r, c)) return null
  const idx = Math.floor(c / 2)
  return r * 5 + idx + 1
}

export function numToRc(n) {
  const r = Math.floor((n - 1) / 5)
  const idx = (n - 1) % 5
  const c = r % 2 === 0 ? idx * 2 + 1 : idx * 2
  return [r, c]
}

// ===== FEN (format PDN) : "W:W31,32,K45:B1,2,K7" =====

export function parseFEN(fen) {
  const board = Array.from({ length: 10 }, () => Array(10).fill(EMPTY))
  const parts = fen.trim().replace(/\.$/, '').split(':')
  const turn = parts[0].toUpperCase() === 'B' ? 'b' : 'w'
  for (const part of parts.slice(1)) {
    const side = part[0].toUpperCase()
    const list = part.slice(1).split(',').map(s => s.trim()).filter(Boolean)
    for (const tok of list) {
      const king = tok[0].toUpperCase() === 'K'
      const num = Number(king ? tok.slice(1) : tok)
      if (!(num >= 1 && num <= 50)) throw new Error(`FEN invalide : case "${tok}"`)
      const [r, c] = numToRc(num)
      board[r][c] = side === 'W' ? (king ? WKING : WHITE) : (king ? BKING : BLACK)
    }
  }
  return stateFromBoard(board, turn)
}

export function toFEN(state) {
  const w = [], b = []
  for (let n = 1; n <= 50; n++) {
    const [r, c] = numToRc(n)
    const p = state.board[r][c]
    if (p === WHITE) w.push(String(n))
    else if (p === WKING) w.push('K' + n)
    else if (p === BLACK) b.push(String(n))
    else if (p === BKING) b.push('K' + n)
  }
  return `${state.turn === 'w' ? 'W' : 'B'}:W${w.join(',')}:B${b.join(',')}`
}

// Clé de position (pour la détection des répétitions)
export function positionKey(state) {
  let s = state.turn
  for (const row of state.board) s += row.join('')
  return s
}

// ===== Génération des coups =====

// Trouve toutes les séquences de prise depuis (r0, c0).
// Règles FMJD : pions peuvent prendre en arrière, dames volantes, une pièce
// ne peut être sautée qu'une fois, et les pièces prises ne sont retirées
// qu'à la fin de la rafle (elles bloquent le passage — « coup turc »).
function findCaptures(board, r0, c0, piece) {
  const sequences = []
  const king = isKing(piece)
  const own = ownerOf(piece)

  // La pièce « quitte » sa case le temps du calcul (une dame peut repasser dessus).
  board[r0][c0] = EMPTY

  function recurse(r, c, captured, path) {
    let extended = false
    const isCap = (rr, cc) => captured.some(([a, b]) => a === rr && b === cc)

    for (const [dr, dc] of DIRS) {
      if (king) {
        let i = 1
        while (true) {
          const tr = r + dr * i, tc = c + dc * i
          if (tr < 0 || tr > 9 || tc < 0 || tc > 9) break
          if (board[tr][tc] === EMPTY) { i++; continue }
          if (ownerOf(board[tr][tc]) === own) break
          if (isCap(tr, tc)) break
          let j = i + 1
          while (true) {
            const lr = r + dr * j, lc = c + dc * j
            if (lr < 0 || lr > 9 || lc < 0 || lc > 9) break
            if (board[lr][lc] !== EMPTY) break // pièces prises non retirées : elles bloquent
            extended = true
            recurse(lr, lc, [...captured, [tr, tc]], [...path, [lr, lc]])
            j++
          }
          break // une seule pièce par direction
        }
      } else {
        const tr = r + dr, tc = c + dc
        const lr = r + 2 * dr, lc = c + 2 * dc
        if (lr < 0 || lr > 9 || lc < 0 || lc > 9) continue
        if (board[tr][tc] === EMPTY || ownerOf(board[tr][tc]) === own) continue
        if (isCap(tr, tc)) continue
        if (board[lr][lc] !== EMPTY) continue
        extended = true
        recurse(lr, lc, [...captured, [tr, tc]], [...path, [lr, lc]])
      }
    }

    if (!extended && captured.length > 0) sequences.push({ path, captured })
  }

  try {
    recurse(r0, c0, [], [[r0, c0]])
  } finally {
    board[r0][c0] = piece
  }
  return sequences
}

// Deux rafles qui partent et arrivent sur les mêmes cases en prenant les
// mêmes pièces sont un seul et même coup (FMJD) : on dédoublonne.
function captureKey(m) {
  const [fr, fc] = m.path[0]
  const [tr, tc] = m.path[m.path.length - 1]
  const caps = m.captured.map(([r, c]) => rcToNum(r, c)).sort((a, b) => a - b)
  return `${rcToNum(fr, fc)}x${rcToNum(tr, tc)}:${caps.join(',')}`
}

export function legalMoves(state) {
  const { board, turn } = state
  let captures = []
  let maxLen = 0
  const quietMoves = []

  for (let r = 0; r < 10; r++) {
    for (let c = (r % 2 === 0 ? 1 : 0); c < 10; c += 2) {
      const p = board[r][c]
      if (p === EMPTY || ownerOf(p) !== turn) continue
      const caps = findCaptures(board, r, c, p)
      for (const s of caps) {
        if (s.captured.length > maxLen) { maxLen = s.captured.length; captures = [s] }
        else if (s.captured.length === maxLen) captures.push(s)
      }
      if (maxLen > 0) continue // inutile de générer les coups simples
      if (isKing(p)) {
        for (const [dr, dc] of DIRS) {
          let i = 1
          while (true) {
            const tr = r + dr * i, tc = c + dc * i
            if (tr < 0 || tr > 9 || tc < 0 || tc > 9) break
            if (board[tr][tc] !== EMPTY) break
            quietMoves.push({ path: [[r, c], [tr, tc]], captured: [] })
            i++
          }
        }
      } else {
        const forward = turn === 'w' ? -1 : 1
        for (const dc of [-1, 1]) {
          const tr = r + forward, tc = c + dc
          if (tr < 0 || tr > 9 || tc < 0 || tc > 9) continue
          if (board[tr][tc] !== EMPTY) continue
          quietMoves.push({ path: [[r, c], [tr, tc]], captured: [] })
        }
      }
    }
  }

  if (maxLen > 0) {
    // Prise majoritaire : seules les rafles les plus longues sont légales
    const seen = new Set()
    return captures.filter(m => {
      const k = captureKey(m)
      if (seen.has(k)) return false
      seen.add(k)
      return true
    })
  }
  return quietMoves
}

// ===== Règle des finales (FMJD art. 6.3 / 6.4) =====
// Un camp n'a plus qu'une dame seule ; l'autre a au moins une dame :
//  - 3 pièces contre 1 dame : nulle après 16 coups chacun (32 demi-coups)
//  - 2 pièces ou moins contre 1 dame : nulle après 5 coups chacun (10 demi-coups)
export function endgameLimit(counts) {
  const { wp, wk, bp, bk } = counts
  const lone = (p, k) => p === 0 && k === 1
  let strong = null
  if (lone(bp, bk) && wk >= 1) strong = wp + wk
  else if (lone(wp, wk) && bk >= 1) strong = bp + bk
  if (strong === null) return 0
  if (strong === 3) return 32
  if (strong <= 2) return 10
  return 0
}

export function applyMove(state, move) {
  const newBoard = state.board.map(row => row.slice())
  const [fr, fc] = move.path[0]
  const [tr, tc] = move.path[move.path.length - 1]
  const piece = newBoard[fr][fc]
  const counts = { ...(state.counts || countPieces(state.board)) }

  newBoard[fr][fc] = EMPTY
  for (const [cr, cc] of move.captured) {
    const victim = newBoard[cr][cc]
    if (victim === WHITE) counts.wp--
    else if (victim === WKING) counts.wk--
    else if (victim === BLACK) counts.bp--
    else if (victim === BKING) counts.bk--
    newBoard[cr][cc] = EMPTY
  }

  // Promotion : seulement si le pion TERMINE son coup sur la dernière rangée
  let finalPiece = piece
  if (piece === WHITE && tr === 0) { finalPiece = WKING; counts.wp--; counts.wk++ }
  if (piece === BLACK && tr === 9) { finalPiece = BKING; counts.bp--; counts.bk++ }
  newBoard[tr][tc] = finalPiece

  // 25 coups de dames sans prise ni mouvement de pion
  const plyNoProgress = (move.captured.length > 0 || piece === WHITE || piece === BLACK)
    ? 0 : state.plyNoProgress + 1

  // Compteur de finale : repart de 0 dès que la configuration change
  const prevLimit = endgameLimit(state.counts || countPieces(state.board))
  const limit = endgameLimit(counts)
  const sameConfig = limit > 0 && limit === prevLimit && move.captured.length === 0
  const endgamePly = limit > 0 ? (sameConfig ? (state.endgamePly || 0) + 1 : 0) : 0

  return {
    board: newBoard,
    turn: state.turn === 'w' ? 'b' : 'w',
    plyNoProgress,
    moveNumber: state.turn === 'b' ? state.moveNumber + 1 : state.moveNumber,
    counts,
    endgamePly,
  }
}

// `positionHistory` : clés (positionKey) de toutes les positions de la partie,
// position courante incluse. Optionnel — sans lui, pas de détection de répétition.
export function isGameOver(state, { positionHistory = null, legal = null } = {}) {
  const moves = legal || legalMoves(state)
  if (moves.length === 0) {
    return { over: true, winner: state.turn === 'w' ? 'b' : 'w', reason: 'pas de coup légal', code: 'noMoves' }
  }
  if (state.plyNoProgress >= NO_PROGRESS_LIMIT) {
    return { over: true, winner: null, reason: 'nulle (25 coups de dames sans prise ni coup de pion)', code: 'kingMoves' }
  }
  const limit = endgameLimit(state.counts || countPieces(state.board))
  if (limit > 0 && (state.endgamePly || 0) >= limit) {
    return { over: true, winner: null, reason: `nulle (finale : ${limit / 2} coups sans conclure)`, code: 'endgame' }
  }
  if (positionHistory && positionHistory.length > 0) {
    const key = positionKey(state)
    let n = 0
    for (const k of positionHistory) if (k === key) n++
    if (n >= REPETITION_LIMIT) {
      return { over: true, winner: null, reason: 'nulle (triple répétition de position)', code: 'repetition' }
    }
  }
  return { over: false }
}

// ===== Notation =====

// Notation complète : "32-28" pour un coup simple, "32x21x30" pour une rafle
// (toutes les cases d'arrêt). Toujours non ambiguë.
export function moveNotation(move) {
  const nums = move.path.map(([r, c]) => rcToNum(r, c))
  const sep = move.captured.length > 0 ? 'x' : '-'
  return nums.join(sep)
}

// Notation PDN standard : départ et arrivée seulement ("32x21"), avec les
// cases intermédiaires uniquement si plusieurs rafles légales partagent
// le même départ et la même arrivée.
export function shortNotation(move, legal = null) {
  const from = rcToNum(...move.path[0])
  const to = rcToNum(...move.path[move.path.length - 1])
  if (move.captured.length === 0) return `${from}-${to}`
  const short = `${from}x${to}`
  if (legal) {
    const twins = legal.filter(m => m.captured.length > 0
      && rcToNum(...m.path[0]) === from
      && rcToNum(...m.path[m.path.length - 1]) === to)
    if (twins.length > 1) return moveNotation(move)
  }
  return short
}

// Accepte la notation complète ("32x21x30") ou courte ("32x30"),
// avec "-", "x" ou ":" comme séparateur.
export function parseMove(notation, legal) {
  if (typeof notation !== 'string') return null
  const nums = notation.replace(/\s+/g, '').split(/[-x×:]/i).map(Number)
  if (nums.length < 2 || nums.some(n => !Number.isInteger(n) || n < 1 || n > 50)) return null

  const pathOf = m => m.path.map(([r, c]) => rcToNum(r, c))
  // 1. Chemin complet exact
  const exact = legal.find(m => {
    const p = pathOf(m)
    return p.length === nums.length && p.every((n, i) => n === nums[i])
  })
  if (exact) return exact
  // 2. Départ / arrivée seulement, si non ambigu
  if (nums.length === 2) {
    const [from, to] = nums
    const cands = legal.filter(m => {
      const p = pathOf(m)
      return p[0] === from && p[p.length - 1] === to
    })
    if (cands.length === 1) return cands[0]
  }
  return null
}

// ===== Affichage =====

export function renderBoard(state, lang = 'fr') {
  const { board, turn } = state
  const glyph = {
    [EMPTY]: ' . ',
    [WHITE]: ' o ',
    [BLACK]: ' x ',
    [WKING]: ' O ',
    [BKING]: ' X ',
  }
  const lines = []
  lines.push('     a  b  c  d  e  f  g  h  i  j')
  for (let r = 0; r < 10; r++) {
    const label = String(10 - r).padStart(2)
    const cells = []
    for (let c = 0; c < 10; c++) {
      if (!isDark(r, c)) cells.push('   ')
      else cells.push(glyph[board[r][c]])
    }
    const nums = []
    for (let c = 0; c < 10; c++) if (isDark(r, c)) nums.push(rcToNum(r, c))
    lines.push(`${label}  ${cells.join('')}   [${nums.join(',')}]`)
  }
  lines.push('')
  lines.push(lang === 'en'
    ? `${turn === 'w' ? 'White (o = man, O = king)' : 'Black (x = man, X = king)'} to move`
    : `Trait aux ${turn === 'w' ? 'Blancs (o/O)' : 'Noirs (x/X)'}`)
  return lines.join('\n')
}

export function materialCount(state) {
  return { ...(state.counts || countPieces(state.board)) }
}
