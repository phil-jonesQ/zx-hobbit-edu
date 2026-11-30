import { GameDatabase, ObjectEntity } from '../assets/types';
import { createWorldState, WorldState } from './worldState';

export interface SerializedWorldSave {
  version: 1;
  savedAt: string;
  sourceName: string;
  seed: number;
  prngState: number;
  currentRoomId: number;
  turnCount: number;
  nightDay: 0 | 1;
  turnsInPhase: number;
  moonLettersActive: boolean;
  moonLettersRevealed: boolean;
  visitedMilestones: number[];
  visitedRooms?: number[];
  gameOver: boolean;
  victory: boolean;
  lastObjectId: number | null;
  lastCharacterId: number | null;
  exitsState: Array<{ roomId: number; hiddenFlags: boolean[] }>;
  objects: ObjectEntity[];
}

const STORAGE_KEY_PREFIX = 'hobbit_zx_save_';

export function serializeWorldState(state: WorldState): SerializedWorldSave {
  return {
    version: 1,
    savedAt: new Date().toISOString(),
    sourceName: state.db.sourceName,
    seed: state.prng.initialSeed,
    prngState: state.prng.state,
    currentRoomId: state.currentRoomId,
    turnCount: state.turnCount,
    nightDay: state.nightDay,
    turnsInPhase: state.turnsInPhase,
    moonLettersActive: state.moonLettersActive,
    moonLettersRevealed: state.moonLettersRevealed,
    visitedMilestones: Array.from(state.visitedMilestones),
    visitedRooms: Array.from(state.visitedRooms),
    gameOver: state.gameOver,
    victory: state.victory,
    lastObjectId: state.lastObjectId,
    lastCharacterId: state.lastCharacterId,
    exitsState: state.locations.map((l) => ({
      roomId: l.id,
      hiddenFlags: l.exits.map((e) => Boolean(e.hiddenByMoonLetters)),
    })),
    objects: state.objects.map((o) => ({
      ...o,
      locations: [...o.locations],
      flags: { ...o.flags },
      nameWords: [...o.nameWords],
      queuedClauses: [...o.queuedClauses],
    })),
  };
}

export function restoreWorldState(db: GameDatabase, save: SerializedWorldSave): WorldState {
  const ws = createWorldState(db, save.seed);
  ws.prng.state = save.prngState;
  ws.currentRoomId = save.currentRoomId;
  ws.turnCount = save.turnCount;
  ws.nightDay = save.nightDay;
  ws.turnsInPhase = save.turnsInPhase;
  ws.moonLettersActive = save.moonLettersActive;
  ws.moonLettersRevealed = save.moonLettersRevealed;
  ws.visitedMilestones = new Set(save.visitedMilestones);
  ws.visitedRooms = new Set(
    save.visitedRooms && save.visitedRooms.length > 0
      ? save.visitedRooms
      : [1, save.currentRoomId, ...save.visitedMilestones]
  );
  ws.gameOver = save.gameOver;
  ws.victory = save.victory;
  ws.lastObjectId = save.lastObjectId;
  ws.lastCharacterId = save.lastCharacterId;

  for (const exState of save.exitsState) {
    const loc = ws.locationMap.get(exState.roomId);
    if (loc) {
      exState.hiddenFlags.forEach((h, idx) => {
        if (loc.exits[idx]) loc.exits[idx].hiddenByMoonLetters = h;
      });
    }
  }

  ws.objects = save.objects.map((o) => ({
    ...o,
    locations: [...o.locations],
    flags: { ...o.flags },
    nameWords: [...o.nameWords],
    queuedClauses: [...o.queuedClauses],
  }));
  ws.objectMap = new Map();
  ws.objects.forEach((o) => ws.objectMap.set(o.id, o));
  return ws;
}

export function saveGameToStorage(state: WorldState, slot = 'default'): void {
  const payload = serializeWorldState(state);
  localStorage.setItem(STORAGE_KEY_PREFIX + slot, JSON.stringify(payload));
}

export function loadGameFromStorage(db: GameDatabase, slot = 'default'): WorldState | null {
  const raw = localStorage.getItem(STORAGE_KEY_PREFIX + slot);
  if (!raw) return null;
  const parsed = JSON.parse(raw) as SerializedWorldSave;
  return restoreWorldState(db, parsed);
}
