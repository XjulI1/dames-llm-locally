// L'arbitre : il valide les coups proposés par les agents et, comme un arbitre
// humain, explique pourquoi un coup est refusé — sans jamais suggérer de coup.
// Les explications sont des codes + paramètres, mis en mots par prompts.js.
import { numToRc, rcToNum, ownerOf, isKing, EMPTY, parseMove, moveNotation, applyMove, legalMoves } from './engine.js'

const pathOf = m => m.path.map(([r, c]) => rcToNum(r, c))

// Renvoie { ok: true, move } ou { ok: false, code, ...détails }
export function judgeMove(state, notation, legal) {
  if (typeof notation !== 'string' || !notation.trim()) return { ok: false, code: 'syntax' }
  const nums = notation.replace(/\s+/g, '').split(/[-x×:]/i).map(Number)
  if (nums.length < 2 || nums.some(n => !Number.isInteger(n))) return { ok: false, code: 'syntax' }
  const bad = nums.find(n => n < 1 || n > 50)
  if (bad !== undefined) return { ok: false, code: 'square', square: bad }

  const move = parseMove(notation, legal)
  if (move) return { ok: true, move }

  const [from, to] = [nums[0], nums[nums.length - 1]]
  const [fr, fc] = numToRc(from)
  const piece = state.board[fr][fc]
  if (piece === EMPTY) return { ok: false, code: 'empty', square: from }
  if (ownerOf(piece) !== state.turn) return { ok: false, code: 'enemy', square: from }

  const mustCapture = legal.length > 0 && legal[0].captured.length > 0
  const fromThis = legal.filter(m => pathOf(m)[0] === from)

  if (mustCapture) {
    const max = legal[0].captured.length
    if (fromThis.length === 0) return { ok: false, code: 'mustCaptureOther', max, square: from }
    const sameEnd = fromThis.filter(m => pathOf(m).at(-1) === to)
    if (sameEnd.length > 1 && nums.length === 2) {
      return { ok: false, code: 'ambiguous', options: sameEnd.map(moveNotation) }
    }
    return { ok: false, code: 'mustCaptureHere', max, square: from }
  }

  if (/[x×:]/i.test(notation)) return { ok: false, code: 'noCapture' }
  if (nums.length > 2) return { ok: false, code: 'syntax' }
  if (fromThis.length === 0) return { ok: false, code: 'blocked', square: from }

  const [tr, tc] = numToRc(to)
  if (state.board[tr][tc] !== EMPTY) return { ok: false, code: 'occupied', square: to }
  const dr = tr - fr, dc = tc - fc
  if (Math.abs(dr) !== Math.abs(dc) || dr === 0) return { ok: false, code: 'notDiagonal', from, to }
  if (!isKing(piece)) {
    const forward = state.turn === 'w' ? -1 : 1
    if (Math.sign(dr) !== forward) return { ok: false, code: 'backward' }
    return { ok: false, code: 'tooFar' }
  }
  return { ok: false, code: 'kingPath', from, to } // dame : une pièce barre la diagonale
}

// Aperçu d'un coup (outil des agents) : ce que l'adversaire serait OBLIGÉ de prendre
// si ce coup était joué. C'est l'application des règles (prise obligatoire et
// majoritaire), comme un joueur qui visualise la réponse : aucune évaluation.
// Renvoie { ok: false, ...refus } ou { ok: true, captures: [{ notation, squares }], max }
export function previewMove(state, notation, legal) {
  const verdict = judgeMove(state, notation, legal)
  if (!verdict.ok) return verdict
  const after = applyMove(state, verdict.move)
  const replies = legalMoves(after).filter(m => m.captured.length > 0)
  const captures = replies.map(m => ({
    notation: moveNotation(m),
    squares: m.captured.map(([r, c]) => rcToNum(r, c)).sort((a, b) => a - b),
  }))
  return {
    ok: true,
    move: verdict.move,
    notation: moveNotation(verdict.move),
    captures,
    max: captures.length ? captures[0].squares.length : 0,
  }
}
