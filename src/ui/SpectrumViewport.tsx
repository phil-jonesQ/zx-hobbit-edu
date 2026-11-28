import React, { useCallback, useEffect, useRef, useState } from 'react';
import { GameDatabase } from '../assets/types';
import { executeClause, describeCurrentRoom } from '../engine/actions';
import { stepWorldTurn } from '../engine/animaction';
import { loadGameFromStorage, saveGameToStorage } from '../engine/saveLoad';
import { BotSpeed, decideNextBotCommand } from '../engine/selfPlayBot';
import { calculatePercentageComplete, formatLocationName, isLocationLit, WorldState } from '../engine/worldState';
import { buildDrawingSteps, DrawStep, renderDrawingInstant } from '../gfx/drawingEngine';
import {
  COLS,
  PICTURE_ROWS,
  ROWS,
  SCREEN_HEIGHT,
  SCREEN_WIDTH,
  SPECTRUM_CSS_COLORS,
  SpectrumScreen,
  TEXT_COLS,
} from '../gfx/spectrumScreen';
import { InglishParser } from '../parser/inglishParser';

export type RenderSpeed = 'slow' | 'instant';
export type TextSpeed = 'teletype' | 'instant';
export type ViewMode = 'auto' | 'full';

export interface BotStepEvent {
  turn: number;
  roomId: number;
  roomName: string;
  goal: string;
  command: string;
  response: string;
  pct: number;
  world: WorldState;
}

interface SpectrumViewportProps {
  db: GameDatabase;
  world: WorldState;
  worldResetKey: number;
  renderSpeed: RenderSpeed;
  textSpeed: TextSpeed;
  viewMode: ViewMode;
  botActive: boolean;
  botSpeed: BotSpeed;
  onWorldChange: (nextWorld: WorldState) => void;
  onResetGame: () => void;
  onBotStep?: (ev: BotStepEvent) => void;
  onBotFinish?: (victory: boolean, reason: string, finalWorld: WorldState) => void;
}

type ScreenPhase = 'TITLE' | 'PLAYING' | 'PAGINATING' | 'PAUSED' | 'GAME_OVER';

interface LayoutRegion {
  splitActive: boolean;
  narrativeStartRow: number;
  narrativeEndRow: number;
  dividerRow: number;
  cmdStartRow: number;
  cmdEndRow: number;
}

const IDLE_WAIT_SECONDS = 18;
const MAX_NARRATIVE_HISTORY = 240;
const MAX_COMMAND_HISTORY = 60;

function wrapStringToCols(text: string, cols: number): string[] {
  if (text.length <= cols) return [text];
  const out: string[] = [];
  for (let i = 0; i < text.length; i += cols) {
    out.push(text.slice(i, i + cols));
  }
  return out;
}

