import { getGlyphRows } from '../assets/hobbitFont';

/**
 * Standard 15-colour ZX Spectrum palette (normal 0..7, bright 8..15).
 * Bright black (8) is identical to normal black (0).
 */
export const SPECTRUM_PALETTE_RGBA: ReadonlyArray<readonly [number, number, number, number]> = [
  [0x00, 0x00, 0x00, 0xff], // 0: Black
  [0x00, 0x00, 0xd7, 0xff], // 1: Blue
  [0xd7, 0x00, 0x00, 0xff], // 2: Red
  [0xd7, 0x00, 0xd7, 0xff], // 3: Magenta
  [0x00, 0xd7, 0x00, 0xff], // 4: Green
  [0x00, 0xd7, 0xd7, 0xff], // 5: Cyan
  [0xd7, 0xd7, 0x00, 0xff], // 6: Yellow
  [0xd7, 0xd7, 0xd7, 0xff], // 7: White
  [0x00, 0x00, 0x00, 0xff], // 8: Bright Black
  [0x00, 0x00, 0xff, 0xff], // 9: Bright Blue
  [0xff, 0x00, 0x00, 0xff], // 10: Bright Red
  [0xff, 0x00, 0xff, 0xff], // 11: Bright Magenta
  [0x00, 0xff, 0x00, 0xff], // 12: Bright Green
  [0x00, 0xff, 0xff, 0xff], // 13: Bright Cyan
  [0xff, 0xff, 0x00, 0xff], // 14: Bright Yellow
  [0xff, 0xff, 0xff, 0xff], // 15: Bright White
];

export const SPECTRUM_CSS_COLORS = [
  '#000000',
  '#0000d7',
  '#d70000',
  '#d700d7',
  '#00d700',
  '#00d7d7',
  '#d7d700',
  '#d7d7d7',
];

export const SCREEN_WIDTH = 256;
export const SCREEN_HEIGHT = 192;
export const COLS = 32;
export const ROWS = 24;
export const PICTURE_HEIGHT = 128; // Top 16 rows (0..127) used by $8986 Drawing routine
export const PICTURE_ROWS = 16; // Rows 0..15; rows 16..23 immediately below picture
export const TEXT_COLS = 42; // Native 6px-pitch Hobbit v1.2 font fits 42 chars across 252px
export const CHAR_PITCH = 6;
export const TEXT_MARGIN_X = 2;

// 12px-wide repeating >< braided chain divider (21 links across x=2..253)
const CHAIN_ROW_MASKS = [
  0b000000000000,
  0b000000000000,
  0b000111111100,
  0b011000000011,
  0b100000000000,
  0b011000000011,
  0b000111111100,
  0b000000000000,
];

/**
 * Authentic ZX Spectrum 48K display memory model:
 * - 256x192 1-bit pixel bitmap (0 = paper, 1 = ink)
 * - 32x24 attribute table (FLASH, BRIGHT, PAPER, INK)
 * - BORDER colour (0..7)
 */
export class SpectrumScreen {
  public pixels = new Uint8Array(SCREEN_WIDTH * SCREEN_HEIGHT);
  public attrs = new Uint8Array(COLS * ROWS);
  public border = 7; // Default white border

  constructor(defaultAttr = 0x38) {
    this.clear(defaultAttr);
  }

  public clear(attr = 0x38): void {
    this.pixels.fill(0);
    this.attrs.fill(attr);
  }

  public clearRowRange(startRow: number, endRow: number, attr = 0x38): void {
    const r0 = Math.max(0, startRow);
    const r1 = Math.min(ROWS - 1, endRow);
    if (r0 > r1) return;
    for (let y = r0 * 8; y < (r1 + 1) * 8; y++) {
      this.pixels.fill(0, y * SCREEN_WIDTH, (y + 1) * SCREEN_WIDTH);
    }
    for (let r = r0; r <= r1; r++) {
      this.attrs.fill(attr, r * COLS, (r + 1) * COLS);
    }
  }

