import React, { useMemo, useState } from 'react';
import { formatLocationName, formatObjectName, getEntityRoomId, isLocationLit, WorldState } from '../engine/worldState';
import { directionCodeToWord } from '../parser/inglishParser';
import { ParserTestResult, runInglishParserUnitTests } from '../parser/inglishParser.test';

interface WilderlandInspectorProps {
  world: WorldState;
}

type InspectorTab = 'npcs' | 'map' | 'inventory' | 'parser';

export const WilderlandInspector: React.FC<WilderlandInspectorProps> = ({ world }) => {
  const [activeTab, setActiveTab] = useState<InspectorTab>('npcs');
  const [parserResults, setParserResults] = useState<ParserTestResult[] | null>(null);

  const npcs = useMemo(
    () => world.objects.filter((o) => o.id !== world.playerId && o.flags.isCharacter),
    [world.objects, world.playerId]
  );

  const currentRoom = world.locationMap.get(world.currentRoomId);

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
          <p className="text-xs text-zinc-400 mt-0.5">
            Seed {world.prng.initialSeed} · {world.db.locations.length} rooms · {world.db.objects.length} entities
          </p>
        </div>
      </div>

      {/* Segmented Control */}
      <div className="grid grid-cols-4 gap-1 p-1 bg-zinc-950 rounded-lg border border-zinc-800/80">
        {(
          [
            ['npcs', 'NPCs'],
            ['map', 'Map'],
            ['inventory', 'Items'],
            ['parser', 'Parser'],
          ] as const
        ).map(([key, label]) => (
          <button
            key={key}
            type="button"
            onClick={() => setActiveTab(key)}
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
            <div>
              <h3 className="text-xs font-semibold text-zinc-300">
                Current Location #{world.currentRoomId}
              </h3>
              <p className="text-xs text-zinc-200 mt-1">
                {currentRoom ? formatLocationName(currentRoom) : 'Unknown'}
              </p>
              <p className="text-xs text-zinc-400 mt-0.5">
                Lighting: {isLocationLit(world, world.currentRoomId) ? 'Lit' : 'Dark'} · Moon-Letters:{' '}
                {world.moonLettersActive
                  ? world.moonLettersRevealed
                    ? 'Revealed'
                    : 'Hidden (25% route active)'
                  : 'Standard map'}
              </p>
            </div>

            <div className="border-t border-zinc-800 pt-3">
              <h4 className="text-xs font-semibold text-zinc-300 mb-2">Exits from Room {world.currentRoomId}</h4>
              {currentRoom && currentRoom.exits.length > 0 ? (
                <div className="space-y-1.5">
                  {currentRoom.exits.map((ex, i) => {
                    const target = world.locationMap.get(ex.targetRoomId);
                    const gate = ex.gateObjectId > 0 ? world.objectMap.get(ex.gateObjectId) : null;
                    return (
                      <div key={i} className="text-xs font-mono text-zinc-300 flex items-center justify-between gap-2">
                        <span className="truncate">
                          {directionCodeToWord(ex.direction)} → R{ex.targetRoomId}{' '}
                          {target ? `(${formatLocationName(target).slice(0, 22)})` : ''}
                        </span>
                        <span className="text-zinc-500 shrink-0">
                          {ex.hiddenByMoonLetters
                            ? 'Moon-Hidden'
                            : gate
                              ? `${formatObjectName(gate)} (${gate.flags.openOrSit ? 'open' : 'closed'})`
                              : 'Open'}
                        </span>
                      </div>
                    );
                  })}
                </div>
              ) : (
                <p className="text-xs text-zinc-500">No exits recorded.</p>
              )}
            </div>

            <div className="border-t border-zinc-800 pt-3">
              <h4 className="text-xs font-semibold text-zinc-300 mb-1.5">Visited Milestones</h4>
              <p className="text-xs font-mono text-zinc-400">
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
      </div>
    </aside>
  );
};
