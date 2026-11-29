import React, { useCallback, useRef, useState } from 'react';
import { decodeBundledHobbitTzx } from './assets/bundledTapeData';
import { GameDatabase } from './assets/types';
import { extractHobbitFromTape } from './assets/tzxAdapter';
import { createVerticalSliceDatabase } from './assets/verticalSliceFixture';
import { BotRunRecord, BotSpeed } from './engine/selfPlayBot';
import { calculatePercentageComplete, createWorldState, WorldState } from './engine/worldState';
import { BotStepEvent, RenderSpeed, SpectrumViewport, TextSpeed, ViewMode } from './ui/SpectrumViewport';
import { InspectorTab, WilderlandInspector } from './ui/WilderlandInspector';

function loadDefaultDatabase(): GameDatabase {
  try {
    return extractHobbitFromTape(decodeBundledHobbitTzx(), 'The Hobbit v1.2 (Sinclair TZX)');
  } catch {
    return createVerticalSliceDatabase();
  }
}

export default function App() {
  const [db, setDb] = useState<GameDatabase>(() => loadDefaultDatabase());
  const [world, setWorld] = useState<WorldState>(() => createWorldState(db));
  const [worldResetKey, setWorldResetKey] = useState<number>(0);
  const [renderSpeed, setRenderSpeed] = useState<RenderSpeed>('slow');
  const [textSpeed, setTextSpeed] = useState<TextSpeed>('teletype');
  const [viewMode, setViewMode] = useState<ViewMode>('auto');
  const [showInspector, setShowInspector] = useState<boolean>(true);
  const [inspectorTab, setInspectorTab] = useState<InspectorTab>('npcs');
  const [seedInput, setSeedInput] = useState<string>(() => String(world.prng.initialSeed));
  const [tapeError, setTapeError] = useState<string | null>(null);

  const [botActive, setBotActive] = useState<boolean>(false);
  const [botSpeed, setBotSpeed] = useState<BotSpeed>('watch');
  const [currentGoal, setCurrentGoal] = useState<string>('');
  const [currentRun, setCurrentRun] = useState<BotRunRecord | null>(null);
  const [pastRuns, setPastRuns] = useState<BotRunRecord[]>([]);

  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const runStartPerfRef = useRef<number>(0);
  const seenMilestonesRef = useRef<Set<string>>(new Set());

  const finalizeActiveRun = useCallback(
    (status: 'completed' | 'failed' | 'stopped', victory: boolean, reason?: string, finalWorld?: WorldState) => {
      setBotActive(false);
      setCurrentGoal('');
      setCurrentRun((prev) => {
        if (!prev || prev.status !== 'running') return prev;
        const finished: BotRunRecord = {
          ...prev,
          status,
          finishedAt: new Date().toISOString(),
          durationMs: Math.max(0, Math.round(performance.now() - runStartPerfRef.current)),
          endTurn: finalWorld ? finalWorld.turnCount : prev.endTurn,
          victory,
          finalPct: finalWorld ? calculatePercentageComplete(finalWorld) : prev.finalPct,
          failureReason: victory ? undefined : reason,
        };
        setPastRuns((runs) => [finished, ...runs.filter((r) => r.id !== finished.id)].slice(0, 15));
        return finished;
      });
    },
    []
  );

  const loadDatabase = useCallback(
    (nextDb: GameDatabase, customSeed?: number) => {
      setBotActive(false);
      setCurrentGoal('');
      const nextWorld = createWorldState(nextDb, customSeed);
      setDb(nextDb);
      setWorld(nextWorld);
      setWorldResetKey((k) => k + 1);
      setSeedInput(String(nextWorld.prng.initialSeed));
      setTapeError(null);
    },
    []
  );

  const handleTapeUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    try {
      const buf = await file.arrayBuffer();
      const loadedDb = extractHobbitFromTape(buf, file.name);
      loadDatabase(loadedDb);
    } catch (err) {
      setTapeError(err instanceof Error ? err.message : 'Failed to parse tape file');
    } finally {
      if (fileInputRef.current) fileInputRef.current.value = '';
    }
  };

  const handleResetGame = useCallback(() => {
    setBotActive(false);
    setCurrentGoal('');
    const parsedSeed = Number(seedInput);
    const nextSeed = Number.isFinite(parsedSeed) && seedInput.trim() !== '' ? parsedSeed : undefined;
    const nextWorld = createWorldState(db, nextSeed);
    setWorld(nextWorld);
    setWorldResetKey((k) => k + 1);
    setSeedInput(String(nextWorld.prng.initialSeed));
  }, [db, seedInput]);

  const handleNewRandomSeed = useCallback(() => {
    setBotActive(false);
    setCurrentGoal('');
    const nextWorld = createWorldState(db);
    setWorld(nextWorld);
    setWorldResetKey((k) => k + 1);
    setSeedInput(String(nextWorld.prng.initialSeed));
  }, [db]);

  const handleStartBot = useCallback(
    (freshSeed: boolean) => {
      let targetWorld = world;
      if (freshSeed || world.gameOver) {
        targetWorld = createWorldState(db);
        setWorld(targetWorld);
        setWorldResetKey((k) => k + 1);
        setSeedInput(String(targetWorld.prng.initialSeed));
      }

      seenMilestonesRef.current = new Set();
      runStartPerfRef.current = performance.now();
      const runRecord: BotRunRecord = {
        id: `run-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
        seed: targetWorld.prng.initialSeed,
        sourceName: db.sourceName,
        status: 'running',
        startedAt: new Date().toISOString(),
        durationMs: 0,
        startTurn: targetWorld.turnCount,
        endTurn: targetWorld.turnCount,
        victory: false,
        finalPct: calculatePercentageComplete(targetWorld),
        milestones: [],
        steps: [],
      };
      setCurrentRun(runRecord);
      setCurrentGoal('Starting adventure');
      setShowInspector(true);
      setInspectorTab('bot');
      setBotActive(true);
    },
    [db, world]
  );

  const handleStopBot = useCallback(() => {
    finalizeActiveRun('stopped', world.victory, 'Stopped by user', world);
  }, [finalizeActiveRun, world]);

  const handleBotSpeedChange = useCallback((nextSpeed: BotSpeed) => {
    setBotSpeed(nextSpeed);
    if (nextSpeed === 'turbo') {
      setRenderSpeed('instant');
      setTextSpeed('instant');
    } else if (nextSpeed === 'watch') {
      setRenderSpeed('slow');
      setTextSpeed('teletype');
    }
  }, []);

  const handleBotStep = useCallback((ev: BotStepEvent) => {
    setCurrentGoal(ev.goal);
    const ws = ev.world;
    const addMilestone = (
      milestones: Array<{ turn: number; roomId: number; label: string }>,
      key: string,
      label: string
    ) => {
      if (!seenMilestonesRef.current.has(key)) {
        seenMilestonesRef.current.add(key);
        milestones.push({ turn: ev.turn, roomId: ev.roomId, label });
      }
    };

    setCurrentRun((prev) => {
      if (!prev || prev.status !== 'running') return prev;
      const nextMilestones = [...prev.milestones];

      if (ws.objectMap.get(14)?.containerId === 0) {
        addMilestone(nextMilestones, 'sword', 'Acquired Short Strong Sword');
      }
      if (ws.moonLettersRevealed) {
        addMilestone(nextMilestones, 'moon', 'Deciphered Moon-Letters');
      }
      if (ws.visitedMilestones.has(17)) {
        addMilestone(nextMilestones, 'gollum', "Visited Gollum's Dark Lake");
      }
      if (ws.objectMap.get(16)?.containerId === 0) {
        addMilestone(nextMilestones, 'ring_taken', 'Found Golden Ring');
      }
      if (ws.objectMap.get(16)?.containerId === 0 && ws.objectMap.get(16)?.customState?.worn) {
        addMilestone(nextMilestones, 'ring_worn', 'Put on Golden Ring (Invisible)');
      }
      if (ws.objectMap.get(41)?.containerId === 0) {
        addMilestone(nextMilestones, 'boat', 'Recovered Wooden Boat');
      }
      if (ws.objectMap.get(7)?.flags.brokenOrDead || ws.visitedMilestones.has(26)) {
        addMilestone(nextMilestones, 'spiders', 'Confronted Mirkwood Spiders');
      }
      if (ws.visitedMilestones.has(30) || ws.visitedMilestones.has(32)) {
        addMilestone(nextMilestones, 'elvenking', "Slipped into Elvenking's Wine Cellar");
      }
      if (ws.objectMap.get(66) && !ws.objectMap.get(66)!.flags.openOrSit && (ws.visitedMilestones.has(30) || ws.visitedMilestones.has(32))) {
        addMilestone(nextMilestones, 'butler', 'Butler Fell Asleep (Red Key Dropped)');
      }
      if (ws.visitedMilestones.has(33)) {
        addMilestone(nextMilestones, 'barrel', 'Barrel Escape down Forest River');
      }
      if (ws.objectMap.get(70)?.customState?.followingId === 0) {
        addMilestone(nextMilestones, 'bard', 'Recruited Bard');
      }
      if (ws.objectMap.get(60)?.flags.brokenOrDead) {
        addMilestone(nextMilestones, 'smaug', 'Slain Smaug');
      }
      if (ws.objectMap.get(35)?.containerId === 0) {
        addMilestone(nextMilestones, 'treasure', "Taken Dragon's Treasure");
      }
      if (ws.victory) {
        addMilestone(nextMilestones, 'victory', 'Returned Treasure to Bag End');
      }

      const stepLog = {
        step: prev.steps.length + 1,
        turn: ev.turn,
        roomId: ev.roomId,
        roomName: ev.roomName,
        goal: ev.goal,
        command: ev.command,
        response: ev.response,
        pct: ev.pct,
      };

      return {
        ...prev,
        durationMs: Math.max(0, Math.round(performance.now() - runStartPerfRef.current)),
        endTurn: ev.turn,
        finalPct: ev.pct,
        victory: ws.victory,
        milestones: nextMilestones,
        steps: [...prev.steps, stepLog],
      };
    });
  }, []);

  const handleBotFinish = useCallback(
    (victory: boolean, reason: string, finalWorld: WorldState) => {
      finalizeActiveRun(victory ? 'completed' : 'failed', victory, reason, finalWorld);
    },
    [finalizeActiveRun]
  );

  return (
    <div className="min-h-screen bg-zinc-950 text-zinc-100 flex flex-col">
      {/* Three-Zone Top Bar */}
      <header className="border-b border-zinc-800/90 bg-zinc-950/95">
        <div className="max-w-[1360px] mx-auto px-4 sm:px-6 py-4 flex items-center justify-between gap-8">
          <a
            href="#top"
            className="text-lg font-bold tracking-tight text-zinc-100 whitespace-nowrap shrink-0"
          >
            The Hobbit
          </a>

          <nav className="hidden md:flex items-center gap-6 text-sm font-medium text-zinc-400">
            <button
              type="button"
              onClick={handleNewRandomSeed}
              className="hover:text-zinc-100 hover:underline underline-offset-4 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
            >
              New Game
            </button>
            <button
              type="button"
              onClick={() => fileInputRef.current?.click()}
              className="hover:text-zinc-100 hover:underline underline-offset-4 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
            >
              Load Tape
            </button>
            <button
              type="button"
              onClick={() => loadDatabase(createVerticalSliceDatabase())}
              className="hover:text-zinc-100 hover:underline underline-offset-4 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
            >
              Vertical Slice
            </button>
          </nav>

          <div className="flex items-center shrink-0">
            <button
              type="button"
              onClick={() => setShowInspector((v) => !v)}
              className="px-4 py-2 text-xs font-medium text-zinc-950 bg-zinc-100 hover:bg-white rounded-lg transition-colors whitespace-nowrap shrink-0 cursor-pointer"
            >
              {showInspector ? 'Hide Inspector' : 'Wilderland Inspector'}
            </button>
          </div>
        </div>
      </header>

      <input
        ref={fileInputRef}
        type="file"
        accept=".tzx,.tap,.txt"
        onChange={handleTapeUpload}
        className="hidden"
      />

      {/* Workspace Controls Bar */}
      <div className="max-w-[1360px] w-full mx-auto px-4 sm:px-6 pt-5 pb-2 flex flex-wrap items-center justify-between gap-4">
        <div className="text-xs text-zinc-400 flex items-center gap-2">
          <span className="text-zinc-200 font-medium">{db.sourceName}</span>
          <span aria-hidden="true">·</span>
          <span>1982 ZX Spectrum 48K</span>
        </div>

        <div className="flex flex-wrap items-center gap-3">
          {/* Self-Play Bot Trigger */}
          <button
            type="button"
            onClick={(e) => {
              e.currentTarget.blur();
              if (botActive) {
                handleStopBot();
              } else {
                handleStartBot(false);
              }
            }}
            className={`px-3 py-1.5 text-xs font-medium rounded-lg border transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
              botActive
                ? 'bg-red-600 hover:bg-red-500 text-white border-red-500'
                : 'bg-emerald-700 hover:bg-emerald-600 text-white border-emerald-600'
            }`}
          >
            {botActive ? 'Stop Self-Play' : 'Self-Play Bot'}
          </button>

          {/* Draw Mode Segmented Control */}
          <div className="flex items-center gap-1 p-1 bg-zinc-900 rounded-lg border border-zinc-800">
            <button
              type="button"
              onClick={() => setRenderSpeed('slow')}
              className={`px-2.5 py-1 text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                renderSpeed === 'slow' ? 'bg-zinc-800 text-zinc-100' : 'text-zinc-400 hover:text-zinc-200'
              }`}
            >
              1982 Slow Draw
            </button>
            <button
              type="button"
              onClick={() => setRenderSpeed('instant')}
              className={`px-2.5 py-1 text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                renderSpeed === 'instant' ? 'bg-zinc-800 text-zinc-100' : 'text-zinc-400 hover:text-zinc-200'
              }`}
            >
              Instant Draw
            </button>
          </div>

          {/* Text Speed Segmented Control */}
          <div className="flex items-center gap-1 p-1 bg-zinc-900 rounded-lg border border-zinc-800">
            <button
              type="button"
              onClick={(e) => {
                e.currentTarget.blur();
                setTextSpeed('teletype');
              }}
              className={`px-2.5 py-1 text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                textSpeed === 'teletype' ? 'bg-zinc-800 text-zinc-100' : 'text-zinc-400 hover:text-zinc-200'
              }`}
            >
              Teletype
            </button>
            <button
              type="button"
              onClick={(e) => {
                e.currentTarget.blur();
                setTextSpeed('instant');
              }}
              className={`px-2.5 py-1 text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                textSpeed === 'instant' ? 'bg-zinc-800 text-zinc-100' : 'text-zinc-400 hover:text-zinc-200'
              }`}
            >
              Instant Text
            </button>
          </div>

          {/* Screen Layout Segmented Control */}
          <div className="flex items-center gap-1 p-1 bg-zinc-900 rounded-lg border border-zinc-800">
            <button
              type="button"
              onClick={(e) => {
                e.currentTarget.blur();
                setViewMode('auto');
              }}
              className={`px-2.5 py-1 text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                viewMode === 'auto' ? 'bg-zinc-800 text-zinc-100' : 'text-zinc-400 hover:text-zinc-200'
              }`}
            >
              Split Screen
            </button>
            <button
              type="button"
              onClick={(e) => {
                e.currentTarget.blur();
                setViewMode('full');
              }}
              className={`px-2.5 py-1 text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                viewMode === 'full' ? 'bg-zinc-800 text-zinc-100' : 'text-zinc-400 hover:text-zinc-200'
              }`}
            >
              Full Text
            </button>
          </div>

          {/* Reproducible Seed Control */}
          <div className="flex items-center gap-1.5">
            <label htmlFor="seed-input" className="text-xs text-zinc-400">
              Seed
            </label>
            <input
              id="seed-input"
              type="text"
              value={seedInput}
              onChange={(e) => setSeedInput(e.target.value.replace(/[^0-9]/g, ''))}
              className="w-28 px-2 py-1 text-xs font-mono tabular-nums bg-zinc-900 border border-zinc-800 rounded-md text-zinc-200 focus:outline-none focus:border-zinc-600"
            />
            <button
              type="button"
              onClick={handleResetGame}
              className="px-2.5 py-1 text-xs font-medium bg-zinc-900 hover:bg-zinc-800 text-zinc-200 border border-zinc-800 rounded-md transition-colors whitespace-nowrap shrink-0 cursor-pointer"
            >
              Apply
            </button>
          </div>
        </div>
      </div>

      {tapeError && (
        <div className="max-w-[1360px] w-full mx-auto px-4 sm:px-6 pt-2">
          <p className="text-xs text-red-400 font-mono">Tape error: {tapeError}</p>
        </div>
      )}

      {/* Main Split Stage */}
      <main className="flex-1 max-w-[1360px] w-full mx-auto px-4 sm:px-6 py-4 flex flex-col lg:flex-row items-start justify-center gap-6">
        <div className="flex-1 w-full flex flex-col items-center">
          <SpectrumViewport
            db={db}
            world={world}
            worldResetKey={worldResetKey}
            renderSpeed={renderSpeed}
            textSpeed={textSpeed}
            viewMode={viewMode}
            botActive={botActive}
            botSpeed={botSpeed}
            onWorldChange={setWorld}
            onResetGame={handleNewRandomSeed}
            onBotStep={handleBotStep}
            onBotFinish={handleBotFinish}
          />
          <p className="mt-3 text-xs text-zinc-500 text-center max-w-[720px]">
            Type commands directly on your keyboard (e.g. OPEN ROUND GREEN DOOR, EAST, ASK GANDALF ABOUT MAP, SAY TO THORIN "OPEN CHEST"). Arrow keys move W/N/E/S. @ repeats last command.
          </p>
        </div>

        {showInspector && (
          <WilderlandInspector
            world={world}
            activeTab={inspectorTab}
            onTabChange={setInspectorTab}
            botActive={botActive}
            botSpeed={botSpeed}
            currentGoal={currentGoal}
            currentRun={currentRun}
            pastRuns={pastRuns}
            onBotSpeedChange={handleBotSpeedChange}
            onStartBot={handleStartBot}
            onStopBot={handleStopBot}
          />
        )}
      </main>
    </div>
  );
}
