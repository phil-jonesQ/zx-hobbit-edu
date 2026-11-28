import { executeClause } from './actions';
import {
  calculatePercentageComplete,
  formatObjectName,
  getEntityRoomId,
  isLocationLit,
  moveObjectAndContentsToRoom,
  WorldState,
} from './worldState';

/**
 * Steps the global world clock (NightDay cycle) and all autonomous living characters
 * ("Animaction" simulation) after each player turn or WAIT.
 */
export function stepWorldTurn(state: WorldState): { messages: string[]; redrawPicture: boolean } {
  if (state.gameOver || state.paused) {
    return { messages: [], redrawPicture: false };
  }

  state.turnCount++;
  state.turnsInPhase++;

  const playerMessages: string[] = [];
  let redrawPicture = false;

  // 1. Day/Night cycle: every 24 turns transitions between Day (1) and Night (0)
  if (state.turnsInPhase >= 24) {
    state.turnsInPhase = 0;
    state.nightDay = state.nightDay === 1 ? 0 : 1;
    if (state.nightDay === 1) {
      playerMessages.push('Dawn breaks across Wilderland!');
      // Trolls turn to stone at dawn!
      for (const trollId of [71, 72]) {
        const troll = state.objectMap.get(trollId);
        if (troll && !troll.flags.brokenOrDead) {
          const tRoom = state.locationMap.get(getEntityRoomId(state, trollId));
          if (!tRoom || tRoom.isOutdoor || getEntityRoomId(state, trollId) === 5) {
            troll.flags.brokenOrDead = true;
            troll.nameWords = ['STONE'];
            for (const item of state.objects) {
              if (item.containerId === troll.id) {
                item.containerId = 0xff;
                item.locations = [getEntityRoomId(state, troll.id)];
              }
            }
            if (getEntityRoomId(state, trollId) === state.currentRoomId) {
              playerMessages.push('The sunlight turns the troll into solid stone!');
            }
          }
        }
      }
      redrawPicture = true;
    } else {
      playerMessages.push('Night falls over the wild.');
      redrawPicture = true;
    }
  }

  // 2. Step every living character (isCharacter && !brokenOrDead && id !== 0)
  const chars = state.objects.filter((o) => o.id !== state.playerId && o.flags.isCharacter && !o.flags.brokenOrDead);

  for (const npc of chars) {
    const npcRoomId = getEntityRoomId(state, npc.id);
    const npcName = formatObjectName(npc);
    const sameLitRoom = () => npcRoomId === state.currentRoomId && isLocationLit(state, state.currentRoomId);

    const logEvent = (msg: string, roomAfter = npcRoomId) => {
      const visible = roomAfter === state.currentRoomId && isLocationLit(state, state.currentRoomId);
      state.animactionLog.push({
        turn: state.turnCount,
        actorId: npc.id,
        actorName: npcName,
        roomId: roomAfter,
        message: msg,
        visibleToPlayer: visible,
      });
      if (state.animactionLog.length > 150) {
        state.animactionLog.shift();
      }
      if (visible) {
        playerMessages.push(msg);
      }
    };

    // A) Execute queued SAY orders first
    const queue = state.queuedParsedClauses.get(npc.id);
    if (queue && queue.length > 0) {
      const nextClause = queue.shift()!;
      const res = executeClause(state, nextClause);
      if (res.messages.length > 0) {
        for (const m of res.messages) {
          logEvent(m, getEntityRoomId(state, npc.id));
        }
      } else {
        logEvent(`${npcName} carries out "${nextClause.rawText}".`, getEntityRoomId(state, npc.id));
      }
      continue;
    }

    npc.scriptStep++;

    // B) Signature Autonomous NPC Behaviours ("Animaction")
    // Thorin (0x3F = 63): follows Bilbo sometimes, or sits down and sings about gold
    if (npc.id === 63) {
      const roll = state.prng.next();
      if (npcRoomId !== state.currentRoomId && roll < 0.35) {
        const room = state.locationMap.get(npcRoomId);
        const toPlayer = room?.exits.find((e) => e.targetRoomId === state.currentRoomId && !e.hiddenByMoonLetters && (e.gateObjectId === 0 || state.objectMap.get(e.gateObjectId)?.flags.openOrSit));
        if (toPlayer) {
          moveObjectAndContentsToRoom(state, npc.id, state.currentRoomId);
          logEvent('Thorin enters.', state.currentRoomId);
          continue;
        }
      }
      if (roll < 0.25) {
        logEvent('Thorin sits down and starts singing about gold.');
      } else if (roll < 0.4 && npcRoomId !== 1) {
        wanderRandomExit(state, npc.id, logEvent);
      }
      continue;
    }

    // Gandalf (0x3E = 62): roams around, opens closed doors, helps in combat
    if (npc.id === 62) {
      // Check if an enemy is in the same room -> Gandalf strikes!
      const enemy = state.objects.find(
        (o) =>
          o.flags.isCharacter &&
          !o.flags.brokenOrDead &&
          o.affinity < -10 &&
          getEntityRoomId(state, o.id) === npcRoomId
      );
      if (enemy && state.prng.next() < 0.55) {
        enemy.flags.brokenOrDead = true;
        for (const item of state.objects) {
          if (item.containerId === enemy.id) {
            item.containerId = 0xff;
            item.locations = [npcRoomId];
          }
        }
        logEvent(`Gandalf flashes his staff and strikes down the ${formatObjectName(enemy)}!`);
        continue;
      }
      if (state.prng.next() < 0.35) {
        wanderRandomExit(state, npc.id, logEvent);
      } else if (sameLitRoom() && state.prng.next() < 0.2) {
        logEvent('Gandalf puffs thoughtfully on his pipe.');
      }
      continue;
    }

    // Butler (0x42 = 66): drinks wine in Loc 32, falls asleep and drops red key
    if (npc.id === 66) {
      if (npc.flags.openOrSit && state.prng.next() < 0.35) {
        npc.flags.openOrSit = false; // Falls asleep!
        const redKey = state.objectMap.get(15);
        if (redKey && redKey.containerId === npc.id) {
          redKey.containerId = 0xff;
          redKey.locations = [npcRoomId];
        }
        logEvent('The butler drinks deeply of the wine and falls fast asleep!');
      }
      continue;
    }

    // Gollum (0x44 = 68): lurks in Loc 17, mutters or attacks if Bilbo is there
    if (npc.id === 68) {
      if (npcRoomId === state.currentRoomId) {
        if (state.prng.next() < 0.45) {
          logEvent('Gollum hisses: "What has it got in its pocketses, precious?"');
        } else {
          attackPlayer(state, npc, 'Gollum lunges at you from the dark water!', logEvent);
        }
      }
      continue;
    }

    // Smaug (0x3C = 60): guards Loc 41, breathes fire
    if (npc.id === 60) {
      if (npcRoomId === state.currentRoomId) {
        attackPlayer(state, npc, 'Smaug unleashes a searing blast of dragon fire!', logEvent, 85);
      }
      continue;
    }

    // Trolls (71, 72): guard Loc 5, attack intruders
    if (npc.id === 71 || npc.id === 72) {
      if (npcRoomId === state.currentRoomId) {
        if (state.prng.next() < 0.6) {
          attackPlayer(state, npc, `The ${npcName} swings a heavy club at you!`, logEvent, 48);
        } else {
          logEvent(`The ${npcName} grunts: "Mutton today, mutton tomorrow!"`);
        }
      }
      continue;
    }

    // Goblins (61, 69, 73, 74, 75, 76): patrol, open goblin doors, capture Bilbo to Loc 13!
    if (npc.nameWords.includes('GOBLIN')) {
      if (npcRoomId === state.currentRoomId) {
        // ActionGoblinCapture: chance to drag Bilbo to Goblins Dungeon (Loc 13) if not already there
        if (state.currentRoomId !== 13 && state.prng.next() < 0.4) {
          moveObjectAndContentsToRoom(state, state.playerId, 13);
          moveObjectAndContentsToRoom(state, npc.id, 13);
          const goblinDoor = state.objectMap.get(17);
          if (goblinDoor) goblinDoor.flags.openOrSit = false;
          logEvent(`The ${npcName} grabs you and drags you down into the Goblins' Dungeon!`, 13);
          redrawPicture = true;
          continue;
        }
        attackPlayer(state, npc, `The ${npcName} slashes at you with a jagged blade!`, logEvent, 35);
        continue;
      }
      // Action_OpenTheGoblinsDoor + patrol
      if (state.prng.next() < 0.25) {
        const room = state.locationMap.get(npcRoomId);
        const closedDoorExit = room?.exits.find((e) => e.gateObjectId === 17 || e.gateObjectId === 10);
        if (closedDoorExit) {
          const door = state.objectMap.get(closedDoorExit.gateObjectId);
          if (door && !door.flags.openOrSit && !door.flags.locked) {
            door.flags.openOrSit = true;
            logEvent(`The ${npcName} opens the ${formatObjectName(door)}.`);
          }
        }
        wanderRandomExit(state, npc.id, logEvent);
      }
      continue;
    }

    // Warg (67) & Woodelves (64)
    if (npc.id === 67) {
      if (npcRoomId === state.currentRoomId) {
        attackPlayer(state, npc, 'The vicious warg snaps at your heels!', logEvent, 38);
      } else if (state.prng.next() < 0.3) {
        wanderRandomExit(state, npc.id, logEvent);
      }
      continue;
    }

    if (npc.id === 64 || npc.id === 70) {
      if (state.prng.next() < 0.2) {
        wanderRandomExit(state, npc.id, logEvent);
      }
    }
  }

  // Victory check: Returning Valuable Treasure (#35) to Bag End (Room 1) or Wooden Chest (#37) in Room 1
  const treasure = state.objectMap.get(35);
  if (
    treasure &&
    !state.victory &&
    (treasure.containerId === 0 || treasure.containerId === 37 || treasure.locations.includes(1)) &&
    state.currentRoomId === 1
  ) {
    state.victory = true;
    state.gameOver = true;
    const pct = calculatePercentageComplete(state).toFixed(1);
    playerMessages.push('You have safely returned the Dragon\'s Treasure to Bag End!');
    playerMessages.push(`Congratulations! You have mastered ${pct}% of this adventure!`);
  }

  return { messages: playerMessages, redrawPicture };
}

