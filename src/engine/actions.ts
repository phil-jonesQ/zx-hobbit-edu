import { ObjectEntity } from '../assets/types';
import { directionCodeToWord, directionWordToCode, resolveNounInScope } from '../parser/inglishParser';
import { ParsedClause } from '../parser/types';
import {
  calculatePercentageComplete,
  formatLocationName,
  formatObjectName,
  getCarryLoad,
  getEntityRoomId,
  getScopeObjects,
  isLocationLit,
  moveObjectAndContentsToRoom,
  WorldState,
} from './worldState';

export interface ActionExecutionResult {
  messages: string[];
  advanceWorldTurn: boolean;
  systemCommand?: 'SAVE' | 'LOAD' | 'PAUSE' | 'QUIT';
  redrawPicture?: boolean;
}

function samePlaceAsPlayer(state: WorldState, actorId: number): boolean {
  if (actorId === state.playerId) return true;
  return getEntityRoomId(state, actorId) === state.currentRoomId && isLocationLit(state, state.currentRoomId);
}

function actorLabel(state: WorldState, actorId: number): string {
  if (actorId === state.playerId) return 'You';
  const actor = state.objectMap.get(actorId);
  return actor ? capitalizeFirst(formatObjectName(actor)) : 'Someone';
}

function capitalizeFirst(s: string): string {
  if (!s) return s;
  return s[0].toUpperCase() + s.slice(1);
}

/**
 * Generates the authentic ZX Spectrum room description, visible exits, items, and characters.
 */
export function describeCurrentRoom(state: WorldState): string[] {
  const room = state.locationMap.get(state.currentRoomId);
  if (!room) return ['You are nowhere.'];

  if (!isLocationLit(state, state.currentRoomId)) {
    return ['It is dark. You cannot see anything.'];
  }

  const lines: string[] = [];
  const desc = formatLocationName(room);
  const prefix = /^(outside|on|in|at|by|near)/i.test(desc) ? 'You are ' : 'You are in ';
  lines.push(`${prefix}${desc}.`);

  // Exits
  const visibleExits = room.exits.filter((e) => !e.hiddenByMoonLetters);
  if (visibleExits.length > 0) {
    const dirNames = visibleExits.map((e) => directionCodeToWord(e.direction).toLowerCase());
    lines.push(`Exits lead ${dirNames.join(', ')}.`);
  } else {
    lines.push('There are no visible exits.');
  }

  // Visible objects & characters in room
  const roomObjs = state.objects.filter(
    (o) => o.id !== state.playerId && o.containerId === 0xff && o.locations.includes(state.currentRoomId) && o.flags.visible
  );

  for (const obj of roomObjs) {
    const name = formatObjectName(obj);
    if (obj.flags.isCharacter) {
      if (obj.flags.brokenOrDead) {
        lines.push(`There is a dead ${name} here.`);
      } else {
        lines.push(`${capitalizeFirst(name)} is here.`);
      }
    } else {
      const stateTag =
        obj.flags.locked
          ? ' (locked)'
          : obj.nameWords.includes('DOOR') || obj.nameWords.includes('CHEST') || obj.nameWords.includes('CUPBOARD')
            ? obj.flags.openOrSit
              ? ' (open)'
              : ' (closed)'
            : '';
      lines.push(`You see a ${name}${stateTag}.`);
      if (obj.flags.openOrSit) {
        const inside = state.objects.filter((c) => c.containerId === obj.id && c.flags.visible);
        if (inside.length > 0) {
          lines.push(`Inside the ${name} you see: ${inside.map((c) => formatObjectName(c)).join(', ')}.`);
        }
      }
    }
  }

  const player = state.objectMap.get(state.playerId);
  if (player?.sittingOnId !== null && player?.sittingOnId !== undefined) {
    const mount = state.objectMap.get(player.sittingOnId);
    if (mount) lines.push(`You are inside the ${formatObjectName(mount)}.`);
  }

  return lines;
}

function keyMatchesDoor(key: ObjectEntity, door: ObjectEntity): boolean {
  const keyWords = key.nameWords.map((w) => w.toUpperCase());
  const doorWords = door.nameWords.map((w) => w.toUpperCase());
  if (!keyWords.includes('KEY')) return false;
  // Match specific adjectives (RED -> RED, CURIOUS -> SMALL CURIOUS, LARGE -> HEAVY ROCK, GOLDEN -> VALUABLE/MOUNTAINS)
  if (keyWords.includes('RED') && doorWords.includes('RED')) return true;
  if (keyWords.includes('CURIOUS') && (doorWords.includes('TRAP') || doorWords.includes('GOBLINS'))) return true;
  if (keyWords.includes('LARGE') && (doorWords.includes('HEAVY') || doorWords.includes('ROCK') || doorWords.includes('PORTCULLIS'))) return true;
  if (keyWords.includes('GOLDEN') && (doorWords.includes('MOUNTAINS') || doorWords.includes('SIDE') || doorWords.includes('MAGIC'))) return true;
  return false;
}

