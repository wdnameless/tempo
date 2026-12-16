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
} from 'lucide-react';
import {
  flattenScene,
  type Scene,
  type Stroke,
  type ToolId,
} from '../../services/canvas';
import { copyPng, savePng, toBlobPart } from '../../services/screenshots';
import { I18nService } from '../../services/i18n';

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

export const AnnotateEditor: React.FC<AnnotateEditorProps> = ({
  png,
  onDone,
  onCancel,
}) => {
  const isRu = I18nService.getLang() === 'ru';
  const [scene, setScene] = useState<Scene>({ version: 1, strokes: [] });
  const [history, setHistory] = useState<Scene[]>([]);
  const [redoStack, setRedoStack] = useState<Scene[]>([]);

  const [activeTool, setActiveTool] = useState<ToolId>('pen');
  const [activeColor, setActiveColor] = useState<string>('#ef4444');
  const [activeWidth, setActiveWidth] = useState<number>(4);

  const [imageUrl, setImageUrl] = useState<string>('');
  const [imageDimensions, setImageDimensions] = useState<{ width: number; height: number }>({
    width: 800,
    height: 600,
  });

  const [isDrawing, setIsDrawing] = useState(false);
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

  const pushSceneState = useCallback((newScene: Scene) => {
    setHistory((prev) => [...prev, scene]);
    setRedoStack([]);
    setScene(newScene);
  }, [scene]);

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
      const flattened = await flattenScene(png, scene);
      await copyPng(flattened);
      showToast(isRu ? 'Скопировано в буфер обмена' : 'Copied to clipboard');
      setTimeout(() => {
        onDone?.();
      }, 700);
    } catch (err) {
      console.error('Failed to copy screenshot:', err);
      showToast(isRu ? 'Ошибка копирования' : 'Failed to copy');
    } finally {
      setIsExporting(false);
    }
  }, [isExporting, isRu, png, scene, onDone]);

  const handleSave = useCallback(async () => {
    if (isExporting) return;
    setIsExporting(true);
    try {
      const flattened = await flattenScene(png, scene);
      const savedPath = await savePng(flattened);
      if (savedPath) {
        showToast(isRu ? 'Сохранено в файл' : 'Saved to file');
        setTimeout(() => {
          onDone?.();
        }, 700);
      }
    } catch (err) {
      console.error('Failed to save screenshot:', err);
      showToast(isRu ? 'Ошибка сохранения' : 'Failed to save');
    } finally {
      setIsExporting(false);
    }
  }, [isExporting, isRu, png, scene, onDone]);

  // Global editor hotkeys
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement) {
        return;
      }
      const isCmdOrCtrl = e.metaKey || e.ctrlKey;
      if (isCmdOrCtrl && e.key.toLowerCase() === 'z') {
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
        onCancel?.();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [handleUndo, handleRedo, handleCopy, handleSave, onCancel]);

  const getCanvasCoords = (e: React.MouseEvent<SVGSVGElement>): { x: number; y: number } => {
    const rect = e.currentTarget.getBoundingClientRect();
    const scaleX = imageDimensions.width / rect.width;
    const scaleY = imageDimensions.height / rect.height;
    return {
      x: (e.clientX - rect.left) * scaleX,
      y: (e.clientY - rect.top) * scaleY,
    };
  };

  const handleMouseDown = (e: React.MouseEvent<SVGSVGElement>) => {
    if (e.button !== 0) return;
    const pt = getCanvasCoords(e);

    if (activeTool === 'text') {
      setTextInputPos(pt);
      setTextInputValue('');
      return;
    }

    setIsDrawing(true);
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

  const handleMouseMove = (e: React.MouseEvent<SVGSVGElement>) => {
    if (!isDrawing || !currentStroke) return;
    const pt = getCanvasCoords(e);

    if (activeTool === 'pen' || activeTool === 'marker') {
      setCurrentStroke((prev) =>
        prev
          ? {
              ...prev,
              points: [...prev.points, { x: pt.x, y: pt.y, pressure: 0.5 }],
            }
          : null,
      );
    } else {
      // Shapes / pixelate / crop: two anchor points
      setCurrentStroke((prev) =>
        prev
          ? {
              ...prev,
              points: [prev.points[0], { x: pt.x, y: pt.y, pressure: 0.5 }],
            }
          : null,
      );
    }
  };

  const handleMouseUp = () => {
    if (!isDrawing || !currentStroke) return;
    setIsDrawing(false);

    pushSceneState({
      ...scene,
      strokes: [...scene.strokes, currentStroke],
    });
    setCurrentStroke(null);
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
          <ellipse
            key={key}
            cx={cx}
            cy={cy}
            rx={rx}
            ry={ry}
            stroke={color}
            strokeWidth={width}
            fill="none"
          />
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

  return (
    <div
      ref={containerRef}
      className="fixed inset-0 z-50 flex flex-col bg-neutral-950/90 backdrop-blur-sm select-none"
    >
      {/* Top Toolbar */}
      <div className="h-14 px-4 bg-neutral-900 border-b border-white/10 flex items-center justify-between shadow-lg">
        {/* Left: Tools */}
        <div className="flex items-center space-x-1">
          <button
            type="button"
            onClick={() => setActiveTool('pen')}
            title={isRu ? 'Карандаш' : 'Pen'}
            aria-label={isRu ? 'Карандаш' : 'Pen'}
            className={`p-2 rounded-lg transition-colors ${
              activeTool === 'pen' ? 'bg-amber-500/20 text-amber-400' : 'text-neutral-400 hover:text-white hover:bg-white/5'
            }`}
          >
            <Pen size={16} />
          </button>
          <button
            type="button"
            onClick={() => setActiveTool('marker')}
            title={isRu ? 'Маркер-выделение' : 'Highlighter'}
            aria-label={isRu ? 'Маркер-выделение' : 'Highlighter'}
            className={`p-2 rounded-lg transition-colors ${
              activeTool === 'marker' ? 'bg-amber-500/20 text-amber-400' : 'text-neutral-400 hover:text-white hover:bg-white/5'
            }`}
          >
            <Highlighter size={16} />
          </button>
          <button
            type="button"
            onClick={() => setActiveTool('line')}
            title={isRu ? 'Линия' : 'Line'}
            aria-label={isRu ? 'Линия' : 'Line'}
            className={`p-2 rounded-lg transition-colors ${
              activeTool === 'line' ? 'bg-amber-500/20 text-amber-400' : 'text-neutral-400 hover:text-white hover:bg-white/5'
            }`}
          >
            <Minus size={16} />
          </button>
          <button
            type="button"
            onClick={() => setActiveTool('arrow')}
            title={isRu ? 'Стрелка' : 'Arrow'}
            aria-label={isRu ? 'Стрелка' : 'Arrow'}
            className={`p-2 rounded-lg transition-colors ${
              activeTool === 'arrow' ? 'bg-amber-500/20 text-amber-400' : 'text-neutral-400 hover:text-white hover:bg-white/5'
            }`}
          >
            <ArrowUpRight size={16} />
          </button>
          <button
            type="button"
            onClick={() => setActiveTool('rect')}
            title={isRu ? 'Прямоугольник' : 'Rectangle'}
            aria-label={isRu ? 'Прямоугольник' : 'Rectangle'}
            className={`p-2 rounded-lg transition-colors ${
              activeTool === 'rect' ? 'bg-amber-500/20 text-amber-400' : 'text-neutral-400 hover:text-white hover:bg-white/5'
            }`}
          >
            <Square size={16} />
          </button>
          <button
            type="button"
            onClick={() => setActiveTool('ellipse')}
            title={isRu ? 'Эллипс' : 'Ellipse'}
            aria-label={isRu ? 'Эллипс' : 'Ellipse'}
            className={`p-2 rounded-lg transition-colors ${
              activeTool === 'ellipse' ? 'bg-amber-500/20 text-amber-400' : 'text-neutral-400 hover:text-white hover:bg-white/5'
            }`}
          >
            <Circle size={16} />
          </button>
          <button
            type="button"
            onClick={() => setActiveTool('text')}
            title={isRu ? 'Текст' : 'Text'}
            aria-label={isRu ? 'Текст' : 'Text'}
            className={`p-2 rounded-lg transition-colors ${
              activeTool === 'text' ? 'bg-amber-500/20 text-amber-400' : 'text-neutral-400 hover:text-white hover:bg-white/5'
            }`}
          >
            <Type size={16} />
          </button>
          <button
            type="button"
            onClick={() => setActiveTool('pixelate')}
            title={isRu ? 'Пикселизация / Цензура' : 'Pixelate / Blur'}
            aria-label={isRu ? 'Пикселизация' : 'Pixelate'}
            className={`p-2 rounded-lg transition-colors ${
              activeTool === 'pixelate' ? 'bg-amber-500/20 text-amber-400' : 'text-neutral-400 hover:text-white hover:bg-white/5'
            }`}
          >
            <Grid size={16} />
          </button>
          <button
            type="button"
            onClick={() => setActiveTool('crop')}
            title={isRu ? 'Обрезка' : 'Crop'}
            aria-label={isRu ? 'Обрезка' : 'Crop'}
            className={`p-2 rounded-lg transition-colors ${
              activeTool === 'crop' ? 'bg-amber-500/20 text-amber-400' : 'text-neutral-400 hover:text-white hover:bg-white/5'
            }`}
          >
            <Crop size={16} />
          </button>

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
                  activeColor === color ? 'border-white scale-110 shadow-sm' : 'border-transparent opacity-80 hover:opacity-100'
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
                  activeWidth === width ? 'bg-white/20 text-white font-bold' : 'text-neutral-400 hover:text-white'
                }`}
              >
                {width}px
              </button>
            ))}
          </div>
        </div>

        {/* Right: Actions */}
        <div className="flex items-center space-x-2">
          <button
            type="button"
            onClick={handleUndo}
            disabled={history.length === 0}
            title={isRu ? 'Отменить (Ctrl+Z)' : 'Undo (Ctrl+Z)'}
            aria-label={isRu ? 'Отменить' : 'Undo'}
            className="p-2 rounded-lg text-neutral-400 hover:text-white hover:bg-white/5 disabled:opacity-30 disabled:pointer-events-none transition-colors"
          >
            <Undo2 size={16} />
          </button>
          <button
            type="button"
            onClick={handleRedo}
            disabled={redoStack.length === 0}
            title={isRu ? 'Повторить (Ctrl+Y)' : 'Redo (Ctrl+Y)'}
            aria-label={isRu ? 'Повторить' : 'Redo'}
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
            <span>{isRu ? 'Копировать' : 'Copy'}</span>
          </button>

          <button
            type="button"
            onClick={() => void handleSave()}
            disabled={isExporting}
            className="flex items-center space-x-1.5 px-3 py-1.5 rounded-lg bg-amber-500 hover:bg-amber-400 active:scale-95 text-black text-xs font-semibold transition-all"
          >
            <Download size={14} />
            <span>{isRu ? 'Сохранить' : 'Save'}</span>
          </button>

          <button
            type="button"
            onClick={onCancel}
            title={isRu ? 'Закрыть (Esc)' : 'Close (Esc)'}
            aria-label={isRu ? 'Закрыть' : 'Close'}
            className="p-2 rounded-lg text-neutral-400 hover:text-white hover:bg-white/10 transition-colors"
          >
            <X size={16} />
          </button>
        </div>
      </div>

      {/* Editor Main Canvas Area */}
      <div className="flex-1 overflow-auto flex items-center justify-center p-6 relative">
        {imageUrl && (
          <div
            className="relative shadow-2xl rounded-sm overflow-hidden border border-white/10"
            style={{
              width: imageDimensions.width,
              height: imageDimensions.height,
              maxWidth: '95vw',
              maxHeight: '85vh',
            }}
          >
            {/* Background Screenshot */}
            <img
              src={imageUrl}
              alt="Screenshot"
              className="absolute inset-0 w-full h-full object-contain pointer-events-none"
            />

            {/* Interactive Annotation SVG Overlay */}
            <svg
              viewBox={`0 0 ${imageDimensions.width} ${imageDimensions.height}`}
              className="absolute inset-0 w-full h-full cursor-crosshair"
              onMouseDown={handleMouseDown}
              onMouseMove={handleMouseMove}
              onMouseUp={handleMouseUp}
            >
              {scene.strokes.map((s, idx) => renderStroke(s, `${s.id}-${idx}`))}
              {currentStroke && renderStroke(currentStroke, 'current')}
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
                    placeholder={isRu ? 'Введите текст...' : 'Type text...'}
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
    </div>
  );
};
