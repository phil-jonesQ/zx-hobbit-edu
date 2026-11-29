import { DictionaryEntry, GameDatabase, LocationData, ObjectEntity, WordClass } from '../assets/types';
import { NounPhrase, ParseResult, ParsedClause, Token } from './types';

const DIRECTION_MAP: Record<string, number> = {
  NORTH: 1,
  N: 1,
  SOUTH: 2,
  S: 2,
  EAST: 3,
  E: 3,
  WEST: 4,
  W: 4,
  NORTHEAST: 5,
  NE: 5,
  NORTHWEST: 6,
  NW: 6,
  SOUTHEAST: 7,
  SE: 7,
  SOUTHWEST: 8,
  SW: 8,
  UP: 9,
  U: 9,
  DOWN: 10,
  D: 10,
  IN: 11,
  OUT: 12,
};

export function directionWordToCode(dir: string): number | null {
  return DIRECTION_MAP[dir.toUpperCase()] ?? null;
}

export function directionCodeToWord(code: number): string {
  switch (code) {
    case 1: return 'NORTH';
    case 2: return 'SOUTH';
    case 3: return 'EAST';
    case 4: return 'WEST';
    case 5: return 'NORTHEAST';
    case 6: return 'NORTHWEST';
    case 7: return 'SOUTHEAST';
    case 8: return 'SOUTHWEST';
    case 9: return 'UP';
    case 10: return 'DOWN';
    case 11: return 'IN';
    case 12: return 'OUT';
    default: return `EXIT(${code})`;
  }
}

export class InglishParser {
  private wordMap = new Map<string, DictionaryEntry>();

  constructor(private db: GameDatabase) {
    for (const entry of db.dictionary) {
      if (!this.wordMap.has(entry.word)) {
        this.wordMap.set(entry.word, entry);
      }
    }
  }

  public lookupWord(word: string): DictionaryEntry | undefined {
    const upper = word.toUpperCase();
    const entry = this.wordMap.get(upper);
    if (!entry) return undefined;
    if (entry.canonical) {
      const target = this.wordMap.get(entry.canonical);
      if (target) {
        return { ...target, word: entry.word, canonical: entry.canonical };
      }
    }
    return entry;
  }

  private hasClass(entry: DictionaryEntry | undefined, wc: WordClass): boolean {
    if (!entry) return false;
    if (entry.wordClass === wc) return true;
    return entry.extraClasses?.includes(wc) ?? false;
  }

