import { GameDatabase, LocationData, ObjectEntity } from '../assets/types';
import { ParsedClause } from '../parser/types';
import { SeededPRNG } from './prng';

export interface AnimactionEvent {
  turn: number;
  actorId: number;
  actorName: string;
  roomId: number;
  message: string;
  visibleToPlayer: boolean;
}

export interface WorldState {
  db: GameDatabase;
  prng: SeededPRNG;
  locations: LocationData[];
  objects: ObjectEntity[];
  objectMap: Map<number, ObjectEntity>;
  locationMap: Map<number, LocationData>;
  queuedParsedClauses: Map<number, ParsedClause[]>;
  playerId: number;
  currentRoomId: number;
  turnCount: number;
  nightDay: 0 | 1; // 0 = night, 1 = day
  turnsInPhase: number;
  moonLettersActive: boolean; // True if secret mountain exit was removed at startup
  moonLettersRevealed: boolean;
  visitedMilestones: Set<number>;
  visitedRooms: Set<number>;
  gameOver: boolean;
  victory: boolean;
  paused: boolean;
  lastObjectId: number | null;
  lastCharacterId: number | null;
  animactionLog: AnimactionEvent[];
}

export function formatObjectName(obj: ObjectEntity): string {
  const words = obj.nameWords.map((w) => w.toLowerCase());
  // Handle reversed noun+adj order from binary if needed, or natural phrasing
  if (words.length === 0) return `object #${obj.id}`;
  // In Hobbit binary, obj nameWords often have primary noun first (e.g. DOOR ROUND GREEN, SWORD SHORT STRONG)
  if (words.length >= 2 && ['door', 'key', 'sword', 'map', 'chest', 'web', 'river', 'crack', 'dragon', 'goblin', 'troll', 'elf', 'warg', 'ring', 'arrow', 'window', 'curtain', 'cupboard', 'treasure', 'boat', 'portcullis', 'cache', 'water'].includes(words[0])) {
    return [...words.slice(1), words[0]].join(' ');
  }
  return words.join(' ');
}

export function formatLocationName(loc: LocationData): string {
  if (loc.description) return loc.description;
  if (loc.nameWords.length > 0) {
    const words = loc.nameWords.map((w) => w.toLowerCase());
    if (words.length >= 2) return [...words.slice(1), words[0]].join(' ');
    return words[0];
  }
  return `room ${loc.id}`;
}

export function createWorldState(db: GameDatabase, seed?: number): WorldState {
  const prng = new SeededPRNG(seed);
  const locations: LocationData[] = db.locations.map((loc) => ({
    ...loc,
    nameWords: [...loc.nameWords],
    exits: loc.exits.map((e) => ({ ...e })),
  }));

  const objects: ObjectEntity[] = db.objects.map((obj) => ({
    ...obj,
    locations: [...obj.locations],
    flags: { ...obj.flags },
    nameWords: [...obj.nameWords],
    actionHandlers: { ...obj.actionHandlers },
    queuedClauses: [...obj.queuedClauses],
    customState: obj.customState ? { ...obj.customState } : {},
  }));

  // v1.2 Moon-Letters Map Secret Route: in 25% of new games, hide one mountain exit at startup
  let moonLettersActive = false;
  if (db.isFullTape && prng.next() < 0.25) {
    const mountainSideDoorRoom = locations.find((l) => l.id === 42 || l.id === 43);
    if (mountainSideDoorRoom && mountainSideDoorRoom.exits.length > 0) {
      mountainSideDoorRoom.exits[0].hiddenByMoonLetters = true;
      moonLettersActive = true;
    }
  }

  const objectMap = new Map<number, ObjectEntity>();
  objects.forEach((o) => objectMap.set(o.id, o));

  const locationMap = new Map<number, LocationData>();
  locations.forEach((l) => locationMap.set(l.id, l));

  const visitedMilestones = new Set<number>([1]);
  const visitedRooms = new Set<number>([1]);

  return {
    db,
    prng,
    locations,
    objects,
    objectMap,
    locationMap,
    queuedParsedClauses: new Map(),
    playerId: 0,
    currentRoomId: 1,
    turnCount: 0,
    nightDay: 1, // Game begins at morning in Bag End
    turnsInPhase: 0,
    moonLettersActive,
    moonLettersRevealed: false,
    visitedMilestones,
    visitedRooms,
    gameOver: false,
    victory: false,
    paused: false,
    lastObjectId: null,
    lastCharacterId: null,
    animactionLog: [],
  };
}

/**
 * ContainerLit: checks whether an object or any open/transparent container inside it provides light.
 */
export function isContainerLit(state: WorldState, objId: number, depth = 0): boolean {
  if (depth > 8) return false;
  const obj = state.objectMap.get(objId);
  if (!obj) return false;
  if (obj.flags.lightSource && obj.flags.fullOrLit && !obj.flags.brokenOrDead) {
    return true;
  }
  // If container is open (or is a character carrying a lit object), check children
  const canSeeInside = obj.flags.isCharacter || obj.flags.openOrSit;
  if (!canSeeInside) return false;

  for (const child of state.objects) {
    if (child.containerId === objId && isContainerLit(state, child.id, depth + 1)) {
      return true;
    }
  }
  return false;
}