function tryMoveActor(state: WorldState, actorId: number, dirCode: number): { ok: boolean; messages: string[]; moved: boolean } {
  const actor = state.objectMap.get(actorId);
  if (!actor) return { ok: false, messages: [], moved: false };
  const fromRoomId = getEntityRoomId(state, actorId);
  const room = state.locationMap.get(fromRoomId);
  if (!room) return { ok: false, messages: [], moved: false };

  const emit = (msg: string) => (samePlaceAsPlayer(state, actorId) ? [msg] : []);

  if (actorId === state.playerId && !isLocationLit(state, fromRoomId)) {
    // Allow cautious blind movement only 35% of the time or block safely
    if (state.prng.next() < 0.5) {
      return { ok: true, messages: ['It is too dark to see where you are going.'], moved: false };
    }
  }

  const exit = room.exits.find((e) => e.direction === dirCode && !e.hiddenByMoonLetters);
  if (!exit) {
    return {
      ok: true,
      messages: actorId === state.playerId ? ["You can't go that way."] : [],
      moved: false,
    };
  }

  // Check if tied to a heavy object
  if (actor.tiedToId !== null) {
    return {
      ok: true,
      messages: emit(`${actorLabel(state, actorId)} ${actorId === 0 ? 'are' : 'is'} tied and cannot leave!`),
      moved: false,
    };
  }

  // Check gate object (closed door, spider web, river)
  if (exit.gateObjectId > 0) {
    const gate = state.objectMap.get(exit.gateObjectId);
    if (gate && !gate.flags.brokenOrDead) {
      const gateName = formatObjectName(gate);
      if (gate.nameWords.includes('WEB')) {
        return {
          ok: true,
          messages: emit(`A thick ${gateName} blocks the way!`),
          moved: false,
        };
      }
      if (gate.nameWords.includes('RIVER')) {
        const boat = state.objectMap.get(41); // wooden boat
        const ridingBoat = actor.sittingOnId === 41 || (boat && boat.containerId === actorId);
        if (!ridingBoat) {
          return {
            ok: true,
            messages: emit(`The ${gateName} is too swift and deep to cross without a boat!`),
            moved: false,
          };
        }
      } else if (!gate.flags.openOrSit && !gate.nameWords.includes('CRACK')) {
        return {
          ok: true,
          messages: emit(`The ${gateName} is closed.`),
          moved: false,
        };
      }
    }
  }

  // If actor is riding/sitting inside a portable container (barrel/boat), move the container with actor
  if (actor.sittingOnId !== null) {
    const mount = state.objectMap.get(actor.sittingOnId);
    if (mount && (mount.id === 19 || mount.id === 41)) {
      moveObjectAndContentsToRoom(state, mount.id, exit.targetRoomId);
    } else {
      actor.sittingOnId = null;
      moveObjectAndContentsToRoom(state, actorId, exit.targetRoomId);
    }
  } else {
    moveObjectAndContentsToRoom(state, actorId, exit.targetRoomId);
  }

  if (actorId === state.playerId) {
    return { ok: true, messages: describeCurrentRoom(state), moved: true };
  }
  return { ok: true, messages: [], moved: true };
}

/**
 * Executes a single parsed Inglish clause in the world simulation.
 */
