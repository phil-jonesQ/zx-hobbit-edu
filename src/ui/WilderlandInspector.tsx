import React, { useEffect, useMemo, useRef, useState } from 'react';
import { BotRunRecord, BotSpeed } from '../engine/selfPlayBot';
import { formatLocationName, formatObjectName, getEntityRoomId, WorldState } from '../engine/worldState';
import { directionCodeToWord } from '../parser/inglishParser';
import { ParserTestResult, runInglishParserUnitTests } from '../parser/inglishParser.test';
import { InteractiveWorldMap } from './InteractiveWorldMap';

export type InspectorTab = 'npcs' | 'map' | 'inventory' | 'parser' | 'bot';

interface WilderlandInspectorProps {
  world: WorldState;
  activeTab: InspectorTab;
  onTabChange: (tab: InspectorTab) => void;
  botActive: boolean;
  botSpeed: BotSpeed;
  currentGoal: string;
  currentRun: BotRunRecord | null;
  pastRuns: BotRunRecord[];
  onBotSpeedChange: (speed: BotSpeed) => void;
  onStartBot: (freshSeed: boolean) => void;
  onStopBot: () => void;
}

function downloadRunJson(run: BotRunRecord): void {
  const json = JSON.stringify(run, null, 2);
  const blob = new Blob([json], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `hobbit-selfplay-seed-${run.seed}.json`;
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
}

function buildMapJson(world: WorldState): string {
  const realRooms = world.locations.filter((loc) => loc.id > 0);
  const payload = {
    sourceName: world.db.sourceName,
    seed: world.prng.initialSeed,
    currentRoomId: world.currentRoomId,
    moonLettersActive: world.moonLettersActive,
    moonLettersRevealed: world.moonLettersRevealed,
    roomCount: realRooms.length,
    visitedMilestones: Array.from(world.visitedMilestones).sort((a, b) => a - b),
    rooms: realRooms.map((loc) => ({
      id: loc.id,
      name: formatLocationName(loc),
      nameWords: loc.nameWords,
      description: loc.description,
      lit: loc.lit,
      isOutdoor: loc.isOutdoor,
      isMilestone: loc.isMilestone,
      graphicRoomId: loc.graphicRoomId ?? null,
      exits: loc.exits.map((ex) => {
        const isVoid = ex.targetRoomId === 0;
        const target = !isVoid ? world.locationMap.get(ex.targetRoomId) : undefined;
        const gate = ex.gateObjectId > 0 ? world.objectMap.get(ex.gateObjectId) : null;
        return {
          directionCode: ex.direction,
          direction: directionCodeToWord(ex.direction),
          targetRoomId: ex.targetRoomId,
          targetRoomName: target ? formatLocationName(target) : null,
          impassable: isVoid,
          gateObjectId: ex.gateObjectId,
          gateName: gate ? formatObjectName(gate) : null,
          hiddenByMoonLetters: Boolean(ex.hiddenByMoonLetters),
        };
      }),
    })),
  };
  return JSON.stringify(payload, null, 2);
}

function downloadMapJson(world: WorldState, json: string): void {
  const blob = new Blob([json], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `hobbit-map-seed-${world.prng.initialSeed}.json`;
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
}

async function copyTextToClipboard(text: string): Promise<boolean> {
  if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch {
      // Fall through to execCommand fallback for restricted iframe contexts
    }
  }
  if (typeof document === 'undefined') return false;
  const textarea = document.createElement('textarea');
  textarea.value = text;
  textarea.setAttribute('readonly', '');
  textarea.style.position = 'fixed';
  textarea.style.top = '-9999px';
  textarea.style.left = '-9999px';
  textarea.style.opacity = '0';
  document.body.appendChild(textarea);
  textarea.focus();
  textarea.select();
  let copied = false;
  try {
    copied = document.execCommand('copy');
  } catch {
    copied = false;
  } finally {
    textarea.remove();
  }
  return copied;
}

export const WilderlandInspector: React.FC<WilderlandInspectorProps> = ({
  world,
  activeTab,
  onTabChange,
  botActive,
  botSpeed,
  currentGoal,
  currentRun,
  pastRuns,
  onBotSpeedChange,
  onStartBot,
  onStopBot,
}) => {
  const [parserResults, setParserResults] = useState<ParserTestResult[] | null>(null);
  const [selectedRunId, setSelectedRunId] = useState<string | null>(null);
  const [mapCopyStatus, setMapCopyStatus] = useState<'idle' | 'copied' | 'error'>('idle');
  const [mapExpanded, setMapExpanded] = useState<boolean>(false);
  const mapCopyTimerRef = useRef<number | null>(null);

  useEffect(() => {
    if (!mapExpanded) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setMapExpanded(false);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [mapExpanded]);

  useEffect(() => {
    return () => {
      if (mapCopyTimerRef.current !== null) {
        window.clearTimeout(mapCopyTimerRef.current);
      }
    };
  }, []);

  useEffect(() => {
    setMapCopyStatus('idle');
  }, [world.prng.initialSeed, world.db.sourceName]);

  const handleCopyMapJson = async (e: React.MouseEvent<HTMLButtonElement>) => {
    e.currentTarget.blur();
    if (mapCopyTimerRef.current !== null) {
      window.clearTimeout(mapCopyTimerRef.current);
    }
    const json = buildMapJson(world);
    const ok = await copyTextToClipboard(json);
    setMapCopyStatus(ok ? 'copied' : 'error');
    mapCopyTimerRef.current = window.setTimeout(() => {
      setMapCopyStatus('idle');
      mapCopyTimerRef.current = null;
    }, 2000);
  };

  const handleExportMapJson = (e: React.MouseEvent<HTMLButtonElement>) => {
    e.currentTarget.blur();
    downloadMapJson(world, buildMapJson(world));
  };

  const realRoomCount = useMemo(
    () => world.locations.filter((l) => l.id > 0).length,
    [world.locations]
  );

  const npcs = useMemo(
    () => world.objects.filter((o) => o.id !== world.playerId && o.flags.isCharacter),
    [world.objects, world.playerId]
  );

  const displayedRun = useMemo(() => {
    if (botActive && currentRun) return currentRun;
    if (selectedRunId) {
      if (currentRun?.id === selectedRunId) return currentRun;
      const found = pastRuns.find((r) => r.id === selectedRunId);
      if (found) return found;
    }
    return currentRun ?? pastRuns[0] ?? null;
  }, [botActive, currentRun, pastRuns, selectedRunId]);

  const renderContainerChildren = (parentId: number, depth = 0): React.ReactNode => {
    const children = world.objects.filter((o) => o.containerId === parentId);
    if (children.length === 0) return null;
    return (
      <ul className={depth > 0 ? 'ml-4 border-l border-zinc-800 pl-3 mt-1 space-y-1' : 'space-y-1.5'}>
        {children.map((child) => (
          <li key={child.id} className="text-xs text-zinc-300 font-mono">
            <span className="text-zinc-100">{formatObjectName(child)}</span>{' '}
            <span className="text-zinc-500">
              (id:{child.id} sz:{child.size}
              {child.flags.lightSource ? ' light' : ''}
              {child.flags.liquid ? ' liquid' : ''}
              {child.flags.locked ? ' locked' : ''}
              {child.flags.openOrSit ? ' open' : ''})
            </span>
            {renderContainerChildren(child.id, depth + 1)}
          </li>
        ))}
      </ul>
    );
  };

  return (
    <aside className="w-full lg:w-[400px] shrink-0 bg-zinc-900/90 border border-zinc-800 rounded-xl p-4 flex flex-col gap-4 max-h-[720px]">
      <div className="flex items-center justify-between border-b border-zinc-800 pb-3">
        <div>
          <h2 className="text-sm font-semibold text-zinc-100">Wilderland Inspector</h2>
          <p className="text-xs text-zinc-400 mt-0.5 tabular-nums">
            Seed {world.prng.initialSeed} · {realRoomCount} rooms · {world.db.objects.length} entities
          </p>
        </div>
      </div>

      {/* Segmented Control */}
      <div className="grid grid-cols-5 gap-1 p-1 bg-zinc-950 rounded-lg border border-zinc-800/80">
        {(
          [
            ['npcs', 'NPCs'],
            ['map', 'Map'],
            ['inventory', 'Items'],
            ['parser', 'Parser'],
            ['bot', 'Bot'],
          ] as const
        ).map(([key, label]) => (
          <button
            key={key}
            type="button"
            onClick={() => onTabChange(key)}
            className={`px-2 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
              activeTab === key
                ? 'bg-zinc-800 text-zinc-100 shadow-sm'
                : 'text-zinc-400 hover:text-zinc-200'
            }`}
          >
            {label}
          </button>
        ))}
      </div>

      <div className="flex-1 overflow-y-auto pr-1 space-y-4">
        {activeTab === 'npcs' && (
          <>
            <div>
              <h3 className="text-xs font-semibold text-zinc-300 mb-2">Living & Defeated Characters</h3>
              <div className="divide-y divide-zinc-800/70">
                {npcs.map((npc) => {
                  const roomId = getEntityRoomId(world, npc.id);
                  const room = world.locationMap.get(roomId);
                  return (
                    <div key={npc.id} className="py-2 text-xs flex items-center justify-between gap-2">
                      <div className="min-w-0">
                        <div className="font-medium text-zinc-200 truncate">
                          {formatObjectName(npc)}{' '}
                          <span className="text-zinc-500 font-mono">#{npc.id}</span>
                        </div>
                        <div className="text-zinc-400 truncate">
                          Room {roomId}: {room ? formatLocationName(room) : 'Unknown'}
                        </div>
                      </div>
                      <div className="text-right font-mono tabular-nums shrink-0 text-[11px] text-zinc-400">
                        {npc.flags.brokenOrDead ? 'Dead' : `Str ${npc.strength} · Aff ${npc.affinity}`}
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>

            <div className="border-t border-zinc-800 pt-3">
              <h3 className="text-xs font-semibold text-zinc-300 mb-2">Off-Screen & Live Animaction Log</h3>
              {world.animactionLog.length === 0 ? (
                <p className="text-xs text-zinc-500">No autonomous actions yet. Take a turn or wait.</p>
              ) : (
                <div className="space-y-1.5">
                  {[...world.animactionLog].reverse().slice(0, 25).map((ev, idx) => (
                    <div key={idx} className="text-xs font-mono text-zinc-300 leading-relaxed">
                      <span className="text-zinc-500">[T{ev.turn} R{ev.roomId}]</span> {ev.message}
                    </div>
                  ))}
                </div>
              )}
            </div>
          </>
        )}

        {activeTab === 'map' && (
          <div className="space-y-3">
            <div className="flex items-center justify-between gap-2 border-b border-zinc-800 pb-2.5">
              <div className="min-w-0">
                <h3 className="text-xs font-semibold text-zinc-200">Interactive Wilderland Map</h3>
                <p className="text-[11px] text-zinc-400 font-mono tabular-nums mt-0.5">
                  {realRoomCount} rooms · Seed {world.prng.initialSeed}
                </p>
              </div>
              <div className="flex items-center gap-1.5 shrink-0">
                <button
                  type="button"
                  onClick={handleCopyMapJson}
                  className={`px-2.5 py-1 text-[11px] font-medium rounded-md border transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                    mapCopyStatus === 'copied'
                      ? 'bg-emerald-700 border-emerald-600 text-white'
                      : mapCopyStatus === 'error'
                        ? 'bg-red-700 border-red-600 text-white'
                        : 'bg-zinc-800 hover:bg-zinc-700 text-zinc-100 border-zinc-700'
                  }`}
                >
                  {mapCopyStatus === 'copied'
                    ? 'Copied JSON'
                    : mapCopyStatus === 'error'
                      ? 'Copy Failed'
                      : 'Copy Map JSON'}
                </button>
                <button
                  type="button"
                  onClick={handleExportMapJson}
                  className="px-2.5 py-1 text-[11px] font-medium bg-zinc-800 hover:bg-zinc-700 text-zinc-200 border border-zinc-700 rounded-md transition-colors whitespace-nowrap shrink-0 cursor-pointer"
                >
                  Export
                </button>
              </div>
            </div>

            <InteractiveWorldMap
              world={world}
              botActive={botActive}
              currentGoal={currentGoal}
              onToggleExpand={() => setMapExpanded(true)}
            />

            <div className="border-t border-zinc-800 pt-2.5">
              <h4 className="text-xs font-semibold text-zinc-300 mb-1">Visited Milestones</h4>
              <p className="text-xs font-mono text-zinc-400 tabular-nums">
                Rooms: {Array.from(world.visitedMilestones).sort((a, b) => a - b).join(', ')}
              </p>
            </div>
          </div>
        )}

        {activeTab === 'inventory' && (
          <div className="space-y-4">
            <div>
              <h3 className="text-xs font-semibold text-zinc-300 mb-2">Bilbo's Inventory Tree</h3>
              {renderContainerChildren(0) ?? (
                <p className="text-xs text-zinc-500">Bilbo is carrying nothing.</p>
              )}
            </div>

            <div className="border-t border-zinc-800 pt-3">
              <h3 className="text-xs font-semibold text-zinc-300 mb-2">
                Objects in Room {world.currentRoomId}
              </h3>
              {(() => {
                const roomItems = world.objects.filter(
                  (o) => o.id !== 0 && o.containerId === 0xff && o.locations.includes(world.currentRoomId)
                );
                if (roomItems.length === 0) {
                  return <p className="text-xs text-zinc-500">No loose objects here.</p>;
                }
                return (
                  <div className="space-y-2">
                    {roomItems.map((item) => (
                      <div key={item.id} className="text-xs font-mono text-zinc-300">
                        <div>
                          <span className="text-zinc-100">{formatObjectName(item)}</span>{' '}
                          <span className="text-zinc-500">
                            (id:{item.id} flags:0x{item.rawFlags.toString(16)})
                          </span>
                        </div>
                        {renderContainerChildren(item.id, 1)}
                      </div>
                    ))}
                  </div>
                );
              })()}
            </div>
          </div>
        )}

        {activeTab === 'parser' && (
          <div className="space-y-3">
            <div className="flex items-center justify-between">
              <h3 className="text-xs font-semibold text-zinc-300">Inglish Parser Test Suite</h3>
              <button
                type="button"
                onClick={() => setParserResults(runInglishParserUnitTests())}
                className="px-3 py-1.5 text-xs font-medium bg-emerald-700 hover:bg-emerald-600 text-white rounded-md transition-colors whitespace-nowrap shrink-0 cursor-pointer"
              >
                Run Tests
              </button>
            </div>
            {parserResults ? (
              <div className="space-y-2">
                {parserResults.map((r, i) => (
                  <div key={i} className="p-2.5 rounded-lg bg-zinc-950 border border-zinc-800 text-xs">
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-medium text-zinc-200">{r.name}</span>
                      <span className={`font-mono ${r.passed ? 'text-emerald-400' : 'text-red-400'}`}>
                        {r.passed ? 'PASS' : 'FAIL'}
                      </span>
                    </div>
                    <p className="text-zinc-400 font-mono mt-1">{r.detail}</p>
                  </div>
                ))}
              </div>
            ) : (
              <p className="text-xs text-zinc-400">
                Click Run Tests to verify Inglish clause splitting, pronoun resolution (IT/HIM/ALL), and recursive SAY speech delegation.
              </p>
            )}
          </div>
        )}

        {activeTab === 'bot' && (
          <div className="space-y-4">
            <div className="space-y-2.5">
              <div className="flex items-center justify-between gap-2">
                <h3 className="text-xs font-semibold text-zinc-200">Self-Play Bot & Recorder</h3>
                <div className="flex items-center gap-1 p-0.5 bg-zinc-950 rounded-md border border-zinc-800">
                  {(
                    [
                      ['watch', 'Watch'],
                      ['fast', 'Fast'],
                      ['turbo', 'Turbo'],
                    ] as const
                  ).map(([spd, label]) => (
                    <button
                      key={spd}
                      type="button"
                      onClick={(e) => {
                        e.currentTarget.blur();
                        onBotSpeedChange(spd);
                      }}
                      className={`px-2 py-1 text-[11px] font-medium rounded transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                        botSpeed === spd
                          ? 'bg-zinc-800 text-zinc-100'
                          : 'text-zinc-400 hover:text-zinc-200'
                      }`}
                    >
                      {label}
                    </button>
                  ))}
                </div>
              </div>

              <div className="flex items-center gap-2">
                {botActive ? (
                  <button
                    type="button"
                    onClick={(e) => {
                      e.currentTarget.blur();
                      onStopBot();
                    }}
                    className="flex-1 px-3 py-1.5 text-xs font-medium bg-red-600 hover:bg-red-500 text-white rounded-md transition-colors whitespace-nowrap shrink-0 cursor-pointer"
                  >
                    Stop Self-Play
                  </button>
                ) : (
                  <button
                    type="button"
                    onClick={(e) => {
                      e.currentTarget.blur();
                      setSelectedRunId(null);
                      onStartBot(false);
                    }}
                    className="flex-1 px-3 py-1.5 text-xs font-medium bg-emerald-700 hover:bg-emerald-600 text-white rounded-md transition-colors whitespace-nowrap shrink-0 cursor-pointer"
                  >
                    Start Self-Play
                  </button>
                )}
                <button
                  type="button"
                  onClick={(e) => {
                    e.currentTarget.blur();
                    setSelectedRunId(null);
                    onStartBot(true);
                  }}
                  className="px-3 py-1.5 text-xs font-medium bg-zinc-800 hover:bg-zinc-700 text-zinc-100 border border-zinc-700 rounded-md transition-colors whitespace-nowrap shrink-0 cursor-pointer"
                >
                  Fresh Seed
                </button>
              </div>

              {botActive && currentGoal && (
                <p className="text-xs text-zinc-300">
                  Goal: <span className="text-zinc-100 font-medium">{currentGoal}</span>
                </p>
              )}
            </div>

            {displayedRun ? (
              <div className="border-t border-zinc-800 pt-3 space-y-3">
                <div className="flex items-start justify-between gap-2">
                  <div className="min-w-0">
                    <div className="text-xs font-semibold">
                      {displayedRun.status === 'running' && (
                        <span className="text-amber-300">Status: Running live</span>
                      )}
                      {displayedRun.status === 'completed' && (
                        <span className="text-emerald-400">
                          Status: {displayedRun.victory ? 'Completed · Victory' : 'Completed'}
                        </span>
                      )}
                      {displayedRun.status === 'failed' && (
                        <span className="text-red-400">Status: Failed</span>
                      )}
                      {displayedRun.status === 'stopped' && (
                        <span className="text-zinc-300">Status: Stopped</span>
                      )}
                    </div>
                    <p className="text-[11px] text-zinc-400 font-mono tabular-nums mt-0.5">
                      Seed {displayedRun.seed} · Turns {displayedRun.endTurn} · {displayedRun.finalPct.toFixed(1)}% ·{' '}
                      {(displayedRun.durationMs / 1000).toFixed(1)}s
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={() => downloadRunJson(displayedRun)}
                    className="px-2.5 py-1 text-[11px] font-medium bg-zinc-800 hover:bg-zinc-700 text-zinc-200 border border-zinc-700 rounded-md transition-colors whitespace-nowrap shrink-0 cursor-pointer"
                  >
                    Export JSON
                  </button>
                </div>

                {displayedRun.failureReason && !displayedRun.victory && (
                  <p className="text-xs text-zinc-400">{displayedRun.failureReason}</p>
                )}

                {displayedRun.milestones.length > 0 && (
                  <div className="border-t border-zinc-800/80 pt-2.5">
                    <h4 className="text-xs font-semibold text-zinc-300 mb-1.5">Recorded Milestones</h4>
                    <div className="space-y-1">
                      {displayedRun.milestones.map((m, idx) => (
                        <div key={idx} className="text-xs font-mono tabular-nums text-zinc-300 flex items-center justify-between gap-2">
                          <span className="truncate">{m.label}</span>
                          <span className="text-zinc-500 shrink-0">
                            T{m.turn} R{m.roomId}
                          </span>
                        </div>
                      ))}
                    </div>
                  </div>
                )}

                <div className="border-t border-zinc-800/80 pt-2.5">
                  <div className="flex items-center justify-between mb-1.5">
                    <h4 className="text-xs font-semibold text-zinc-300">Recorded Command Log</h4>
                    <span className="text-[11px] font-mono tabular-nums text-zinc-500">
                      {displayedRun.steps.length} steps
                    </span>
                  </div>
                  <div className="max-h-56 overflow-y-auto space-y-2 pr-1">
                    {[...displayedRun.steps].reverse().map((st) => (
                      <div key={st.step} className="text-xs border-b border-zinc-800/60 pb-1.5">
                        <div className="flex items-center justify-between gap-2 font-mono tabular-nums">
                          <span className="text-zinc-100 font-medium truncate">
                            #{st.step} &gt; {st.command}
                          </span>
                          <span className="text-zinc-500 text-[11px] shrink-0">
                            T{st.turn} R{st.roomId}
                          </span>
                        </div>
                        <div className="text-[11px] text-zinc-400 truncate mt-0.5">{st.goal}</div>
                        {st.response && (
                          <div className="text-[11px] text-zinc-500 line-clamp-2 mt-0.5">{st.response}</div>
                        )}
                      </div>
                    ))}
                  </div>
                </div>
              </div>
            ) : (
              <p className="text-xs text-zinc-400 border-t border-zinc-800 pt-3">
                Press Start Self-Play to watch the bot type real Inglish commands on the Spectrum viewport and record whether the quest completes end-to-end.
              </p>
            )}

            {pastRuns.length > 0 && (
              <div className="border-t border-zinc-800 pt-3">
                <h4 className="text-xs font-semibold text-zinc-300 mb-2">Session Recordings</h4>
                <div className="divide-y divide-zinc-800/70">
                  {pastRuns.map((run) => {
                    const selected = displayedRun?.id === run.id;
                    return (
                      <button
                        key={run.id}
                        type="button"
                        onClick={() => setSelectedRunId(run.id)}
                        className={`w-full py-2 px-2 text-left text-xs flex items-center justify-between gap-2 rounded transition-colors cursor-pointer ${
                          selected ? 'bg-zinc-800/80 text-zinc-100' : 'text-zinc-300 hover:bg-zinc-800/40'
                        }`}
                      >
                        <div className="min-w-0">
                          <div className="font-mono tabular-nums truncate">
                            Seed {run.seed} · {run.endTurn} turns
                          </div>
                          <div className="text-[11px] text-zinc-400 truncate">
                            {run.victory ? 'Victory Completed' : run.status === 'stopped' ? 'Stopped' : 'Incomplete'} ·{' '}
                            {run.finalPct.toFixed(1)}%
                          </div>
                        </div>
                        <span
                          className={`font-mono tabular-nums text-[11px] shrink-0 ${
                            run.victory ? 'text-emerald-400' : 'text-zinc-400'
                          }`}
                        >
                          {run.victory ? 'WIN' : run.status.toUpperCase()}
                        </span>
                      </button>
                    );
                  })}
                </div>
              </div>
            )}
          </div>
        )}
      </div>

      {mapExpanded && (
        <div
          className="fixed inset-0 z-50 bg-zinc-950/90 backdrop-blur-sm p-3 sm:p-6 flex items-center justify-center"
          onClick={() => setMapExpanded(false)}
        >
          <div
            className="w-full max-w-[1240px] max-h-[94vh] overflow-y-auto bg-zinc-900 border border-zinc-700 rounded-xl p-4 flex flex-col gap-3 shadow-2xl"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between gap-2 border-b border-zinc-800 pb-2.5">
              <div>
                <h3 className="text-sm font-semibold text-zinc-100">Wilderland Graph Explorer</h3>
                <p className="text-xs text-zinc-400 font-mono tabular-nums mt-0.5">
                  Drag to pan · Scroll or pinch to zoom · Click any room to inspect · Seed {world.prng.initialSeed}
                </p>
              </div>
              <div className="flex items-center gap-1.5 shrink-0">
                <button
                  type="button"
                  onClick={handleCopyMapJson}
                  className={`px-2.5 py-1 text-xs font-medium rounded-md border transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                    mapCopyStatus === 'copied'
                      ? 'bg-emerald-700 border-emerald-600 text-white'
                      : mapCopyStatus === 'error'
                        ? 'bg-red-700 border-red-600 text-white'
                        : 'bg-zinc-800 hover:bg-zinc-700 text-zinc-100 border-zinc-700'
                  }`}
                >
                  {mapCopyStatus === 'copied'
                    ? 'Copied JSON'
                    : mapCopyStatus === 'error'
                      ? 'Copy Failed'
                      : 'Copy Map JSON'}
                </button>
                <button
                  type="button"
                  onClick={handleExportMapJson}
                  className="px-2.5 py-1 text-xs font-medium bg-zinc-800 hover:bg-zinc-700 text-zinc-200 border border-zinc-700 rounded-md transition-colors whitespace-nowrap shrink-0 cursor-pointer"
                >
                  Export
                </button>
              </div>
            </div>

            <InteractiveWorldMap
              world={world}
              botActive={botActive}
              currentGoal={currentGoal}
              expanded
              onToggleExpand={() => setMapExpanded(false)}
            />
          </div>
        </div>
      )}
    </aside>
  );
};