function wanderRandomExit(
  state: WorldState,
  npcId: number,
  logEvent: (msg: string, roomAfter?: number) => void
): void {
  const fromRoom = getEntityRoomId(state, npcId);
  const room = state.locationMap.get(fromRoom);
  if (!room || room.exits.length === 0) return;

  const openExits = room.exits.filter((e) => {
    if (e.hiddenByMoonLetters) return false;
    if (e.gateObjectId === 0) return true;
    const g = state.objectMap.get(e.gateObjectId);
    return g ? g.flags.openOrSit || g.flags.brokenOrDead : false;
  });
  if (openExits.length === 0) return;

  const chosen = openExits[Math.floor(state.prng.next() * openExits.length)];
  const npc = state.objectMap.get(npcId)!;
  const name = formatObjectName(npc);
  if (fromRoom === state.currentRoomId && isLocationLit(state, state.currentRoomId)) {
    logEvent(`${name[0].toUpperCase() + name.slice(1)} leaves.`, fromRoom);
  }
  moveObjectAndContentsToRoom(state, npcId, chosen.targetRoomId);
  if (chosen.targetRoomId === state.currentRoomId && isLocationLit(state, state.currentRoomId)) {
    logEvent(`${name[0].toUpperCase() + name.slice(1)} arrives.`, chosen.targetRoomId);
  }
}

function attackPlayer(
  state: WorldState,
  attacker: ReturnType<WorldState['objectMap']['get']> & object,
  attackLine: string,
  logEvent: (msg: string, roomAfter?: number) => void,
  hitChance = 40
): void {
  const player = state.objectMap.get(state.playerId);
  if (!player || player.flags.brokenOrDead) return;

  const roll = state.prng.nextInt(1, 100);
  if (roll <= hitChance) {
    player.combatDefense = Math.max(0, player.combatDefense - state.prng.nextInt(12, 28));
    if (player.combatDefense <= 0) {
      player.flags.brokenOrDead = true;
      state.gameOver = true;
      const pct = calculatePercentageComplete(state).toFixed(1);
      logEvent(`${attackLine} You are slain! You have mastered ${pct}% of this adventure.`);
    } else {
      logEvent(`${attackLine} You are wounded!`);
    }
  } else {
    logEvent(`${attackLine} You narrowly dodge the blow!`);
  }
}
