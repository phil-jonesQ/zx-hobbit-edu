import {
  DictionaryEntry,
  ExitData,
  GameDatabase,
  GraphicStream,
  LocationData,
  ObjectEntity,
  ObjectFlags,
  WordClass,
} from './types';

interface TapeBlock {
  headerName: string;
  headerType: number;
  param1: number;
  data: Uint8Array;
}

/**
 * Parses a ZX Spectrum .TZX or .TAP binary buffer into standard data blocks.
 */
export function parseTapeBlocks(buffer: ArrayBuffer): TapeBlock[] {
  const bytes = new Uint8Array(buffer);
  const view = new DataView(buffer);
  const blocks: TapeBlock[] = [];

  const isTzx =
    bytes.length >= 10 &&
    bytes[0] === 0x5a &&
    bytes[1] === 0x58 &&
    bytes[2] === 0x54 &&
    bytes[3] === 0x61 &&
    bytes[4] === 0x70 &&
    bytes[5] === 0x65; // "ZXTape"

  const rawChunks: Uint8Array[] = [];

  if (isTzx) {
    let pos = 10;
    while (pos < bytes.length) {
      const id = bytes[pos++];
      if (id === 0x10) {
        const len = view.getUint16(pos + 2, true);
        rawChunks.push(bytes.slice(pos + 4, pos + 4 + len));
        pos += 4 + len;
      } else if (id === 0x11) {
        const len = bytes[pos + 15] | (bytes[pos + 16] << 8) | (bytes[pos + 17] << 16);
        rawChunks.push(bytes.slice(pos + 18, pos + 18 + len));
        pos += 18 + len;
      } else if (id === 0x12) {
        pos += 4;
      } else if (id === 0x13) {
        pos += 1 + bytes[pos] * 2;
      } else if (id === 0x14) {
        const len = bytes[pos + 7] | (bytes[pos + 8] << 8) | (bytes[pos + 9] << 16);
        rawChunks.push(bytes.slice(pos + 10, pos + 10 + len));
        pos += 10 + len;
      } else if (id === 0x20) {
        pos += 2;
      } else if (id === 0x21 || id === 0x30) {
        pos += 1 + bytes[pos];
      } else if (id === 0x22) {
        // group end
      } else if (id === 0x32) {
        const len = view.getUint16(pos, true);
        pos += 2 + len;
      } else {
        break;
      }
    }
  } else {
    // .TAP format: 2-byte length + chunk
    let pos = 0;
    while (pos + 2 <= bytes.length) {
      const len = view.getUint16(pos, true);
      pos += 2;
      if (pos + len > bytes.length) break;
      rawChunks.push(bytes.slice(pos, pos + len));
      pos += len;
    }
  }

  let pendingHeader: { name: string; type: number; param1: number } | null = null;
  for (const chunk of rawChunks) {
    if (chunk.length === 0) continue;
    const flag = chunk[0];
    if (flag === 0x00 && chunk.length >= 18) {
      const headerType = chunk[1];
      let headerName = '';
      for (let i = 2; i < 12; i++) headerName += String.fromCharCode(chunk[i]);
      const param1 = chunk[14] | (chunk[15] << 8);
      pendingHeader = { name: headerName.trim(), type: headerType, param1 };
    } else if (flag === 0xff) {
      // Strip flag byte (first) and checksum byte (last)
      const payload = chunk.slice(1, chunk.length - 1);
      blocks.push({
        headerName: pendingHeader?.name ?? 'data',
        headerType: pendingHeader?.type ?? 3,
        param1: pendingHeader?.param1 ?? 0,
        data: payload,
      });
      pendingHeader = null;
    }
  }

  return blocks;
}