  public clearPictureArea(attr = 0x38): void {
    this.clearRowRange(0, PICTURE_ROWS - 1, attr);
  }

  public blackoutPictureArea(): void {
    this.clearPictureArea(0x00);
    this.border = 0;
  }

  public clearTextWindow(attr = 0x38, startRow = PICTURE_ROWS): void {
    this.clearRowRange(startRow, ROWS - 1, attr);
  }

  public setPixel(x: number, y: number, on = 1): void {
    if (x < 0 || x >= SCREEN_WIDTH || y < 0 || y >= SCREEN_HEIGHT) return;
    this.pixels[y * SCREEN_WIDTH + x] = on ? 1 : 0;
  }

  public getPixel(x: number, y: number): number {
    if (x < 0 || x >= SCREEN_WIDTH || y < 0 || y >= SCREEN_HEIGHT) return 0;
    return this.pixels[y * SCREEN_WIDTH + x];
  }

  public setAttr(col: number, row: number, attr: number): void {
    if (col < 0 || col >= COLS || row < 0 || row >= ROWS) return;
    this.attrs[row * COLS + col] = attr & 0xff;
  }

  public getAttr(col: number, row: number): number {
    if (col < 0 || col >= COLS || row < 0 || row >= ROWS) return 0x38;
    return this.attrs[row * COLS + col];
  }

  /**
   * Loads a 6912-byte ZX Spectrum .SCR image into the bitmap and attribute grid.
   */
  public loadScr(scr: Uint8Array): void {
    if (scr.length < 6912) return;
    for (let y = 0; y < SCREEN_HEIGHT; y++) {
      const high = ((y & 0xc0) << 5) | ((y & 0x07) << 8) | ((y & 0x38) << 2);
      for (let col = 0; col < COLS; col++) {
        const byte = scr[high + col];
        for (let bit = 0; bit < 8; bit++) {
          this.pixels[y * SCREEN_WIDTH + col * 8 + bit] = (byte & (0x80 >> bit)) ? 1 : 0;
        }
      }
    }
    for (let i = 0; i < 768; i++) {
      this.attrs[i] = scr[6144 + i];
    }
  }

  /**
   * Draws an 8x8 glyph at character cell (col 0..31, row 0..23).
   */
  public drawChar(
    col: number,
    row: number,
    charCode: number,
    attr = 0x38,
    customFont?: Uint8Array | null
  ): void {
    if (col < 0 || col >= COLS || row < 0 || row >= ROWS) return;
    const rows = getGlyphRows(charCode, customFont);
    const baseY = row * 8;
    const baseX = col * 8;
    for (let dy = 0; dy < 8; dy++) {
      const bits = rows[dy];
      const rowOffset = (baseY + dy) * SCREEN_WIDTH + baseX;
      for (let dx = 0; dx < 8; dx++) {
        this.pixels[rowOffset + dx] = (bits & (0x80 >> dx)) ? 1 : 0;
      }
    }
    this.attrs[row * COLS + col] = attr;
  }

  /**
   * Draws a native 6px-pitch Hobbit v1.2 glyph at (col 0..41, row 0..23).
   * In $7815, all glyphs sit within bits 6..2 (5px glyph + 1px spacing).
   */
  public drawHobbitChar(
    col: number,
    row: number,
    charCode: number,
    attr = 0x38,
    customFont?: Uint8Array | null
  ): void {
    if (col < 0 || col >= TEXT_COLS || row < 0 || row >= ROWS) return;
    const rows = getGlyphRows(charCode, customFont);
    const baseY = row * 8;
    const baseX = TEXT_MARGIN_X + col * CHAR_PITCH;
    for (let dy = 0; dy < 8; dy++) {
      const bits = rows[dy];
      const rowOffset = (baseY + dy) * SCREEN_WIDTH + baseX;
      for (let dx = 0; dx < CHAR_PITCH; dx++) {
        // Sample bits 6..1 (0x40 >> dx) so bit 6..2 forms the 5px char and bit 1 is 1px gap
        this.pixels[rowOffset + dx] = (bits & (0x40 >> dx)) ? 1 : 0;
      }
    }
    const c0 = Math.floor(baseX / 8);
    const c1 = Math.floor((baseX + CHAR_PITCH - 1) / 8);
    this.setAttr(c0, row, attr);
    if (c1 !== c0) this.setAttr(c1, row, attr);
  }