/**
 * LocationLit: returns true if the room is naturally lit (or outdoor daytime)
 * or contains an active lightSource (directly or in an open container / carried).
 */
export function isLocationLit(state: WorldState, roomId: number): boolean {
  const loc = state.locationMap.get(roomId);
  if (!loc) return false;
  if (loc.lit) return true;
  if (loc.isOutdoor && state.nightDay === 1) return true;

  for (const obj of state.objects) {
    if (obj.containerId === 0xff && obj.locations.includes(roomId)) {
      if (isContainerLit(state, obj.id)) return true;
    }
  }
  return false;
}

/**
 * Returns the room ID where an entity currently resides (resolving container chains).
 */
export function getEntityRoomId(state: WorldState, objId: number, depth = 0): number {
  if (depth > 8) return 0;
  const obj = state.objectMap.get(objId);
  if (!obj) return 0;
  if (obj.containerId !== 0xff) {
    return getEntityRoomId(state, obj.containerId, depth + 1);
  }
  return obj.locations[0] ?? 0;
}

/**
 * Collects all objects currently visible/reachable in the actor's scope
 * (inventory, current room, and contents of open containers/characters).
 */
export function getScopeObjects(state: WorldState, actorId: number): ObjectEntity[] {
  const roomId = getEntityRoomId(state, actorId);
  const result: ObjectEntity[] = [];
  const visited = new Set<number>();

  const addChildren = (parentId: number) => {
    for (const o of state.objects) {
      if (o.containerId === parentId && !visited.has(o.id)) {
        visited.add(o.id);
        result.push(o);
        if (o.flags.openOrSit || o.id === actorId) {
          addChildren(o.id);
        }
      }
    }
  };

  // Objects directly in actor's room
  for (const o of state.objects) {
    if (o.containerId === 0xff && o.locations.includes(roomId) && !visited.has(o.id)) {
      visited.add(o.id);
      result.push(o);
      if (o.flags.openOrSit || o.flags.isCharacter) {
        addChildren(o.id);
      }
    }
  }

  // Actor's own inventory
  addChildren(actorId);

  return result;
}

export function getCarryLoad(state: WorldState, containerId: number): number {
  let total = 0;
  for (const o of state.objects) {
    if (o.containerId === containerId) {
      total += o.id === 41 ? 24 : Math.max(1, o.size);
    }
  }
  return total;
}

/**
 * Object_MoveContents_Recurse: moves an object (and anything inside or riding on it)
 * to a target location.
 */
export function moveObjectAndContentsToRoom(
  state: WorldState,
  objId: number,
  targetRoomId: number,
  visited = new Set<number>()
): void {
  if (visited.has(objId)) return;
  visited.add(objId);

  const obj = state.objectMap.get(objId);
  if (!obj) return;
  obj.locations = [targetRoomId];

  if (objId === state.playerId) {
    state.currentRoomId = targetRoomId;
    if (targetRoomId > 0) {
      state.visitedRooms.add(targetRoomId);
    }
    const loc = state.locationMap.get(targetRoomId);
    if (
      loc &&
      (loc.isMilestone ||
        targetRoomId === 41 ||
        targetRoomId === 17 ||
        targetRoomId === 9 ||
        targetRoomId === 13 ||
        targetRoomId === 26 ||
        targetRoomId === 28 ||
        targetRoomId === 30 ||
        targetRoomId === 32 ||
        targetRoomId === 33 ||
        targetRoomId === 35)
    ) {
      state.visitedMilestones.add(targetRoomId);
    }
  }

  for (const child of state.objects) {
    if (child.containerId === objId || child.sittingOnId === objId) {
      moveObjectAndContentsToRoom(state, child.id, targetRoomId, visited);
    }
  }
}

/**
 * Computes PercentageComplete (0.0% to 100.0%) across milestone rooms and key treasures.
 */
export function calculatePercentageComplete(state: WorldState): number {
  const milestoneRooms = state.locations.filter((l) => l.isMilestone).map((l) => l.id);
  const baseMilestones = new Set<number>([...milestoneRooms, 1, 5, 9, 13, 17, 28, 32, 35, 41]);
  let score = 0;
  let maxScore = baseMilestones.size + 4; // +4 key treasures/events

  for (const r of baseMilestones) {
    if (state.visitedMilestones.has(r)) score++;
  }

  // Key treasures in Bilbo's inventory or chest in Bag End
  const keyItems = [3, 14, 16, 35]; // Curious Map, Sting, Ring, Valuable Treasure
  for (const itemId of keyItems) {
    const item = state.objectMap.get(itemId);
    if (item && (item.containerId === 0 || (item.containerId === 37 && getEntityRoomId(state, 37) === 1) || (item.containerId === 0xff && item.locations.includes(1)))) {
      score += 1;
    }
  }
  if (state.objectMap.get(60)?.flags.brokenOrDead) score += 2; // Smaug defeated

  const pct = Math.min(100, (score / Math.max(1, maxScore)) * 100);
  return Math.round(pct * 10) / 10;
}
