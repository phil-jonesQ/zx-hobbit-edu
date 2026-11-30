import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ObjectEntity } from '../assets/types';
import {
  calculatePercentageComplete,
  formatLocationName,
  formatObjectName,
  getEntityRoomId,
  isLocationLit,
  WorldState,
} from '../engine/worldState';
import { directionCodeToWord } from '../parser/inglishParser';
import { computeMapLayout } from './mapLayout';

interface InteractiveWorldMapProps {
  world: WorldState;
  botActive: boolean;
  currentGoal: string;
  expanded?: boolean;
  onToggleExpand?: () => void;
}

const FRIENDLY_NPC_IDS = new Set([62, 63, 65, 70]); // Gandalf, Thorin, Elrond, Bard

function npcShortCode(npc: ObjectEntity): string {
  switch (npc.id) {
    case 60: return 'SM'; // Smaug
    case 62: return 'GA'; // Gandalf
    case 63: return 'TH'; // Thorin
    case 64: return 'WE'; // Wood Elf
    case 65: return 'EL'; // Elrond
    case 66: return 'BU'; // Butler
    case 67: return 'WG'; // Warg
    case 68: return 'GO'; // Gollum
    case 70: return 'BA'; // Bard
    default: {
      const words = npc.nameWords;
      const last = words[words.length - 1] ?? '';
      if (last === 'GOBLIN') return 'GB';
      if (last === 'TROLL') return 'TR';
      return (last.slice(0, 2) || `N${npc.id}`).toUpperCase();
    }
  }
}

const KEY_LANDMARK_IDS = new Set([1, 7, 9, 13, 17, 26, 28, 30, 32, 33, 35, 41]);

