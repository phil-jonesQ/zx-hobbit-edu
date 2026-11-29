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
  // Process actors with queued SAY orders first so commanded allies act immediately.
  const chars = state.objects
    .filter((o) => o.id !== state.playerId && o.flags.isCharacter && !o.flags.brokenOrDead)
    .sort((a, b) => {
      const aHasQ = (state.queuedParsedClauses.get(a.id)?.length ?? 0) > 0 ? 0 : 1;
      const bHasQ = (state.queuedParsedClauses.get(b.id)?.length ?? 0) > 0 ? 0 : 1;
      return aHasQ - bHasQ || a.id - b.id;
    });

  for (const npc of chars) {
    if (state.gameOver || npc.flags.brokenOrDead) continue;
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

    // A2) Active FOLLOW <targetId> behaviour (e.g. SAY TO BARD "FOLLOW ME")
    const followTargetId = npc.customState?.followingId;
    if (typeof followTargetId === 'number') {
      const targetRoomId = getEntityRoomId(state, followTargetId);
      if (npcRoomId !== targetRoomId) {
        const nextStep = findNextOpenStep(state, npcRoomId, targetRoomId);
        if (nextStep !== null) {
          moveObjectAndContentsToRoom(state, npc.id, nextStep);
          const pretty = npcName[0].toUpperCase() + npcName.slice(1);
          logEvent(`${pretty} follows you.`, nextStep);
        }
      }
      continue;
    }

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
      // Rescue Bilbo if trapped in Elvenking's dungeon (R31) when nearby
      const door8 = state.objectMap.get(8);
      if (state.currentRoomId === 31 && (npcRoomId === 30 || npcRoomId === 32) && door8 && !door8.flags.openOrSit) {
        door8.flags.locked = false;
        door8.flags.openOrSit = true;
        playerMessages.push('You hear Gandalf tap the red door from outside, and it swings open!');
        continue;
      }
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

    const playerInvisible = Boolean(
      state.objectMap.get(16)?.containerId === 0 && state.objectMap.get(16)?.customState?.worn
    );

    // Butler (0x42 = 66): guards wine cellar (Loc 32), drinks wine and falls asleep when player reaches Elvenking's Halls
    if (npc.id === 66) {
      const playerNearHalls = [28, 30, 31, 32].includes(state.currentRoomId);
      const wine = state.objectMap.get(20);
      const wineAvailable = wine && getEntityRoomId(state, 20) === npcRoomId;
      if (npc.flags.openOrSit && playerNearHalls && wineAvailable) {
        if (state.currentRoomId === 32 && !playerInvisible && state.prng.next() < 0.3) {
          logEvent('The butler spots you in the cellar and shouts: "Thief! Guards!"');
          continue;
        }
        const drinkChance = state.currentRoomId === 32 ? 0.65 : 0.35;
        if (state.prng.next() < drinkChance) {
          npc.flags.openOrSit = false; // Falls asleep!
          const redKey = state.objectMap.get(15);
          if (redKey && redKey.containerId === npc.id) {
            redKey.containerId = 0xff;
            redKey.locations = [npcRoomId];
          }
          logEvent('The butler drinks deeply of the Elvenking\'s wine and falls fast asleep, dropping a red key!');
        }
      }
      continue;
    }

    // Gollum (0x44 = 68): lurks in Loc 17, mutters or attacks if Bilbo is visible
    if (npc.id === 68) {
      if (npcRoomId === state.currentRoomId) {
        if (playerInvisible) {
          logEvent('Gollum hisses blindly in the dark: "Where is it? Where is our preciousss?"');
        } else if (state.prng.next() < 0.65) {
          logEvent('Gollum hisses: "What has it got in its pocketses, precious?"');
        } else {
          attackPlayer(state, npc, 'Gollum lunges at you from the dark water!', logEvent, 28, 6, 12);
        }
      }
      continue;
    }

    // Smaug (0x3C = 60): guards Loc 41, breathes fire (or sniffs blindly if Bilbo wears the Ring)
    if (npc.id === 60) {
      if (npcRoomId === state.currentRoomId) {
        if (playerInvisible && state.prng.next() < 0.85) {
          logEvent('Smaug sniffs the air suspiciously, unable to spot your invisible form!');
        } else {
          attackPlayer(
            state,
            npc,
            playerInvisible
              ? 'Smaug sweeps the hall blindly with a gout of dragon fire!'
              : 'Smaug unleashes a searing blast of dragon fire!',
            logEvent,
            playerInvisible ? 25 : 85,
            14,
            26
          );
        }
      }
      continue;
    }

    // Trolls (71, 72): guard Loc 5, attack intruders
    if (npc.id === 71 || npc.id === 72) {
      if (npcRoomId === state.currentRoomId) {
        if (playerInvisible) {
          if (state.prng.next() < 0.35) {
            logEvent(`The ${npcName} blinks in confusion, sensing someone nearby.`);
          }
        } else if (state.prng.next() < 0.6) {
          attackPlayer(state, npc, `The ${npcName} swings a heavy club at you!`, logEvent, 48, 14, 24);
        } else {
          logEvent(`The ${npcName} grunts: "Mutton today, mutton tomorrow!"`);
        }
      }
      continue;
    }

    // Goblins (61, 69, 73, 74, 75, 76): patrol, open goblin doors, capture Bilbo to Loc 13!
    if (npc.nameWords.includes('GOBLIN')) {
      if (npcRoomId === state.currentRoomId) {
        if (playerInvisible) {
          if (state.prng.next() < 0.35) {
            logEvent(`The ${npcName} peers into the shadows, blind to your invisible presence.`);
          }
          continue;
        }
        const playerHasSting = state.objectMap.get(14)?.containerId === 0;
        const captureChance = playerHasSting ? 0.14 : 0.38;
        const hitChance = playerHasSting ? 22 : 35;
        // ActionGoblinCapture: chance to drag Bilbo to Goblins Dungeon (Loc 13) if not already there
        if (state.currentRoomId !== 13 && state.prng.next() < captureChance) {
          moveObjectAndContentsToRoom(state, state.playerId, 13);
          moveObjectAndContentsToRoom(state, npc.id, 13);
          const goblinDoor = state.objectMap.get(17);
          if (goblinDoor) goblinDoor.flags.openOrSit = false;
          logEvent(`The ${npcName} grabs you and drags you down into the Goblins' Dungeon!`, 13);
          redrawPicture = true;
          continue;
        }
        attackPlayer(state, npc, `The ${npcName} slashes at you with a jagged blade!`, logEvent, hitChance, 6, 14);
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
        if (playerInvisible) {
          logEvent('The vicious warg prowls and sniffs wildly, unable to see you.');
        } else {
          attackPlayer(state, npc, 'The vicious warg snaps at your heels!', logEvent, 35, 8, 16);
        }
      } else if (state.prng.next() < 0.3) {
        wanderRandomExit(state, npc.id, logEvent);
      }
      continue;
    }

    // Wood Elf (0x40 = 64): patrols R28 <-> R30 through Magic Door (#13), captures visible intruders into R31 behind Red Door (#8)
    if (npc.id === 64) {
      const door8 = state.objectMap.get(8);
      const door13 = state.objectMap.get(13);

      const playerInBarrel = state.objectMap.get(state.playerId)?.sittingOnId === 19;
      // If in same room as Bilbo
      if (npcRoomId === state.currentRoomId && [28, 30, 32].includes(npcRoomId)) {
        if (playerInvisible || playerInBarrel) {
          if (state.prng.next() < 0.6 && !playerInBarrel) {
            logEvent('The wood elf glances around suspiciously, then walks past your invisible form.');
          }
          // Patrol through Magic Door (#13), leaving it briefly open so invisible Bilbo can slip into Elvenking's Halls!
          if (npcRoomId === 28 && door13) {
            door13.flags.openOrSit = true;
            door13.customState = { ...(door13.customState ?? {}), autoCloseTurns: 3 };
            moveObjectAndContentsToRoom(state, npc.id, 30);
            logEvent('The wood elf chants softly; the magic door swings open and he steps through into the great halls.', 28);
            continue;
          }
          if (npcRoomId === 30 && door13) {
            door13.flags.openOrSit = true;
            door13.customState = { ...(door13.customState ?? {}), autoCloseTurns: 3 };
          }
        } else {
          // Visible Bilbo gets captured and thrown into Room 31 dungeon!
          moveObjectAndContentsToRoom(state, state.playerId, 31);
          const thorin = state.objectMap.get(63);
          if (thorin && !thorin.flags.brokenOrDead && getEntityRoomId(state, 63) === npcRoomId) {
            moveObjectAndContentsToRoom(state, 63, 31);
          }
          if (door8) {
            door8.flags.openOrSit = false;
            door8.flags.locked = true;
          }
          moveObjectAndContentsToRoom(state, npc.id, 30);
          playerMessages.push('The wood elf seizes you and locks you in the Elvenking\'s dark dungeon!');
          redrawPicture = true;
          continue;
        }
      }

      // If Bilbo is imprisoned in R31, Wood Elf occasionally inspects & unlocks Red Door briefly (prevents soft-lock)
      if (state.currentRoomId === 31 && door8 && !door8.flags.openOrSit && state.prng.next() < 0.45) {
        moveObjectAndContentsToRoom(state, npc.id, 30);
        door8.flags.locked = false;
        door8.flags.openOrSit = true;
        door8.customState = { ...(door8.customState ?? {}), autoCloseTurns: 2 };
        playerMessages.push('The wood elf unlocks the red door from outside to check the dungeon!');
        continue;
      }

      // Patrol between R28 and R30 through Magic Door (#13)
      if ((npcRoomId === 28 || npcRoomId === 30 || npcRoomId === 32) && state.prng.next() < 0.65) {
        const dest = npcRoomId === 28 ? 30 : npcRoomId === 30 ? (state.prng.next() < 0.7 ? 28 : 32) : 30;
        if ((npcRoomId === 28 || dest === 28) && door13) {
          door13.flags.openOrSit = true;
          door13.customState = { ...(door13.customState ?? {}), autoCloseTurns: 3 };
        }
        moveObjectAndContentsToRoom(state, npc.id, dest);
        if (npcRoomId === 28 && dest === 30) {
          logEvent('The wood elf opens the magic door and enters the great halls.', npcRoomId);
        } else if (npcRoomId === 30 && dest === 28) {
          logEvent('The wood elf steps out through the magic door into the clearing.', npcRoomId);
        }
        continue;
      }

      // Return to Elvish clearing if outside Elvenking's domain
      if (![28, 30, 31, 32].includes(npcRoomId)) {
        const step = findNextOpenStep(state, npcRoomId, 28);
        if (step !== null) {
          moveObjectAndContentsToRoom(state, npc.id, step);
        }
      }
      continue;
    }

    if (npc.id === 70) {
      if (state.prng.next() < 0.15) {
        wanderRandomExit(state, npc.id, logEvent);
      }
    }
  }

  // Tick auto-close timers on Magic Door (#13) and Red Door (#8)
  for (const doorId of [13, 8]) {
    const door = state.objectMap.get(doorId);
    const turnsLeft = door?.customState?.autoCloseTurns;
    if (door && typeof turnsLeft === 'number') {
      if (turnsLeft <= 1) {
        door.flags.openOrSit = false;
        if (doorId === 8) door.flags.locked = true;
        delete door.customState!.autoCloseTurns;
        const doorInView = door.locations.includes(state.currentRoomId) && isLocationLit(state, state.currentRoomId);
        if (doorInView) {
          playerMessages.push(`The ${formatObjectName(door)} swings shut.`);
        }
      } else {
        door.customState!.autoCloseTurns = turnsLeft - 1;
      }
    }
  }

  // Mirkwood Giant Black Spiders encounter in Rooms 26 & 27 while Web (#7) remains intact
  const spiderWeb = state.objectMap.get(7);
  const playerObj = state.objectMap.get(state.playerId);
  const ringInvisible = Boolean(
    state.objectMap.get(16)?.containerId === 0 && state.objectMap.get(16)?.customState?.worn
  );
  if (
    spiderWeb &&
    !spiderWeb.flags.brokenOrDead &&
    playerObj &&
    !playerObj.flags.brokenOrDead &&
    (state.currentRoomId === 26 || state.currentRoomId === 27)
  ) {
    const roll = state.prng.next();
    if (ringInvisible) {
      if (roll < 0.45) {
        playerMessages.push('Giant black spiders descend on silk threads around you, hiss blindly, and retreat into the canopy.');
      }
    } else if (playerObj.tiedToId !== 7 && roll < 0.45) {
      playerObj.tiedToId = 7;
      playerMessages.push('A giant black spider drops from the branches and binds you in sticky webs!');
    } else if (roll < 0.78) {
      const hasSting = state.objectMap.get(14)?.containerId === 0;
      attackPlayer(
        state,
        spiderWeb,
        'A giant black spider lunges down out of the tangled webs!',
        (msg) => playerMessages.push(msg),
        hasSting ? 26 : 48,
        6,
        12
      );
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
    if (e.targetRoomId <= 0 || e.targetRoomId === 47) return false;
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

function findNextOpenStep(state: WorldState, fromRoomId: number, targetRoomId: number): number | null {
  if (fromRoomId === targetRoomId) return null;
  const queue: Array<{ roomId: number; firstStep: number | null }> = [{ roomId: fromRoomId, firstStep: null }];
  const visited = new Set<number>([fromRoomId]);

  while (queue.length > 0) {
    const cur = queue.shift()!;
    const room = state.locationMap.get(cur.roomId);
    if (!room) continue;
    for (const ex of room.exits) {
      if (ex.hiddenByMoonLetters || ex.targetRoomId <= 0 || ex.targetRoomId === 47) continue;
      if (ex.gateObjectId > 0) {
        const g = state.objectMap.get(ex.gateObjectId);
        // Allow following companions across open gates or rivers when player is leading
        if (g && !g.flags.openOrSit && !g.flags.brokenOrDead && !g.nameWords.includes('RIVER')) continue;
      }
      if (visited.has(ex.targetRoomId)) continue;
      const first = cur.firstStep ?? ex.targetRoomId;
      if (ex.targetRoomId === targetRoomId) return first;
      visited.add(ex.targetRoomId);
      queue.push({ roomId: ex.targetRoomId, firstStep: first });
    }
  }
  return null;
}

function attackPlayer(
  state: WorldState,
  attacker: ReturnType<WorldState['objectMap']['get']> & object,
  attackLine: string,
  logEvent: (msg: string, roomAfter?: number) => void,
  hitChance = 40,
  minDmg = 10,
  maxDmg = 22
): void {
  const player = state.objectMap.get(state.playerId);
  if (!player || player.flags.brokenOrDead) return;

  const roll = state.prng.nextInt(1, 100);
  if (roll <= hitChance) {
    player.combatDefense = Math.max(0, player.combatDefense - state.prng.nextInt(minDmg, maxDmg));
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
