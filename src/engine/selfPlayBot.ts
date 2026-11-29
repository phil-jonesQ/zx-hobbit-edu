import { ExitData } from '../assets/types';
import { directionCodeToWord } from '../parser/inglishParser';
import {
  formatLocationName,
  formatObjectName,
  getEntityRoomId,
  isLocationLit,
  WorldState,
} from './worldState';

export type BotSpeed = 'watch' | 'fast' | 'turbo';

export interface BotStepLog {
  step: number;
  turn: number;
  roomId: number;
  roomName: string;
  goal: string;
  command: string;
  response: string;
  pct: number;
}

export interface BotRunRecord {
  id: string;
  seed: number;
  sourceName: string;
  status: 'running' | 'completed' | 'failed' | 'stopped';
  startedAt: string;
  finishedAt?: string;
  durationMs: number;
  startTurn: number;
  endTurn: number;
  victory: boolean;
  finalPct: number;
  failureReason?: string;
  milestones: Array<{ turn: number; roomId: number; label: string }>;
  steps: BotStepLog[];
}

export type BotDecision =
  | { kind: 'command'; goal: string; command: string }
  | { kind: 'stop'; reason: string; victory: boolean };

const AVOID_ROOMS = new Set([0, 13, 47]);

function isEdgeTraversable(state: WorldState, ex: ExitData, fromRoomId: number): boolean {
  if (ex.hiddenByMoonLetters) return false;
  if (AVOID_ROOMS.has(ex.targetRoomId)) return false;
  if (ex.gateObjectId === 0) return true;

  const gate = state.objectMap.get(ex.gateObjectId);
  if (!gate) return true;
  if (gate.flags.openOrSit || gate.flags.brokenOrDead) return true;

  if (gate.nameWords.includes('CRACK')) return true;

  if (gate.nameWords.includes('RIVER')) {
    const boat = state.objectMap.get(41);
    const player = state.objectMap.get(state.playerId);
    return Boolean(
      player?.sittingOnId === 41 || (boat && boat.containerId === state.playerId)
    );
  }

  if (gate.nameWords.includes('WEB')) {
    const sword = state.objectMap.get(14);
    return Boolean(sword && sword.containerId === state.playerId);
  }

  if (gate.flags.locked) {
    // Rock door (#1) unlocked by Large Key (#4)
    if (gate.id === 1) {
      const largeKey = state.objectMap.get(4);
      return Boolean(largeKey && largeKey.containerId === state.playerId);
    }
    // Red door (#8) unlocked by Red Key (#15)
    if (gate.id === 8) {
      const redKey = state.objectMap.get(15);
      return Boolean(redKey && redKey.containerId === state.playerId);
    }
    return false;
  }

  // Skip impenetrable Magic Door (#13) unless open (checked above); allow Goblin Door (#17) when escaping Room 13; allow Red Door (#8) when escaping Room 31
  if (gate.id === 13) return false;
  if (gate.id === 17 && fromRoomId !== 13) return false;
  if (gate.id === 8 && fromRoomId !== 31) return false;
  return true;
}

function findNextStepTo(state: WorldState, targetRoomId: number): ExitData | null {
  const start = state.currentRoomId;
  if (start === targetRoomId) return null;

  const queue: Array<{ roomId: number; firstExit: ExitData | null }> = [
    { roomId: start, firstExit: null },
  ];
  const visited = new Set<number>([start]);

  while (queue.length > 0) {
    const cur = queue.shift()!;
    const loc = state.locationMap.get(cur.roomId);
    if (!loc) continue;

    for (const ex of loc.exits) {
      if (!isEdgeTraversable(state, ex, cur.roomId)) continue;
      if (visited.has(ex.targetRoomId)) continue;
      const first = cur.firstExit ?? ex;
      if (ex.targetRoomId === targetRoomId) return first;
      visited.add(ex.targetRoomId);
      queue.push({ roomId: ex.targetRoomId, firstExit: first });
    }
  }

  return null;
}