  /**
   * Draws the authentic braided >< chain divider across a character row.
   */
  public drawChainDivider(row: number, attr = 0x38): void {
    if (row < 0 || row >= ROWS) return;
    this.clearRowRange(row, row, attr);
    const baseY = row * 8;
    for (let dy = 0; dy < 8; dy++) {
      const mask = CHAIN_ROW_MASKS[dy];
      if (mask === 0) continue;
      const rowOffset = (baseY + dy) * SCREEN_WIDTH;
      for (let x = 2; x < 254; x++) {
        const phase = (x - 2) % 12;
        if ((mask & (0x800 >> phase)) !== 0) {
          this.pixels[rowOffset + x] = 1;
        }
      }
      // Close the final right-edge '<' point at x=254
      if (dy === 4) {
        this.pixels[rowOffset + 254] = 1;
      }
    }
  }

  /**
   * Scrolls any inclusive row range [startRow..endRow] up by 1 character row,
   * shifting startRow+1..endRow into startRow..endRow-1 and clearing endRow.
   */
  public scrollRowRange(startRow: number, endRow: number, fillAttr = 0x38): void {
    const r0 = Math.max(0, startRow);
    const r1 = Math.min(ROWS - 1, endRow);
    if (r0 > r1) return;
    for (let r = r0; r < r1; r++) {
      const dstY = r * 8;
      const srcY = (r + 1) * 8;
      this.pixels.copyWithin(dstY * SCREEN_WIDTH, srcY * SCREEN_WIDTH, (srcY + 8) * SCREEN_WIDTH);
      this.attrs.copyWithin(r * COLS, (r + 1) * COLS, (r + 2) * COLS);
    }
    const lastY = r1 * 8;
    this.pixels.fill(0, lastY * SCREEN_WIDTH, (r1 + 1) * 8 * SCREEN_WIDTH);
    this.attrs.fill(fillAttr, r1 * COLS, (r1 + 1) * COLS);
  }

  /**
   * Scrolls the bottom text window up by 1 character row.
   */
  public scrollBottomWindow(fillAttr = 0x38, startRow = PICTURE_ROWS): void {
    this.scrollRowRange(startRow, ROWS - 1, fillAttr);
  }

  /**
   * Renders the 256x192 screen into an RGBA Uint8ClampedArray (ImageData.data).
   */
  public renderToRgba(out: Uint8ClampedArray, flashInverted = false): void {
    for (let row = 0; row < ROWS; row++) {
      for (let col = 0; col < COLS; col++) {
        const attr = this.attrs[row * COLS + col];
        const flash = (attr & 0x80) !== 0;
        const bright = (attr & 0x40) !== 0 ? 8 : 0;
        let paper = ((attr >> 3) & 0x07) + bright;
        let ink = (attr & 0x07) + bright;
        if (flash && flashInverted) {
          const tmp = paper;
          paper = ink;
          ink = tmp;
        }
        const paperRgba = SPECTRUM_PALETTE_RGBA[paper];
        const inkRgba = SPECTRUM_PALETTE_RGBA[ink];

        for (let dy = 0; dy < 8; dy++) {
          const y = row * 8 + dy;
          const pIdxBase = y * SCREEN_WIDTH + col * 8;
          for (let dx = 0; dx < 8; dx++) {
            const on = this.pixels[pIdxBase + dx];
            const rgba = on ? inkRgba : paperRgba;
            const dIdx = (pIdxBase + dx) * 4;
            out[dIdx] = rgba[0];
            out[dIdx + 1] = rgba[1];
            out[dIdx + 2] = rgba[2];
            out[dIdx + 3] = 255;
          }
        }
      }
    }
  }
}
