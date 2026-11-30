import { ExitData, LocationData } from '../assets/types';

export interface MapNodeLayout {
  id: number;
  x: number;
  y: number;
  loc: LocationData;
}

export interface MapEdgeLayout {
  key: string;
  fromId: number;
  toId: number;
  direction: number;
  gateObjectId: number;
  hiddenByMoonLetters: boolean;
  bidirectional: boolean;
}

export interface VoidExitStub {
  key: string;
  fromId: number;
  direction: number;
  dx: number;
  dy: number;
  gateObjectId: number;
}

export interface ComputedMapLayout {
  nodes: MapNodeLayout[];
  nodeMap: Map<number, MapNodeLayout>;
  edges: MapEdgeLayout[];
  voidStubs: VoidExitStub[];
  width: number;
  height: number;
}

export function directionVector(dir: number): [number, number] {
  switch (dir) {
    case 1: return [0, -1];        // N
    case 2: return [0, 1];         // S
    case 3: return [1, 0];         // E
    case 4: return [-1, 0];        // W
    case 5: return [0.76, -0.76];  // NE
    case 6: return [-0.76, -0.76]; // NW
    case 7: return [0.76, 0.76];   // SE
    case 8: return [-0.76, 0.76];  // SW
    case 9: return [0.34, -0.94];  // UP
    case 10: return [0.34, 0.94];  // DOWN
    case 11: return [0.88, 0.34];  // IN
    case 12: return [-0.88, -0.34];// OUT
    default: return [1, 0];
  }
}

