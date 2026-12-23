import type { Stroke, StrokePoint } from '../../services/canvas';

export type Point = Pick<StrokePoint, 'x' | 'y'>;

export function bounds(stroke: Stroke) {
  const [first] = stroke.points;
  if (stroke.tool === 'text') {
    const size = stroke.width * 5;
    const ctx = document.createElement('canvas').getContext('2d')!;
    ctx.font = `bold ${size}px sans-serif`;
    return { x: first.x, y: first.y - size, w: ctx.measureText(stroke.text ?? '').width, h: size * 1.2 };
  }
  let x = first.x,
    y = first.y,
    right = x,
    bottom = y;
  for (const p of stroke.points) {
    x = Math.min(x, p.x);
    y = Math.min(y, p.y);
    right = Math.max(right, p.x);
    bottom = Math.max(bottom, p.y);
  }
  return { x, y, w: right - x, h: bottom - y };
}

export function hit(stroke: Stroke, p: Point, margin: number) {
  const { x, y, w, h } = bounds(stroke);
  const tolerance = margin + stroke.width * (stroke.tool === 'marker' ? 1.5 : 0.5);
  if (p.x < x - tolerance || p.x > x + w + tolerance || p.y < y - tolerance || p.y > y + h + tolerance)
    return false;
  if (stroke.tool === 'crop' || stroke.tool === 'rect') {
    return (
      Math.min(Math.abs(p.x - x), Math.abs(p.x - x - w), Math.abs(p.y - y), Math.abs(p.y - y - h)) <=
      tolerance
    );
  }
  if (stroke.tool === 'ellipse' && w && h) {
    return (
      (Math.abs(Math.hypot(((p.x - x) * 2) / w - 1, ((p.y - y) * 2) / h - 1) - 1) * Math.min(w, h)) / 2 <=
      tolerance
    );
  }
  if (stroke.tool === 'text' || stroke.tool === 'blur' || stroke.tool === 'pixelate') return true;
  return stroke.points.some((b, i, points) => {
    const a = points[i - 1] ?? b;
    const dx = b.x - a.x,
      dy = b.y - a.y;
    const t = Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / (dx * dx + dy * dy || 1)));
    return Math.hypot(p.x - a.x - t * dx, p.y - a.y - t * dy) <= tolerance;
  });
}

export function move(stroke: Stroke, dx: number, dy: number): Stroke {
  return { ...stroke, points: stroke.points.map((p) => ({ ...p, x: p.x + dx, y: p.y + dy })) };
}

export function resize(stroke: Stroke, dx: number, dy: number, lock: boolean): Stroke {
  const { x, y, w, h } = bounds(stroke);
  let sx = w ? Math.max(1, w + dx) / w : 1;
  let sy = h ? Math.max(1, h + dy) / h : 1;
  if (lock || stroke.tool === 'text') sx = sy = Math.abs(sx - 1) > Math.abs(sy - 1) ? sx : sy;
  return {
    ...stroke,
    width: stroke.tool === 'text' ? stroke.width * sx : stroke.width,
    points: stroke.points.map((p) => ({ ...p, x: x + (p.x - x) * sx, y: y + (p.y - y) * sy })),
  };
}
