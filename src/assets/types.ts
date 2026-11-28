/**
 * Core data types for The Hobbit (1982 ZX Spectrum v1.2) engine and Tape Adapter.
 */

export enum WordClass {
  Adverb = 0,
  Preposition = 1,
  Direction = 2,
  Verb = 3,
  PronounOrSpecial = 4,
  Noun = 5,
  Adjective = 6,
  VerbPrep = 7,
  Article = 8,
  Pronoun = 9,
  Conjunction = 10,
}

export interface DictionaryEntry {
  offset: number; // Offset from 0x6000 in original binary (or synthetic ID)
  word: string; // Uppercase canonical spelling
  wordClass: WordClass;
  rawClassByte: number;
  canonical?: string; // Synonym target (e.g. N -> NORTH, NE -> NORTHEAST)
  extraClasses?: WordClass[]; // Words that can act in multiple grammatical roles
}

export interface ExitData {
  direction: number; // 1=N, 2=S, 3=E, 4=W, 5=NE, 6=NW, 7=SE, 8=SW, 9=UP, 10=DOWN, 11=IN, 12=OUT, etc.
  gateObjectId: number; // 0 = open passage, >0 = gated by object ID (door/crack/web/river/portcullis)
  targetRoomId: number; // Destination room ID (1..79)
  hiddenByMoonLetters?: boolean; // v1.2 25% secret mountain exit flag
}

export interface LocationData {
  id: number;
  flags: number; // Bit 7 (0x80) = naturally lit; bit 1 (0x02) = milestone; bit 3 (0x08) = outdoors
  lit: boolean;
  isOutdoor: boolean;
  isMilestone: boolean;
  nameWords: string[]; // Up to 3 dictionary words describing the location
  description: string; // Decoded room description prose
  exits: ExitData[];
  graphicRoomId?: number; // Location ID to render if illustrated
}

export interface ObjectFlags {
  visible: boolean; // 0x80
  isCharacter: boolean; // 0x40
  openOrSit: boolean; // 0x20 (for containers/rideables: open/transparent/rideable; for chars: active)
  lightSource: boolean; // 0x10
  brokenOrDead: boolean; // 0x08
  fullOrLit: boolean; // 0x04
  liquid: boolean; // 0x02
  locked: boolean; // 0x01
}

export interface ObjectEntity {
  id: number;
  locations: number[]; // Supports multi-location entities (doors, rivers, gates)
  containerId: number; // 0xFF if directly in location(s), else parent object/character ID
  size: number;
  volume: number; // Capacity for containers
  weight: number;
  strength: number;
  combatDefense: number;
  flags: ObjectFlags;
  rawFlags: number;
  nameWords: string[]; // Up to 3 words (e.g. ["SHORT", "STRONG", "SWORD"])
  description: string;
  actionHandlers: Record<number, number>; // actionId -> Z80 handler addr (0 = every turn)
  // Runtime simulation fields:
  scriptStep: number;
  affinity: number; // Willingness to obey SAY commands (-100..100)
  queuedClauses: string[]; // Pending SAY commands
  carryingIds?: number[]; // Convenience runtime index (derived from containerId)
  tiedToId: number | null; // Rope/tie linkage
  sittingOnId: number | null; // Riding/inside linkage (barrel, boat)
  turnsUntilWake?: number;
  customState?: Record<string, string | number | boolean>;
}

export interface GraphicStream {
  locationId: number;
  address: number;
  bytes: Uint8Array;
}

export interface GameDatabase {
  sourceName: string;
  isFullTape: boolean;
  dictionary: DictionaryEntry[];
  wordByOffset: Map<number, DictionaryEntry>;
  locations: LocationData[];
  objects: ObjectEntity[];
  graphics: Map<number, GraphicStream>;
  loadingScreenScr: Uint8Array | null; // 6912 bytes ZX Spectrum SCR
  fontBitmap: Uint8Array | null; // Custom 8x8 glyphs extracted from tape
  messages: Map<number, string>;
}
