import { DictionaryEntry, WordClass } from '../assets/types';

export interface Token {
  raw: string;
  upper: string;
  kind: 'word' | 'comma' | 'period' | 'quote';
  entry?: DictionaryEntry;
  canonical?: string;
  wordClass?: WordClass;
}

export interface NounPhrase {
  adjectives: string[];
  noun: string | null; // e.g. "SWORD", "MAP", "ALL", "IT", "HIM"
  isAll: boolean;
  isPronoun: boolean;
  pronounKind?: 'object' | 'character';
  rawText: string;
}

export interface ParsedClause {
  actorId: number; // 0 = Bilbo, or NPC ID (>= 0x3C) if via SAY TO <CHAR> "..."
  actorName?: string;
  verb: string | null; // Canonical uppercase verb or 'GO' for bare directions
  adverb: string | null;
  direction: string | null; // Canonical direction (NORTH, NORTHEAST, UP, etc.)
  preposition1: string | null;
  noun1: NounPhrase | null;
  preposition2: string | null;
  noun2: NounPhrase | null;
  quotedSpeech?: {
    targetPhrase: NounPhrase;
    innerText: string;
    innerClauses: ParsedClause[];
  };
  rawText: string;
}

export interface ParseResult {
  ok: boolean;
  clauses: ParsedClause[];
  unknownWord?: string;
  errorMessage?: string;
}