export function executeClause(state: WorldState, clause: ParsedClause): ActionExecutionResult {
  const actorId = clause.actorId;
  const actor = state.objectMap.get(actorId);
  if (!actor || actor.flags.brokenOrDead) {
    return { messages: [], advanceWorldTurn: false };
  }

  const actorRoomId = getEntityRoomId(state, actorId);
  const currentLocation = state.locationMap.get(actorRoomId);
  const scope = getScopeObjects(state, actorId);
  const isPlayer = actorId === state.playerId;
  const canSee = isLocationLit(state, actorRoomId);

  const sayOut = (msg: string): string[] => (samePlaceAsPlayer(state, actorId) ? [msg] : []);

  // System commands (player only)
  if (isPlayer) {
    switch (clause.verb) {
      case 'SAVE':
        return { messages: [], advanceWorldTurn: false, systemCommand: 'SAVE' };
      case 'LOAD':
        return { messages: [], advanceWorldTurn: false, systemCommand: 'LOAD' };
      case 'PAUSE':
        return { messages: [], advanceWorldTurn: false, systemCommand: 'PAUSE' };
      case 'QUIT':
        return { messages: [], advanceWorldTurn: false, systemCommand: 'QUIT' };
      case 'SCORE': {
        const pct = calculatePercentageComplete(state).toFixed(1);
        return {
          messages: [`You have mastered ${pct}% of this adventure (Turn ${state.turnCount}).`],
          advanceWorldTurn: false,
        };
      }
      case 'HELP':
        return {
          messages: [
            'Use plain English: LOOK, TAKE SWORD, OPEN DOOR, ASK GANDALF ABOUT MAP, SAY TO THORIN "OPEN CHEST", ATTACK GOBLIN WITH SWORD.',
            'Arrows move N/S/E/W. @ repeats last command. SAVE, LOAD, SCORE, PAUSE, QUIT.',
          ],
          advanceWorldTurn: false,
        };
      case 'WAIT':
        return {
          messages: ['Time passes...'],
          advanceWorldTurn: true,
        };
      case 'INVENTORY': {
        const carried = state.objects.filter((o) => o.containerId === actorId);
        if (carried.length === 0) {
          return { messages: ['You are carrying nothing.'], advanceWorldTurn: false };
        }
        return {
          messages: ['You are carrying: ' + carried.map((o) => formatObjectName(o)).join(', ') + '.'],
          advanceWorldTurn: false,
        };
      }
      case 'LOOK':
        if (!clause.noun1) {
          return { messages: describeCurrentRoom(state), advanceWorldTurn: false, redrawPicture: true };
        }
        break;
    }
  }

  // Movement (GO <DIRECTION>)
  if (clause.verb === 'GO' && clause.direction) {
    const dirCode = directionWordToCode(clause.direction);
    if (dirCode === null) {
      return { messages: sayOut("You can't go that way."), advanceWorldTurn: false };
    }
    const res = tryMoveActor(state, actorId, dirCode);
    return {
      messages: res.messages,
      advanceWorldTurn: res.moved,
      redrawPicture: isPlayer && res.moved,
    };
  }

  // SAY TO <CHARACTER> "<CLAUSES>"
  if (clause.verb === 'SAY' && clause.quotedSpeech) {
    const targetRes = resolveNounInScope(
      clause.quotedSpeech.targetPhrase,
      scope,
      currentLocation,
      state.lastObjectId,
      state.lastCharacterId,
      state.objects
    );
    if (targetRes.kind !== 'object' || !targetRes.object.flags.isCharacter) {
      return { messages: sayOut("You don't see them here."), advanceWorldTurn: false };
    }
    const target = targetRes.object;
    state.lastCharacterId = target.id;
    if (target.flags.brokenOrDead) {
      return { messages: sayOut(`The ${formatObjectName(target)} is dead and cannot hear you.`), advanceWorldTurn: true };
    }

    const innerClauses = clause.quotedSpeech.innerClauses.map((c) => ({
      ...c,
      actorId: target.id,
      actorName: formatObjectName(target),
    }));

    if (target.affinity < 10) {
      return {
        messages: sayOut(`${capitalizeFirst(formatObjectName(target))} ignores your words!`),
        advanceWorldTurn: true,
      };
    }

    const q = state.queuedParsedClauses.get(target.id) ?? [];
    q.push(...innerClauses);
    state.queuedParsedClauses.set(target.id, q);

    return {
      messages: sayOut(`${capitalizeFirst(formatObjectName(target))} nods thoughtfully.`),
      advanceWorldTurn: true,
    };
  }

  // Resolve noun1 & noun2
  const res1 = resolveNounInScope(
    clause.noun1,
    scope,
    currentLocation,
    state.lastObjectId,
    state.lastCharacterId,
    state.objects
  );

  // Handle ALL expansion for TAKE / DROP / EXAMINE
  if (res1.kind === 'all') {
    const candidates = res1.objects.filter((o) => {
      if (clause.verb === 'TAKE') return o.containerId !== actorId && o.size < 100 && !o.flags.isCharacter;
      if (clause.verb === 'DROP') return o.containerId === actorId;
      return true;
    });
    if (candidates.length === 0) {
      return { messages: sayOut('There is nothing here to do that with.'), advanceWorldTurn: false };
    }
    const msgs: string[] = [];
    for (const obj of candidates) {
      const subClause: ParsedClause = {
        ...clause,
        noun1: { adjectives: [], noun: obj.nameWords[0] ?? '', isAll: false, isPronoun: false, rawText: formatObjectName(obj) },
      };
      // Direct single execution
      const single = executeSingleTargetVerb(state, actorId, subClause, obj, null, canSee);
      msgs.push(...single.messages);
    }
    return { messages: msgs, advanceWorldTurn: true };
  }

  // Special: From west bank of Black River (room 66), allow targeting the wooden boat (#41) on the east bank (room 67)
  if (
    ['PULL', 'THROW', 'TIE', 'TAKE', 'GET'].includes(clause.verb ?? '') &&
    actorRoomId === 66 &&
    clause.noun1?.noun?.toUpperCase() === 'BOAT'
  ) {
    const boat = state.objectMap.get(41);
    if (boat && boat.containerId === 0xff && boat.locations.includes(67)) {
      return executeSingleTargetVerb(state, actorId, clause, boat, null, canSee);
    }
  }

  if (res1.kind === 'none' && clause.noun1) {
    return {
      messages: sayOut(
        isPlayer
          ? `You don't see any ${clause.noun1.rawText.toLowerCase()} here.`
          : `${actorLabel(state, actorId)} looks around in vain.`
      ),
      advanceWorldTurn: false,
    };
  }

  const obj1 = res1.kind === 'object' ? res1.object : null;
  if (obj1) {
    if (obj1.flags.isCharacter) state.lastCharacterId = obj1.id;
    else state.lastObjectId = obj1.id;
  }

  let obj2: ObjectEntity | null = null;
  if (clause.noun2) {
    const res2 = resolveNounInScope(
      clause.noun2,
      scope,
      currentLocation,
      state.lastObjectId,
      state.lastCharacterId,
      state.objects
    );
    if (res2.kind === 'object') {
      obj2 = res2.object;
    } else if (res2.kind === 'none' && clause.verb !== 'ASK') {
      return {
        messages: sayOut(`You don't see any ${clause.noun2.rawText.toLowerCase()} here.`),
        advanceWorldTurn: false,
      };
    }
  }

  return executeSingleTargetVerb(state, actorId, clause, obj1, obj2, canSee);
}