export const SpectrumViewport: React.FC<SpectrumViewportProps> = ({
  db,
  world,
  worldResetKey,
  renderSpeed,
  textSpeed,
  viewMode,
  botActive,
  botSpeed,
  onWorldChange,
  onResetGame,
  onBotStep,
  onBotFinish,
}) => {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const screenRef = useRef<SpectrumScreen>(new SpectrumScreen(0x38));
  const worldRef = useRef<WorldState>(world);
  const viewModeRef = useRef<ViewMode>(viewMode);
  const parserRef = useRef<InglishParser>(new InglishParser(db));

  const [phase, setPhase] = useState<ScreenPhase>('TITLE');
  const phaseRef = useRef<ScreenPhase>('TITLE');

  const [borderCss, setBorderCss] = useState<string>(SPECTRUM_CSS_COLORS[7]);
  const [idleRemaining, setIdleRemaining] = useState<number>(IDLE_WAIT_SECONDS);

  // Dual-pane text state (42 columns via 6px Hobbit font)
  const cursorColRef = useRef(0);
  const cursorRowRef = useRef(PICTURE_ROWS);
  const pendingScrollRef = useRef(false);
  const printedLinesSincePauseRef = useRef(0);
  const capitaliseNextRef = useRef(true);
  const inputBufferRef = useRef('');
  const lastCommandRef = useRef('');
  const outputQueueRef = useRef<string[]>([]);
  const isTypingOutputRef = useRef(false);
  const flashPhaseRef = useRef(false);

  // Persistent text scrollback buffers for seamless Split <-> Full Text switching
  const narrativeLinesRef = useRef<string[]>(['']);
  const commandHistoryLinesRef = useRef<string[]>([]);

  // Drawing animation queue
  const drawStepsRef = useRef<DrawStep[]>([]);
  const drawIndexRef = useRef(0);
  const lastDrawnRoomRef = useRef<number>(-1);
  const lastDrawnLitRef = useRef<boolean>(true);
  const lastSplitActiveRef = useRef<boolean | null>(null);
  const botFinishReportedRef = useRef<boolean>(false);
  const botActiveRef = useRef<boolean>(botActive);
  const onBotStepRef = useRef(onBotStep);
  const onBotFinishRef = useRef(onBotFinish);

  useEffect(() => {
    worldRef.current = world;
  }, [world]);

  useEffect(() => {
    viewModeRef.current = viewMode;
  }, [viewMode]);

  useEffect(() => {
    botActiveRef.current = botActive;
    if (botActive) {
      botFinishReportedRef.current = false;
    }
  }, [botActive]);

  useEffect(() => {
    onBotStepRef.current = onBotStep;
  }, [onBotStep]);

  useEffect(() => {
    onBotFinishRef.current = onBotFinish;
  }, [onBotFinish]);

  useEffect(() => {
    parserRef.current = new InglishParser(db);
  }, [db]);

  const setPhaseSync = useCallback((next: ScreenPhase) => {
    phaseRef.current = next;
    setPhase(next);
  }, []);

  const getLayout = useCallback(
    (ws: WorldState, mode: ViewMode = viewModeRef.current): LayoutRegion => {
      const hasGraphic = db.graphics.has(ws.currentRoomId);
      const splitActive = mode === 'auto' && hasGraphic;
      if (splitActive) {
        return {
          splitActive: true,
          narrativeStartRow: PICTURE_ROWS, // 16
          narrativeEndRow: 20, // 5 lines x 42 chars
          dividerRow: 21,
          cmdStartRow: 22,
          cmdEndRow: ROWS - 1, // 2 lines x 42 chars
        };
      }
      return {
        splitActive: false,
        narrativeStartRow: 0,
        narrativeEndRow: 17, // 18 lines x 42 chars
        dividerRow: 18,
        cmdStartRow: 19,
        cmdEndRow: ROWS - 1, // 5 lines x 42 chars
      };
    },
    [db.graphics]
  );

  const paintCanvas = useCallback(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    const imgData = ctx.createImageData(SCREEN_WIDTH, SCREEN_HEIGHT);
    screenRef.current.renderToRgba(imgData.data, flashPhaseRef.current);
    ctx.putImageData(imgData, 0, 0);
    setBorderCss(SPECTRUM_CSS_COLORS[screenRef.current.border & 0x07]);
  }, []);

  const drawTextRow = useCallback(
    (row: number, text: string, attr = 0x38) => {
      const scr = screenRef.current;
      scr.clearRowRange(row, row, attr);
      for (let c = 0; c < text.length && c < TEXT_COLS; c++) {
        scr.drawHobbitChar(c, row, text.charCodeAt(c), attr, db.fontBitmap);
      }
    },
    [db.fontBitmap]
  );

  const renderCommandPane = useCallback(
    (layoutOverride?: LayoutRegion) => {
      if (phaseRef.current === 'TITLE') return;
      const layout = layoutOverride ?? getLayout(worldRef.current);
      const scr = screenRef.current;
      const cmdCapacity = layout.cmdEndRow - layout.cmdStartRow + 1;

      scr.clearRowRange(layout.cmdStartRow, layout.cmdEndRow, 0x38);
      scr.drawChainDivider(layout.dividerRow, 0x38);

      if (phaseRef.current === 'PAGINATING') {
        const histCount = Math.max(0, cmdCapacity - 1);
        const histSlice = commandHistoryLinesRef.current.slice(-histCount);
        histSlice.forEach((line, idx) => {
          drawTextRow(layout.cmdStartRow + idx, line, 0x38);
        });
        const msg = ' PRESS ANY KEY TO CONTINUE ';
        const padLeft = Math.max(0, Math.floor((TEXT_COLS - msg.length) / 2));
        drawTextRow(layout.cmdEndRow, ' '.repeat(padLeft) + msg, 0x47);
        paintCanvas();
        return;
      }

      const showPrompt =
        phaseRef.current === 'PLAYING' &&
        !isTypingOutputRef.current &&
        outputQueueRef.current.length === 0;

      if (showPrompt) {
        const cursorChar = flashPhaseRef.current ? '+' : ' ';
        const activeText = '>' + inputBufferRef.current + cursorChar;
        const wrappedActive = wrapStringToCols(activeText, TEXT_COLS);
        const visibleActive = wrappedActive.slice(-cmdCapacity);
        const availHist = Math.max(0, cmdCapacity - visibleActive.length);
        const histSlice = commandHistoryLinesRef.current.slice(-availHist);

        let r = layout.cmdStartRow;
        for (const hLine of histSlice) {
          drawTextRow(r++, hLine, 0x38);
        }
        for (const aLine of visibleActive) {
          drawTextRow(r++, aLine, 0x38);
        }
      } else {
        const histSlice = commandHistoryLinesRef.current.slice(-cmdCapacity);
        histSlice.forEach((line, idx) => {
          drawTextRow(layout.cmdStartRow + idx, line, 0x38);
        });
      }

      paintCanvas();
    },
    [drawTextRow, getLayout, paintCanvas]
  );

  const repaintAllTextPanes = useCallback(
    (ws: WorldState) => {
      const layout = getLayout(ws);
      const scr = screenRef.current;
      if (!layout.splitActive) {
        scr.border = 7;
      }
      scr.clearRowRange(layout.narrativeStartRow, layout.cmdEndRow, 0x38);

      const narrativeCapacity = layout.narrativeEndRow - layout.narrativeStartRow + 1;
      const lines = narrativeLinesRef.current;
      // Drop trailing empty placeholder line when computing visible lines if there's content above it
      const hasTrailingEmpty = lines.length > 1 && lines[lines.length - 1] === '';
      const displaySource = hasTrailingEmpty ? lines.slice(0, -1) : lines;
      const visible = displaySource.slice(-narrativeCapacity);

      visible.forEach((line, idx) => {
        drawTextRow(layout.narrativeStartRow + idx, line, 0x38);
      });

      if (visible.length === 0) {
        cursorRowRef.current = layout.narrativeStartRow;
        cursorColRef.current = 0;
        pendingScrollRef.current = false;
      } else if (hasTrailingEmpty) {
        if (visible.length >= narrativeCapacity) {
          cursorRowRef.current = layout.narrativeEndRow;
          cursorColRef.current = 0;
          pendingScrollRef.current = true;
        } else {
          cursorRowRef.current = layout.narrativeStartRow + visible.length;
          cursorColRef.current = 0;
          pendingScrollRef.current = false;
        }
      } else {
        const lastIdx = visible.length - 1;
        cursorRowRef.current = layout.narrativeStartRow + lastIdx;
        cursorColRef.current = visible[lastIdx].length;
        pendingScrollRef.current = false;
      }

      renderCommandPane(layout);
    },
    [drawTextRow, getLayout, renderCommandPane]
  );

  const pushNarrativeLineSlot = useCallback(() => {
    narrativeLinesRef.current.push('');
    if (narrativeLinesRef.current.length > MAX_NARRATIVE_HISTORY) {
      narrativeLinesRef.current.splice(0, narrativeLinesRef.current.length - MAX_NARRATIVE_HISTORY);
    }
  }, []);

  const drawCharAtCursor = useCallback(
    (chCode: number, attr = 0x38) => {
      const scr = screenRef.current;
      const layout = getLayout(worldRef.current);

      const flushPendingScroll = () => {
        if (pendingScrollRef.current) {
          scr.scrollRowRange(layout.narrativeStartRow, layout.narrativeEndRow, 0x38);
          cursorRowRef.current = layout.narrativeEndRow;
          pendingScrollRef.current = false;
        }
      };

      if (chCode === 0x0d) {
        flushPendingScroll();
        pushNarrativeLineSlot();
        cursorColRef.current = 0;
        printedLinesSincePauseRef.current++;
        if (cursorRowRef.current >= layout.narrativeEndRow) {
          cursorRowRef.current = layout.narrativeEndRow;
          pendingScrollRef.current = true;
        } else {
          cursorRowRef.current++;
        }
        return;
      }

      flushPendingScroll();

      if (cursorColRef.current >= TEXT_COLS) {
        pushNarrativeLineSlot();
        cursorColRef.current = 0;
        printedLinesSincePauseRef.current++;
        if (cursorRowRef.current >= layout.narrativeEndRow) {
          scr.scrollRowRange(layout.narrativeStartRow, layout.narrativeEndRow, 0x38);
          cursorRowRef.current = layout.narrativeEndRow;
        } else {
          cursorRowRef.current++;
        }
      }

      const idx = narrativeLinesRef.current.length - 1;
      narrativeLinesRef.current[idx] += String.fromCharCode(chCode);
      scr.drawHobbitChar(cursorColRef.current, cursorRowRef.current, chCode, attr, db.fontBitmap);
      cursorColRef.current++;
    },
    [db.fontBitmap, getLayout, pushNarrativeLineSlot]
  );

  const showPaginationPrompt = useCallback(() => {
    setPhaseSync('PAGINATING');
    renderCommandPane();
  }, [renderCommandPane, setPhaseSync]);

  const resumeFromPagination = useCallback(() => {
    printedLinesSincePauseRef.current = 0;
    setPhaseSync('PLAYING');
    if (outputQueueRef.current.length === 0) {
      isTypingOutputRef.current = false;
    }
    renderCommandPane();
  }, [renderCommandPane, setPhaseSync]);

  /**
   * Word-wraps text to 42 columns and enforces CapitaliseNextLetter after sentence terminators.
   */
  const formatTextToQueue = useCallback((lines: string[]) => {
    const formattedChars: string[] = [];
    for (const line of lines) {
      if (line.trim() === '') {
        formattedChars.push('\r');
        continue;
      }
      const words = line.split(/\s+/).filter(Boolean);
      let col = 0;
      for (let wIdx = 0; wIdx < words.length; wIdx++) {
        let w = words[wIdx];
        if (capitaliseNextRef.current && w.length > 0) {
          w = w[0].toUpperCase() + w.slice(1);
          capitaliseNextRef.current = false;
        }
        if (col > 0 && col + 1 + w.length > TEXT_COLS) {
          formattedChars.push('\r');
          col = 0;
        } else if (col > 0) {
          formattedChars.push(' ');
          col++;
        }
        for (const ch of w) {
          formattedChars.push(ch);
          col++;
          if (ch === '.' || ch === '!' || ch === '?') {
            capitaliseNextRef.current = true;
          }
        }
      }
      formattedChars.push('\r');
      capitaliseNextRef.current = true;
    }
    outputQueueRef.current.push(...formattedChars);
  }, []);

  const startRoomPicture = useCallback(
    (ws: WorldState, force = false) => {
      const layout = getLayout(ws);
      const splitChanged = lastSplitActiveRef.current !== layout.splitActive;
      lastSplitActiveRef.current = layout.splitActive;

      if (!layout.splitActive) {
        drawStepsRef.current = [];
        drawIndexRef.current = 0;
        lastDrawnRoomRef.current = ws.currentRoomId;
        lastDrawnLitRef.current = isLocationLit(ws, ws.currentRoomId);
        if (splitChanged || force) {
          repaintAllTextPanes(ws);
        }
        return;
      }

      const lit = isLocationLit(ws, ws.currentRoomId);
      if (
        !force &&
        !splitChanged &&
        lastDrawnRoomRef.current === ws.currentRoomId &&
        lastDrawnLitRef.current === lit
      ) {
        return;
      }
      lastDrawnRoomRef.current = ws.currentRoomId;
      lastDrawnLitRef.current = lit;

      if (splitChanged) {
        repaintAllTextPanes(ws);
      }

      const scr = screenRef.current;
      if (!lit) {
        drawStepsRef.current = [];
        drawIndexRef.current = 0;
        scr.blackoutPictureArea();
        paintCanvas();
        return;
      }

      const stream = db.graphics.get(ws.currentRoomId);
      if (!stream) {
        drawStepsRef.current = [];
        drawIndexRef.current = 0;
        scr.border = 7;
        scr.clearPictureArea(0x38);
        paintCanvas();
        return;
      }

      if (renderSpeed === 'instant') {
        drawStepsRef.current = [];
        drawIndexRef.current = 0;
        renderDrawingInstant(scr, stream.bytes);
        paintCanvas();
      } else {
        const { steps } = buildDrawingSteps(stream.bytes);
        drawStepsRef.current = steps;
        drawIndexRef.current = 0;
        if (steps.length > 0) {
          steps[0].execute(scr);
          drawIndexRef.current = 1;
          paintCanvas();
        }
      }
    },
    [db.graphics, getLayout, paintCanvas, renderSpeed, repaintAllTextPanes]
  );

  // Sync ViewMode toggle while playing
  useEffect(() => {
    if (phaseRef.current === 'TITLE') return;
    repaintAllTextPanes(worldRef.current);
    startRoomPicture(worldRef.current, true);
  }, [viewMode, repaintAllTextPanes, startRoomPicture]);

  // Initialize Title Screen whenever db changes or game resets via worldResetKey
  useEffect(() => {
    const scr = screenRef.current;
    if (db.loadingScreenScr) {
      scr.loadScr(db.loadingScreenScr);
      scr.border = 0;
      const msg = ' PRESS ANY KEY TO BEGIN ';
      for (let i = 0; i < msg.length; i++) {
        scr.drawChar(4 + i, 23, msg.charCodeAt(i), 0x47, db.fontBitmap);
      }
    } else {
      scr.border = 7;
      scr.clear(0x38);
      const titleLines = [
        '   THE HOBBIT (1982 v1.2)',
        '   MELBOURNE HOUSE REPLICA',
        '',
        '  PRESS ANY KEY TO BEGIN',
      ];
      titleLines.forEach((line, idx) => {
        for (let c = 0; c < line.length && c < COLS; c++) {
          scr.drawChar(c, 8 + idx * 2, line.charCodeAt(c), idx === 3 ? 0xb8 : 0x38, db.fontBitmap);
        }
      });
    }
    setPhaseSync('TITLE');
    lastDrawnRoomRef.current = -1;
    lastDrawnLitRef.current = true;
    lastSplitActiveRef.current = null;
    drawStepsRef.current = [];
    drawIndexRef.current = 0;
    outputQueueRef.current = [];
    isTypingOutputRef.current = false;
    printedLinesSincePauseRef.current = 0;
    capitaliseNextRef.current = true;
    narrativeLinesRef.current = [''];
    commandHistoryLinesRef.current = [];
    inputBufferRef.current = '';
    lastCommandRef.current = '';
    pendingScrollRef.current = false;
    botFinishReportedRef.current = false;
    paintCanvas();
  }, [db, worldResetKey, paintCanvas, setPhaseSync]);

  // Progressive Drawing animation loop (~3.5 MHz Z80 pacing)
  useEffect(() => {
    let timer: number | undefined;
    const tick = () => {
      if (phaseRef.current !== 'TITLE' && drawIndexRef.current < drawStepsRef.current.length) {
        const scr = screenRef.current;
        const batchCount = renderSpeed === 'instant' ? drawStepsRef.current.length : 3;
        for (let i = 0; i < batchCount && drawIndexRef.current < drawStepsRef.current.length; i++) {
          drawStepsRef.current[drawIndexRef.current++].execute(scr);
        }
        paintCanvas();
      }
      timer = window.setTimeout(tick, 16);
    };
    timer = window.setTimeout(tick, 16);
    return () => window.clearTimeout(timer);
  }, [paintCanvas, renderSpeed]);

  // Teletype output loop for active narrative window
  useEffect(() => {
    let timer: number | undefined;
    let cancelled = false;
    const flushStep = () => {
      try {
        if (phaseRef.current === 'PLAYING' && outputQueueRef.current.length > 0) {
          isTypingOutputRef.current = true;
          const layout = getLayout(worldRef.current);
          const maxLines = layout.narrativeEndRow - layout.narrativeStartRow + 1;
          const perTick = textSpeed === 'instant' ? outputQueueRef.current.length : 3;

          for (let i = 0; i < perTick && outputQueueRef.current.length > 0; i++) {
            const ch = outputQueueRef.current.shift()!;
            if (ch === '\r') {
              drawCharAtCursor(0x0d, 0x38);
              if (
                printedLinesSincePauseRef.current >= maxLines &&
                outputQueueRef.current.length > 0
              ) {
                printedLinesSincePauseRef.current = 0;
                showPaginationPrompt();
                break;
              }
            } else {
              drawCharAtCursor(ch.charCodeAt(0), 0x38);
              if (
                cursorColRef.current >= TEXT_COLS &&
                printedLinesSincePauseRef.current >= maxLines &&
                outputQueueRef.current.length > 0
              ) {
                printedLinesSincePauseRef.current = 0;
                showPaginationPrompt();
                break;
              }
            }
          }
          paintCanvas();

          if (phaseRef.current === 'PLAYING' && outputQueueRef.current.length === 0) {
            isTypingOutputRef.current = false;
            if (worldRef.current.gameOver) {
              setPhaseSync('GAME_OVER');
              renderCommandPane();
            } else {
              printedLinesSincePauseRef.current = 0;
              renderCommandPane();
            }
          }
        } else if (phaseRef.current === 'PLAYING' && outputQueueRef.current.length === 0) {
          isTypingOutputRef.current = false;
        }
      } finally {
        if (!cancelled) {
          timer = window.setTimeout(flushStep, textSpeed === 'instant' ? 10 : 16);
        }
      }
    };
    timer = window.setTimeout(flushStep, 16);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [
    drawCharAtCursor,
    getLayout,
    paintCanvas,
    renderCommandPane,
    setPhaseSync,
    showPaginationPrompt,
    textSpeed,
  ]);

  // Authentic ZX Spectrum FLASH & blinking '+' cursor (~1.56 Hz)
  useEffect(() => {
    const id = window.setInterval(() => {
      flashPhaseRef.current = !flashPhaseRef.current;
      if (
        phaseRef.current === 'PLAYING' &&
        !isTypingOutputRef.current &&
        outputQueueRef.current.length === 0
      ) {
        renderCommandPane();
      } else {
        paintCanvas();
      }
    }, 320);
    return () => window.clearInterval(id);
  }, [paintCanvas, renderCommandPane]);

  const startGameplayFromTitle = useCallback(() => {
    const ws = worldRef.current;
    narrativeLinesRef.current = [''];
    commandHistoryLinesRef.current = [];
    cursorColRef.current = 0;
    cursorRowRef.current = getLayout(ws).narrativeStartRow;
    pendingScrollRef.current = false;
    printedLinesSincePauseRef.current = 0;
    inputBufferRef.current = '';
    setPhaseSync('PLAYING');
    repaintAllTextPanes(ws);
    startRoomPicture(ws, true);
    formatTextToQueue(describeCurrentRoom(ws));
  }, [formatTextToQueue, getLayout, repaintAllTextPanes, setPhaseSync, startRoomPicture]);

  const submitCommand = useCallback(
    (rawCommand: string): string[] => {
      const ws = worldRef.current;
      const trimmed = rawCommand.trim();
      setIdleRemaining(IDLE_WAIT_SECONDS);

      const cmd = trimmed || 'WAIT';
      lastCommandRef.current = cmd;

      // Record player command in dedicated command history pane (below the >< divider)
      const wrappedCmd = wrapStringToCols(`>${cmd}`, TEXT_COLS);
      commandHistoryLinesRef.current.push(...wrappedCmd);
      if (commandHistoryLinesRef.current.length > MAX_COMMAND_HISTORY) {
        commandHistoryLinesRef.current.splice(
          0,
          commandHistoryLinesRef.current.length - MAX_COMMAND_HISTORY
        );
      }
      printedLinesSincePauseRef.current = 0;

      const parsed = parserRef.current.parse(cmd, 0);
      if (!parsed.ok) {
        const errMsg = parsed.errorMessage ?? "I don't understand that.";
        renderCommandPane();
        formatTextToQueue([errMsg]);
        return [errMsg];
      }

      const outLines: string[] = [];
      let shouldRedraw = false;

      for (const clause of parsed.clauses) {
        if (ws.gameOver) break;
        const res = executeClause(ws, clause);
        outLines.push(...res.messages);
        if (res.redrawPicture) shouldRedraw = true;

        if (res.systemCommand === 'SAVE') {
          saveGameToStorage(ws, 'default');
          outLines.push('Game saved to browser memory.');
          break;
        }
        if (res.systemCommand === 'LOAD') {
          const loaded = loadGameFromStorage(db, 'default');
          if (loaded) {
            worldRef.current = loaded;
            onWorldChange({ ...loaded });
            outLines.push('Game loaded.');
            outLines.push(...describeCurrentRoom(loaded));
            startRoomPicture(loaded, true);
            repaintAllTextPanes(loaded);
          } else {
            outLines.push('No saved game found.');
          }
          break;
        }
        if (res.systemCommand === 'PAUSE') {
          ws.paused = true;
          setPhaseSync('PAUSED');
          outLines.push('Game paused. Press any key to resume.');
          break;
        }
        if (res.systemCommand === 'QUIT') {
          const pct = calculatePercentageComplete(ws).toFixed(1);
          ws.gameOver = true;
          outLines.push(`You have mastered ${pct}% of this adventure.`);
          outLines.push('Press ENTER or click New Game to start again.');
          break;
        }

        if (res.advanceWorldTurn) {
          const turnRes = stepWorldTurn(ws);
          outLines.push(...turnRes.messages);
          if (turnRes.redrawPicture) shouldRedraw = true;
        }
      }

      renderCommandPane();
      if (shouldRedraw) {
        startRoomPicture(ws, false);
      }
      if (outLines.length > 0) {
        formatTextToQueue(outLines);
      }
      onWorldChange({ ...ws });
      return outLines;
    },
    [
      db,
      formatTextToQueue,
      onWorldChange,
      renderCommandPane,
      repaintAllTextPanes,
      setPhaseSync,
      startRoomPicture,
    ]
  );

  // Live Self-Play Bot loop: Watch mode types like a human; Fast/Turbo run briskly
  useEffect(() => {
    if (!botActive) {
      if (inputBufferRef.current.length > 0) {
        inputBufferRef.current = '';
        renderCommandPane();
      }
      return;
    }

    let timer: number | undefined;
    let cancelled = false;
    const isWatch = botSpeed === 'watch';
    const stepDelayMs = botSpeed === 'turbo' ? 28 : botSpeed === 'fast' ? 145 : 620;
    const pollWaitMs = botSpeed === 'turbo' ? 16 : 60;

    let pendingCmd: { goal: string; command: string; typedLen: number; readyToSubmit: boolean } | null = null;
    let readWaitCompleted = false;

    const executeBotDecision = (goal: string, command: string) => {
      inputBufferRef.current = '';
      const outLines = submitCommand(command);
      const afterWs = worldRef.current;
      const room = afterWs.locationMap.get(afterWs.currentRoomId);
      onBotStepRef.current?.({
        turn: afterWs.turnCount,
        roomId: afterWs.currentRoomId,
        roomName: room ? formatLocationName(room) : `room ${afterWs.currentRoomId}`,
        goal,
        command,
        response: outLines.join(' '),
        pct: calculatePercentageComplete(afterWs),
        world: afterWs,
      });
    };

    const tickBot = () => {
      if (cancelled || !botActiveRef.current) return;

      const curPhase = phaseRef.current;

      if (curPhase === 'TITLE') {
        startGameplayFromTitle();
        readWaitCompleted = false;
        timer = window.setTimeout(tickBot, isWatch ? 450 : stepDelayMs);
        return;
      }

      if (curPhase === 'PAGINATING') {
        if (isWatch && !readWaitCompleted) {
          readWaitCompleted = true;
          timer = window.setTimeout(tickBot, 1050);
          return;
        }
        readWaitCompleted = false;
        resumeFromPagination();
        timer = window.setTimeout(tickBot, isWatch ? 320 : stepDelayMs);
        return;
      }

      if (curPhase === 'PAUSED') {
        worldRef.current.paused = false;
        setPhaseSync('PLAYING');
        renderCommandPane();
        timer = window.setTimeout(tickBot, stepDelayMs);
        return;
      }

      const drawingBusy = isWatch && drawIndexRef.current < drawStepsRef.current.length;
      if (isTypingOutputRef.current || outputQueueRef.current.length > 0 || drawingBusy) {
        readWaitCompleted = false;
        timer = window.setTimeout(tickBot, pollWaitMs);
        return;
      }

      const ws = worldRef.current;
      if (curPhase === 'GAME_OVER' || ws.gameOver) {
        if (!botFinishReportedRef.current) {
          botFinishReportedRef.current = true;
          onBotFinishRef.current?.(
            ws.victory,
            ws.victory
              ? "Quest completed: Dragon's Treasure returned to Bag End!"
              : 'Game over before completing quest.',
            ws
          );
        }
        return;
      }

      if (isWatch) {
        // 1. Human reading/thinking pause after output and artwork finish
        if (!readWaitCompleted && !pendingCmd) {
          readWaitCompleted = true;
          const thinkPauseMs = 480 + Math.floor(Math.random() * 340);
          timer = window.setTimeout(tickBot, thinkPauseMs);
          return;
        }

        // 2. Pick next command using natural human phrasing
        if (!pendingCmd) {
          const decision = decideNextBotCommand(ws, { humanStyle: true });
          if (decision.kind === 'stop') {
            if (!botFinishReportedRef.current) {
              botFinishReportedRef.current = true;
              onBotFinishRef.current?.(decision.victory, decision.reason, ws);
            }
            return;
          }
          pendingCmd = {
            goal: decision.goal,
            command: decision.command,
            typedLen: 0,
            readyToSubmit: false,
          };
          timer = window.setTimeout(tickBot, 90);
          return;
        }

        // 3. Type one character at a time onto the > prompt
        if (pendingCmd.typedLen < pendingCmd.command.length) {
          pendingCmd.typedLen++;
          const nextChar = pendingCmd.command[pendingCmd.typedLen - 1];
          inputBufferRef.current = pendingCmd.command.slice(0, pendingCmd.typedLen);
          renderCommandPane();

          const baseCharMs = nextChar === ' ' || nextChar === '"' ? 105 : 58;
          const jitterMs = Math.floor(Math.random() * 48);
          const hesitateMs = Math.random() < 0.1 ? 85 : 0;
          timer = window.setTimeout(tickBot, baseCharMs + jitterMs + hesitateMs);
          return;
        }

        // 4. Short human beat before pressing Enter
        if (!pendingCmd.readyToSubmit) {
          pendingCmd.readyToSubmit = true;
          timer = window.setTimeout(tickBot, 220);
          return;
        }

        const { goal, command } = pendingCmd;
        pendingCmd = null;
        readWaitCompleted = false;
        executeBotDecision(goal, command);
        timer = window.setTimeout(tickBot, 160);
        return;
      }

      // Fast / Turbo direct execution
      const decision = decideNextBotCommand(ws, { humanStyle: false });
      if (decision.kind === 'stop') {
        if (!botFinishReportedRef.current) {
          botFinishReportedRef.current = true;
          onBotFinishRef.current?.(decision.victory, decision.reason, ws);
        }
        return;
      }

      executeBotDecision(decision.goal, decision.command);
      timer = window.setTimeout(tickBot, stepDelayMs);
    };

    timer = window.setTimeout(tickBot, botSpeed === 'turbo' ? 30 : isWatch ? 600 : 200);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [botActive, botSpeed, renderCommandPane, resumeFromPagination, setPhaseSync, startGameplayFromTitle, submitCommand]);

  // Idle Auto-WAIT Timer (WaitCountdown): ~18s of inactivity injects WAIT + Enter (paused while bot is driving)
  useEffect(() => {
    const id = window.setInterval(() => {
      if (
        botActiveRef.current ||
        phaseRef.current !== 'PLAYING' ||
        isTypingOutputRef.current ||
        outputQueueRef.current.length > 0 ||
        inputBufferRef.current.length > 0 ||
        worldRef.current.gameOver
      ) {
        setIdleRemaining(IDLE_WAIT_SECONDS);
        return;
      }
      setIdleRemaining((prev) => {
        if (prev <= 1) {
          submitCommand('WAIT');
          return IDLE_WAIT_SECONDS;
        }
        return prev - 1;
      });
    }, 1000);
    return () => window.clearInterval(id);
  }, [submitCommand]);

  // Edge-triggered keyboard handler (ignores e.repeat to avoid OS key-repeat flood)
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      // Do not hijack typing if user focused an input/textarea outside the Spectrum canvas
      const tag = (e.target as HTMLElement | null)?.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;
      if (e.metaKey || e.ctrlKey || e.altKey) return;
      if (e.repeat) {
        e.preventDefault();
        return;
      }

      if (phaseRef.current === 'TITLE') {
        e.preventDefault();
        startGameplayFromTitle();
        return;
      }

      if (phaseRef.current === 'PAGINATING') {
        e.preventDefault();
        resumeFromPagination();
        return;
      }

      if (phaseRef.current === 'PAUSED') {
        e.preventDefault();
        worldRef.current.paused = false;
        setPhaseSync('PLAYING');
        renderCommandPane();
        return;
      }

      if (phaseRef.current === 'GAME_OVER') {
        if (e.key === 'Enter') {
          e.preventDefault();
          onResetGame();
        }
        return;
      }

      if (isTypingOutputRef.current || outputQueueRef.current.length > 0) {
        return;
      }

      // First-key directional shortcuts when buffer is empty (Arrows -> Spectrum 5-8)
      if (inputBufferRef.current.length === 0) {
        const dirMap: Record<string, string> = {
          ArrowLeft: 'WEST',
          ArrowUp: 'NORTH',
          ArrowRight: 'EAST',
          ArrowDown: 'SOUTH',
        };
        if (dirMap[e.key]) {
          e.preventDefault();
          submitCommand(dirMap[e.key]);
          return;
        }
      }

      if (e.key === 'Enter') {
        e.preventDefault();
        const cmd = inputBufferRef.current;
        inputBufferRef.current = '';
        submitCommand(cmd);
        return;
      }

      if (e.key === 'Backspace' || (e.shiftKey && e.key === '0')) {
        e.preventDefault();
        if (inputBufferRef.current.length > 0) {
          inputBufferRef.current = inputBufferRef.current.slice(0, -1);
          setIdleRemaining(IDLE_WAIT_SECONDS);
          renderCommandPane();
        }
        return;
      }

      if (e.key === 'Escape') {
        e.preventDefault();
        inputBufferRef.current = '';
        setIdleRemaining(IDLE_WAIT_SECONDS);
        renderCommandPane();
        return;
      }

      if (e.key === '@' && inputBufferRef.current.length === 0 && lastCommandRef.current) {
        e.preventDefault();
        inputBufferRef.current = lastCommandRef.current;
        setIdleRemaining(IDLE_WAIT_SECONDS);
        renderCommandPane();
        return;
      }

      // Printable ASCII
      if (e.key.length === 1 && e.key.charCodeAt(0) >= 0x20 && e.key.charCodeAt(0) <= 0x7e) {
        e.preventDefault();
        if (inputBufferRef.current.length < 160) {
          inputBufferRef.current += e.key.toUpperCase();
          setIdleRemaining(IDLE_WAIT_SECONDS);
          renderCommandPane();
        }
      }
    };

    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [onResetGame, renderCommandPane, resumeFromPagination, setPhaseSync, startGameplayFromTitle, submitCommand]);

  // Quick touch/click command helper for mobile or mouse users
  const handleQuickCommand = (cmd: string, e: React.MouseEvent<HTMLButtonElement>) => {
    e.currentTarget.blur();
    if (phaseRef.current === 'TITLE') {
      startGameplayFromTitle();
      return;
    }
    if (phaseRef.current === 'PAGINATING') {
      resumeFromPagination();
      return;
    }
    if (phaseRef.current === 'PAUSED') {
      worldRef.current.paused = false;
      setPhaseSync('PLAYING');
      renderCommandPane();
      return;
    }
    if (phaseRef.current === 'GAME_OVER') {
      onResetGame();
      return;
    }
    if (!isTypingOutputRef.current && outputQueueRef.current.length === 0) {
      inputBufferRef.current = '';
      submitCommand(cmd);
    }
  };

  const pct = calculatePercentageComplete(world).toFixed(1);

  return (
    <div className="flex flex-col items-center w-full">
      {/* Authentic ZX Spectrum 48K Bezel & 256x192 Canvas */}
      <div
        className="w-full max-w-[820px] rounded-xl p-4 sm:p-6 transition-colors duration-200 shadow-2xl border border-zinc-800"
        style={{ backgroundColor: borderCss }}
      >
        <div className="relative bg-black rounded-sm overflow-hidden shadow-inner">
          <canvas
            ref={canvasRef}
            width={SCREEN_WIDTH}
            height={SCREEN_HEIGHT}
            onClick={() => {
              if (phase === 'TITLE') startGameplayFromTitle();
              else if (phase === 'PAGINATING') resumeFromPagination();
            }}
            className="w-full h-auto block cursor-pointer select-none"
            style={{ imageRendering: 'pixelated', aspectRatio: '4 / 3' }}
          />
        </div>
      </div>

      {/* Compact Keyboard / Direction Bar & Authentic State Strip */}
      <div className="w-full max-w-[820px] mt-4 flex flex-wrap items-center justify-between gap-3 px-1 text-xs text-zinc-400">
        <div className="flex items-center gap-2 font-mono tabular-nums">
          <span>Turn {world.turnCount}</span>
          <span aria-hidden="true">·</span>
          <span>{world.nightDay === 1 ? 'Day' : 'Night'}</span>
          <span aria-hidden="true">·</span>
          <span>Mastered {pct}%</span>
          {phase === 'PLAYING' && !botActive && (
            <>
              <span aria-hidden="true">·</span>
              <span>Auto-WAIT {idleRemaining}s</span>
            </>
          )}
          {botActive && (
            <>
              <span aria-hidden="true">·</span>
              <span className="text-emerald-400">Self-Play Active</span>
            </>
          )}
          {phase === 'PAGINATING' && (
            <>
              <span aria-hidden="true">·</span>
              <span className="text-amber-300">Press any key to continue</span>
            </>
          )}
        </div>

        <div className="flex items-center gap-1.5">
          {(['NORTH', 'WEST', 'SOUTH', 'EAST', 'LOOK', 'INVENTORY'] as const).map((cmd) => (
            <button
              key={cmd}
              type="button"
              onClick={(e) => handleQuickCommand(cmd, e)}
              className="px-2.5 py-1.5 rounded bg-zinc-900 hover:bg-zinc-800 text-zinc-200 border border-zinc-700/80 font-mono text-[11px] transition-colors whitespace-nowrap shrink-0 cursor-pointer"
            >
              {cmd === 'INVENTORY' ? 'INV' : cmd}
            </button>
          ))}
        </div>
      </div>
    </div>
  );
};