export function computeMapLayout(locations: LocationData[]): ComputedMapLayout {
  const realLocations = locations.filter((l) => l.id > 0);
  if (realLocations.length === 0) {
    return {
      nodes: [],
      nodeMap: new Map(),
      edges: [],
      voidStubs: [],
      width: 600,
      height: 400,
    };
  }

  const locById = new Map<number, LocationData>();
  for (const loc of realLocations) locById.set(loc.id, loc);

  const posX = new Map<number, number>();
  const posY = new Map<number, number>();

  // 1. Directional BFS seeding starting from Room 1 (Bag End) or first room
  const startId = locById.has(1) ? 1 : realLocations[0].id;
  const step = 110;

  const isSpotCrowded = (cx: number, cy: number, excludeId: number): boolean => {
    for (const [id, x] of posX.entries()) {
      if (id === excludeId) continue;
      const y = posY.get(id)!;
      const dx = x - cx;
      const dy = y - cy;
      if (dx * dx + dy * dy < 56 * 56) return true;
    }
    return false;
  };

  const seedComponent = (rootId: number, baseX: number, baseY: number) => {
    posX.set(rootId, baseX);
    posY.set(rootId, baseY);
    const queue: number[] = [rootId];
    while (queue.length > 0) {
      const curId = queue.shift()!;
      const curLoc = locById.get(curId);
      if (!curLoc) continue;
      const cx = posX.get(curId)!;
      const cy = posY.get(curId)!;

      for (const ex of curLoc.exits) {
        if (ex.targetRoomId <= 0 || !locById.has(ex.targetRoomId)) continue;
        if (posX.has(ex.targetRoomId)) continue;

        const [vx, vy] = directionVector(ex.direction);
        let nx = cx + vx * step;
        let ny = cy + vy * step;

        if (isSpotCrowded(nx, ny, ex.targetRoomId)) {
          for (let ring = 1; ring <= 8; ring++) {
            const angle = (ring * 2.39996); // golden angle spread
            const radius = 32 * Math.sqrt(ring);
            const tx = nx + Math.cos(angle) * radius;
            const ty = ny + Math.sin(angle) * radius;
            if (!isSpotCrowded(tx, ty, ex.targetRoomId)) {
              nx = tx;
              ny = ty;
              break;
            }
          }
        }
        posX.set(ex.targetRoomId, nx);
        posY.set(ex.targetRoomId, ny);
        queue.push(ex.targetRoomId);
      }

      // Also check incoming edges from unplaced rooms so reverse links seed components cleanly
      for (const other of realLocations) {
        if (posX.has(other.id)) continue;
        const backEx = other.exits.find((e) => e.targetRoomId === curId);
        if (backEx) {
          const [vx, vy] = directionVector(backEx.direction);
          let nx = cx - vx * step;
          let ny = cy - vy * step;
          if (isSpotCrowded(nx, ny, other.id)) {
            nx += (other.id % 5 - 2) * 28;
            ny += ((other.id * 3) % 5 - 2) * 28;
          }
          posX.set(other.id, nx);
          posY.set(other.id, ny);
          queue.push(other.id);
        }
      }
    }
  };

  seedComponent(startId, 0, 0);
  let orphanOffset = 0;
  for (const loc of realLocations) {
    if (!posX.has(loc.id)) {
      seedComponent(loc.id, orphanOffset * 140, 260);
      orphanOffset++;
    }
  }

  // 2. Deterministic directional spring + minimum-distance relaxation
  const directedEdges: Array<{ u: number; v: number; ex: ExitData }> = [];
  for (const loc of realLocations) {
    for (const ex of loc.exits) {
      if (ex.targetRoomId > 0 && locById.has(ex.targetRoomId) && ex.targetRoomId !== loc.id) {
        directedEdges.push({ u: loc.id, v: ex.targetRoomId, ex });
      }
    }
  }

  const ids = realLocations.map((l) => l.id);
  const idealEdgeLen = 108;
  const minNodeSep = 74;

  for (let iter = 0; iter < 150; iter++) {
    const forceX = new Map<number, number>();
    const forceY = new Map<number, number>();
    for (const id of ids) {
      forceX.set(id, 0);
      forceY.set(id, 0);
    }

    // Directional springs keep geographic orientation faithful
    for (const { u, v, ex } of directedEdges) {
      const ux = posX.get(u)!;
      const uy = posY.get(u)!;
      const vx = posX.get(v)!;
      const vy = posY.get(v)!;
      const [dxDir, dyDir] = directionVector(ex.direction);
      const targetVx = ux + dxDir * idealEdgeLen;
      const targetVy = uy + dyDir * idealEdgeLen;
      const errX = targetVx - vx;
      const errY = targetVy - vy;

      const k = 0.09;
      forceX.set(v, forceX.get(v)! + errX * k);
      forceY.set(v, forceY.get(v)! + errY * k);
      forceX.set(u, forceX.get(u)! - errX * k * 0.65);
      forceY.set(u, forceY.get(u)! - errY * k * 0.65);
    }

    // Pairwise overlap prevention & mild repulsion
    for (let a = 0; a < ids.length; a++) {
      const idA = ids[a];
      const ax = posX.get(idA)!;
      const ay = posY.get(idA)!;
      for (let b = a + 1; b < ids.length; b++) {
        const idB = ids[b];
        const bx = posX.get(idB)!;
        const by = posY.get(idB)!;
        let dx = bx - ax;
        let dy = by - ay;
        let distSq = dx * dx + dy * dy;
        if (distSq < 0.01) {
          dx = ((idA + idB) % 2 === 0 ? 1 : -1) * 0.5;
          dy = 0.5;
          distSq = 0.5;
        }
        const dist = Math.sqrt(distSq);
        if (dist < minNodeSep) {
          const push = ((minNodeSep - dist) / minNodeSep) * 22;
          const nx = dx / dist;
          const ny = dy / dist;
          forceX.set(idA, forceX.get(idA)! - nx * push);
          forceY.set(idA, forceY.get(idA)! - ny * push);
          forceX.set(idB, forceX.get(idB)! + nx * push);
          forceY.set(idB, forceY.get(idB)! + ny * push);
        } else if (dist < 135) {
          const repel = 220 / distSq;
          const nx = dx / dist;
          const ny = dy / dist;
          forceX.set(idA, forceX.get(idA)! - nx * repel);
          forceY.set(idA, forceY.get(idA)! - ny * repel);
          forceX.set(idB, forceX.get(idB)! + nx * repel);
          forceY.set(idB, forceY.get(idB)! + ny * repel);
        }
      }
    }

    const damping = 0.55;
    for (const id of ids) {
      const fx = Math.max(-24, Math.min(24, forceX.get(id)! * damping));
      const fy = Math.max(-24, Math.min(24, forceY.get(id)! * damping));
      posX.set(id, posX.get(id)! + fx);
      posY.set(id, posY.get(id)! + fy);
    }
  }

  // Final overlap-guarantee pass so no two rooms stack on each other
  const hardMinDist = 58;
  for (let pass = 0; pass < 30; pass++) {
    let moved = false;
    for (let a = 0; a < ids.length; a++) {
      const idA = ids[a];
      for (let b = a + 1; b < ids.length; b++) {
        const idB = ids[b];
        let dx = posX.get(idB)! - posX.get(idA)!;
        let dy = posY.get(idB)! - posY.get(idA)!;
        let dist = Math.hypot(dx, dy);
        if (dist < hardMinDist) {
          moved = true;
          if (dist < 0.01) {
            dx = 1;
            dy = 0.5;
            dist = Math.hypot(dx, dy);
          }
          const delta = (hardMinDist - dist) * 0.52;
          const nx = dx / dist;
          const ny = dy / dist;
          posX.set(idA, posX.get(idA)! - nx * delta);
          posY.set(idA, posY.get(idA)! - ny * delta);
          posX.set(idB, posX.get(idB)! + nx * delta);
          posY.set(idB, posY.get(idB)! + ny * delta);
        }
      }
    }
    if (!moved) break;
  }

  // 3. Normalize coordinates into positive padded SVG canvas space
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const id of ids) {
    const x = posX.get(id)!;
    const y = posY.get(id)!;
    if (x < minX) minX = x;
    if (y < minY) minY = y;
    if (x > maxX) maxX = x;
    if (y > maxY) maxY = y;
  }

  const padding = 90;
  const shiftX = padding - minX;
  const shiftY = padding - minY;
  const width = Math.max(420, Math.round(maxX - minX + padding * 2));
  const height = Math.max(320, Math.round(maxY - minY + padding * 2));

  const nodes: MapNodeLayout[] = [];
  const nodeMap = new Map<number, MapNodeLayout>();
  for (const loc of realLocations) {
    const node: MapNodeLayout = {
      id: loc.id,
      x: Math.round((posX.get(loc.id)! + shiftX) * 10) / 10,
      y: Math.round((posY.get(loc.id)! + shiftY) * 10) / 10,
      loc,
    };
    nodes.push(node);
    nodeMap.set(loc.id, node);
  }

  // Deduplicate bidirectional edges visually while keeping one-way vs two-way metadata
  const pairSet = new Set<string>();
  for (const { u, v } of directedEdges) {
    pairSet.add(`${u}->${v}`);
  }

  const edges: MapEdgeLayout[] = [];
  const emittedUndirected = new Set<string>();
  const voidStubs: VoidExitStub[] = [];

  for (const loc of realLocations) {
    for (let idx = 0; idx < loc.exits.length; idx++) {
      const ex = loc.exits[idx];
      if (ex.targetRoomId === 0) {
        const [dx, dy] = directionVector(ex.direction);
        voidStubs.push({
          key: `void-${loc.id}-${ex.direction}-${idx}`,
          fromId: loc.id,
          direction: ex.direction,
          dx,
          dy,
          gateObjectId: ex.gateObjectId,
        });
        continue;
      }
      if (!nodeMap.has(ex.targetRoomId) || ex.targetRoomId === loc.id) continue;

      const reverseExists = pairSet.has(`${ex.targetRoomId}->${loc.id}`);
      const low = Math.min(loc.id, ex.targetRoomId);
      const high = Math.max(loc.id, ex.targetRoomId);
      const uKey = `${low}<->${high}:${ex.gateObjectId}`;

      if (reverseExists && emittedUndirected.has(uKey)) continue;
      if (reverseExists) emittedUndirected.add(uKey);

      edges.push({
        key: `edge-${loc.id}-${ex.targetRoomId}-${ex.direction}-${idx}`,
        fromId: loc.id,
        toId: ex.targetRoomId,
        direction: ex.direction,
        gateObjectId: ex.gateObjectId,
        hiddenByMoonLetters: Boolean(ex.hiddenByMoonLetters),
        bidirectional: reverseExists,
      });
    }
  }

  return { nodes, nodeMap, edges, voidStubs, width, height };
}