function executeSingleTargetVerb(
  state: WorldState,
  actorId: number,
  clause: ParsedClause,
  obj1: ObjectEntity | null,
  obj2: ObjectEntity | null,
  canSee: boolean
): ActionExecutionResult {
  const actor = state.objectMap.get(actorId)!;
  const actorRoomId = getEntityRoomId(state, actorId);
  const isPlayer = actorId === state.playerId;
  const sayOut = (msg: string): string[] => (samePlaceAsPlayer(state, actorId) ? [msg] : []);
  const verb = clause.verb ?? '';

  if (isPlayer && !canSee && !['WAIT', 'INVENTORY', 'LOOK', 'LIGHT'].includes(verb)) {
    return { messages: ['It is pitch black. You cannot see anything!'], advanceWorldTurn: true };
  }

  // EXAMINE / LOOK AT
  if (verb === 'EXAMINE' || (verb === 'LOOK' && obj1)) {
    if (!obj1) return { messages: describeCurrentRoom(state), advanceWorldTurn: false };
    obj1.customState = { ...(obj1.customState ?? {}), examined: true };
    const name = formatObjectName(obj1);
    const extraRingHint =
      obj1.id === 16
        ? 'A smooth band of gold that feels strangely warm and promises invisibility if worn.'
        : obj1.description && obj1.description !== name
          ? `${capitalizeFirst(name)}: ${obj1.description}.`
          : `You see nothing special about the ${name}.`;
    const msgs = sayOut(extraRingHint);
    if (obj1.flags.openOrSit && !obj1.flags.isCharacter) {
      const inside = state.objects.filter((c) => c.containerId === obj1.id && c.flags.visible);
      if (inside.length > 0) {
        msgs.push(...sayOut(`Inside it contains: ${inside.map((c) => formatObjectName(c)).join(', ')}.`));
      }
    }
    if (obj1.id === 14 && state.objects.some((o) => o.flags.isCharacter && !o.flags.brokenOrDead && o.nameWords.includes('GOBLIN') && getEntityRoomId(state, o.id) === actorRoomId)) {
      msgs.push(...sayOut('The short strong sword glows with a faint blue light!'));
    }
    return { messages: msgs, advanceWorldTurn: true };
  }

  // TAKE / GET (including TAKE OFF <worn item>)
  if (verb === 'TAKE') {
    if (!obj1) return { messages: sayOut('Take what?'), advanceWorldTurn: false };
    const name = formatObjectName(obj1);
    if (clause.preposition1 === 'OFF') {
      if (obj1.containerId === actorId && obj1.customState?.worn) {
        obj1.customState = { ...(obj1.customState ?? {}), worn: false };
        if (obj1.id === 16 || obj1.nameWords.includes('RING')) {
          actor.customState = { ...(actor.customState ?? {}), invisible: false };
          return {
            messages: sayOut(`You slip off the ${name} and become visible once more.`),
            advanceWorldTurn: true,
          };
        }
        return { messages: sayOut(`You take off the ${name}.`), advanceWorldTurn: true };
      }
      return { messages: sayOut(`You aren't wearing the ${name}.`), advanceWorldTurn: false };
    }
    if (obj1.containerId === actorId) {
      return { messages: sayOut(`${actorLabel(state, actorId)} already ${isPlayer ? 'have' : 'has'} the ${name}.`), advanceWorldTurn: false };
    }
    if (obj1.flags.isCharacter && !obj1.flags.brokenOrDead) {
      return { messages: sayOut(`The ${name} refuses to be picked up!`), advanceWorldTurn: true };
    }
    if (obj1.size >= 100 || obj1.locations.length > 1) {
      return { messages: sayOut(`The ${name} is far too heavy to carry.`), advanceWorldTurn: true };
    }
    if (obj1.containerId !== 0xff && obj1.containerId !== actorRoomId) {
      const holder = state.objectMap.get(obj1.containerId);
      if (holder && holder.flags.isCharacter && !holder.flags.brokenOrDead && holder.affinity < 30) {
        return { messages: sayOut(`${capitalizeFirst(formatObjectName(holder))} won't let you take the ${name}!`), advanceWorldTurn: true };
      }
    }
    if (obj1.id === 41 && actorRoomId === 66 && obj1.containerId === 0xff && obj1.locations.includes(67)) {
      const hasRope = state.objects.some((o) => o.id === 18 && o.containerId === actorId);
      if (!hasRope) {
        return {
          messages: sayOut('The wooden boat is on the far bank of the black river. You need a rope to reach it.'),
          advanceWorldTurn: false,
        };
      }
      obj1.locations = [66];
      obj1.containerId = actorId;
      return {
        messages: sayOut('You cast your rope across the black river, hook the wooden boat, and pull it in!'),
        advanceWorldTurn: true,
      };
    }
    const effectiveSize = obj1.id === 41 ? 24 : Math.max(1, obj1.size);
    const load = getCarryLoad(state, actorId);
    if (load + effectiveSize > Math.max(32, actor.volume)) {
      return { messages: sayOut(`${actorLabel(state, actorId)} ${isPlayer ? 'are' : 'is'} carrying too much already!`), advanceWorldTurn: true };
    }
    obj1.containerId = actorId;
    obj1.locations = [actorRoomId];
    return {
      messages: sayOut(`${actorLabel(state, actorId)} ${isPlayer ? 'take' : 'takes'} the ${name}.`),
      advanceWorldTurn: true,
    };
  }

  // DROP
  if (verb === 'DROP') {
    if (!obj1) return { messages: sayOut('Drop what?'), advanceWorldTurn: false };
    const name = formatObjectName(obj1);
    if (obj1.containerId !== actorId) {
      return { messages: sayOut(`${actorLabel(state, actorId)} ${isPlayer ? 'do' : 'does'} not have the ${name}.`), advanceWorldTurn: false };
    }
    if (obj1.customState?.worn) {
      obj1.customState = { ...(obj1.customState ?? {}), worn: false };
      if (obj1.id === 16 || obj1.nameWords.includes('RING')) {
        actor.customState = { ...(actor.customState ?? {}), invisible: false };
      }
    }
    obj1.containerId = 0xff;
    moveObjectAndContentsToRoom(state, obj1.id, actorRoomId);
    return {
      messages: sayOut(`${actorLabel(state, actorId)} ${isPlayer ? 'drop' : 'drops'} the ${name}.`),
      advanceWorldTurn: true,
    };
  }

  // WEAR / PUT ON
  if (verb === 'WEAR' || (verb === 'PUT' && clause.preposition1 === 'ON' && !obj2)) {
    if (!obj1) return { messages: sayOut('Wear what?'), advanceWorldTurn: false };
    const name = formatObjectName(obj1);
    if (obj1.containerId !== actorId) {
      return { messages: sayOut(`You aren't carrying the ${name}.`), advanceWorldTurn: false };
    }
    if (obj1.id === 16 || obj1.nameWords.includes('RING')) {
      if (obj1.customState?.worn) {
        return { messages: sayOut(`You are already wearing the ${name}.`), advanceWorldTurn: false };
      }
      obj1.customState = { ...(obj1.customState ?? {}), worn: true };
      actor.customState = { ...(actor.customState ?? {}), invisible: true };
      return {
        messages: sayOut(`You slip the ${name} onto your finger and vanish from sight!`),
        advanceWorldTurn: true,
      };
    }
    return { messages: sayOut(`You can't wear the ${name}.`), advanceWorldTurn: false };
  }

  // PUT <OBJ1> IN / ON <OBJ2>
  if (verb === 'PUT') {
    if (!obj1 || !obj2) return { messages: sayOut('Put what where?'), advanceWorldTurn: false };
    const n1 = formatObjectName(obj1);
    const n2 = formatObjectName(obj2);
    if (obj1.id === obj2.id) return { messages: sayOut("You can't put something inside itself."), advanceWorldTurn: false };
    if (!obj2.flags.openOrSit && !obj2.flags.isCharacter) {
      return { messages: sayOut(`The ${n2} is closed.`), advanceWorldTurn: true };
    }
    const rem = obj2.volume - getCarryLoad(state, obj2.id);
    if (obj1.size > Math.max(4, rem)) {
      return { messages: sayOut(`The ${n2} is too full for the ${n1}.`), advanceWorldTurn: true };
    }
    if (obj1.customState?.worn) {
      obj1.customState = { ...(obj1.customState ?? {}), worn: false };
      if (obj1.id === 16 || obj1.nameWords.includes('RING')) {
        actor.customState = { ...(actor.customState ?? {}), invisible: false };
      }
    }
    obj1.containerId = obj2.id;
    moveObjectAndContentsToRoom(state, obj1.id, getEntityRoomId(state, obj2.id));
    return {
      messages: sayOut(`${actorLabel(state, actorId)} ${isPlayer ? 'put' : 'puts'} the ${n1} into the ${n2}.`),
      advanceWorldTurn: true,
    };
  }

  // CLIMB IN / ON / ENTER
  if (verb === 'CLIMB' || verb === 'ENTER' || verb === 'SIT') {
    if (!obj1) return { messages: sayOut('Climb into what?'), advanceWorldTurn: false };
    const name = formatObjectName(obj1);
    // If obj1 is an open door/gate, walk through it!
    const currentRoom = state.locationMap.get(actorRoomId);
    const gateExit = currentRoom?.exits.find((e) => e.gateObjectId === obj1.id && !e.hiddenByMoonLetters);
    if (gateExit) {
      const res = tryMoveActor(state, actorId, gateExit.direction);
      return { messages: res.messages, advanceWorldTurn: res.moved, redrawPicture: isPlayer && res.moved };
    }
    if (actor.size > obj1.size && obj1.id !== 41 && obj1.id !== 19) {
      return { messages: sayOut(`You cannot fit into the ${name}.`), advanceWorldTurn: true };
    }
    actor.sittingOnId = obj1.id;
    return {
      messages: sayOut(`${actorLabel(state, actorId)} ${isPlayer ? 'climb' : 'climbs'} into the ${name}.`),
      advanceWorldTurn: true,
    };
  }

  // EXIT / STAND
  if (verb === 'EXIT' || verb === 'STAND') {
    if (actor.sittingOnId !== null) {
      const prev = state.objectMap.get(actor.sittingOnId);
      actor.sittingOnId = null;
      return {
        messages: sayOut(`${actorLabel(state, actorId)} ${isPlayer ? 'climb' : 'climbs'} out of the ${prev ? formatObjectName(prev) : 'container'}.`),
        advanceWorldTurn: true,
      };
    }
    const outRes = tryMoveActor(state, actorId, 12);
    return { messages: outRes.messages, advanceWorldTurn: outRes.moved, redrawPicture: isPlayer && outRes.moved };
  }

  // OPEN
  if (verb === 'OPEN') {
    if (!obj1) return { messages: sayOut('Open what?'), advanceWorldTurn: false };
    const name = formatObjectName(obj1);
    if (obj1.flags.locked) {
      return { messages: sayOut(`The ${name} is locked.`), advanceWorldTurn: true };
    }
    if (obj1.flags.openOrSit) {
      return { messages: sayOut(`The ${name} is already open.`), advanceWorldTurn: false };
    }
    obj1.flags.openOrSit = true;
    const msgs = sayOut(`${actorLabel(state, actorId)} ${isPlayer ? 'open' : 'opens'} the ${name}.`);
    const inside = state.objects.filter((o) => o.containerId === obj1.id && o.flags.visible);
    if (inside.length > 0) {
      msgs.push(...sayOut(`Inside you see: ${inside.map((o) => formatObjectName(o)).join(', ')}.`));
    }
    return { messages: msgs, advanceWorldTurn: true };
  }

  // CLOSE
  if (verb === 'CLOSE') {
    if (!obj1) return { messages: sayOut('Close what?'), advanceWorldTurn: false };
    const name = formatObjectName(obj1);
    if (!obj1.flags.openOrSit) {
      return { messages: sayOut(`The ${name} is already closed.`), advanceWorldTurn: false };
    }
    obj1.flags.openOrSit = false;
    return {
      messages: sayOut(`${actorLabel(state, actorId)} ${isPlayer ? 'close' : 'closes'} the ${name}.`),
      advanceWorldTurn: true,
    };
  }

  // UNLOCK / LOCK
  if (verb === 'UNLOCK' || verb === 'LOCK') {
    if (!obj1) return { messages: sayOut(`${capitalizeFirst(verb.toLowerCase())} what?`), advanceWorldTurn: false };
    const name = formatObjectName(obj1);
    const key = obj2 ?? state.objects.find((o) => o.containerId === actorId && keyMatchesDoor(o, obj1));
    if (!key) {
      return { messages: sayOut(`You don't have the right key for the ${name}.`), advanceWorldTurn: true };
    }
    if (!keyMatchesDoor(key, obj1)) {
      return { messages: sayOut(`The ${formatObjectName(key)} does not fit the ${name}.`), advanceWorldTurn: true };
    }
    obj1.flags.locked = verb === 'LOCK';
    if (verb === 'UNLOCK') obj1.flags.openOrSit = true;
    return {
      messages: sayOut(`${actorLabel(state, actorId)} ${verb.toLowerCase()}${isPlayer ? '' : 's'} the ${name} with the ${formatObjectName(key)}.`),
      advanceWorldTurn: true,
    };
  }

  // TIE / UNTIE
  if (verb === 'TIE') {
    if (!obj1) return { messages: sayOut('Tie what?'), advanceWorldTurn: false };
    const target = obj2 ?? state.objects.find((o) => o.id !== obj1.id && o.containerId === 0xff && o.locations.includes(actorRoomId));
    if (!target) return { messages: sayOut('Tie it to what?'), advanceWorldTurn: false };
    obj1.tiedToId = target.id;
    target.tiedToId = obj1.id;
    return {
      messages: sayOut(`${actorLabel(state, actorId)} ${isPlayer ? 'tie' : 'ties'} the ${formatObjectName(obj1)} to the ${formatObjectName(target)}.`),
      advanceWorldTurn: true,
    };
  }

  if (verb === 'UNTIE') {
    if (!obj1) return { messages: sayOut('Untie what?'), advanceWorldTurn: false };
    if (obj1.tiedToId !== null) {
      const other = state.objectMap.get(obj1.tiedToId);
      if (other && other.tiedToId === obj1.id) other.tiedToId = null;
      obj1.tiedToId = null;
      return { messages: sayOut(`The ${formatObjectName(obj1)} is untied.`), advanceWorldTurn: true };
    }
    return { messages: sayOut(`The ${formatObjectName(obj1)} is not tied to anything.`), advanceWorldTurn: false };
  }

  // DRINK / POUR / FILL
  if (verb === 'DRINK') {
    if (!obj1) return { messages: sayOut('Drink what?'), advanceWorldTurn: false };
    if (!obj1.flags.liquid) return { messages: sayOut(`You can't drink the ${formatObjectName(obj1)}!`), advanceWorldTurn: false };
    if (obj1.size === 0 && !obj1.flags.fullOrLit) return { messages: sayOut('There is none left to drink.'), advanceWorldTurn: false };
    if (obj1.id === 20) {
      // Wine
      obj1.containerId = 0;
      obj1.locations = [0];
    }
    return { messages: sayOut(`${actorLabel(state, actorId)} ${isPlayer ? 'drink' : 'drinks'} the ${formatObjectName(obj1)}. Refreshing!`), advanceWorldTurn: true };
  }

  if (verb === 'POUR') {
    if (!obj1 || !obj1.flags.liquid) return { messages: sayOut('Pour what liquid?'), advanceWorldTurn: false };
    obj1.containerId = 0xff;
    obj1.locations = [actorRoomId];
    return { messages: sayOut(`${actorLabel(state, actorId)} ${isPlayer ? 'pour' : 'pours'} out the ${formatObjectName(obj1)}.`), advanceWorldTurn: true };
  }

  if (verb === 'LIGHT' || verb === 'EXTINGUISH') {
    if (!obj1 || !obj1.flags.lightSource) return { messages: sayOut(`You can't ${verb.toLowerCase()} that.`), advanceWorldTurn: false };
    obj1.flags.fullOrLit = verb === 'LIGHT';
    return {
      messages: sayOut(`The ${formatObjectName(obj1)} is now ${verb === 'LIGHT' ? 'lit' : 'extinguished'}.`),
      advanceWorldTurn: true,
      redrawPicture: isPlayer,
    };
  }

  // READ / ASK / GIVE (Moon-Letters & NPC interaction)
  if (verb === 'READ') {
    if (!obj1) return { messages: sayOut('Read what?'), advanceWorldTurn: false };
    if (obj1.id === 3) {
      const elrondInRoom = getEntityRoomId(state, 65) === actorRoomId && !state.objectMap.get(65)?.flags.brokenOrDead;
      if (elrondInRoom && state.moonLettersActive && !state.moonLettersRevealed) {
        revealMoonLetters(state);
        return {
          messages: sayOut('Elrond holds the map to the moonlight and reads the secret moon-letters! A hidden mountain path is revealed.'),
          advanceWorldTurn: true,
        };
      }
      return {
        messages: sayOut('The curious map shows the Lonely Mountain and strange moon-letters that only Elrond can read.'),
        advanceWorldTurn: true,
      };
    }
    return { messages: sayOut(`There is nothing written on the ${formatObjectName(obj1)}.`), advanceWorldTurn: true };
  }

  if (verb === 'ASK') {
    if (!obj1 || !obj1.flags.isCharacter) return { messages: sayOut('Ask whom?'), advanceWorldTurn: false };
    const charName = capitalizeFirst(formatObjectName(obj1));
    if (obj1.id === 65 && (obj2?.id === 3 || clause.rawText.toUpperCase().includes('MAP'))) {
      if (state.moonLettersActive && !state.moonLettersRevealed) {
        revealMoonLetters(state);
        return {
          messages: sayOut('Elrond examines the curious map and deciphers the moon-letters, revealing the secret mountain pass!'),
          advanceWorldTurn: true,
        };
      }
      return { messages: sayOut('Elrond says: "Look for the side door in the Misty Mountains."'), advanceWorldTurn: true };
    }
    if (obj1.id === 62) {
      return { messages: sayOut('Gandalf says: "Stay on the path, Bilbo, and beware the trolls!"'), advanceWorldTurn: true };
    }
    if (obj1.id === 63) {
      return { messages: sayOut('Thorin says: "Onward to the Lonely Mountain and our gold!"'), advanceWorldTurn: true };
    }
    if (obj1.id === 68) {
      obj1.customState = { ...(obj1.customState ?? {}), riddled: true };
      const hasRing = getEntityRoomId(state, 16) === 0 || state.objectMap.get(16)?.containerId === 0;
      if (hasRing) {
        return {
          messages: sayOut('Gollum shrieks: "Thief! Baggins! It stole our preciousss!"'),
          advanceWorldTurn: true,
        };
      }
      return {
        messages: sayOut('Gollum cackles from the dark water: "Ask us a riddle, yes, preciousss! Where did we drop it?"'),
        advanceWorldTurn: true,
      };
    }
    return { messages: sayOut(`${charName} says nothing useful.`), advanceWorldTurn: true };
  }

  if (verb === 'GIVE') {
    if (!obj1 || !obj2 || !obj2.flags.isCharacter) return { messages: sayOut('Give what to whom?'), advanceWorldTurn: false };
    if (obj1.containerId !== actorId) return { messages: sayOut(`You don't have the ${formatObjectName(obj1)}.`), advanceWorldTurn: false };
    if (obj1.customState?.worn) {
      obj1.customState = { ...(obj1.customState ?? {}), worn: false };
      if (obj1.id === 16 || obj1.nameWords.includes('RING')) {
        actor.customState = { ...(actor.customState ?? {}), invisible: false };
      }
    }
    obj1.containerId = obj2.id;
    obj2.affinity = Math.min(100, obj2.affinity + 25);
    const msgs = sayOut(`${actorLabel(state, actorId)} ${isPlayer ? 'give' : 'gives'} the ${formatObjectName(obj1)} to ${formatObjectName(obj2)}.`);
    if (obj2.id === 65 && obj1.id === 3 && state.moonLettersActive && !state.moonLettersRevealed) {
      revealMoonLetters(state);
      msgs.push(...sayOut('Elrond reads the moon-letters on the map and reveals the hidden mountain pass!'));
    }
    return { messages: msgs, advanceWorldTurn: true };
  }

  // ATTACK / KILL / HIT / BREAK / CUT / SHOOT / THROW
  if (['ATTACK', 'KILL', 'HIT', 'BREAK', 'CUT', 'SHOOT', 'THROW'].includes(verb)) {
    if (!obj1) return { messages: sayOut(`${capitalizeFirst(verb.toLowerCase())} what?`), advanceWorldTurn: false };
    const targetName = formatObjectName(obj1);

    // Clear tie if breaking/cutting rope
    if ((verb === 'BREAK' || verb === 'CUT') && obj1.tiedToId !== null) {
      const other = state.objectMap.get(obj1.tiedToId);
      if (other) other.tiedToId = null;
      obj1.tiedToId = null;
      return { messages: sayOut(`You sever the ${targetName}!`), advanceWorldTurn: true };
    }

    // Choose weapon: explicit obj2 or best weapon carried
    const weapon =
      obj2 ??
      state.objects
        .filter((o) => o.containerId === actorId && o.strength > 0)
        .sort((a, b) => b.strength - a.strength)[0] ??
      null;

    // Special: Throwing rope across Black River (room 66) pulls wooden boat (#41) from room 67
    if (verb === 'THROW' && obj1.id === 18 && actorRoomId === 66) {
      const boat = state.objectMap.get(41);
      if (boat && boat.containerId === 0xff && boat.locations.includes(67)) {
        boat.locations = [66];
        return {
          messages: sayOut('You throw the rope across the black river, snag the wooden boat, and haul it onto your bank!'),
          advanceWorldTurn: true,
        };
      }
    }

    // Special: Bard + Bow + Strong Arrow vs Smaug
    if (obj1.id === 60 && actorId === 70 && state.objects.some((o) => o.id === 25 && o.containerId === actorId) && state.objects.some((o) => o.id === 26 && o.containerId === actorId)) {
      obj1.flags.brokenOrDead = true;
      return {
        messages: sayOut('Bard looses the black strong arrow from his bow straight into Smaug\'s hollow breast! The great dragon crashes down dead!'),
        advanceWorldTurn: true,
      };
    }

    // Action_Attack formula: attacker.strength + weapon.strength + roll vs target.combatDefense
    const adverbBonus = clause.adverb === 'VICIOUSLY' ? 20 : clause.adverb === 'QUICKLY' ? 10 : 0;
    const roll = state.prng.nextInt(1, 64);
    const weaponStr = weapon ? weapon.strength : 0;
    const attackPower = actor.strength + weaponStr + roll + adverbBonus;

    // Smaug is nearly impervious to normal melee weapons
    if (obj1.id === 60 && actorId !== 70) {
      return {
        messages: sayOut('Your blow bounces harmlessly off Smaug\'s armoured scales!'),
        advanceWorldTurn: true,
      };
    }

    // Self-inflicted end (e.g. KILL ME when trapped in Room 47)
    if (isPlayer && obj1.id === state.playerId) {
      actor.flags.brokenOrDead = true;
      state.gameOver = true;
      const pct = calculatePercentageComplete(state).toFixed(1);
      return {
        messages: [
          'You have slain yourself!',
          `You have mastered ${pct}% of this adventure.`,
          'Press ENTER or click New Game to start again.',
        ],
        advanceWorldTurn: false,
      };
    }

    const msgs: string[] = [];
    if (attackPower >= obj1.combatDefense) {
      obj1.flags.brokenOrDead = true;
      obj1.flags.openOrSit = true; // Broken doors/webs/chests open up!
      // Drop any inventory carried by defeated target
      for (const item of state.objects) {
        if (item.containerId === obj1.id) {
          item.containerId = 0xff;
          item.locations = [actorRoomId];
        }
      }
      msgs.push(...sayOut(`${actorLabel(state, actorId)} ${verb.toLowerCase()}${isPlayer ? '' : 's'} the ${targetName}${weapon ? ` with the ${formatObjectName(weapon)}` : ''}! The ${targetName} is ${obj1.flags.isCharacter ? 'slain' : 'broken'}!`));

      // Weapon durability halving on heavy strikes
      if (weapon && weapon.strength > 4 && obj1.combatDefense >= 64) {
        weapon.strength = Math.floor(weapon.strength / 2);
      }
    } else {
      msgs.push(...sayOut(`${actorLabel(state, actorId)} ${isPlayer ? 'strike' : 'strikes'} the ${targetName}, but fail${isPlayer ? '' : 's'} to overcome it!`));
      if (obj1.flags.isCharacter && !obj1.flags.brokenOrDead) {
        obj1.affinity = -100;
      }
    }

    return { messages: msgs, advanceWorldTurn: true };
  }

  // FOLLOW <CHARACTER>
  if (verb === 'FOLLOW') {
    if (!obj1 || !obj1.flags.isCharacter) {
      return { messages: sayOut('Follow whom?'), advanceWorldTurn: false };
    }
    actor.customState = { ...(actor.customState ?? {}), followingId: obj1.id };
    return {
      messages: sayOut(`${actorLabel(state, actorId)} ${isPlayer ? 'follow' : 'follows'} ${obj1.id === state.playerId ? 'you' : formatObjectName(obj1)}.`),
      advanceWorldTurn: true,
    };
  }

  // LIFT / PUSH / PULL
  if (verb === 'LIFT' || verb === 'PUSH' || verb === 'PULL') {
    if (!obj1) {
      return { messages: sayOut(`${capitalizeFirst(verb.toLowerCase())} what?`), advanceWorldTurn: false };
    }
    const name = formatObjectName(obj1);
    if (obj1.id === 41 && actorRoomId === 66 && obj1.containerId === 0xff && obj1.locations.includes(67)) {
      const hasRope = state.objects.some((o) => o.id === 18 && o.containerId === actorId);
      if (!hasRope) {
        return {
          messages: sayOut('The wooden boat is on the opposite bank. If only you had a rope to pull it across.'),
          advanceWorldTurn: false,
        };
      }
      obj1.locations = [66];
      return {
        messages: sayOut('Using your rope, you pull the wooden boat across the black river onto the west bank!'),
        advanceWorldTurn: true,
      };
    }
    if (obj1.size >= 100 || obj1.locations.length > 1) {
      return {
        messages: sayOut(`You strain against the ${name}, but it is far too heavy to budge.`),
        advanceWorldTurn: true,
      };
    }
    return {
      messages: sayOut(`You ${verb.toLowerCase()} the ${name}, but find nothing underneath.`),
      advanceWorldTurn: true,
    };
  }

  // EAT
  if (verb === 'EAT') {
    if (!obj1) return { messages: sayOut('Eat what?'), advanceWorldTurn: false };
    const name = formatObjectName(obj1);
    if (obj1.nameWords.includes('FOOD') || obj1.nameWords.includes('LUNCH')) {
      obj1.containerId = 0;
      obj1.locations = [0];
      actor.combatDefense = Math.min(100, actor.combatDefense + 15);
      return {
        messages: sayOut(`${actorLabel(state, actorId)} ${isPlayer ? 'eat' : 'eats'} the ${name}. Most refreshing!`),
        advanceWorldTurn: true,
      };
    }
    return { messages: sayOut(`You can't eat the ${name}!`), advanceWorldTurn: false };
  }

  return {
    messages: sayOut(`You try to ${verb.toLowerCase()}, but nothing happens.`),
    advanceWorldTurn: true,
  };
}

function revealMoonLetters(state: WorldState): void {
  state.moonLettersRevealed = true;
  for (const loc of state.locations) {
    for (const ex of loc.exits) {
      if (ex.hiddenByMoonLetters) {
        ex.hiddenByMoonLetters = false;
      }
    }
  }
}