export const InteractiveWorldMap: React.FC<InteractiveWorldMapProps> = ({
  world,
  botActive,
  currentGoal,
  expanded = false,
  onToggleExpand,
}) => {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const pointersRef = useRef<Map<number, { x: number; y: number }>>(new Map());
  const dragStateRef = useRef<{
    startX: number;
    startY: number;
    origPanX: number;
    origPanY: number;
    moved: boolean;
  } | null>(null);
  const pinchStateRef = useRef<{
    dist: number;
    midX: number;
    midY: number;
  } | null>(null);

  const [selectedRoomId, setSelectedRoomId] = useState<number>(world.currentRoomId);
  const [followPlayer, setFollowPlayer] = useState<boolean>(true);
  const [showNpcs, setShowNpcs] = useState<boolean>(true);
  const [showDeadNpcs, setShowDeadNpcs] = useState<boolean>(false);
  const [transform, setTransform] = useState<{ x: number; y: number; scale: number }>({
    x: 0,
    y: 0,
    scale: 0.72,
  });

  // Layout depends only on the static room topology (exits including hiddenByMoonLetters)
  const topologyKey = useMemo(
    () =>
      world.locations
        .filter((l) => l.id > 0)
        .map((l) => `${l.id}:${l.exits.map((e) => `${e.direction}-${e.targetRoomId}`).join(',')}`)
        .join('|'),
    [world.locations]
  );

  const layout = useMemo(() => computeMapLayout(world.locations), [topologyKey]); // eslint-disable-line react-hooks/exhaustive-deps

  const npcs = useMemo(
    () => world.objects.filter((o) => o.id !== world.playerId && o.flags.isCharacter),
    [world.objects, world.playerId]
  );

  const npcsByRoom = useMemo(() => {
    const map = new Map<number, ObjectEntity[]>();
    for (const npc of npcs) {
      if (npc.flags.brokenOrDead && !showDeadNpcs) continue;
      const rId = getEntityRoomId(world, npc.id);
      if (rId <= 0) continue;
      const list = map.get(rId);
      if (list) list.push(npc);
      else map.set(rId, [npc]);
    }
    return map;
  }, [npcs, showDeadNpcs, world]);

  const completionPct = calculatePercentageComplete(world);
  const visitedCount = useMemo(
    () => world.locations.filter((l) => l.id > 0 && world.visitedRooms.has(l.id)).length,
    [world.locations, world.visitedRooms]
  );
  const totalRooms = useMemo(
    () => world.locations.filter((l) => l.id > 0).length,
    [world.locations]
  );

  const centerOnRoom = useCallback(
    (roomId: number, targetScale?: number) => {
      const node = layout.nodeMap.get(roomId);
      const el = containerRef.current;
      if (!node || !el) return;
      const rect = el.getBoundingClientRect();
      if (rect.width <= 0 || rect.height <= 0) return;
      setTransform((prev) => {
        const nextScale = targetScale ?? prev.scale;
        return {
          scale: nextScale,
          x: rect.width / 2 - node.x * nextScale,
          y: rect.height / 2 - node.y * nextScale,
        };
      });
    },
    [layout]
  );

  const fitMap = useCallback(() => {
    const el = containerRef.current;
    if (!el || layout.width <= 0 || layout.height <= 0) return;
    const rect = el.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return;
    const scaleX = (rect.width - 16) / layout.width;
    const scaleY = (rect.height - 16) / layout.height;
    const nextScale = Math.max(0.22, Math.min(1.6, Math.min(scaleX, scaleY)));
    const nextX = (rect.width - layout.width * nextScale) / 2;
    const nextY = (rect.height - layout.height * nextScale) / 2;
    setFollowPlayer(false);
    setTransform({ x: nextX, y: nextY, scale: nextScale });
  }, [layout]);

  // Initial fit/center on mount or mode switch
  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;
    const rect = el.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return;
    if (expanded) {
      const scaleX = (rect.width - 24) / layout.width;
      const scaleY = (rect.height - 24) / layout.height;
      const nextScale = Math.max(0.3, Math.min(1.5, Math.min(scaleX, scaleY)));
      setTransform({
        scale: nextScale,
        x: (rect.width - layout.width * nextScale) / 2,
        y: (rect.height - layout.height * nextScale) / 2,
      });
    } else {
      centerOnRoom(world.currentRoomId, 0.72);
    }
  }, [expanded, layout]); // eslint-disable-line react-hooks/exhaustive-deps

  // Auto-follow Bilbo as he moves when Follow is enabled
  useEffect(() => {
    setSelectedRoomId(world.currentRoomId);
    if (followPlayer) {
      centerOnRoom(world.currentRoomId);
    }
  }, [world.currentRoomId, followPlayer, centerOnRoom]);

  // Non-passive wheel zoom anchored at mouse cursor
  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;
    const onWheel = (e: WheelEvent) => {
      e.preventDefault();
      e.stopPropagation();
      const rect = el.getBoundingClientRect();
      const px = e.clientX - rect.left;
      const py = e.clientY - rect.top;
      const zoomFactor = e.deltaY < 0 ? 1.14 : 0.88;
      setFollowPlayer(false);
      setTransform((prev) => {
        const nextScale = Math.max(0.22, Math.min(3.6, prev.scale * zoomFactor));
        const ratio = nextScale / prev.scale;
        return {
          scale: nextScale,
          x: px - (px - prev.x) * ratio,
          y: py - (py - prev.y) * ratio,
        };
      });
    };
    el.addEventListener('wheel', onWheel, { passive: false });
    return () => el.removeEventListener('wheel', onWheel);
  }, []);

  const zoomBy = (factor: number) => {
    const el = containerRef.current;
    if (!el) return;
    const rect = el.getBoundingClientRect();
    const cx = rect.width / 2;
    const cy = rect.height / 2;
    setTransform((prev) => {
      const nextScale = Math.max(0.22, Math.min(3.6, prev.scale * factor));
      const ratio = nextScale / prev.scale;
      return {
        scale: nextScale,
        x: cx - (cx - prev.x) * ratio,
        y: cy - (cy - prev.y) * ratio,
      };
    });
  };

  const handlePointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0 && e.pointerType === 'mouse') return;
    e.currentTarget.setPointerCapture(e.pointerId);
    pointersRef.current.set(e.pointerId, { x: e.clientX, y: e.clientY });

    if (pointersRef.current.size === 1) {
      dragStateRef.current = {
        startX: e.clientX,
        startY: e.clientY,
        origPanX: transform.x,
        origPanY: transform.y,
        moved: false,
      };
      pinchStateRef.current = null;
    } else if (pointersRef.current.size === 2) {
      const pts = Array.from(pointersRef.current.values());
      const dist = Math.hypot(pts[1].x - pts[0].x, pts[1].y - pts[0].y);
      const midX = (pts[0].x + pts[1].x) / 2;
      const midY = (pts[0].y + pts[1].y) / 2;
      pinchStateRef.current = { dist, midX, midY };
      dragStateRef.current = null;
    }
  };

  const handlePointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!pointersRef.current.has(e.pointerId)) return;
    pointersRef.current.set(e.pointerId, { x: e.clientX, y: e.clientY });

    if (pointersRef.current.size === 2 && pinchStateRef.current && containerRef.current) {
      const pts = Array.from(pointersRef.current.values());
      const dist = Math.hypot(pts[1].x - pts[0].x, pts[1].y - pts[0].y);
      const midX = (pts[0].x + pts[1].x) / 2;
      const midY = (pts[0].y + pts[1].y) / 2;
      const rect = containerRef.current.getBoundingClientRect();
      const localMidX = midX - rect.left;
      const localMidY = midY - rect.top;

      const prevPinch = pinchStateRef.current;
      const scaleFactor = prevPinch.dist > 5 ? dist / prevPinch.dist : 1;
      const panDx = midX - prevPinch.midX;
      const panDy = midY - prevPinch.midY;

      setFollowPlayer(false);
      setTransform((prev) => {
        const nextScale = Math.max(0.22, Math.min(3.6, prev.scale * scaleFactor));
        const ratio = nextScale / prev.scale;
        return {
          scale: nextScale,
          x: localMidX - (localMidX - prev.x) * ratio + panDx,
          y: localMidY - (localMidY - prev.y) * ratio + panDy,
        };
      });
      pinchStateRef.current = { dist, midX, midY };
      return;
    }

    if (pointersRef.current.size === 1 && dragStateRef.current) {
      const dx = e.clientX - dragStateRef.current.startX;
      const dy = e.clientY - dragStateRef.current.startY;
      if (Math.hypot(dx, dy) > 4) {
        dragStateRef.current.moved = true;
        setFollowPlayer(false);
      }
      if (dragStateRef.current.moved) {
        const { origPanX, origPanY } = dragStateRef.current;
        setTransform((prev) => ({
          ...prev,
          x: origPanX + dx,
          y: origPanY + dy,
        }));
      }
    }
  };

  const handlePointerUpOrCancel = (e: React.PointerEvent<HTMLDivElement>) => {
    pointersRef.current.delete(e.pointerId);
    if (pointersRef.current.size < 2) {
      pinchStateRef.current = null;
    }
    if (pointersRef.current.size === 0) {
      dragStateRef.current = null;
    }
  };

  const selectedRoom = world.locationMap.get(selectedRoomId) ?? world.locationMap.get(world.currentRoomId);
  const selectedRoomNpcs = selectedRoom ? npcs.filter((n) => getEntityRoomId(world, n.id) === selectedRoom.id) : [];

  const showLabels = transform.scale >= 0.85;

  return (
    <div className="flex flex-col gap-2.5">
      {/* Live Progress + Controls Strip */}
      <div className="flex flex-wrap items-center justify-between gap-2 text-[11px]">
        <div className="flex items-center gap-2 text-zinc-300 font-mono tabular-nums">
          <span>
            Explored {visitedCount}/{totalRooms}
          </span>
          <span className="text-zinc-600" aria-hidden="true">·</span>
          <span className="text-emerald-400">{completionPct.toFixed(1)}% mastered</span>
          <span className="text-zinc-600" aria-hidden="true">·</span>
          <span>Turn {world.turnCount}</span>
        </div>

        <div className="flex items-center gap-1">
          <button
            type="button"
            onClick={(e) => {
              e.currentTarget.blur();
              setFollowPlayer((f) => {
                const next = !f;
                if (next) centerOnRoom(world.currentRoomId);
                return next;
              });
            }}
            className={`px-2 py-1 text-[11px] font-medium rounded border transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
              followPlayer
                ? 'bg-emerald-700/90 border-emerald-600 text-white'
                : 'bg-zinc-900 hover:bg-zinc-800 border-zinc-700 text-zinc-300'
            }`}
            title="Follow Bilbo as turns advance"
          >
            Follow
          </button>
          <button
            type="button"
            onClick={(e) => {
              e.currentTarget.blur();
              setShowNpcs((v) => !v);
            }}
            className={`px-2 py-1 text-[11px] font-medium rounded border transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
              showNpcs
                ? 'bg-sky-700/80 border-sky-600 text-white'
                : 'bg-zinc-900 hover:bg-zinc-800 border-zinc-700 text-zinc-300'
            }`}
            title="Toggle live NPC badges on map"
          >
            NPCs
          </button>
          <button
            type="button"
            onClick={(e) => {
              e.currentTarget.blur();
              zoomBy(1.22);
            }}
            className="px-2 py-1 text-[11px] font-mono bg-zinc-900 hover:bg-zinc-800 border border-zinc-700 text-zinc-200 rounded transition-colors cursor-pointer"
            title="Zoom in"
          >
            +
          </button>
          <button
            type="button"
            onClick={(e) => {
              e.currentTarget.blur();
              zoomBy(0.82);
            }}
            className="px-2 py-1 text-[11px] font-mono bg-zinc-900 hover:bg-zinc-800 border border-zinc-700 text-zinc-200 rounded transition-colors cursor-pointer"
            title="Zoom out"
          >
            −
          </button>
          <button
            type="button"
            onClick={(e) => {
              e.currentTarget.blur();
              fitMap();
            }}
            className="px-2 py-1 text-[11px] font-medium bg-zinc-900 hover:bg-zinc-800 border border-zinc-700 text-zinc-200 rounded transition-colors whitespace-nowrap shrink-0 cursor-pointer"
            title="Fit entire map"
          >
            Fit
          </button>
          {onToggleExpand && (
            <button
              type="button"
              onClick={(e) => {
                e.currentTarget.blur();
                onToggleExpand();
              }}
              className="px-2 py-1 text-[11px] font-medium bg-zinc-800 hover:bg-zinc-700 border border-zinc-700 text-zinc-100 rounded transition-colors whitespace-nowrap shrink-0 cursor-pointer"
            >
              {expanded ? 'Close' : 'Expand'}
            </button>
          )}
        </div>
      </div>

      {botActive && currentGoal && (
        <div className="px-2.5 py-1.5 rounded-md bg-zinc-950 border border-zinc-800 text-[11px] text-zinc-300 truncate">
          <span className="text-amber-400 font-medium">Bot:</span> {currentGoal}
        </div>
      )}

      {/* Interactive Pan/Pinch/Zoom SVG Surface */}
      <div
        ref={containerRef}
        onPointerDown={handlePointerDown}
        onPointerMove={handlePointerMove}
        onPointerUp={handlePointerUpOrCancel}
        onPointerCancel={handlePointerUpOrCancel}
        className={`relative w-full overflow-hidden rounded-lg border border-zinc-800 bg-zinc-950 select-none cursor-grab active:cursor-grabbing ${
          expanded ? 'h-[68vh] min-h-[420px]' : 'h-[268px]'
        }`}
        style={{ touchAction: 'none' }}
      >
        <svg
          width="100%"
          height="100%"
          className="block w-full h-full"
          aria-label="Interactive Wilderland map graph"
        >
          <defs>
            <marker
              id="map-arrow-oneway"
              viewBox="0 0 10 10"
              refX="22"
              refY="5"
              markerWidth="5"
              markerHeight="5"
              orient="auto-start-reverse"
            >
              <path d="M 0 1.5 L 9 5 L 0 8.5 z" fill="#71717a" />
            </marker>
            <marker
              id="map-arrow-visited"
              viewBox="0 0 10 10"
              refX="22"
              refY="5"
              markerWidth="5"
              markerHeight="5"
              orient="auto-start-reverse"
            >
              <path d="M 0 1.5 L 9 5 L 0 8.5 z" fill="#10b981" />
            </marker>
          </defs>

          <g transform={`translate(${transform.x}, ${transform.y}) scale(${transform.scale})`}>
            {/* Edges */}
            {layout.edges.map((edge) => {
              const from = layout.nodeMap.get(edge.fromId);
              const to = layout.nodeMap.get(edge.toId);
              if (!from || !to) return null;

              const bothVisited = world.visitedRooms.has(edge.fromId) && world.visitedRooms.has(edge.toId);
              const gate = edge.gateObjectId > 0 ? world.objectMap.get(edge.gateObjectId) : null;
              const gateBlocked = Boolean(gate && !gate.flags.openOrSit && !gate.flags.brokenOrDead);

              let stroke = '#3f3f46';
              let dash: string | undefined;
              let opacity = 0.85;
              let width = 1.4;

              if (edge.hiddenByMoonLetters) {
                stroke = '#a78bfa';
                dash = '3 4';
                opacity = 0.55;
              } else if (bothVisited) {
                stroke = '#10b981';
                width = 2.1;
                opacity = 0.95;
              } else if (gateBlocked) {
                stroke = '#d97706';
                dash = '4 3';
                opacity = 0.8;
              }

              return (
                <line
                  key={edge.key}
                  x1={from.x}
                  y1={from.y}
                  x2={to.x}
                  y2={to.y}
                  stroke={stroke}
                  strokeWidth={width}
                  strokeDasharray={dash}
                  opacity={opacity}
                  markerEnd={
                    !edge.bidirectional
                      ? bothVisited
                        ? 'url(#map-arrow-visited)'
                        : 'url(#map-arrow-oneway)'
                      : undefined
                  }
                />
              );
            })}

            {/* Impassable Void Sentinel Exits (targetRoomId === 0) */}
            {layout.voidStubs.map((stub) => {
              const from = layout.nodeMap.get(stub.fromId);
              if (!from) return null;
              const x2 = from.x + stub.dx * 27;
              const y2 = from.y + stub.dy * 27;
              return (
                <g key={stub.key} opacity={0.7}>
                  <line
                    x1={from.x}
                    y1={from.y}
                    x2={x2}
                    y2={y2}
                    stroke="#ef4444"
                    strokeWidth={1.3}
                    strokeDasharray="2 2"
                  />
                  <circle cx={x2} cy={y2} r={2.6} fill="#ef4444" />
                </g>
              );
            })}

            {/* Room Nodes */}
            {layout.nodes.map((node) => {
              const isCurrent = node.id === world.currentRoomId;
              const isSelected = node.id === selectedRoomId;
              const isVisited = world.visitedRooms.has(node.id);
              const isMilestone = node.loc.isMilestone || KEY_LANDMARK_IDS.has(node.id);
              const isDark = !isLocationLit(world, node.id);
              const roomNpcs = showNpcs ? npcsByRoom.get(node.id) ?? [] : [];

              let fill = '#18181b';
              let stroke = '#52525b';
              let textColor = '#a1a1aa';

              if (isVisited) {
                fill = '#064e3b';
                stroke = '#10b981';
                textColor = '#ecfdf5';
              }
              if (isCurrent) {
                fill = '#b45309';
                stroke = '#fbbf24';
                textColor = '#ffffff';
              }

              const radius = isCurrent ? 15 : isMilestone ? 13 : 11;

              return (
                <g
                  key={node.id}
                  transform={`translate(${node.x}, ${node.y})`}
                  onClick={(e) => {
                    e.stopPropagation();
                    if (dragStateRef.current?.moved) return;
                    setSelectedRoomId(node.id);
                  }}
                  className="cursor-pointer"
                >
                  {isCurrent && (
                    <circle
                      r={20}
                      fill="none"
                      stroke="#fbbf24"
                      strokeWidth={1.5}
                      strokeDasharray="3 2"
                      opacity={0.9}
                    />
                  )}
                  {isSelected && !isCurrent && (
                    <circle
                      r={radius + 4}
                      fill="none"
                      stroke="#e4e4e7"
                      strokeWidth={1.5}
                    />
                  )}
                  {isMilestone && !isCurrent && (
                    <circle
                      r={radius + 2.5}
                      fill="none"
                      stroke={isVisited ? '#34d399' : '#71717a'}
                      strokeWidth={1}
                      opacity={0.75}
                    />
                  )}

                  <circle r={radius} fill={fill} stroke={stroke} strokeWidth={isCurrent ? 2.2 : 1.5} />

                  {/* Dark room dot */}
                  {isDark && (
                    <circle cx={radius - 3} cy={-radius + 3} r={2.6} fill="#60a5fa" stroke="#09090b" strokeWidth={0.8} />
                  )}

                  <text
                    textAnchor="middle"
                    dominantBaseline="central"
                    fill={textColor}
                    fontSize={isCurrent ? 10.5 : 9.5}
                    fontWeight={isCurrent || isMilestone ? 700 : 500}
                    fontFamily="ui-monospace, SFMono-Regular, Menlo, monospace"
                  >
                    {node.id}
                  </text>

                  {/* Bilbo Tag */}
                  {isCurrent && (
                    <g transform={`translate(0, ${-radius - 11})`}>
                      <rect x={-18} y={-7} width={36} height={13} rx={3} fill="#f59e0b" />
                      <text
                        textAnchor="middle"
                        dominantBaseline="central"
                        fill="#09090b"
                        fontSize={8}
                        fontWeight={800}
                        fontFamily="ui-monospace, monospace"
                      >
                        BILBO
                      </text>
                    </g>
                  )}

                  {/* Live NPC Badges */}
                  {roomNpcs.length > 0 && (
                    <g transform={`translate(${radius + 4}, ${isCurrent ? 2 : -radius + 2})`}>
                      {roomNpcs.slice(0, expanded ? 4 : 2).map((npc, idx) => {
                        const isFriendly = FRIENDLY_NPC_IDS.has(npc.id);
                        const isDead = npc.flags.brokenOrDead;
                        const badgeFill = isDead ? '#27272a' : isFriendly ? '#0284c7' : '#dc2626';
                        const badgeStroke = isDead ? '#52525b' : isFriendly ? '#38bdf8' : '#f87171';
                        return (
                          <g key={npc.id} transform={`translate(${idx * 17}, 0)`} opacity={isDead ? 0.65 : 1}>
                            <rect
                              x={0}
                              y={-6}
                              width={15}
                              height={12}
                              rx={2.5}
                              fill={badgeFill}
                              stroke={badgeStroke}
                              strokeWidth={0.8}
                            />
                            <text
                              x={7.5}
                              y={0}
                              textAnchor="middle"
                              dominantBaseline="central"
                              fill="#ffffff"
                              fontSize={7.2}
                              fontWeight={700}
                              fontFamily="ui-monospace, monospace"
                            >
                              {npcShortCode(npc)}
                            </text>
                          </g>
                        );
                      })}
                      {roomNpcs.length > (expanded ? 4 : 2) && (
                        <g transform={`translate(${(expanded ? 4 : 2) * 17}, 0)`}>
                          <rect x={0} y={-6} width={15} height={12} rx={2.5} fill="#27272a" stroke="#71717a" strokeWidth={0.8} />
                          <text
                            x={7.5}
                            y={0}
                            textAnchor="middle"
                            dominantBaseline="central"
                            fill="#e4e4e7"
                            fontSize={7.2}
                            fontWeight={700}
                            fontFamily="ui-monospace, monospace"
                          >
                            +{roomNpcs.length - (expanded ? 4 : 2)}
                          </text>
                        </g>
                      )}
                    </g>
                  )}

                  {/* Room Label at higher zoom or for current/selected */}
                  {(showLabels || isSelected || isCurrent) && (
                    <text
                      y={radius + 11}
                      textAnchor="middle"
                      fill={isCurrent ? '#fde68a' : '#a1a1aa'}
                      fontSize={8.5}
                      fontFamily="ui-sans-serif, system-ui, sans-serif"
                    >
                      {formatLocationName(node.loc).slice(0, 22)}
                    </text>
                  )}
                </g>
              );
            })}
          </g>
        </svg>

        {/* Compact Map Key Overlay */}
        <div className="pointer-events-none absolute bottom-1.5 left-2 right-2 flex flex-wrap items-center justify-between gap-2 text-[10px] text-zinc-400">
          <div className="flex flex-wrap items-center gap-2.5 bg-zinc-950/85 px-2 py-0.5 rounded border border-zinc-800/80">
            <span className="text-amber-300">● Bilbo</span>
            <span className="text-emerald-400">● Visited</span>
            <span className="text-sky-400">■ Ally</span>
            <span className="text-red-400">■ Foe</span>
            <span className="text-zinc-400">● Unexplored</span>
          </div>
          <span className="bg-zinc-950/85 px-1.5 py-0.5 rounded border border-zinc-800/80 font-mono tabular-nums">
            {Math.round(transform.scale * 100)}%
          </span>
        </div>
      </div>

      {/* Selected Room + Live NPC Inspector Card */}
      {selectedRoom && (
        <div className="rounded-lg border border-zinc-800 bg-zinc-950/70 p-2.5 space-y-2 text-xs">
          <div className="flex items-start justify-between gap-2">
            <div className="min-w-0">
              <div className="font-semibold text-zinc-100">
                Room #{selectedRoom.id}
                {selectedRoom.id === world.currentRoomId ? ' · Current' : ''}
                {world.visitedRooms.has(selectedRoom.id) && selectedRoom.id !== world.currentRoomId
                  ? ' · Visited'
                  : ''}
              </div>
              <div className="text-zinc-300 mt-0.5">{formatLocationName(selectedRoom)}</div>
              <div className="text-[11px] text-zinc-400 mt-0.5">
                {isLocationLit(world, selectedRoom.id) ? 'Lit' : 'Dark'}
                {selectedRoom.isMilestone ? ' · Milestone' : ''}
                {' · '}
                {world.moonLettersActive
                  ? world.moonLettersRevealed
                    ? 'Moon-Letters Revealed'
                    : 'Moon-Letters Hidden'
                  : 'Standard map'}
              </div>
            </div>
            <div className="flex items-center gap-1.5 shrink-0">
              <label className="flex items-center gap-1 text-[11px] text-zinc-400 cursor-pointer">
                <input
                  type="checkbox"
                  checked={showDeadNpcs}
                  onChange={(e) => setShowDeadNpcs(e.target.checked)}
                  className="accent-emerald-500"
                />
                Defeated
              </label>
              <button
                type="button"
                onClick={(e) => {
                  e.currentTarget.blur();
                  centerOnRoom(selectedRoom.id, Math.max(transform.scale, 0.95));
                }}
                className="px-2 py-0.5 text-[11px] bg-zinc-800 hover:bg-zinc-700 text-zinc-200 border border-zinc-700 rounded transition-colors whitespace-nowrap shrink-0 cursor-pointer"
              >
                Center
              </button>
            </div>
          </div>

          {selectedRoomNpcs.length > 0 && (
            <div className="border-t border-zinc-800/80 pt-1.5">
              <div className="text-[11px] font-medium text-zinc-400 mb-1">Characters in Room #{selectedRoom.id}</div>
              <div className="flex flex-wrap gap-1.5">
                {selectedRoomNpcs.map((npc) => {
                  const isFriendly = FRIENDLY_NPC_IDS.has(npc.id);
                  return (
                    <span
                      key={npc.id}
                      className={`text-[11px] font-mono px-1.5 py-0.5 rounded border ${
                        npc.flags.brokenOrDead
                          ? 'bg-zinc-900 border-zinc-700 text-zinc-500 line-through'
                          : isFriendly
                            ? 'bg-sky-950/70 border-sky-700/70 text-sky-200'
                            : 'bg-red-950/60 border-red-800/70 text-red-200'
                      }`}
                    >
                      {npcShortCode(npc)} {formatObjectName(npc)}
                      {npc.id === 66 && !npc.flags.openOrSit && !npc.flags.brokenOrDead ? ' (asleep)' : ''}
                    </span>
                  );
                })}
              </div>
            </div>
          )}

          <div className="border-t border-zinc-800/80 pt-1.5">
            <div className="text-[11px] font-medium text-zinc-400 mb-1">Exits</div>
            {selectedRoom.exits.length > 0 ? (
              <div className="grid grid-cols-1 gap-1">
                {selectedRoom.exits.map((ex, i) => {
                  const isVoid = ex.targetRoomId === 0;
                  const target = !isVoid ? world.locationMap.get(ex.targetRoomId) : undefined;
                  const gate = ex.gateObjectId > 0 ? world.objectMap.get(ex.gateObjectId) : null;
                  return (
                    <div
                      key={i}
                      className="text-[11px] font-mono text-zinc-300 flex items-center justify-between gap-2"
                    >
                      {isVoid ? (
                        <span className="truncate text-red-300/90">
                          {directionCodeToWord(ex.direction)} → Void (impassable)
                        </span>
                      ) : (
                        <button
                          type="button"
                          onClick={(e) => {
                            e.currentTarget.blur();
                            setSelectedRoomId(ex.targetRoomId);
                            setFollowPlayer(false);
                            centerOnRoom(ex.targetRoomId);
                          }}
                          className="truncate text-left hover:text-emerald-300 transition-colors cursor-pointer"
                        >
                          {directionCodeToWord(ex.direction)} → R{ex.targetRoomId}{' '}
                          {target ? `(${formatLocationName(target).slice(0, 22)})` : ''}
                        </button>
                      )}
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
              <p className="text-[11px] text-zinc-500">No exits recorded.</p>
            )}
          </div>
        </div>
      )}
    </div>
  );
};