  /**
   * Input_TakeTheNextWord: Scans input buffer, classifies punctuation (", ., ,),
   * resolves dictionary words, and catches unknown tokens.
   */
  public tokenize(input: string): { ok: true; tokens: Token[] } | { ok: false; unknownWord: string } {
    const tokens: Token[] = [];
    let i = 0;
    const len = input.length;

    while (i < len) {
      const ch = input[i];
      if (/\s/.test(ch)) {
        i++;
        continue;
      }
      if (ch === ',') {
        tokens.push({ raw: ',', upper: ',', kind: 'comma' });
        i++;
        continue;
      }
      if (ch === '.') {
        tokens.push({ raw: '.', upper: '.', kind: 'period' });
        i++;
        continue;
      }
      if (ch === '"' || ch === "'") {
        // Quoted string (support both " and ' in SAY commands if matched at ends;
        // note apostrophes inside words like GANDALF'S are handled below)
        const quoteChar = ch;
        const closeIdx = input.indexOf(quoteChar, i + 1);
        if (quoteChar === '"' || (closeIdx > i + 1 && (i === 0 || /\s/.test(input[i - 1])))) {
          const end = closeIdx >= 0 ? closeIdx : len;
          const inner = input.slice(i + 1, end);
          tokens.push({ raw: inner, upper: inner.toUpperCase(), kind: 'quote' });
          i = closeIdx >= 0 ? end + 1 : len;
          continue;
        }
      }

      // Word token
      let start = i;
      while (i < len && !/[\s,.]/.test(input[i]) && input[i] !== '"') {
        i++;
      }
      const rawWord = input.slice(start, i).replace(/^'+|'+$/g, '');
      if (!rawWord) continue;
      // Strip possessive 'S
      const cleaned = rawWord.toUpperCase().replace(/'S$/, '');
      const entry = this.lookupWord(cleaned);
      if (!entry) {
        return { ok: false, unknownWord: rawWord.toLowerCase() };
      }
      tokens.push({
        raw: rawWord,
        upper: cleaned,
        kind: 'word',
        entry,
        canonical: entry.canonical ?? entry.word,
        wordClass: entry.wordClass,
      });
    }

    return { ok: true, tokens };
  }

  /**
   * Splits token stream into clauses on AND, THEN, comma, and period.
   */
  private splitClauses(tokens: Token[]): Token[][] {
    const clauses: Token[][] = [];
    let current: Token[] = [];

    for (const tok of tokens) {
      const isConj =
        tok.kind === 'comma' ||
        tok.kind === 'period' ||
        (tok.kind === 'word' && (tok.canonical === 'AND' || tok.canonical === 'THEN'));

      if (isConj) {
        if (current.length > 0) {
          clauses.push(current);
          current = [];
        }
      } else {
        current.push(tok);
      }
    }
    if (current.length > 0) {
      clauses.push(current);
    }
    return clauses;
  }

  private parseNounPhrase(tokens: Token[]): NounPhrase | null {
    // Strip leading articles (THE, A, AN)
    const filtered = tokens.filter((t) => !this.hasClass(t.entry, WordClass.Article));
    if (filtered.length === 0) return null;

    const last = filtered[filtered.length - 1];
    const canonLast = last.canonical ?? last.upper;

    if (canonLast === 'ALL') {
      return {
        adjectives: [],
        noun: 'ALL',
        isAll: true,
        isPronoun: false,
        rawText: filtered.map((t) => t.raw).join(' '),
      };
    }

    if (canonLast === 'IT' || canonLast === 'HIM' || canonLast === 'HER' || canonLast === 'THEM') {
      return {
        adjectives: [],
        noun: canonLast,
        isAll: false,
        isPronoun: true,
        pronounKind: canonLast === 'HIM' || canonLast === 'HER' ? 'character' : 'object',
        rawText: filtered.map((t) => t.raw).join(' '),
      };
    }

    const adjectives: string[] = [];
    for (let i = 0; i < filtered.length - 1; i++) {
      adjectives.push(filtered[i].canonical ?? filtered[i].upper);
    }

    return {
      adjectives,
      noun: canonLast,
      isAll: false,
      isPronoun: false,
      rawText: filtered.map((t) => t.raw).join(' '),
    };
  }

  private parseSingleClause(tokens: Token[], actorId: number, actorName?: string): ParseResult {
    if (tokens.length === 0) {
      return { ok: true, clauses: [] };
    }

    const rawText = tokens.map((t) => (t.kind === 'quote' ? `"${t.raw}"` : t.raw)).join(' ');

    // Special handling for SAY / TALK [TO] <CHARACTER> "<CLAUSES>"
    const firstWord = tokens[0].canonical ?? tokens[0].upper;
    if (firstWord === 'SAY' || firstWord === 'TALK') {
      const quoteIdx = tokens.findIndex((t) => t.kind === 'quote');
      if (quoteIdx >= 0) {
        const beforeQuote = tokens.slice(1, quoteIdx);
        const prepStrip =
          beforeQuote.length > 0 && (beforeQuote[0].canonical === 'TO' || this.hasClass(beforeQuote[0].entry, WordClass.Preposition))
            ? beforeQuote.slice(1)
            : beforeQuote;
        const targetPhrase = this.parseNounPhrase(prepStrip);
        if (!targetPhrase) {
          return { ok: false, clauses: [], errorMessage: 'Say that to whom?' };
        }
        const innerText = tokens[quoteIdx].raw;
        const innerParse = this.parse(innerText, -1, targetPhrase.rawText);
        if (!innerParse.ok) {
          return innerParse;
        }
        const clause: ParsedClause = {
          actorId,
          actorName,
          verb: 'SAY',
          adverb: null,
          direction: null,
          preposition1: 'TO',
          noun1: targetPhrase,
          preposition2: null,
          noun2: null,
          quotedSpeech: {
            targetPhrase,
            innerText,
            innerClauses: innerParse.clauses,
          },
          rawText,
        };
        return { ok: true, clauses: [clause] };
      }
    }

    // Extract optional leading/trailing adverbs and articles
    let adverb: string | null = null;
    const core: Token[] = [];
    for (const t of tokens) {
      if (t.kind === 'word' && this.hasClass(t.entry, WordClass.Adverb) && !adverb) {
        adverb = t.canonical ?? t.upper;
      } else if (t.kind === 'word' && this.hasClass(t.entry, WordClass.Article)) {
        // Ignore filler articles
      } else {
        core.push(t);
      }
    }

    if (core.length === 0) {
      return { ok: false, clauses: [], errorMessage: "I don't understand that." };
    }

    // Check bare direction: e.g. NORTH, NORTHEAST, UP, IN, OUT
    if (core.length === 1 && (this.hasClass(core[0].entry, WordClass.Direction) || DIRECTION_MAP[core[0].canonical ?? core[0].upper])) {
      const dir = core[0].canonical ?? core[0].upper;
      return {
        ok: true,
        clauses: [
          {
            actorId,
            actorName,
            verb: 'GO',
            adverb,
            direction: dir,
            preposition1: null,
            noun1: null,
            preposition2: null,
            noun2: null,
            rawText,
          },
        ],
      };
    }

    // Leading verb (or GO/WALK/RUN + direction)
    let verbIdx = core.findIndex(
      (t) =>
        t.kind === 'word' &&
        (this.hasClass(t.entry, WordClass.Verb) || ['GO', 'WALK', 'MOVE', 'RUN', 'CLIMB', 'ENTER'].includes(t.canonical ?? t.upper))
    );
    if (verbIdx < 0) {
      // Check if it's a direction followed by anything, or noun alone
      if (this.hasClass(core[0].entry, WordClass.Direction)) {
        const dir = core[0].canonical ?? core[0].upper;
        return {
          ok: true,
          clauses: [
            {
              actorId,
              actorName,
              verb: 'GO',
              adverb,
              direction: dir,
              preposition1: null,
              noun1: null,
              preposition2: null,
              noun2: null,
              rawText,
            },
          ],
        };
      }
      return { ok: false, clauses: [], errorMessage: 'There is no verb in that sentence.' };
    }

    const verb = core[verbIdx].canonical ?? core[verbIdx].upper;
    const rest = core.slice(verbIdx + 1);

    // Check bare LEAVE -> EXIT
    if (verb === 'LEAVE' && rest.length === 0) {
      return {
        ok: true,
        clauses: [
          {
            actorId,
            actorName,
            verb: 'EXIT',
            adverb,
            direction: null,
            preposition1: null,
            noun1: null,
            preposition2: null,
            noun2: null,
            rawText,
          },
        ],
      };
    }

    // Check verb + direction (e.g. "GO EAST", "WALK NORTHEAST", "CLIMB UP", "CLIMB OUT", "GET OUT")
    if (
      rest.length === 1 &&
      (this.hasClass(rest[0].entry, WordClass.Direction) || DIRECTION_MAP[rest[0].canonical ?? rest[0].upper]) &&
      ['GO', 'WALK', 'MOVE', 'RUN', 'CLIMB', 'SWIM', 'CROSS', 'ENTER', 'EXIT', 'TAKE', 'LEAVE'].includes(verb)
    ) {
      const dir = rest[0].canonical ?? rest[0].upper;
      if ((verb === 'CLIMB' || verb === 'EXIT' || verb === 'TAKE' || verb === 'LEAVE') && dir === 'OUT') {
        return {
          ok: true,
          clauses: [
            {
              actorId,
              actorName,
              verb: 'EXIT',
              adverb,
              direction: null,
              preposition1: null,
              noun1: null,
              preposition2: null,
              noun2: null,
              rawText,
            },
          ],
        };
      }
      if (verb === 'GO' || verb === 'WALK' || verb === 'MOVE' || verb === 'RUN' || verb === 'CLIMB') {
        return {
          ok: true,
          clauses: [
            {
              actorId,
              actorName,
              verb: 'GO',
              adverb,
              direction: dir,
              preposition1: null,
              noun1: null,
              preposition2: null,
              noun2: null,
              rawText,
            },
          ],
        };
      }
    }

    // Split rest by prepositions: [prep1] noun1 [prep2 noun2]
    let preposition1: string | null = null;
    let preposition2: string | null = null;
    let idx = 0;

    if (idx < rest.length && (this.hasClass(rest[idx].entry, WordClass.Preposition) || this.hasClass(rest[idx].entry, WordClass.VerbPrep))) {
      preposition1 = rest[idx].canonical ?? rest[idx].upper;
      idx++;
    }

    const noun1Tokens: Token[] = [];
    while (idx < rest.length) {
      const t = rest[idx];
      if (this.hasClass(t.entry, WordClass.Preposition) || this.hasClass(t.entry, WordClass.VerbPrep)) {
        preposition2 = t.canonical ?? t.upper;
        idx++;
        break;
      }
      noun1Tokens.push(t);
      idx++;
    }

    const noun2Tokens = rest.slice(idx);
    const noun1 = this.parseNounPhrase(noun1Tokens);
    const noun2 = this.parseNounPhrase(noun2Tokens);

    const normalizedVerb =
      verb === 'TAKE' && noun1 && (preposition1 === 'IN' || preposition1 === 'INTO' || preposition1 === 'ON' || preposition1 === 'ONTO')
        ? 'CLIMB'
        : verb === 'LEAVE'
          ? 'EXIT'
          : verb;

    return {
      ok: true,
      clauses: [
        {
          actorId,
          actorName,
          verb: normalizedVerb,
          adverb,
          direction: null,
          preposition1,
          noun1,
          preposition2,
          noun2,
          rawText,
        },
      ],
    };
  }

  /**
   * Parses a full Inglish input string into an ordered array of executable clauses.
   */
  public parse(input: string, actorId = 0, actorName?: string): ParseResult {
    const trimmed = input.trim();
    if (!trimmed) {
      return { ok: true, clauses: [] };
    }

    const tokRes = this.tokenize(trimmed);
    if (!tokRes.ok) {
      return {
        ok: false,
        clauses: [],
        unknownWord: tokRes.unknownWord,
        errorMessage: `I don't know the word "${tokRes.unknownWord}".`,
      };
    }

    const rawClauses = this.splitClauses(tokRes.tokens);
    const allClauses: ParsedClause[] = [];

    for (const rc of rawClauses) {
      const res = this.parseSingleClause(rc, actorId, actorName);
      if (!res.ok) return res;
      allClauses.push(...res.clauses);
    }

    return { ok: true, clauses: allClauses };
  }
}

/**
 * Resolves an adjective + noun phrase against objects in scope (actor's inventory,
 * current location, and open containers) or named exits (ExitsFindTheExitToANamedPlace).
 */
export function resolveNounInScope(
  phrase: NounPhrase | null,
  scopeObjects: ObjectEntity[],
  currentLocation: LocationData | undefined,
  lastObjectId: number | null,
  lastCharacterId: number | null,
  allObjects: ObjectEntity[]
): { kind: 'none' } | { kind: 'all'; objects: ObjectEntity[] } | { kind: 'object'; object: ObjectEntity } | { kind: 'exit'; targetRoomId: number; direction: number } {
  if (!phrase || !phrase.noun) return { kind: 'none' };

  if (phrase.isAll) {
    return { kind: 'all', objects: scopeObjects.filter((o) => o.id !== 0 && o.flags.visible) };
  }

  if (phrase.isPronoun) {
    const targetId = phrase.pronounKind === 'character' ? lastCharacterId : lastObjectId ?? lastCharacterId;
    if (targetId !== null) {
      const match = scopeObjects.find((o) => o.id === targetId);
      if (match) return { kind: 'object', object: match };
      const globalMatch = allObjects.find((o) => o.id === targetId);
      if (globalMatch) return { kind: 'object', object: globalMatch };
    }
    return { kind: 'none' };
  }

  const targetNoun = phrase.noun.toUpperCase();
  const targetAdjs = phrase.adjectives.map((a) => a.toUpperCase());

  if (targetAdjs.length === 0 && ['ME', 'MYSELF', 'YOU', 'BILBO'].includes(targetNoun)) {
    const player = allObjects.find((o) => o.id === 0);
    if (player) return { kind: 'object', object: player };
  }

  const wordMatches = (upperWords: string[], token: string): boolean =>
    upperWords.includes(token) ||
    upperWords.includes(token + 'S') ||
    (token.endsWith('S') && upperWords.includes(token.slice(0, -1)));

  const matchesPhrase = (words: string[]): number => {
    const upperWords = words.map((w) => w.toUpperCase());
    if (targetNoun === 'TRAPDOOR') {
      if (upperWords.includes('DOOR') && upperWords.includes('TRAP')) {
        for (const adj of targetAdjs) {
          if (!wordMatches(upperWords, adj)) return 0;
        }
        return 2 + targetAdjs.length;
      }
      return 0;
    }
    if (!wordMatches(upperWords, targetNoun)) return 0;
    for (const adj of targetAdjs) {
      if (!wordMatches(upperWords, adj)) return 0;
    }
    // Higher score if exact match on primary noun & more adjectives matched
    return 1 + targetAdjs.length;
  };

  let bestObj: ObjectEntity | null = null;
  let bestScore = 0;

  for (const obj of scopeObjects) {
    if (!obj.flags.visible) continue;
    const score = matchesPhrase(obj.nameWords);
    if (score > bestScore) {
      bestScore = score;
      bestObj = obj;
    }
  }

  if (bestObj) {
    return { kind: 'object', object: bestObj };
  }

  // ExitsFindTheExitToANamedPlace: check adjacent rooms' nameWords
  if (currentLocation) {
    for (const exit of currentLocation.exits) {
      if (exit.hiddenByMoonLetters) continue;
      // If noun matches gate or target room nameWords
      if (exit.gateObjectId > 0) {
        const gate = allObjects.find((o) => o.id === exit.gateObjectId);
        if (gate && gate.flags.visible && matchesPhrase(gate.nameWords) > 0) {
          return { kind: 'object', object: gate };
        }
      }
    }
  }

  return { kind: 'none' };
}
