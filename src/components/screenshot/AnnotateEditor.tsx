import React, { useState, useRef, useEffect, useCallback } from 'react';
import {
  Pen,
  Highlighter,
  Minus,
  ArrowUpRight,
  Square,
  Circle,
  Type,
  Grid,
  Crop,
  Undo2,
  Redo2,
  Copy,
  Download,
  X,
  Check,
  MousePointer2,
  Droplets,
  MessageSquareText,
  Smile,
  ScanText,
  Layers2,
  ChevronUp,
  ChevronDown,
  Trash2,
} from 'lucide-react';
import { flattenScene, paintScene, type Scene, type Stroke, type ToolId } from '../../services/canvas';
import { copyPng, savePng, toBlobPart } from '../../services/screenshots';
import { invoke } from '@tauri-apps/api/core';
import { isTauri } from '../../services/platform';
import { bounds, hit, move, resize, type Point } from './objects';

type EditorTool = ToolId | 'select' | 'sticker';
const tools = [
  ['select', MousePointer2, 'Выбрать и переместить'],
  ['pen', Pen, 'Карандаш'],
  ['marker', Highlighter, 'Маркер'],
  ['line', Minus, 'Линия'],
  ['arrow', ArrowUpRight, 'Стрелка'],
  ['rect', Square, 'Прямоугольник'],
  ['ellipse', Circle, 'Эллипс'],
  ['text', Type, 'Текст'],
  ['sticker', Smile, 'Эмодзи'],
  ['pixelate', Grid, 'Пикселизация'],
  ['blur', Droplets, 'Размытие'],
  ['crop', Crop, 'Обрезка'],
] as const;
const objectActions = [
  ['duplicate', Layers2, 'Дублировать (Ctrl+D)'],
  ['up', ChevronUp, 'Слой выше (Ctrl+])'],
  ['down', ChevronDown, 'Слой ниже (Ctrl+[)'],
  ['delete', Trash2, 'Удалить (Del)'],
] as const;
type Action = (typeof objectActions)[number][0];

export interface AnnotateEditorProps {
  png: Uint8Array;
  onDone?: () => void;
  onCancel?: () => void;
}

const PALETTE = [
  '#ef4444', // red
  '#f59e0b', // amber
  '#10b981', // green
  '#3b82f6', // blue
  '#8b5cf6', // purple
  '#ffffff', // white
  '#000000', // black
];

const STROKE_WIDTHS = [2, 4, 8, 14];