const HUMAN_SHORT_DIR: Record<string, string> = {
  NORTH: 'N',
  SOUTH: 'S',
  EAST: 'E',
  WEST: 'W',
  NORTHEAST: 'NE',
  NORTHWEST: 'NW',
  SOUTHEAST: 'SE',
  SOUTHWEST: 'SW',
  UP: 'U',
  DOWN: 'D',
  IN: 'IN',
  OUT: 'OUT',
};

function commandForExit(
  state: WorldState,
  goal: string,
  ex: ExitData,
  humanStyle = false
): BotDecision {
  if (ex.gateObjectId > 0) {
    const gate = state.objectMap.get(ex.gateObjectId);
    if (gate && !gate.flags.brokenOrDead && !gate.nameWords.includes('CRACK')) {
      const gateName = formatObjectName(gate).toUpperCase();
      const shortGate =
        gate.id === 5
          ? 'GREEN DOOR'
          : gate.id === 1
            ? 'ROCK DOOR'
            : gate.id === 7
              ? 'WEB'
              : gate.id === 12
                ? 'TRAPDOOR'
                : gate.id === 39
                  ? 'PORTCULLIS'
                  : gateName;
      if (gate.nameWords.includes('WEB')) {
        return { kind: 'command', goal, command: `CUT ${humanStyle ? shortGate : gateName} WITH SWORD` };
      }
      if (!gate.nameWords.includes('RIVER')) {
        if (gate.flags.locked) {
          return { kind: 'command', goal, command: `UNLOCK ${humanStyle ? shortGate : gateName}` };
        }
        if (!gate.flags.openOrSit) {
          return { kind: 'command', goal, command: `OPEN ${humanStyle ? shortGate : gateName}` };
        }
      }
    }
  }
  const dirWord = directionCodeToWord(ex.direction);
  return {
    kind: 'command',
    goal,
    command: humanStyle ? (HUMAN_SHORT_DIR[dirWord] ?? dirWord) : dirWord,
  };
}

export interface BotDecisionOptions {
  humanStyle?: boolean;
}

/**
 * Deterministic goal-driven solver that plays The Hobbit through the real Inglish parser
 * and world simulation, from Bag End through the Goblin Caves (Gollum & the Ring),
 * across Mirkwood to Lake-town and Lonely Mountain (Smaug), and back home.
 */
