import { COLS, PICTURE_HEIGHT, SpectrumScreen } from './spectrumScreen';

export interface DrawStep {
  kind: 'init' | 'linePixel' | 'fillSpan' | 'attrPaint';
  execute: (screen: SpectrumScreen) => void;
}

/**
 * Exact bytecode interpreter for The Hobbit v1.2 Drawing routine ($7F78 / $8986).
 *
 * Bytecode format:
 * - Byte 0: BORDER colour (0..7)
 * - Byte 1: Default attribute byte ((PAPER << 3) | INK)
 * - Loop:
 *   - 0x00: End of picture (Location 13 intentionally omits 0x00 and falls into Location 31)
 *   - 0x08: Move Pen (X, Y) in [0..255, 0..127] (Y=0 bottom, Y=127 top -> screenY = 127 - Y)
 *   - op & 0x80: Draw Stepped Line (dir = op & 7, arg encodes length & step interval)
 *   - (op & 0xC0) === 0x40: Scanline Flood Fill (colour = op & 7, seed X, Y)
 *   - (op & 0xE0) === 0x20: Paint Attributes (colour = op & 7, 2-byte addr, list until 0xFF)
 *   - op < 32: skip
 */
export function buildDrawingSteps(bytecode: Uint8Array): {
  border: number;
  defaultAttr: number;
  steps: DrawStep[];
} {
  if (bytecode.length < 2) {
    return { border: 7, defaultAttr: 0x38, steps: [] };
  }

  let pc = 0;
  const border = bytecode[pc++] & 0x07;
  const defaultAttr = bytecode[pc++];
  const steps: DrawStep[] = [];

  steps.push({
    kind: 'init',
    execute: (screen) => {
      screen.border = border;
      screen.clearPictureArea(defaultAttr);
    },
  });

  // Shadow bitmap (256x128) & shadow attributes (32x16) to compute exact deterministic flood-fills
  // while emitting progressive scanline steps for authentic ~3.5 MHz animation!
  const shadowPixels = new Uint8Array(256 * PICTURE_HEIGHT);
  const shadowAttrs = new Uint8Array(COLS * 16).fill(defaultAttr);

  const plotShadowAndEmit = (x: number, y: number, batch: Array<[number, number]>) => {
    const px = x & 0xff;
    const py = Math.max(0, Math.min(127, y));
    const sy = 127 - py;
    shadowPixels[sy * 256 + px] = 1;
    batch.push([px, sy]);
  };

  let penX = 0;
  let penY = 0;
  let safety = 0;

  while (pc < bytecode.length && safety++ < 4096) {
    const op = bytecode[pc++];
    if (op === 0x00) {
      break;
    }

    if (op === 0x08) {
      if (pc + 1 >= bytecode.length) break;
      penX = bytecode[pc++];
      penY = bytecode[pc++];
      continue;
    }

    if ((op & 0x80) !== 0) {
      if (pc >= bytecode.length) break;
      const arg = bytecode[pc++];
      const dir = op & 0x07;
      const len = (arg & 0x3f) + 1;
      const stepInterval = (((op >> 1) & 0x3c) | ((arg >> 6) & 0x03)) + 1;

      const primaryIsY = (dir & 0x01) !== 0;
      const dy = (dir & 0x02) !== 0 ? -1 : 1;
      const dx = (dir & 0x04) !== 0 ? -1 : 1;

      let stepCounter = stepInterval;
      const batch: Array<[number, number]> = [];
      plotShadowAndEmit(penX, penY, batch);

      for (let i = 0; i < len; i++) {
        if (primaryIsY) {
          penY = Math.max(0, Math.min(127, penY + dy));
          stepCounter--;
          if (stepCounter === 0) {
            penX = (penX + dx) & 0xff;
            stepCounter = stepInterval;
          }
        } else {
          penX = (penX + dx) & 0xff;
          stepCounter--;
          if (stepCounter === 0) {
            penY = Math.max(0, Math.min(127, penY + dy));
            stepCounter = stepInterval;
          }
        }
        plotShadowAndEmit(penX, penY, batch);
      }

      // Emit line in micro-chunks of 6 pixels for authentic Z80 pacing
      for (let i = 0; i < batch.length; i += 6) {
        const chunk = batch.slice(i, i + 6);
        steps.push({
          kind: 'linePixel',
          execute: (screen) => {
            for (const [px, sy] of chunk) {
              screen.setPixel(px, sy, 1);
            }
          },
        });
      }
      continue;
    }

    if ((op & 0xc0) === 0x40) {
      if (pc + 1 >= bytecode.length) break;
      const colour = op & 0x07;
      const seedX = bytecode[pc++];
      const seedY = Math.max(0, Math.min(127, bytecode[pc++]));
      const startSy = 127 - seedY;

      // Scanline flood-fill on shadowPixels; collect filled spans + touched attribute cells
      if (shadowPixels[startSy * 256 + seedX] === 0) {
        const stack: Array<[number, number]> = [[seedX, startSy]];
        const spans: Array<{ y: number; x1: number; x2: number }> = [];
        const touchedCells = new Set<number>();

        while (stack.length > 0) {
          const [sx, sy] = stack.pop()!;
          if (sy < 0 || sy >= PICTURE_HEIGHT) continue;
          const rowOff = sy * 256;
          if (shadowPixels[rowOff + sx] !== 0) continue;

          let x1 = sx;
          while (x1 > 0 && shadowPixels[rowOff + x1 - 1] === 0) x1--;
          let x2 = sx;
          while (x2 < 255 && shadowPixels[rowOff + x2 + 1] === 0) x2++;

          for (let x = x1; x <= x2; x++) {
            shadowPixels[rowOff + x] = 1;
            const cellIdx = (sy >> 3) * COLS + (x >> 3);
            touchedCells.add(cellIdx);
          }
          spans.push({ y: sy, x1, x2 });

          // Scan above and below
          for (const ny of [sy - 1, sy + 1]) {
            if (ny < 0 || ny >= PICTURE_HEIGHT) continue;
            const nOff = ny * 256;
            let inSpan = false;
            for (let x = x1; x <= x2; x++) {
              if (shadowPixels[nOff + x] === 0) {
                if (!inSpan) {
                  stack.push([x, ny]);
                  inSpan = true;
                }
              } else {
                inSpan = false;
              }
            }
          }
        }

        const cellUpdates: Array<{ col: number; row: number; attr: number }> = [];
        for (const cellIdx of touchedCells) {
          const prevAttr = shadowAttrs[cellIdx];
          const paper = (prevAttr >> 3) & 0x07;
          const ink = colour === paper ? (colour ^ 0x07) : colour;
          const newAttr = (prevAttr & 0xf8) | ink;
          shadowAttrs[cellIdx] = newAttr;
          cellUpdates.push({
            col: cellIdx % COLS,
            row: Math.floor(cellIdx / COLS),
            attr: newAttr,
          });
        }

        // Emit progressive fill spans (grouped for smooth animation)
        const spanBatchSize = 4;
        for (let i = 0; i < spans.length; i += spanBatchSize) {
          const chunk = spans.slice(i, i + spanBatchSize);
          const isFirst = i === 0;
          steps.push({
            kind: 'fillSpan',
            execute: (screen) => {
              if (isFirst) {
                for (const cu of cellUpdates) {
                  screen.setAttr(cu.col, cu.row, cu.attr);
                }
              }
              for (const sp of chunk) {
                for (let x = sp.x1; x <= sp.x2; x++) {
                  screen.setPixel(x, sp.y, 1);
                }
              }
            },
          });
        }
      }
      continue;
    }

    if ((op & 0xe0) === 0x20) {
      if (pc + 1 >= bytecode.length) break;
      const colour = op & 0x07;
      // Big-endian attribute address in Hobbit bytecode ($5800..$59FF)
      const hi = bytecode[pc++];
      const lo = bytecode[pc++];
      let attrAddr = ((hi << 8) | lo) & 0xffff;
      if (attrAddr < 0x5800 || attrAddr >= 0x5b00) {
        // Fallback if little-endian or offset
        attrAddr = 0x5800 + (attrAddr & 0x1ff);
      }
      let cellOffset = attrAddr - 0x5800;

      const ops: number[] = [];
      while (pc < bytecode.length) {
        const b = bytecode[pc++];
        if (b === 0xff) break;
        ops.push(b);
      }

      const paintList: Array<{ col: number; row: number; attr: number }> = [];
      for (const b of ops) {
        const count = ((b >> 2) & 0x3f) + 1;
        const dir = b & 0x03;
        for (let k = 0; k < count; k++) {
          if (cellOffset >= 0 && cellOffset < COLS * 16) {
            const prev = shadowAttrs[cellOffset];
            const prevInk = prev & 0x07;
            // Exact $8A1C-$8A28 logic: paint PAPER = colour, keep INK (or flip if INK == colour)
            const nextInk = prevInk === colour ? (colour ^ 0x07) : prevInk;
            const nextAttr = (prev & 0xc0) | (colour << 3) | nextInk;
            shadowAttrs[cellOffset] = nextAttr;
            paintList.push({
              col: cellOffset % COLS,
              row: Math.floor(cellOffset / COLS),
              attr: nextAttr,
            });
          }
          // Exact $8A2A-$8A3B direction table: 0=down(+32), 1=right(+1), 2=up(-32), 3=left(-1)
          if (dir === 0) cellOffset += COLS;
          else if (dir === 1) cellOffset += 1;
          else if (dir === 2) cellOffset -= COLS;
          else cellOffset -= 1;
        }
      }

      steps.push({
        kind: 'attrPaint',
        execute: (screen) => {
          for (const p of paintList) {
            screen.setAttr(p.col, p.row, p.attr);
          }
        },
      });
      continue;
    }

    // Any other byte < 32: skip (except 0x00 handled above)
  }

  return { border, defaultAttr, steps };
}

/**
 * Draws a room illustration instantaneously onto the SpectrumScreen.
 */
export function renderDrawingInstant(screen: SpectrumScreen, bytecode: Uint8Array): void {
  const { steps } = buildDrawingSteps(bytecode);
  for (const step of steps) {
    step.execute(screen);
  }
}