export const AnnotateEditor: React.FC<AnnotateEditorProps> = ({ png, onDone, onCancel }) => {
  const [scene, setScene] = useState<Scene>({ version: 1, strokes: [] });
  const [history, setHistory] = useState<Scene[]>([]);
  const [redoStack, setRedoStack] = useState<Scene[]>([]);

  const [activeTool, setActiveTool] = useState<EditorTool>('pen');
  const [comments, setComments] = useState('');
  const [side, setSide] = useState<'comments' | 'ocr' | null>(null);
  const [recognized, setRecognized] = useState('');
  const [sticker, setSticker] = useState('👍');
  const [selection, setSelection] = useState<string>();
  const selected = scene.strokes.find((s) => s.id === selection);
  const drag = useRef<{ start: Point; original: Stroke; resize: boolean } | null>(null);
  const preview = useRef<HTMLCanvasElement>(null);
  const image = useRef<HTMLImageElement>(null);
  const [activeColor, setActiveColor] = useState<string>('#ef4444');
  const [activeWidth, setActiveWidth] = useState<number>(4);

  const [imageUrl, setImageUrl] = useState<string>('');
  const [imageDimensions, setImageDimensions] = useState<{ width: number; height: number }>({
    width: 800,
    height: 600,
  });

  const [currentStroke, setCurrentStroke] = useState<Stroke | null>(null);

  const [textInputPos, setTextInputPos] = useState<{ x: number; y: number } | null>(null);
  const [textInputValue, setTextInputValue] = useState<string>('');

  const [toast, setToast] = useState<string | null>(null);
  const [isExporting, setIsExporting] = useState<boolean>(false);

  const containerRef = useRef<HTMLDivElement>(null);
  const textInputRef = useRef<HTMLInputElement>(null);

  // Convert PNG byte array to object URL for rendering
  useEffect(() => {
    const blob = new Blob([toBlobPart(png)], { type: 'image/png' });
    const url = URL.createObjectURL(blob);

    const img = new Image();
    img.onload = () => {
      image.current = img;
      setImageUrl(url);
      setImageDimensions({
        width: img.naturalWidth || img.width || 800,
        height: img.naturalHeight || img.height || 600,
      });
    };
    img.onerror = () => {
      setImageUrl(url);
    };
    img.src = url;

    return () => {
      URL.revokeObjectURL(url);
    };
  }, [png]);

  // Focus inline text input when opened
  useEffect(() => {
    if (textInputPos && textInputRef.current) {
      textInputRef.current.focus();
    }
  }, [textInputPos]);

  const showToast = (message: string) => {
    setToast(message);
    setTimeout(() => {
      setToast(null);
    }, 2000);
  };

  const pushSceneState = useCallback(
    (newScene: Scene) => {
      setHistory((prev) => [...prev, scene]);
      setRedoStack([]);
      setScene(newScene);
    },
    [scene]
  );

  const handleUndo = useCallback(() => {
    if (history.length === 0) return;
    const previous = history[history.length - 1];
    setHistory((prev) => prev.slice(0, prev.length - 1));
    setRedoStack((prev) => [...prev, scene]);
    setScene(previous);
  }, [history, scene]);

  const handleRedo = useCallback(() => {
    if (redoStack.length === 0) return;
    const next = redoStack[redoStack.length - 1];
    setRedoStack((prev) => prev.slice(0, prev.length - 1));
    setHistory((prev) => [...prev, scene]);
    setScene(next);
  }, [redoStack, scene]);

  const handleCopy = useCallback(async () => {
    if (isExporting) return;
    setIsExporting(true);
    try {
      const flattened = await flattenScene(png, scene, comments);
      await copyPng(flattened);
      showToast('Скопировано в буфер обмена');
      setTimeout(() => {
        onDone?.();
      }, 700);
    } catch (err) {
      console.error('Failed to copy screenshot:', err);
      showToast('Ошибка копирования');
    } finally {
      setIsExporting(false);
    }
  }, [isExporting, png, scene, comments, onDone]);

  const handleSave = useCallback(async () => {
    if (isExporting) return;
    setIsExporting(true);
    try {
      const flattened = await flattenScene(png, scene, comments);
      const savedPath = await savePng(flattened);
      if (savedPath) {
        showToast('Сохранено в файл');
        setTimeout(() => {
          onDone?.();
        }, 700);
      }
    } catch (err) {
      console.error('Failed to save screenshot:', err);
      showToast('Ошибка сохранения');
    } finally {
      setIsExporting(false);
    }
  }, [isExporting, png, scene, comments, onDone]);

  const recognize = async () => {
    setIsExporting(true);
    try {
      const crop = scene.strokes.findLast((s) => s.tool === 'crop');
      const region = crop ? await flattenScene(png, { version: 1, strokes: [crop] }) : png;
      const result = await invoke<string>('screenshot_ocr', { png: Array.from(region) });
      setRecognized(result);
      setSide('ocr');
      if (!result.trim()) showToast('Текст не найден');
    } catch (error) {
      showToast(
        String(error).includes('dimensions')
          ? 'Выберите область меньше 8 Мп с помощью обрезки'
          : 'OCR недоступен. Проверьте языки распознавания Windows'
      );
    } finally {
      setIsExporting(false);
    }
  };

  const changeObject = useCallback(
    (action: Action | Point) => {
      if (!selected) return;
      const strokes = scene.strokes.slice();
      const index = strokes.indexOf(selected);
      if (typeof action === 'object') {
        strokes[index] = move(selected, action.x, action.y);
      } else if (action === 'delete') {
        strokes.splice(index, 1);
        setSelection(undefined);
      } else if (action === 'duplicate') {
        if (selected.tool === 'crop') return;
        const copy = { ...move(selected, 12, 12), id: crypto.randomUUID() };
        strokes.splice(index + 1, 0, copy);
        setSelection(copy.id);
      } else {
        const to = index + (action === 'up' ? 1 : -1);
        if (!strokes[to]) return;
        [strokes[index], strokes[to]] = [strokes[to], selected];
      }
      pushSceneState({ ...scene, strokes });
    },
    [selected, scene, pushSceneState]
  );

  useEffect(() => {
    const canvas = preview.current;
    const ctx = canvas?.getContext('2d');
    if (!canvas || !ctx || !image.current) return;
    const frame = requestAnimationFrame(() => {
      ctx.clearRect(0, 0, canvas.width, canvas.height);
      ctx.drawImage(image.current!, 0, 0);
      paintScene(ctx, scene);
    });
    return () => cancelAnimationFrame(frame);
  }, [scene, imageUrl]);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement) {
        return;
      }
      const isCmdOrCtrl = e.metaKey || e.ctrlKey;
      if (selected && (e.key === 'Delete' || e.key === 'Backspace')) {
        e.preventDefault();
        changeObject('delete');
      } else if (selected && isCmdOrCtrl && ['KeyD', 'BracketLeft', 'BracketRight'].includes(e.code)) {
        e.preventDefault();
        changeObject(e.code === 'KeyD' ? 'duplicate' : e.code === 'BracketLeft' ? 'down' : 'up');
      } else if (selected && e.key.startsWith('Arrow')) {
        e.preventDefault();
        const step = e.shiftKey ? 10 : 1;
        changeObject({
          x: e.key === 'ArrowLeft' ? -step : e.key === 'ArrowRight' ? step : 0,
          y: e.key === 'ArrowUp' ? -step : e.key === 'ArrowDown' ? step : 0,
        });
      } else if (isCmdOrCtrl && e.code === 'KeyZ') {
        e.preventDefault();
        if (e.shiftKey) {
          handleRedo();
        } else {
          handleUndo();
        }
      } else if (isCmdOrCtrl && e.key.toLowerCase() === 'y') {
        e.preventDefault();
        handleRedo();
      } else if (isCmdOrCtrl && e.key.toLowerCase() === 'c') {
        e.preventDefault();
        void handleCopy();
      } else if (isCmdOrCtrl && e.key.toLowerCase() === 's') {
        e.preventDefault();
        void handleSave();
      } else if (e.key === 'Escape') {
        e.preventDefault();
        if (selected) setSelection(undefined);
        else onCancel?.();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [handleUndo, handleRedo, handleCopy, handleSave, onCancel, changeObject, selected]);

  const getCanvasCoords = (e: React.MouseEvent<SVGSVGElement>): { x: number; y: number } => {
    const rect = e.currentTarget.getBoundingClientRect();
    const scaleX = imageDimensions.width / rect.width;
    const scaleY = imageDimensions.height / rect.height;
    return {
      x: (e.clientX - rect.left) * scaleX,
      y: (e.clientY - rect.top) * scaleY,
    };
  };

  const handleMouseDown = (e: React.PointerEvent<SVGSVGElement>) => {
    if (e.button !== 0 || !e.isPrimary) return;
    const pt = getCanvasCoords(e);
    e.currentTarget.setPointerCapture(e.pointerId);
    if (activeTool === 'select') {
      const grip = e.target instanceof Element && e.target.hasAttribute('data-grip');
      const target = grip
        ? selected
        : scene.strokes.findLast((s) =>
            hit(s, pt, (5 * imageDimensions.width) / e.currentTarget.getBoundingClientRect().width)
          );
      setSelection(target?.id);
      drag.current = target ? { start: pt, original: target, resize: grip } : null;
      return;
    }
    if (activeTool === 'sticker') {
      const item: Stroke = {
        id: crypto.randomUUID(),
        tool: 'text',
        text: sticker,
        color: activeColor,
        width: activeWidth * 2,
        points: [{ ...pt, pressure: 0.5 }],
      };
      pushSceneState({ ...scene, strokes: [...scene.strokes, item] });
      return;
    }

    if (activeTool === 'text') {
      setTextInputPos(pt);
      setTextInputValue('');
      return;
    }

    const stroke: Stroke = {
      id: Math.random().toString(36).slice(2, 9),
      tool: activeTool,
      color: activeColor,
      width: activeWidth,
      points: [
        { x: pt.x, y: pt.y, pressure: 0.5 },
        { x: pt.x, y: pt.y, pressure: 0.5 },
      ],
    };
    setCurrentStroke(stroke);
  };

  const handleMouseMove = (e: React.PointerEvent<SVGSVGElement>) => {
    if (!e.isPrimary || (!currentStroke && !drag.current)) return;
    const pt = getCanvasCoords(e);
    if (drag.current) {
      const { original, start, resize: resizing } = drag.current;
      const dx = pt.x - start.x,
        dy = pt.y - start.y;
      setCurrentStroke(resizing ? resize(original, dx, dy, e.shiftKey) : move(original, dx, dy));
      return;
    }
    if (!currentStroke) return;
    if (e.shiftKey && (activeTool === 'rect' || activeTool === 'ellipse')) {
      const start = currentStroke.points[0];
      const size = Math.max(Math.abs(pt.x - start.x), Math.abs(pt.y - start.y));
      pt.x = start.x + (pt.x < start.x ? -size : size);
      pt.y = start.y + (pt.y < start.y ? -size : size);
    }

    if (activeTool === 'pen' || activeTool === 'marker') {
      setCurrentStroke((prev) =>
        prev
          ? {
              ...prev,
              points: [...prev.points, { x: pt.x, y: pt.y, pressure: 0.5 }],
            }
          : null
      );
    } else {
      // Shapes / pixelate / crop: two anchor points
      setCurrentStroke((prev) =>
        prev
          ? {
              ...prev,
              points: [prev.points[0], { x: pt.x, y: pt.y, pressure: 0.5 }],
            }
          : null
      );
    }
  };

  const handleMouseUp = () => {
    const editing = drag.current;
    drag.current = null;
    if (!currentStroke) return;
    setCurrentStroke(null);
    const { w, h } = bounds(currentStroke);
    if (['crop', 'pixelate', 'blur'].includes(currentStroke.tool) && (w < 1 || h < 1)) return;
    const strokes = editing
      ? scene.strokes.map((s) => (s.id === currentStroke.id ? currentStroke : s))
      : currentStroke.tool === 'crop'
        ? [...scene.strokes.filter((s) => s.tool !== 'crop'), currentStroke]
        : [...scene.strokes, currentStroke];
    pushSceneState({ ...scene, strokes });
  };

  const handleTextSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (textInputPos && textInputValue.trim()) {
      const textStroke: Stroke = {
        id: Math.random().toString(36).slice(2, 9),
        tool: 'text',
        color: activeColor,
        width: activeWidth,
        points: [{ x: textInputPos.x, y: textInputPos.y, pressure: 0.5 }],
        text: textInputValue.trim(),
      };
      pushSceneState({
        ...scene,
        strokes: [...scene.strokes, textStroke],
      });
    }
    setTextInputPos(null);
    setTextInputValue('');
  };

  const renderStroke = (stroke: Stroke, key: string) => {
    const pts = stroke.points;
    if (!pts || pts.length === 0) return null;
    const color = stroke.color;
    const width = stroke.width;

    switch (stroke.tool) {
      case 'pen': {
        const d = pts.map((p, i) => `${i === 0 ? 'M' : 'L'} ${p.x} ${p.y}`).join(' ');
        return (
          <path
            key={key}
            d={d}
            stroke={color}
            strokeWidth={width}
            fill="none"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
        );
      }
      case 'marker': {
        const d = pts.map((p, i) => `${i === 0 ? 'M' : 'L'} ${p.x} ${p.y}`).join(' ');
        return (
          <path
            key={key}
            d={d}
            stroke={color}
            strokeWidth={width * 3}
            fill="none"
            strokeLinecap="round"
            strokeLinejoin="round"
            opacity="0.4"
          />
        );
      }
      case 'line': {
        const p1 = pts[0];
        const p2 = pts[pts.length - 1];
        return (
          <line
            key={key}
            x1={p1.x}
            y1={p1.y}
            x2={p2.x}
            y2={p2.y}
            stroke={color}
            strokeWidth={width}
            strokeLinecap="round"
          />
        );
      }
      case 'arrow': {
        const p1 = pts[0];
        const p2 = pts[pts.length - 1];
        const headLen = Math.max(12, width * 3);
        const angle = Math.atan2(p2.y - p1.y, p2.x - p1.x);
        const a1x = p2.x - headLen * Math.cos(angle - Math.PI / 6);
        const a1y = p2.y - headLen * Math.sin(angle - Math.PI / 6);
        const a2x = p2.x - headLen * Math.cos(angle + Math.PI / 6);
        const a2y = p2.y - headLen * Math.sin(angle + Math.PI / 6);
        return (
          <g key={key}>
            <line
              x1={p1.x}
              y1={p1.y}
              x2={p2.x}
              y2={p2.y}
              stroke={color}
              strokeWidth={width}
              strokeLinecap="round"
            />
            <polygon points={`${p2.x},${p2.y} ${a1x},${a1y} ${a2x},${a2y}`} fill={color} />
          </g>
        );
      }
      case 'rect': {
        const p1 = pts[0];
        const p2 = pts[pts.length - 1];
        const rx = Math.min(p1.x, p2.x);
        const ry = Math.min(p1.y, p2.y);
        const rw = Math.abs(p2.x - p1.x);
        const rh = Math.abs(p2.y - p1.y);
        return (
          <rect
            key={key}
            x={rx}
            y={ry}
            width={rw}
            height={rh}
            stroke={color}
            strokeWidth={width}
            fill="none"
          />
        );
      }
      case 'ellipse': {
        const p1 = pts[0];
        const p2 = pts[pts.length - 1];
        const cx = (p1.x + p2.x) / 2;
        const cy = (p1.y + p2.y) / 2;
        const rx = Math.abs(p2.x - p1.x) / 2;
        const ry = Math.abs(p2.y - p1.y) / 2;
        return (
          <ellipse key={key} cx={cx} cy={cy} rx={rx} ry={ry} stroke={color} strokeWidth={width} fill="none" />
        );
      }
      case 'text': {
        const p = pts[0];
        return (
          <text
            key={key}
            x={p.x}
            y={p.y}
            fill={color}
            fontSize={width * 5}
            fontFamily="sans-serif"
            fontWeight="bold"
          >
            {stroke.text}
          </text>
        );
      }
      case 'blur':
      case 'pixelate': {
        const p1 = pts[0];
        const p2 = pts[pts.length - 1];
        const rx = Math.min(p1.x, p2.x);
        const ry = Math.min(p1.y, p2.y);
        const rw = Math.abs(p2.x - p1.x);
        const rh = Math.abs(p2.y - p1.y);
        return (
          <rect
            key={key}
            x={rx}
            y={ry}
            width={rw}
            height={rh}
            fill="rgba(100, 116, 139, 0.6)"
            stroke="rgba(255, 255, 255, 0.4)"
            strokeWidth="1"
            strokeDasharray="3 3"
          />
        );
      }
      case 'crop': {
        const p1 = pts[0];
        const p2 = pts[pts.length - 1];
        const rx = Math.min(p1.x, p2.x);
        const ry = Math.min(p1.y, p2.y);
        const rw = Math.abs(p2.x - p1.x);
        const rh = Math.abs(p2.y - p1.y);
        return (
          <rect
            key={key}
            x={rx}
            y={ry}
            width={rw}
            height={rh}
            stroke="#3b82f6"
            strokeWidth="2"
            strokeDasharray="4 4"
            fill="none"
          />
        );
      }
      default:
        return null;
    }
  };

  const chosen = activeTool === 'select' ? (currentStroke ?? selected) : undefined;
  const box = chosen && bounds(chosen);
  const crop = scene.strokes.findLast((s) => s.tool === 'crop');
  return (
    <div
      ref={containerRef}
      className="fixed inset-0 z-50 flex flex-col bg-neutral-950/90 backdrop-blur-sm select-none"
    >
      {/* Top Toolbar */}
      <div className="px-3 py-2 bg-neutral-900 border-b border-white/10 flex flex-wrap gap-2 items-center justify-between shadow-lg">
        <div className="flex items-center flex-wrap gap-1">
          {tools.map(([tool, Icon, title]) => (
            <button
              type="button"
              key={tool}
              title={title}
              aria-label={title}
              aria-pressed={activeTool === tool}
              onClick={() => {
                setActiveTool(tool);
                setSelection(undefined);
                setTextInputPos(null);
              }}
              className="p-2 rounded-lg text-neutral-300 hover:bg-white/10 aria-pressed:bg-amber-500/20 aria-pressed:text-amber-400"
            >
              <Icon size={16} />
            </button>
          ))}

          <div className="w-[1px] h-6 bg-white/10 mx-2" />

          {/* Color swatches */}
          <div className="flex items-center space-x-1.5">
            {PALETTE.map((color) => (
              <button
                key={color}
                type="button"
                onClick={() => setActiveColor(color)}
                style={{ backgroundColor: color }}
                className={`w-5 h-5 rounded-full border transition-all ${
                  activeColor === color
                    ? 'border-white scale-110 shadow-sm'
                    : 'border-transparent opacity-80 hover:opacity-100'
                }`}
              />
            ))}
          </div>

          <div className="w-[1px] h-6 bg-white/10 mx-2" />

          {/* Stroke Widths */}
          <div className="flex items-center space-x-1.5">
            {STROKE_WIDTHS.map((width) => (
              <button
                key={width}
                type="button"
                onClick={() => setActiveWidth(width)}
                className={`px-2 py-0.5 rounded text-[11px] font-mono transition-colors ${
                  activeWidth === width
                    ? 'bg-white/20 text-white font-bold'
                    : 'text-neutral-400 hover:text-white'
                }`}
              >
                {width}px
              </button>
            ))}
          </div>
        </div>

        <div className="flex items-center flex-wrap gap-2">
          <button
            type="button"
            aria-pressed={side === 'comments'}
            onClick={() => setSide(side === 'comments' ? null : 'comments')}
            className="flex gap-2 items-center text-xs text-neutral-200 p-2 rounded-lg hover:bg-white/10 aria-pressed:text-amber-400"
          >
            <MessageSquareText size={16} />
            Комментарии {comments.trim() && `(${comments.split('\n').filter((s) => s.trim()).length})`}
          </button>
          <button
            type="button"
            onClick={() => void recognize()}
            disabled={!isTauri() || isExporting}
            title="Локальный OCR Windows: исходный снимок или область обрезки без аннотаций"
            className="flex items-center gap-2 text-xs text-neutral-200 p-2 rounded-lg hover:bg-white/10 disabled:opacity-40"
          >
            <ScanText size={16} />
            {crop ? 'OCR области' : 'OCR'}
          </button>
          <button
            type="button"
            onClick={handleUndo}
            disabled={history.length === 0}
            title="Отменить (Ctrl+Z)"
            aria-label="Отменить"
            className="p-2 rounded-lg text-neutral-400 hover:text-white hover:bg-white/5 disabled:opacity-30 disabled:pointer-events-none transition-colors"
          >
            <Undo2 size={16} />
          </button>
          <button
            type="button"
            onClick={handleRedo}
            disabled={redoStack.length === 0}
            title="Повторить (Ctrl+Y)"
            aria-label="Повторить"
            className="p-2 rounded-lg text-neutral-400 hover:text-white hover:bg-white/5 disabled:opacity-30 disabled:pointer-events-none transition-colors"
          >
            <Redo2 size={16} />
          </button>

          <div className="w-[1px] h-6 bg-white/10 mx-1" />

          <button
            type="button"
            onClick={() => void handleCopy()}
            disabled={isExporting}
            className="flex items-center space-x-1.5 px-3 py-1.5 rounded-lg bg-white/10 hover:bg-white/20 active:scale-95 text-white text-xs font-medium transition-all"
          >
            <Copy size={14} />
            <span>Копировать</span>
          </button>

          <button
            type="button"
            onClick={() => void handleSave()}
            disabled={isExporting}
            className="flex items-center space-x-1.5 px-3 py-1.5 rounded-lg bg-amber-500 hover:bg-amber-400 active:scale-95 text-black text-xs font-semibold transition-all"
          >
            <Download size={14} />
            <span>Сохранить</span>
          </button>

          <button
            type="button"
            onClick={onCancel}
            title="Закрыть (Esc)"
            aria-label="Закрыть"
            className="p-2 rounded-lg text-neutral-400 hover:text-white hover:bg-white/10 transition-colors"
          >
            <X size={16} />
          </button>
        </div>
      </div>

      {activeTool === 'sticker' && (
        <div className="flex items-center justify-center gap-2 py-2 bg-neutral-900">
          {['👍', '👎', '✅', '❌', '⚠️', '💡', '🔥', '❤️', '👀', '🎯'].map((item) => (
            <button
              key={item}
              type="button"
              aria-pressed={item === sticker}
              onClick={() => setSticker(item)}
              className="p-1 text-xl rounded-lg hover:bg-white/10 aria-pressed:bg-amber-500/30"
            >
              {item}
            </button>
          ))}
        </div>
      )}
      {activeTool === 'select' && (
        <div className="flex items-center justify-center gap-2 py-1 bg-neutral-900 text-neutral-300 text-xs">
          {objectActions.map(([action, Icon, title]) => (
            <button
              key={action}
              type="button"
              title={title}
              aria-label={title}
              disabled={!selected || (selected.tool === 'crop' && action !== 'delete')}
              className="p-2 rounded-lg hover:bg-white/10 disabled:opacity-30"
              onClick={() => changeObject(action)}
            >
              <Icon size={16} />
            </button>
          ))}
          <span>
            {selected
              ? 'Стрелки — сдвиг · Shift при изменении размера — сохранить пропорции'
              : 'Выберите объект на снимке'}
          </span>
        </div>
      )}
      <div className="flex flex-1 min-h-0">
        <div className="flex-1 min-w-0 overflow-auto flex items-center justify-center p-6 relative">
          {imageUrl && (
            <div
              className="relative shadow-2xl rounded-sm overflow-hidden border border-white/10"
              style={{
                width: `min(100%, ${imageDimensions.width}px, ${(imageDimensions.width / imageDimensions.height) * 72}vh)`,
                aspectRatio: `${imageDimensions.width} / ${imageDimensions.height}`,
              }}
            >
              <canvas
                ref={preview}
                width={imageDimensions.width}
                height={imageDimensions.height}
                className="absolute inset-0 w-full h-full"
              />
              <svg
                viewBox={`0 0 ${imageDimensions.width} ${imageDimensions.height}`}
                className={`absolute inset-0 w-full h-full touch-none ${activeTool === 'select' ? 'cursor-default' : 'cursor-crosshair'}`}
                onPointerDown={handleMouseDown}
                onPointerMove={handleMouseMove}
                onPointerUp={handleMouseUp}
                onPointerCancel={() => {
                  drag.current = null;
                  setCurrentStroke(null);
                }}
              >
                {crop && renderStroke(crop, crop.id)}
                {currentStroke && !chosen && renderStroke(currentStroke, 'current')}
                {box && (
                  <>
                    <rect
                      x={box.x - 2}
                      y={box.y - 2}
                      width={box.w + 4}
                      height={box.h + 4}
                      fill="#f59e0b15"
                      stroke="#f59e0b"
                      vectorEffect="non-scaling-stroke"
                      strokeDasharray="5 3"
                    />
                    <rect
                      data-grip=""
                      x={box.x + box.w - 8}
                      y={box.y + box.h - 8}
                      width={16}
                      height={16}
                      fill="#f59e0b"
                      stroke="#111"
                      className="cursor-nwse-resize"
                    />
                  </>
                )}
              </svg>

              {/* Inline text input popup */}
              {textInputPos && (
                <form
                  onSubmit={handleTextSubmit}
                  style={{
                    position: 'absolute',
                    left: `${(textInputPos.x / imageDimensions.width) * 100}%`,
                    top: `${(textInputPos.y / imageDimensions.height) * 100}%`,
                  }}
                  className="z-20 -translate-y-1/2"
                >
                  <div className="flex items-center bg-neutral-900 border border-white/20 rounded shadow-xl overflow-hidden">
                    <input
                      ref={textInputRef}
                      type="text"
                      value={textInputValue}
                      onChange={(e) => setTextInputValue(e.target.value)}
                      placeholder="Введите текст..."
                      style={{ color: activeColor }}
                      className="px-2 py-1 bg-transparent text-sm font-semibold outline-none min-w-40"
                      onKeyDown={(e) => {
                        if (e.key === 'Escape') {
                          setTextInputPos(null);
                        }
                      }}
                    />
                    <button
                      type="submit"
                      className="p-1 bg-white/10 hover:bg-white/20 text-white transition-colors"
                    >
                      <Check size={14} />
                    </button>
                  </div>
                </form>
              )}
            </div>
          )}

          {/* Feedback Toast */}
          {toast && (
            <div className="absolute bottom-10 left-1/2 -translate-x-1/2 px-4 py-2 bg-neutral-900 border border-white/20 text-white text-xs font-medium rounded-full shadow-2xl flex items-center space-x-2 animate-fade-in">
              <Check size={14} className="text-emerald-400" />
              <span>{toast}</span>
            </div>
          )}
        </div>
        {side && (
          <aside className="w-72 max-w-[42vw] flex flex-col gap-3 p-4 bg-neutral-900 border-l border-white/10 text-neutral-100">
            <div className="flex items-center justify-between text-sm font-medium">
              {side === 'comments' ? 'Комментарии' : 'Текст с изображения'}
              <button type="button" aria-label="Скрыть панель" onClick={() => setSide(null)}>
                <X size={16} />
              </button>
            </div>
            <p className="text-xs text-neutral-400">
              {side === 'comments'
                ? 'Один комментарий на строку. При копировании и сохранении список появится справа от снимка.'
                : 'Распознано локально с оригинала, без размытий и пометок.'}
            </p>
            <textarea
              key={side}
              aria-label={side === 'comments' ? 'Текст комментариев' : 'Результат OCR'}
              maxLength={side === 'comments' ? 4000 : undefined}
              className="resize-none flex-1 min-h-16 rounded-lg bg-neutral-950 p-3 text-sm leading-6 border border-white/15 focus:border-amber-400 outline-none select-text"
              value={side === 'comments' ? comments : recognized}
              onChange={(e) =>
                side === 'comments' ? setComments(e.target.value) : setRecognized(e.target.value)
              }
            />
            {side === 'ocr' && (
              <button
                type="button"
                disabled={!recognized.trim()}
                className="px-3 py-2 text-xs font-medium bg-amber-500 text-black rounded-lg disabled:opacity-40"
                onClick={() =>
                  void navigator.clipboard.writeText(recognized).then(
                    () => showToast('Текст скопирован'),
                    () => showToast('Не удалось скопировать текст')
                  )
                }
              >
                Копировать текст
              </button>
            )}
          </aside>
        )}
      </div>
    </div>
  );
};
