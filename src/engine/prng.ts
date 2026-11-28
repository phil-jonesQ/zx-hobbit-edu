/**
 * Seedable Mulberry32 PRNG so Hobbit playthroughs and Moon-Letters generation
 * can be deterministically reproduced from a displayed seed.
 */
export class SeededPRNG {
  public initialSeed: number;
  public state: number;

  constructor(seed?: number) {
    const s = seed !== undefined ? (seed >>> 0) : ((Date.now() ^ Math.floor(Math.random() * 0xffffffff)) >>> 0);
    this.initialSeed = s;
    this.state = s;
  }

  public next(): number {
    let t = (this.state += 0x6d2b79f5);
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  }

  public nextInt(minInclusive: number, maxInclusive: number): number {
    return minInclusive + Math.floor(this.next() * (maxInclusive - minInclusive + 1));
  }
}