export function decideNextBotCommand(
  state: WorldState,
  options: BotDecisionOptions = {}
): BotDecision {
  const humanStyle = Boolean(options.humanStyle);

  if (state.gameOver) {
    return {
      kind: 'stop',
      victory: state.victory,
      reason: state.victory ? 'Quest completed: Treasure returned to Bag End!' : 'Game over.',
    };
  }

  if (state.turnCount >= 320) {
    return { kind: 'stop', victory: false, reason: 'Exceeded 320-turn safety limit.' };
  }

  if (state.currentRoomId === 47) {
    return {
      kind: 'stop',
      victory: false,
      reason: 'Soft-locked in Room 47 (place empty with no exits).',
    };
  }

  // Handle 3-room Vertical Slice gracefully
  if (!state.db.isFullTape) {
    const chest = state.objectMap.get(37);
    const sword = state.objectMap.get(14);
    if (chest && !chest.flags.openOrSit && state.currentRoomId === 1) {
      return {
        kind: 'command',
        goal: 'Opening wooden chest',
        command: humanStyle ? 'OPEN CHEST' : 'OPEN WOODEN CHEST',
      };
    }
    if (sword && sword.containerId !== 0) {
      const swordRoom = getEntityRoomId(state, 14);
      if (state.currentRoomId !== swordRoom) {
        const ex = findNextStepTo(state, swordRoom);
        if (ex) return commandForExit(state, 'Venturing out for the Short Strong Sword', ex, humanStyle);
      } else {
        return {
          kind: 'command',
          goal: 'Taking Short Strong Sword',
          command: humanStyle ? 'GET SWORD' : 'TAKE SHORT STRONG SWORD',
        };
      }
    }
    if (state.currentRoomId !== 1) {
      const ex = findNextStepTo(state, 1);
      if (ex) return commandForExit(state, 'Returning to Bag End', ex, humanStyle);
    }
    return {
      kind: 'stop',
      victory: false,
      reason: 'Vertical Slice demo completed (load full TZX tape for full 80-room victory).',
    };
  }

  const room = state.currentRoomId;
  const sword = state.objectMap.get(14);
  const rope = state.objectMap.get(18);
  const largeKey = state.objectMap.get(4);
  const rockDoor = state.objectMap.get(1);
  const ring = state.objectMap.get(16);
  const boat = state.objectMap.get(41);
  const treasure = state.objectMap.get(35);
  const smaug = state.objectMap.get(60);
  const gollum = state.objectMap.get(68);
  const bard = state.objectMap.get(70);
  const troll1 = state.objectMap.get(71);
  const troll2 = state.objectMap.get(72);

  // If in a dark room while holding a light source, light it
  if (!isLocationLit(state, room)) {
    const light = state.objects.find((o) => o.containerId === 0 && o.flags.lightSource && !o.flags.fullOrLit);
    if (light) {
      return {
        kind: 'command',
        goal: 'Lighting light source',
        command: `LIGHT ${formatObjectName(light).toUpperCase()}`,
      };
    }
  }

  const hasRing = ring?.containerId === 0;
  const ringWorn = Boolean(hasRing && ring?.customState?.worn);
  const playerObj = state.objectMap.get(state.playerId);

  // If entangled by Mirkwood Giant Spiders (#7), immediately cut free!
  if (playerObj?.tiedToId === 7) {
    return {
      kind: 'command',
      goal: 'Slashing free from giant spider webs',
      command: sword?.containerId === 0 ? 'CUT WEB WITH SWORD' : 'CUT WEB',
    };
  }

  // If inside barrel in Forest River (Room 33), climb out!
  if (room === 33 && playerObj?.sittingOnId === 19) {
    return {
      kind: 'command',
      goal: 'Climbing out of barrel onto Forest River bank',
      command: 'EXIT',
    };
  }

  // If imprisoned in Elvenking's Dungeon (Room 31), put on Ring & slip out when Red Door opens
  if (room === 31) {
    if (hasRing && !ringWorn) {
      return {
        kind: 'command',
        goal: 'Slipping on Ring inside dungeon',
        command: humanStyle ? 'WEAR RING' : 'WEAR VALUABLE GOLDEN RING',
      };
    }
    const door8 = state.objectMap.get(8);
    if (door8?.flags.openOrSit) {
      const ex = findNextStepTo(state, 30) ?? findNextStepTo(state, 32);
      if (ex) return commandForExit(state, "Escaping Elvenking's dungeon", ex, humanStyle);
    }
    return { kind: 'command', goal: 'Waiting for Red Door to open', command: 'WAIT' };
  }

  // If a wandering Warg (#67) is in the room while visible and holding the sword, defeat it quickly
  const warg = state.objectMap.get(67);
  if (
    !ringWorn &&
    warg &&
    !warg.flags.brokenOrDead &&
    getEntityRoomId(state, 67) === room &&
    sword?.containerId === 0
  ) {
    return {
      kind: 'command',
      goal: 'Fending off vicious warg',
      command: humanStyle ? 'KILL WARG' : 'ATTACK VICIOUS WARG WITH SWORD',
    };
  }

  const hasSword = sword?.containerId === 0;
  const hasRope = rope?.containerId === 0;
  const smaugAlive = Boolean(smaug && !smaug.flags.brokenOrDead);
  const hasTreasure = treasure?.containerId === 0;

  // Phase 1: Acquire Sword (#14) & Rope (#18) from Trolls' Cave (#7)
  if ((!hasSword || !hasRope) && smaugAlive && !hasTreasure) {
    const trollsAlive = Boolean((troll1 && !troll1.flags.brokenOrDead) || (troll2 && !troll2.flags.brokenOrDead));
    if (trollsAlive) {
      if (room !== 4) {
        const ex = findNextStepTo(state, 4);
        if (ex) return commandForExit(state, 'Heading to Lonelands near Trolls', ex, humanStyle);
      }
      return { kind: 'command', goal: 'Waiting safely for dawn (Trolls -> stone)', command: 'WAIT' };
    }

    if (rockDoor?.flags.locked && largeKey && largeKey.containerId !== 0) {
      const keyRoom = getEntityRoomId(state, 4);
      if (room !== keyRoom) {
        const ex = findNextStepTo(state, keyRoom);
        if (ex) return commandForExit(state, 'Fetching Large Key from stone Trolls', ex, humanStyle);
      }
      return {
        kind: 'command',
        goal: 'Taking Large Key',
        command: humanStyle ? 'GET KEY' : 'TAKE LARGE KEY',
      };
    }

    if (!hasSword && sword) {
      const swordRoom = getEntityRoomId(state, 14);
      if (room !== swordRoom) {
        const ex = findNextStepTo(state, swordRoom);
        if (ex) return commandForExit(state, "Entering Trolls' Cave for Sword", ex, humanStyle);
      }
      return {
        kind: 'command',
        goal: 'Taking Short Strong Sword',
        command: humanStyle ? 'GET SWORD' : 'TAKE SHORT STRONG SWORD',
      };
    }

    if (!hasRope && rope) {
      const ropeRoom = getEntityRoomId(state, 18);
      if (room !== ropeRoom) {
        const ex = findNextStepTo(state, ropeRoom);
        if (ex) return commandForExit(state, "Collecting Rope from Trolls' Cave", ex, humanStyle);
      }
      return {
        kind: 'command',
        goal: 'Taking Rope',
        command: humanStyle ? 'GET ROPE' : 'TAKE ROPE',
      };
    }
  }

  // Phase 2: If Moon-Letters are active and not revealed, consult Elrond at Rivendell (Room 9)
  if (state.moonLettersActive && !state.moonLettersRevealed && smaugAlive) {
    const elrond = state.objectMap.get(65);
    const elrondRoom = elrond ? getEntityRoomId(state, 65) : 9;
    if (elrond && !elrond.flags.brokenOrDead) {
      if (room !== elrondRoom) {
        const ex = findNextStepTo(state, elrondRoom);
        if (ex) return commandForExit(state, 'Visiting Elrond in Rivendell', ex, humanStyle);
      }
      return { kind: 'command', goal: 'Deciphering Moon-Letters with Elrond', command: 'ASK ELROND ABOUT MAP' };
    }
  }

  // Phase 2B: Venture into Goblin Caves -> Gollum's Dark Lake (Room 17) -> Golden Ring (#16) -> Wear Ring!
  if (smaugAlive && !hasTreasure && ring && !ringWorn) {
    if (!hasRing) {
      if (
        !state.visitedMilestones.has(17) &&
        gollum &&
        !gollum.flags.brokenOrDead
      ) {
        const gollumRoom = getEntityRoomId(state, 68);
        if (room !== gollumRoom) {
          const ex = findNextStepTo(state, gollumRoom);
          if (ex) return commandForExit(state, "Exploring Goblin Caves to Gollum's Lake", ex, humanStyle);
        }
      }
      if (
        gollum &&
        !gollum.flags.brokenOrDead &&
        getEntityRoomId(state, 68) === room &&
        !gollum.customState?.riddled &&
        (state.objectMap.get(0)?.combatDefense ?? 64) > 24
      ) {
        return {
          kind: 'command',
          goal: 'Speaking with Gollum at the dark lake',
          command: 'ASK GOLLUM ABOUT RING',
        };
      }
      const ringRoom = getEntityRoomId(state, 16);
      if (room !== ringRoom) {
        const ex = findNextStepTo(state, ringRoom);
        if (ex) return commandForExit(state, 'Searching dark tunnels for the Golden Ring', ex, humanStyle);
      } else {
        return {
          kind: 'command',
          goal: 'Taking the Valuable Golden Ring',
          command: humanStyle ? 'GET RING' : 'TAKE VALUABLE GOLDEN RING',
        };
      }
    } else {
      if (humanStyle && !ring.customState?.examined) {
        return {
          kind: 'command',
          goal: 'Inspecting the Golden Ring',
          command: 'EXAMINE RING',
        };
      }
      return {
        kind: 'command',
        goal: 'Slipping on Golden Ring for invisibility',
        command: humanStyle ? 'WEAR RING' : 'WEAR VALUABLE GOLDEN RING',
      };
    }
  }

  // Phase 3: Cross Black River, confront Mirkwood Spiders (Room 26), sneak past Wood Elf (Room 28 -> 30 -> 32), & Barrel Escape!
  const hasBoat = Boolean(
    boat && (boat.containerId === 0 || playerObj?.sittingOnId === 41)
  );
  const spiderWeb = state.objectMap.get(7);
  const barrelEscaped = state.visitedMilestones.has(33) || state.visitedMilestones.has(35);

  if (smaugAlive && !hasTreasure && !barrelEscaped) {
    // Retrieve Wooden Boat (#41) at Black River (Room 66) if needed to cross into Mirkwood
    if (!hasBoat && boat && findNextStepTo(state, 26) === null) {
      const boatRoom = getEntityRoomId(state, 41);
      if (boatRoom === 67) {
        if (room !== 66) {
          const ex = findNextStepTo(state, 66);
          if (ex) return commandForExit(state, 'Going to Black River bank for Boat', ex, humanStyle);
        } else {
          return { kind: 'command', goal: 'Pulling Wooden Boat across Black River', command: 'PULL BOAT' };
        }
      } else if (room !== boatRoom) {
        const ex = findNextStepTo(state, boatRoom);
        if (ex) return commandForExit(state, 'Retrieving Wooden Boat', ex, humanStyle);
      } else {
        return {
          kind: 'command',
          goal: 'Taking Wooden Boat',
          command: humanStyle ? 'GET BOAT' : 'TAKE WOODEN BOAT',
        };
      }
    }

    // Cut Spider Web & enter Mirkwood Spider Lair (Room 26)
    if ((spiderWeb && !spiderWeb.flags.brokenOrDead) || !state.visitedMilestones.has(26)) {
      if (room !== 26) {
        const ex = findNextStepTo(state, 26);
        if (ex) return commandForExit(state, 'Cutting through Mirkwood Spider webs', ex, humanStyle);
      }
    }

    // Execute Elvenking's Wine Cellar & Barrel Escape (Room 32 -> 33)
    if (room === 32) {
      const wine = state.objectMap.get(20);
      const trapDoor = state.objectMap.get(12);
      if (wine && wine.containerId === 19) {
        return {
          kind: 'command',
          goal: 'Emptying wine barrel & drowsing the Butler',
          command: 'EMPTY BARREL',
        };
      }
      if (trapDoor && !trapDoor.flags.openOrSit) {
        return {
          kind: 'command',
          goal: 'Opening cellar trapdoor above Forest River',
          command: humanStyle ? 'OPEN TRAPDOOR' : 'OPEN LARGE TRAP DOOR',
        };
      }
      if (playerObj?.sittingOnId !== 19) {
        return {
          kind: 'command',
          goal: 'Climbing into empty wine barrel',
          command: humanStyle ? 'CLIMB BARREL' : 'CLIMB IN BARREL',
        };
      }
      return {
        kind: 'command',
        goal: 'Riding barrel down trapdoor into Forest River!',
        command: humanStyle ? 'D' : 'DOWN',
      };
    }

    // Reach Room 32 (waiting at Room 28 if Magic Door #13 is momentarily closed)
    const exToCellar = findNextStepTo(state, 32);
    if (exToCellar) {
      return commandForExit(state, "Sneaking into Elvenking's Wine Cellar", exToCellar, humanStyle);
    }
    if (room !== 28) {
      const exToClearing = findNextStepTo(state, 28);
      if (exToClearing) return commandForExit(state, 'Approaching Elvish clearing & Wood Elf', exToClearing, humanStyle);
    } else {
      return {
        kind: 'command',
        goal: 'Waiting invisibly for Wood Elf to open Magic Door',
        command: 'WAIT',
      };
    }
  }

  // Fallback Boat retrieval if Bard or Smaug unreachable directly
  const bardFollowing = bard?.customState?.followingId === 0;
  const bardRoomNow = bard && !bard.flags.brokenOrDead ? getEntityRoomId(state, 70) : 41;
  const phaseTargetRoom = smaugAlive && !bardFollowing ? bardRoomNow : 41;
  const canReachTargetNow = room === phaseTargetRoom || findNextStepTo(state, phaseTargetRoom) !== null;
  if (smaugAlive && !hasTreasure && !canReachTargetNow && !hasBoat && boat) {
    const boatRoom = getEntityRoomId(state, 41);
    if (boatRoom === 67) {
      if (room !== 66) {
        const ex = findNextStepTo(state, 66);
        if (ex) return commandForExit(state, 'Going to Black River bank for Boat', ex, humanStyle);
      } else {
        return { kind: 'command', goal: 'Pulling Wooden Boat across Black River', command: 'PULL BOAT' };
      }
    } else if (room !== boatRoom) {
      const ex = findNextStepTo(state, boatRoom);
      if (ex) return commandForExit(state, 'Retrieving Wooden Boat', ex, humanStyle);
    } else {
      return {
        kind: 'command',
        goal: 'Taking Wooden Boat',
        command: humanStyle ? 'GET BOAT' : 'TAKE WOODEN BOAT',
      };
    }
  }

  // Phase 4: Reach Bard (#70) and recruit him
  if (smaugAlive && bard && !bard.flags.brokenOrDead && !bardFollowing) {
    if (room !== bardRoomNow) {
      const ex = findNextStepTo(state, bardRoomNow);
      if (ex) return commandForExit(state, 'Traveling to recruit Bard', ex, humanStyle);
    } else {
      return { kind: 'command', goal: 'Recruiting Bard to follow Bilbo', command: 'SAY TO BARD "FOLLOW ME"' };
    }
  }

  // Phase 5: Escort Bard to Lonely Mountain (Room 41) & Slay Smaug (#60)
  if (smaugAlive && bard && !bard.flags.brokenOrDead && bardFollowing) {
    if (room === 39 && bardRoomNow !== 39 && bardRoomNow !== 41) {
      return { kind: 'command', goal: 'Waiting for Bard at Mountain Gate', command: 'WAIT' };
    }
    if (room !== 41) {
      const ex = findNextStepTo(state, 41);
      if (ex) return commandForExit(state, "Leading Bard to Smaug's Hall", ex, humanStyle);
    } else if (bardRoomNow !== 41) {
      return { kind: 'command', goal: "Waiting for Bard in Smaug's Hall", command: 'WAIT' };
    } else {
      return { kind: 'command', goal: 'Commanding Bard to slay Smaug', command: 'SAY TO BARD "KILL DRAGON"' };
    }
  }

  // Fallback if Bard perished before Smaug: try reaching Smaug's Hall
  if (smaugAlive && (!bard || bard.flags.brokenOrDead) && !hasTreasure) {
    if (room !== 41) {
      const ex = findNextStepTo(state, 41);
      if (ex) return commandForExit(state, "Dashing to Smaug's Hall", ex, humanStyle);
    }
  }

  // Phase 6: Pick up Valuable Treasure (#35)
  if (!hasTreasure && treasure) {
    if (boat && boat.containerId === 0) {
      return {
        kind: 'command',
        goal: 'Making room for Dragon Treasure',
        command: humanStyle ? 'DROP BOAT' : 'DROP WOODEN BOAT',
      };
    }
    const treasureRoom = getEntityRoomId(state, 35);
    if (room !== treasureRoom) {
      const ex = findNextStepTo(state, treasureRoom);
      if (ex) return commandForExit(state, 'Heading to Treasure chamber', ex, humanStyle);
    } else {
      return {
        kind: 'command',
        goal: "Taking Smaug's Valuable Treasure",
        command: humanStyle ? 'GET TREASURE' : 'TAKE VALUABLE TREASURE',
      };
    }
  }

  // Phase 7: Return home to Bag End (Room 1) with Treasure
  if (room !== 1) {
    const ex = findNextStepTo(state, 1);
    if (ex) return commandForExit(state, 'Returning to Bag End with Treasure', ex, humanStyle);
  }

  return {
    kind: 'stop',
    victory: state.victory,
    reason: state.victory
      ? 'Quest completed!'
      : `No valid move found at Room ${room} (${formatLocationName(state.locationMap.get(room)!)}).`,
  };
}