const SYNONYMS: Record<string, string> = {
  N: 'NORTH',
  S: 'SOUTH',
  E: 'EAST',
  W: 'WEST',
  NE: 'NORTHEAST',
  NW: 'NORTHWEST',
  SE: 'SOUTHEAST',
  SW: 'SOUTHWEST',
  U: 'UP',
  D: 'DOWN',
  L: 'LOOK',
  I: 'INVENTORY',
  X: 'EXAMINE',
  GET: 'TAKE',
  GRAB: 'TAKE',
  CARRY: 'TAKE',
  Q: 'QUIT',
};

const EXTRA_WORD_CLASSES: Record<string, WordClass[]> = {
  IN: [WordClass.Direction, WordClass.Preposition],
  OUT: [WordClass.Direction, WordClass.Preposition],
  UP: [WordClass.Direction, WordClass.Preposition],
  DOWN: [WordClass.Direction, WordClass.Preposition],
  INTO: [WordClass.Preposition],
  ONTO: [WordClass.Preposition],
  ON: [WordClass.Preposition],
  ABOUT: [WordClass.Preposition],
  WITH: [WordClass.Preposition, WordClass.VerbPrep],
  TO: [WordClass.Preposition, WordClass.VerbPrep],
  AT: [WordClass.Preposition],
  FROM: [WordClass.Preposition],
  THEN: [WordClass.Conjunction],
  AND: [WordClass.Conjunction],
};

/**
 * Extracts the complete v1.2 The Hobbit game database from a ZX Spectrum .tzx or .tap file.
 */
