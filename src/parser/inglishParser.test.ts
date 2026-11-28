import { createVerticalSliceDatabase } from '../assets/verticalSliceFixture';
import { InglishParser } from './inglishParser';

export interface ParserTestResult {
  name: string;
  passed: boolean;
  detail: string;
}

export function runInglishParserUnitTests(): ParserTestResult[] {
  const db = createVerticalSliceDatabase();
  const parser = new InglishParser(db);
  const results: ParserTestResult[] = [];

  const check = (name: string, fn: () => string | null) => {
    try {
      const err = fn();
      results.push({ name, passed: err === null, detail: err ?? 'OK' });
    } catch (e) {
      results.push({ name, passed: false, detail: e instanceof Error ? e.message : String(e) });
    }
  };

  check('Chained multi-clause sentence with pronouns and prepositions', () => {
    const res = parser.parse('ask Gandalf about the curious map then take sword and kill troll with it');
    if (!res.ok) return `Parse failed: ${res.errorMessage}`;
    if (res.clauses.length !== 3) return `Expected 3 clauses, got ${res.clauses.length}`;
    const [c1, c2, c3] = res.clauses;
    if (c1.verb !== 'ASK' || c1.noun1?.noun !== 'GANDALF' || c1.noun2?.noun !== 'MAP' || !c1.noun2.adjectives.includes('CURIOUS')) {
      return `Clause 1 mismatch: ${JSON.stringify(c1)}`;
    }
    if (c2.verb !== 'TAKE' || c2.noun1?.noun !== 'SWORD') {
      return `Clause 2 mismatch: ${JSON.stringify(c2)}`;
    }
    if (c3.verb !== 'KILL' || c3.noun1?.noun !== 'TROLL' || c3.preposition2 !== 'WITH' || !c3.noun2?.isPronoun) {
      return `Clause 3 mismatch: ${JSON.stringify(c3)}`;
    }
    return null;
  });

  check('SAY TO <CHARACTER> recursive quoted clause delegation', () => {
    const res = parser.parse('say to Thorin "open the wooden chest and take sword"');
    if (!res.ok) return `Parse failed: ${res.errorMessage}`;
    if (res.clauses.length !== 1) return `Expected 1 outer SAY clause, got ${res.clauses.length}`;
    const sayClause = res.clauses[0];
    if (sayClause.verb !== 'SAY' || sayClause.quotedSpeech?.targetPhrase.noun !== 'THORIN') {
      return `Outer SAY mismatch: ${JSON.stringify(sayClause)}`;
    }
    const inner = sayClause.quotedSpeech.innerClauses;
    if (inner.length !== 2 || inner[0].verb !== 'OPEN' || inner[1].verb !== 'TAKE') {
      return `Inner SAY clauses mismatch: ${JSON.stringify(inner)}`;
    }
    return null;
  });

  check('Adverb + adjective + noun pattern matching', () => {
    const res = parser.parse('viciously attack the short strong sword');
    if (!res.ok) return `Parse failed: ${res.errorMessage}`;
    const c = res.clauses[0];
    if (c.adverb !== 'VICIOUSLY' || c.verb !== 'ATTACK' || c.noun1?.adjectives.length !== 2 || c.noun1?.noun !== 'SWORD') {
      return `Adverb/adj mismatch: ${JSON.stringify(c)}`;
    }
    return null;
  });

  check('Direction abbreviations and ALL pronoun', () => {
    const res = parser.parse('ne, take all');
    if (!res.ok || res.clauses.length !== 2) return `Expected 2 clauses`;
    if (res.clauses[0].direction !== 'NORTHEAST' || !res.clauses[1].noun1?.isAll) {
      return `Direction/ALL mismatch: ${JSON.stringify(res.clauses)}`;
    }
    return null;
  });

  check('Unknown word rejection', () => {
    const res = parser.parse('take florb');
    if (res.ok || res.unknownWord !== 'florb') {
      return `Expected unknownWord="florb", got ${JSON.stringify(res)}`;
    }
    return null;
  });

  return results;
}
