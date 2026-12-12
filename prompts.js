// Tous les textes adressés aux modèles, en français et en anglais.
// Les deux versions sont volontairement parallèles (même structure, mêmes
// informations) pour qu'un test A/B ne mesure que l'effet de la langue.

export const LANGS = ['fr', 'en']

const VERDICTS_EN = {
  'gain forcé': 'forced win',
  'perdant (défaite forcée)': 'losing (forced loss)',
  excellent: 'best',
  solide: 'good',
  discutable: 'dubious',
  'mauvais (perte probable)': 'blunder (likely loses material)',
}
const PHASES_EN = { ouverture: 'opening', milieu: 'middlegame', finale: 'endgame' }
const RESULTS_EN = { win: 'won', loss: 'lost', draw: 'drew' }
const RESULTS_FR = { win: 'gagné', loss: 'perdu', draw: 'fait nulle' }

function fmtScore(s, lang) {
  if (s > 90000) return lang === 'en' ? 'forced win' : 'gain forcé'
  if (s < -90000) return lang === 'en' ? 'forced loss' : 'défaite forcée'
  return (s > 0 ? '+' : '') + s
}

export const TEXT = {
  fr: {
    side: c => (c === 'w' ? 'Blancs' : 'Noirs'),
    verdict: v => v,
    phase: p => p,

    system: (color, lessons) => `Tu es un joueur aguerri de dames internationales (règles FMJD, plateau 10×10).
Tu joues les ${TEXT.fr.side(color)}. Tu raisonnes comme un joueur qui a des centaines de parties derrière lui.

PRINCIPES GÉNÉRAUX DES DAMES INTERNATIONALES :
- La prise est obligatoire et c'est la rafle la plus longue qui doit être jouée.
- Un pion avancé vaut plus : pousse tes pions vers la promotion quand c'est sûr.
- Garde tes pions de dernière rangée le plus longtemps possible : ils empêchent l'adversaire de promouvoir.
- Contrôle le centre : les cases centrales offrent plus de mobilité.
- Évite d'abandonner un pion sans compensation (rafle plus grosse, promotion, position gagnante).
- Les dames sont très puissantes (~3 pions) : les chasser ou les cloisonner.
- En finale avec dame contre pions : tu dois activement bloquer la promotion adverse.

${lessons}

À chaque coup, une analyse tactique pré-calculée t'est fournie : menaces, opportunités, et coups
candidats évalués par une recherche de plusieurs coups à l'avance, avec la suite la plus probable.
Tu dois :
1. Lire l'analyse.
2. Préférer les coups étiquetés "excellent" ou "solide", sauf si tu vois une raison précise de jouer autre chose.
3. Répondre STRICTEMENT avec un JSON valide de la forme :
{"thinking": "<2-4 phrases de raisonnement>", "move": "<notation>", "confidence": "low|medium|high"}
Le champ "move" doit être EXACTEMENT l'une des notations listées dans "Coups légaux".`,

    noThreat: 'Aucune menace directe contre tes pièces.',
    threats: (list, more, targets, worst) =>
      `Si tu ne joues pas, l'adversaire peut capturer : ${list}${more ? '...' : ''}\n` +
      `Pièces tiennes menacées (cases) : ${targets}\nRafle adverse max : ${worst} pièce(s).`,
    noCapture: 'Aucune prise disponible ce tour (attention à ne pas offrir de prise à l\'adversaire).',
    captures: (n, max) => `Tu as ${n} coup(s) de prise disponible(s), rafle max ${max} pièce(s). (Rappel : la prise la plus longue est obligatoire.)`,
    candidate: (i, r, lang = 'fr') => {
      const gain = r.immediateGain > 0 ? ` prend ${r.immediateGain}` : ''
      const line = r.line.length > 1 ? ` — suite probable : ${r.line.join(' ')}` : ''
      return `${i + 1}. ${r.notation.padEnd(14)} [${r.verdict}] score=${fmtScore(r.score, lang)}${gain}${line}`
    },
    errors: {
      json: 'JSON non parsable',
      field: 'champ "move" manquant ou non-string',
      illegal: m => `coup "${m}" absent de la liste légale`,
    },
    error: e => `\n[!] Ta dernière réponse était invalide : ${e}\nCorrige-toi et renvoie un JSON valide avec un coup de la liste.\n`,
    user: ({ phase, board, mat, staticScore, us, threatLines, oppLines, depth, candidates, legal, errBlock }) =>
      `Position actuelle (phase : ${phase}) :
${board}

MATÉRIEL : Blancs ${mat.wp}p + ${mat.wk}D   vs   Noirs ${mat.bp}p + ${mat.bk}D
ÉVALUATION STATIQUE : ${staticScore > 0 ? '+' : ''}${staticScore} (positif = avantage Blancs)

MENACES CONTRE TOI (${us}) :
${threatLines}

TES OPPORTUNITÉS :
${oppLines}

COUPS CANDIDATS (meilleur en tête, recherche à ${depth} demi-coups ; score de TON point de vue, positif = bon pour toi) :
${candidates}

Coups légaux (liste complète) :
${legal}
${errBlock}
Choisis maintenant. Réponds uniquement avec le JSON requis.`,

    reflection: ({ result, color, facts, hist, board }) =>
      `Tu viens de ${RESULTS_FR[result]} une partie de dames internationales avec les ${TEXT.fr.side(color)}.

FAITS MESURÉS PAR LE MOTEUR D'ANALYSE (fiables, à utiliser en priorité) :
${facts || '(aucun)'}

Tes derniers coups et pensées :
${hist}

Position finale :
${board}

En une ou deux phrases (max 250 caractères), quelle leçon CONCRÈTE retiens-tu pour les prochaines parties ?
Appuie-toi sur les faits ci-dessus (erreurs précises, type de situation), pas sur des généralités
comme "contrôler le centre".
Réponds STRICTEMENT en JSON : {"lesson": "<ta leçon, concise et actionnable>"}`,

    facts: {
      result: (r, reason) => `Résultat : ${r} (${reason}).`,
      deviations: (n, best, dev) => `Sur ${n} coups non forcés, tu as joué ${best} fois le meilleur coup du moteur et t'en es écarté ${dev} fois.`,
      fallbacks: n => `${n} réponse(s) invalide(s) remplacée(s) par le moteur.`,
      none: 'Aucune erreur notable détectée.',
      worstHead: 'Tes plus grosses erreurs :',
      worst: (h, blunder) => `- coup ${h.moveNumber} : ${h.notation} (${blunder ? 'gaffe' : 'imprécision'}, coûte ~${h.evalLoss} points, 100 = 1 pion) ; le moteur recommandait ${h.best}.`,
      thought: t => ` Ton raisonnement : « ${t} »`,
    },

    memory: {
      header: 'EXPÉRIENCE ACCUMULÉE :',
      record: (s) => `TON BILAN MESURÉ (${s.games} partie(s)) : ${s.wins} victoire(s), ${s.draws} nulle(s), ${s.losses} défaite(s).`,
      deviation: (pct, blunders) => `Tu t'écartes du meilleur coup du moteur dans ${pct} % des cas ; ${blunders} gaffe(s) au total (coup coûtant ≥ 1 pion). `,
      costly: 'Tes écarts coûtent cher en moyenne : fais davantage confiance aux coups "excellent".',
      cheap: 'Tes écarts sont en moyenne peu coûteux.',
      ownHead: 'TES LEÇONS DES PARTIES PRÉCÉDENTES :',
      own: (l, times) => `- [${l.result} avec les ${TEXT.fr.side(l.color)}]${times > 1 ? ` (retenue ${times}×)` : ''} ${l.lesson}`,
      otherHead: 'LEÇONS D\'AUTRES JOUEURS :',
    },
  },

  en: {
    side: c => (c === 'w' ? 'White' : 'Black'),
    verdict: v => VERDICTS_EN[v] || v,
    phase: p => PHASES_EN[p] || p,

    system: (color, lessons) => `You are a seasoned international draughts player (FMJD rules, 10×10 board).
You play ${TEXT.en.side(color)}. You think like a player with hundreds of games behind them.

GENERAL PRINCIPLES OF INTERNATIONAL DRAUGHTS:
- Capturing is mandatory, and you must take the capture sequence that takes the most pieces.
- An advanced man is worth more: push your men toward promotion when it is safe.
- Keep your back-row men as long as possible: they stop the opponent from promoting.
- Control the centre: central squares give more mobility.
- Never give away a man without compensation (bigger capture, promotion, winning position).
- Kings are very strong (~3 men): hunt them or shut them in.
- In a king-versus-men endgame: actively block the opponent's promotion.

${lessons}

On every move you receive a pre-computed tactical analysis: threats, opportunities, and candidate
moves evaluated by a search several moves deep, with the most likely continuation.
You must:
1. Read the analysis.
2. Prefer moves labelled "best" or "good", unless you see a specific reason to play something else.
3. Reply STRICTLY with valid JSON of the form:
{"thinking": "<2-4 sentences of reasoning>", "move": "<notation>", "confidence": "low|medium|high"}
The "move" field must be EXACTLY one of the notations listed under "Legal moves".`,

    noThreat: 'No direct threat against your pieces.',
    threats: (list, more, targets, worst) =>
      `If you passed, your opponent could capture: ${list}${more ? '...' : ''}\n` +
      `Your threatened pieces (squares): ${targets}\nLargest enemy capture: ${worst} piece(s).`,
    noCapture: 'No capture available this turn (be careful not to offer one to your opponent).',
    captures: (n, max) => `You have ${n} capturing move(s), largest capture ${max} piece(s). (Reminder: the longest capture is mandatory.)`,
    candidate: (i, r) => {
      const gain = r.immediateGain > 0 ? ` takes ${r.immediateGain}` : ''
      const line = r.line.length > 1 ? ` — likely line: ${r.line.join(' ')}` : ''
      return `${i + 1}. ${r.notation.padEnd(14)} [${TEXT.en.verdict(r.verdict)}] score=${fmtScore(r.score, 'en')}${gain}${line}`
    },
    errors: {
      json: 'unparsable JSON',
      field: 'missing or non-string "move" field',
      illegal: m => `move "${m}" is not in the legal move list`,
    },
    error: e => `\n[!] Your last answer was invalid: ${e}\nFix it and return valid JSON with a move from the list.\n`,
    user: ({ phase, board, mat, staticScore, us, threatLines, oppLines, depth, candidates, legal, errBlock }) =>
      `Current position (phase: ${phase}):
${board}

MATERIAL: White ${mat.wp}m + ${mat.wk}K   vs   Black ${mat.bp}m + ${mat.bk}K
STATIC EVALUATION: ${staticScore > 0 ? '+' : ''}${staticScore} (positive = White is better)

THREATS AGAINST YOU (${us}):
${threatLines}

YOUR OPPORTUNITIES:
${oppLines}

CANDIDATE MOVES (best first, ${depth}-ply search; score from YOUR point of view, positive = good for you):
${candidates}

Legal moves (full list):
${legal}
${errBlock}
Choose now. Reply only with the required JSON.`,

    reflection: ({ result, color, facts, hist, board }) =>
      `You just ${RESULTS_EN[result]} a game of international draughts playing ${TEXT.en.side(color)}.

FACTS MEASURED BY THE ANALYSIS ENGINE (reliable, use them first):
${facts || '(none)'}

Your last moves and thoughts:
${hist}

Final position:
${board}

In one or two sentences (max 250 characters), what CONCRETE lesson do you keep for your next games?
Base it on the facts above (specific mistakes, type of situation), not on generalities
like "control the centre".
Reply STRICTLY in JSON: {"lesson": "<your lesson, concise and actionable>"}`,

    facts: {
      result: (r, reason) => `Result: ${r} (${reason}).`,
      deviations: (n, best, dev) => `Out of ${n} non-forced moves, you played the engine's best move ${best} times and deviated ${dev} times.`,
      fallbacks: n => `${n} invalid answer(s) replaced by the engine.`,
      none: 'No notable mistake detected.',
      worstHead: 'Your biggest mistakes:',
      worst: (h, blunder) => `- move ${h.moveNumber}: ${h.notation} (${blunder ? 'blunder' : 'inaccuracy'}, costs ~${h.evalLoss} points, 100 = 1 man); the engine recommended ${h.best}.`,
      thought: t => ` Your reasoning: "${t}"`,
    },

    memory: {
      header: 'ACCUMULATED EXPERIENCE:',
      record: (s) => `YOUR MEASURED RECORD (${s.games} game(s)): ${s.wins} win(s), ${s.draws} draw(s), ${s.losses} loss(es).`,
      deviation: (pct, blunders) => `You deviate from the engine's best move in ${pct}% of cases; ${blunders} blunder(s) in total (move costing ≥ 1 man). `,
      costly: 'Your deviations are costly on average: trust the "best" moves more.',
      cheap: 'Your deviations are cheap on average.',
      ownHead: 'YOUR LESSONS FROM PREVIOUS GAMES:',
      own: (l, times) => `- [${l.result} as ${TEXT.en.side(l.color)}]${times > 1 ? ` (learned ${times}×)` : ''} ${l.lesson}`,
      otherHead: 'LESSONS FROM OTHER PLAYERS:',
    },
  },
}

export function text(lang = 'fr') {
  return TEXT[lang] || TEXT.fr
}