export function extractHobbitFromTape(buffer: ArrayBuffer, sourceName = 'The Hobbit v1.2 (.TZX)'): GameDatabase {
  const blocks = parseTapeBlocks(buffer);

  const scrBlock = blocks.find((b) => b.data.length === 6912);
  const mainBlock = blocks.find((b) => b.data.length >= 37000 && b.param1 === 0x6000) ?? blocks.find((b) => b.data.length >= 35000);

  if (!mainBlock) {
    throw new Error('Could not locate main Hobbit v1.2 memory block ($6000) inside tape.');
  }

  const mem = mainBlock.data;
  const baseAddr = 0x6000;
  const r8 = (addr: number): number => {
    const idx = addr - baseAddr;
    return idx >= 0 && idx < mem.length ? mem[idx] : 0;
  };
  const r16 = (addr: number): number => r8(addr) | (r8(addr + 1) << 8);

  // 1. Extract custom 8x8 bitmap font ($7815..$7B14 -> 96 printable ASCII chars)
  const fontStart = 0x7815 - baseAddr;
  const fontBitmap = fontStart >= 0 && fontStart + 768 <= mem.length ? mem.slice(fontStart, fontStart + 768) : null;

  // 2. Decode packed dictionary ($6000 26-letter index, entries at $6040..$67AC)
  const decodeWordAt = (
    addr: number
  ): { word: string; nextAddr: number; b0: number; b1: number; synOffset: number | null } => {
    if (addr < 0x6040 || addr > 0x67af) {
      return { word: '', nextAddr: addr + 1, b0: 0, b1: 0, synOffset: null };
    }
    const b0 = r8(addr);
    const b1 = r8(addr + 1);
    const c0 = b0 & 0x1f;
    if (c0 === 0) {
      return { word: '', nextAddr: addr + 1, b0, b1, synOffset: null };
    }

    let p = addr + 1;
    let out = String.fromCharCode(64 + c0);
    const c1 = b1 & 0x1f;

    // 1-letter word (e.g. A, D, L, N, S)
    if (c1 === 0) {
      const b2 = r8(p + 1);
      if ((b2 & 0x40) !== 0) {
        const synOffset = r16(p + 2) & 0x0fff;
        return { word: out, nextAddr: p + 4, b0, b1, synOffset };
      }
      return { word: out, nextAddr: p + 2, b0, b1, synOffset: null };
    }

    out += String.fromCharCode(64 + c1);
    p++;

    // Pure 2-letter word with no class bits on b0/b1 (e.g. IT, IN, IS, IF)
    if ((b1 & 0x80) !== 0 && (b0 & 0x60) === 0 && (b1 & 0x60) === 0) {
      return { word: out, nextAddr: p, b0, b1, synOffset: null };
    }

    for (let i = 0; i < 30 && p <= 0x67b5; i++) {
      const val = r8(p++);
      const ch = val & 0x1f;
      if (ch > 0) {
        out += String.fromCharCode(64 + ch);
      }
      if ((val & 0x80) !== 0) {
        // Bit 6 on terminator byte indicates a 2-byte canonical word offset follows
        if ((val & 0x40) !== 0) {
          const synOffset = r16(p) & 0x0fff;
          return { word: out, nextAddr: p + 2, b0, b1, synOffset };
        }
        break;
      }
    }
    return { word: out, nextAddr: p, b0, b1, synOffset: null };
  };

  const dictionary: DictionaryEntry[] = [];
  const wordByOffset = new Map<number, DictionaryEntry>();
  const pendingSynonyms: Array<{ entry: DictionaryEntry; synOffset: number }> = [];
  let dictPtr = 0x6040;
  while (dictPtr <= 0x67ac) {
    if (r8(dictPtr) === 0) {
      dictPtr++;
      continue;
    }
    const { word, nextAddr, b0, b1, synOffset } = decodeWordAt(dictPtr);
    if (word.length > 0) {
      const rawClassByte = (((b0 << 1) & 0xff) & 0xc0) | ((b1 >>> 1) & 0x30);
      const wordClass = (rawClassByte >> 4) as WordClass;
      const entry: DictionaryEntry = {
        offset: dictPtr - 0x6000,
        word,
        wordClass,
        rawClassByte,
        extraClasses: EXTRA_WORD_CLASSES[word],
      };
      dictionary.push(entry);
      wordByOffset.set(entry.offset, entry);
      if (synOffset !== null) {
        pendingSynonyms.push({ entry, synOffset });
      }
    }
    dictPtr = Math.max(dictPtr + 1, nextAddr);
  }

  for (const { entry, synOffset } of pendingSynonyms) {
    const target = wordByOffset.get(synOffset);
    if (target) {
      entry.canonical = target.word;
      entry.wordClass = target.wordClass;
    }
  }

  // Ensure standard single-letter/common Inglish abbreviations and parser tokens exist
  const existingWords = new Set(dictionary.map((d) => d.word));
  const ensureWord = (word: string, wordClass: WordClass, canonical?: string) => {
    if (existingWords.has(word)) {
      const entry = dictionary.find((d) => d.word === word);
      if (entry && canonical && !entry.canonical) entry.canonical = canonical;
      return;
    }
    const entry: DictionaryEntry = {
      offset: 0x800 + dictionary.length,
      word,
      wordClass,
      rawClassByte: wordClass << 4,
      canonical,
      extraClasses: EXTRA_WORD_CLASSES[word],
    };
    dictionary.push(entry);
    wordByOffset.set(entry.offset, entry);
    existingWords.add(word);
  };

  for (const [abbr, canon] of Object.entries(SYNONYMS)) {
    const target = dictionary.find((d) => d.word === canon);
    ensureWord(abbr, target ? target.wordClass : WordClass.Verb, canon);
  }
  // Essential Inglish verbs & system commands
  ensureWord('THEN', WordClass.Conjunction);
  ensureWord('HIM', WordClass.Pronoun);
  ensureWord('HER', WordClass.Pronoun);
  ensureWord('THEM', WordClass.Pronoun);
  ensureWord('EXAMINE', WordClass.Verb);
  ensureWord('INVENTORY', WordClass.Verb);
  ensureWord('SCORE', WordClass.Verb);
  ensureWord('SAVE', WordClass.Verb);
  ensureWord('LOAD', WordClass.Verb);
  ensureWord('PAUSE', WordClass.Verb);
  ensureWord('QUIT', WordClass.Verb);
  ensureWord('HELP', WordClass.Verb);
  ensureWord('WAIT', WordClass.Verb);
  ensureWord('LOOK', WordClass.Verb);
  ensureWord('UNLOCK', WordClass.Verb);
  ensureWord('LOCK', WordClass.Verb);
  ensureWord('POUR', WordClass.Verb);
  ensureWord('DRINK', WordClass.Verb);
  ensureWord('FILL', WordClass.Verb);
  ensureWord('LIGHT', WordClass.Verb);
  ensureWord('EXTINGUISH', WordClass.Verb);
  ensureWord('TIE', WordClass.Verb);
  ensureWord('UNTIE', WordClass.Verb);
  ensureWord('CUT', WordClass.Verb);
  ensureWord('BREAK', WordClass.Verb);
  ensureWord('CLIMB', WordClass.Verb);
  ensureWord('ENTER', WordClass.Verb);
  ensureWord('EXIT', WordClass.Verb);
  ensureWord('READ', WordClass.Verb);
  ensureWord('ASK', WordClass.Verb);
  ensureWord('GIVE', WordClass.Verb);
  ensureWord('THROW', WordClass.Verb);
  ensureWord('SHOOT', WordClass.Verb);
  ensureWord('WEAR', WordClass.Verb);
  ensureWord('EAT', WordClass.Verb);
  ensureWord('SIT', WordClass.Verb);
  ensureWord('STAND', WordClass.Verb);
  ensureWord('FOLLOW', WordClass.Verb);
  ensureWord('RUN', WordClass.Verb);
  ensureWord('DIG', WordClass.Verb);
  ensureWord('ABOUT', WordClass.Preposition);
  ensureWord('TRAPDOOR', WordClass.Noun);
  ensureWord('SPIDERS', WordClass.Noun, 'SPIDER');
  ensureWord('ELVES', WordClass.Noun, 'ELF');
  ensureWord('GOBLINS', WordClass.Noun, 'GOBLIN');
  ensureWord('TROLLS', WordClass.Noun, 'TROLL');
  ensureWord('BARRELS', WordClass.Noun, 'BARREL');
  ensureWord('KEYS', WordClass.Noun, 'KEY');
  ensureWord('MYSELF', WordClass.Pronoun, 'YOU');

  // 3. Z80 Compressed Word & Message Decoder ($72DE / $74B8 algorithm)
  const decodeCompressedWord = (off: number, hiBits = 0x50): string => {
    const startAddr = 0x6000 + (off & 0x0fff);
    if (startAddr < 0x6040 || startAddr > 0x6bef) return '';
    let hl = startAddr;
    let charCount = 0;
    let out = '';
    for (let steps = 0; steps < 40 && hl <= 0x6bef; steps++) {
      const val = r8(hl);
      const ch = val & 0x1f;
      if (ch === 0) break;
      charCount++;
      out += String.fromCharCode(0x60 + ch);
      const bit7 = (val & 0x80) !== 0;
      hl++;
      if (!bit7) continue;
      if (charCount === 2) continue;
      if (charCount === 3 && (r8(hl - 2) & 0x80) !== 0) continue;
      break;
    }
    if (hiBits === 0x40 && (r8(startAddr + 1) & 0x80) !== 0) {
      const sufIdx = (r8(startAddr + 2) >> 5) & 7;
      for (let k = 0; k < 4; k++) {
        const sc = r8(0xb60f + sufIdx * 4 + k);
        if (sc === 0) break;
        if (sc === 0x08) out = out.slice(0, -1);
        else out += String.fromCharCode(sc);
      }
    }
    return out;
  };

  const decodeMessage = (addr: number): string => {
    if (addr < 0x6000 || addr >= 0xf400) return '';
    let p = addr;
    let out = '';
    for (let steps = 0; steps < 256; steps++) {
      const b0 = r8(p++);
      if (b0 & 0x80) {
        const b1 = r8(p++);
        const d = b0 & 0x7f;
        const hi = d & 0xf0;
        const off = ((d & 0x0f) << 8) | b1;
        const w = decodeCompressedWord(off, hi);
        if (w) {
          if (out && !out.endsWith(' ') && !out.endsWith('\n')) out += ' ';
          out += w;
        }
        if (hi === 0x20 || hi === 0x30 || hi === 0x60) break;
      } else if (b0 >= 0x60) {
        const idx = b0 - 0x60;
        const entry = r16(0xac31 + idx * 2);
        const off = entry & 0x0fff;
        const w = decodeCompressedWord(off, 0x50);
        if (w) {
          if (out && !out.endsWith(' ') && !out.endsWith('\n')) out += ' ';
          out += w;
        }
      } else if (b0 >= 0x20) {
        out += String.fromCharCode(b0).toLowerCase();
      } else {
        // Control codes 0x00 and >= 0x14 terminate the string via RET stub ($732B..$7352)
        if (b0 === 0x00 || b0 >= 0x14) break;
        if (b0 === 0x02) {
          let disp = r8(p);
          if (disp & 0x80) disp -= 256;
          p += disp;
        } else if (b0 === 0x0d) {
          out += '\n';
        }
      }
    }
    return out.trim();
  };

  // 4. Graphics Table ($CC00 -> 22 vector drawings)
  const graphics = new Map<number, GraphicStream>();
  const gfxEntries: Array<{ loc: number; addr: number }> = [];
  let gp = 0xcc00;
  while (r8(gp) !== 0xff && gfxEntries.length < 32) {
    gfxEntries.push({ loc: r8(gp), addr: r16(gp + 1) });
    gp += 3;
  }
  const sortedAddrs = [...gfxEntries].sort((a, b) => a.addr - b.addr);
  for (const entry of gfxEntries) {
    const startOff = entry.addr - baseAddr;
    // Notice Location 13 intentionally falls through into Location 31
    const nextIdx = sortedAddrs.findIndex((x) => x.addr > entry.addr);
    let endAddr = nextIdx >= 0 ? sortedAddrs[nextIdx].addr : 0xf400;
    if (entry.loc === 13 && nextIdx >= 0) {
      // Allow fallthrough into Location 31 so the full scene renders
      const after31 = sortedAddrs.findIndex((x) => x.addr > sortedAddrs[nextIdx].addr);
      endAddr = after31 >= 0 ? sortedAddrs[after31].addr : 0xf400;
    }
    const endOff = Math.min(mem.length, endAddr - baseAddr);
    graphics.set(entry.loc, {
      locationId: entry.loc,
      address: entry.addr,
      bytes: mem.slice(startOff, endOff),
    });
  }

  // 5. Locations 1..79 ($B8D0..$B96F; index 0 is a void sentinel for impassable/special exits)
  const locations: LocationData[] = [];
  for (let i = 1; i < 80; i++) {
    const ptr = r16(0xb8d0 + i * 2);
    const flags = r8(ptr);
    const lit = (flags & 0x80) !== 0;
    const isMilestone = (flags & 0x02) !== 0;
    const isOutdoor = (flags & 0x08) !== 0;

    // Name words are at ptr+2, ptr+4, ptr+6 (16-bit offsets into 0x6000)
    const nameWords: string[] = [];
    for (let k = 0; k < 3; k++) {
      const wOff = r16(ptr + 2 + k * 2) & 0x0fff;
      if (wOff >= 0x40 && wOff < 0xbf0) {
        const w = decodeCompressedWord(wOff).toUpperCase();
        if (w) nameWords.push(w);
      }
    }

    const descPtr = r16(ptr + 8);
    let description = descPtr >= 0xaa00 && descPtr < 0xb8d0 ? decodeMessage(descPtr) : '';
    if (!description && nameWords.length > 0) {
      description = nameWords.map((w) => w.toLowerCase()).join(' ');
    }
    if (!description) {
      description = `location ${i}`;
    }

    // Exits start at ptr+10: 3 bytes each (dir, gateObjId, targetRoom) until 0xFF
    const exits: ExitData[] = [];
    let ep = ptr + 10;
    for (let guard = 0; guard < 12; guard++) {
      const dir = r8(ep);
      if (dir === 0xff || dir === 0x00 || dir > 20) break;
      const gateObjectId = r8(ep + 1);
      const targetRoomId = r8(ep + 2);
      if (targetRoomId < 80) {
        exits.push({ direction: dir, gateObjectId, targetRoomId });
      }
      ep += 3;
    }

    locations.push({
      id: i,
      flags,
      lit,
      isOutdoor,
      isMilestone,
      nameWords,
      description,
      exits,
      graphicRoomId: graphics.has(i) ? i : undefined,
    });
  }

  // 6. Objects & Characters ($BF53 table)
  const objects: ObjectEntity[] = [];
  let op = 0xbf53;
  while (r8(op) !== 0xff && objects.length < 90) {
    const id = r8(op);
    const addr = r16(op + 1);
    op += 3;

    const numLocs = Math.max(1, r8(addr));
    const containerId = r8(addr + 1);
    const size = r8(addr + 2);
    const volume = r8(addr + 3);
    const weight = r8(addr + 4);
    const strength = r8(addr + 5);
    const combatDefense = r8(addr + 6);
    const rawFlags = r8(addr + 7);

    const flags: ObjectFlags = {
      visible: (rawFlags & 0x80) !== 0 || id === 66,
      isCharacter: (rawFlags & 0x40) !== 0,
      openOrSit: (rawFlags & 0x20) !== 0,
      lightSource: (rawFlags & 0x10) !== 0,
      brokenOrDead: (rawFlags & 0x08) !== 0,
      fullOrLit: (rawFlags & 0x04) !== 0,
      liquid: (rawFlags & 0x02) !== 0,
      locked: (rawFlags & 0x01) !== 0,
    };

    const nameWords: string[] = [];
    for (let k = 0; k < 3; k++) {
      const wOff = r16(addr + 8 + k * 2) & 0x0fff;
      if (wOff >= 0x40 && wOff < 0xbf0) {
        const w = decodeCompressedWord(wOff).toUpperCase();
        if (w) nameWords.push(w);
      }
    }

    const descPtr = r16(addr + 14);
    const description =
      descPtr >= 0xaa00 && descPtr < 0xb8d0
        ? decodeMessage(descPtr)
        : nameWords.map((w) => w.toLowerCase()).join(' ');

    const locs: number[] = [];
    let lp = addr + 16;
    for (let k = 0; k < numLocs; k++) {
      locs.push(r8(lp++));
    }

    const actionHandlers: Record<number, number> = {};
    if (r8(lp) === 0xff) {
      lp++;
      while (r8(lp) !== 0xff && lp < addr + 64) {
        const actId = r8(lp);
        const handlerAddr = r16(lp + 1);
        actionHandlers[actId] = handlerAddr;
        lp += 3;
      }
    }

    // Default initial affinity for iconic characters
    let affinity = 0;
    if (id === 0) affinity = 100;
    else if (id === 62) affinity = 70; // Gandalf
    else if (id === 63) affinity = 60; // Thorin
    else if (id === 65) affinity = 80; // Elrond
    else if (id === 70) affinity = 50; // Bard
    else if (id === 68) affinity = -20; // Gollum
    else if (flags.isCharacter) affinity = -60; // Goblins, Trolls, Warg, Smaug

    objects.push({
      id,
      locations: locs,
      containerId,
      size,
      volume,
      weight,
      strength,
      combatDefense,
      rawFlags,
      flags,
      nameWords,
      description,
      actionHandlers,
      scriptStep: 0,
      affinity,
      queuedClauses: [],
      tiedToId: null,
      sittingOnId: null,
    });
  }

  // Decode helpful built-in messages
  const messages = new Map<number, string>();

  return {
    sourceName,
    isFullTape: true,
    dictionary,
    wordByOffset,
    locations,
    objects,
    graphics,
    loadingScreenScr: scrBlock ? scrBlock.data : null,
    fontBitmap,
    messages,
  };
}
