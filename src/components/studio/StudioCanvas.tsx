import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Maximize, Minus, Plus } from "lucide-react";
import { Button } from "@/components/ui/button";
import { packPixel } from "@/game/topography";
import {
  NEUTRAL, SEA_CELL, brushLine, brushRule, countryAnchors, deleteLandmass, fillRegion,
  type BrushMode, type CustomMapData,
} from "@/game/customMap";

export type Tool = "pan" | "country" | "fill" | "neutral" | "land" | "sea" | "deleteLand" | "capital" | "pick";

interface Props {
  map: CustomMapData;
  ground: Uint8Array;
  /** Bumped after undo/redo, colour or roster changes: full repaint. */
  revision: number;
  /** Bumped after each stroke: labels and markers refresh. */
  labelsRev: number;
  tool: Tool;
  brushSize: number;
  selected: number | null;
  landJoins: boolean;
  /** Alliance preview: members take the alliance colour and the borders between them disappear. */
  allied?: boolean | undefined;
  onStroke: (before: Map<number, number>) => void;
  onSelect: (idx: number | null) => void;
  onCapital: (country: number, cell: number) => void;
  onHint: (msg: string) => void;
}

const hex = (h: string): [number, number, number] => {
  const n = parseInt(h.replace("#", "").slice(0, 6), 16) || 0;
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
};
const MIN_K = 0.05, MAX_K = 40;
const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));

/** Editable map canvas: one pixel per map cell, wheel/pinch zoom around the pointer, painting tools. */
export function StudioCanvas(p: Props) {
  const { map, ground } = p;
  const wrapRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const imgRef = useRef<ImageData | null>(null);
  const bufRef = useRef<Uint32Array | null>(null);
  const colorsRef = useRef<[number, number, number][]>([]);
  const groupRef = useRef<Int16Array>(new Int16Array(0)); // country → alliance index (-1 none); colonies use the parent's
  const dirty = useRef<Set<number>>(new Set());
  const raf = useRef(0);
  const [view, setView] = useState({ k: 1, x: 0, y: 0 });
  const viewRef = useRef(view);
  viewRef.current = view;
  const [hover, setHover] = useState<{ x: number; y: number } | null>(null);
  const props = useRef(p);
  props.current = p;

  // ---- painting pixels ----
  const cellColor = useCallback((i: number): number => {
    const { cells, w, h } = map, v = cells[i], x = i % w, sel = props.current.selected;
    let edge = false, coast = false, landNear = false;
    const look = (k: number) => {
      const nv = cells[k];
      if (v === SEA_CELL) { if (nv !== SEA_CELL) landNear = true; return; }
      if (nv === SEA_CELL) coast = true;
      else if (nv !== v) { const g = groupRef.current; if (!(v >= 0 && nv >= 0 && (g[v] ?? -1) >= 0 && g[v] === g[nv])) edge = true; }
    };
    if (x > 0) look(i - 1);
    if (x < w - 1) look(i + 1);
    if (i >= w) look(i - w);
    if (i < (h - 1) * w) look(i + w);
    if (v === SEA_CELL) return landNear ? packPixel(118, 168, 204) : packPixel(70, 120, 168);
    let r = ground[i * 3], g = ground[i * 3 + 1], b = ground[i * 3 + 2];
    if (v >= 0) {
      const c = colorsRef.current[v] ?? [128, 128, 128];
      r = r * 0.4 + c[0] * 0.6; g = g * 0.4 + c[1] * 0.6; b = b * 0.4 + c[2] * 0.6;
      if (v === sel) { r = r * 0.85 + 38; g = g * 0.85 + 38; b = b * 0.85 + 38; }
    }
    if (edge) return v === sel && v >= 0 ? packPixel(255, 255, 255) : packPixel(r * 0.45, g * 0.45, b * 0.45);
    if (coast) return packPixel(r * 0.72, g * 0.72, b * 0.72);
    return packPixel(r, g, b);
  }, [map, ground]);

  const drawAll = useCallback(() => {
    const cv = canvasRef.current;
    if (!cv) return;
    const ctx = cv.getContext("2d");
    if (!ctx) return;
    if (!imgRef.current || imgRef.current.width !== map.w || imgRef.current.height !== map.h) {
      imgRef.current = ctx.createImageData(map.w, map.h);
      bufRef.current = new Uint32Array(imgRef.current.data.buffer);
    }
    const buf = bufRef.current!;
    for (let i = 0; i < buf.length; i++) buf[i] = cellColor(i);
    ctx.putImageData(imgRef.current, 0, 0);
    dirty.current.clear();
  }, [map, cellColor]);

  const flush = useCallback(() => {
    raf.current = 0;
    const cv = canvasRef.current, img = imgRef.current, buf = bufRef.current;
    if (!cv || !img || !buf || !dirty.current.size) return;
    let x0 = map.w, y0 = map.h, x1 = -1, y1 = -1;
    for (const i of dirty.current) {
      buf[i] = cellColor(i);
      const x = i % map.w, y = (i / map.w) | 0;
      if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y;
    }
    dirty.current.clear();
    cv.getContext("2d")?.putImageData(img, 0, 0, x0, y0, x1 - x0 + 1, y1 - y0 + 1);
  }, [map, cellColor]);

  const mark = useCallback((i: number) => {
    const d = dirty.current, w = map.w, n = map.cells.length;
    d.add(i);
    if (i % w > 0) d.add(i - 1);
    if (i % w < w - 1) d.add(i + 1);
    if (i >= w) d.add(i - w);
    if (i + w < n) d.add(i + w);
    if (!raf.current) raf.current = requestAnimationFrame(flush);
  }, [map, flush]);

  useEffect(() => {
    const al = p.allied ? map.alliances ?? [] : [];
    const own = (i: number) => al.findIndex((a) => a.members.includes(i));
    groupRef.current = Int16Array.from(map.countries, (c, i) => own(c.colonyOf !== undefined ? c.colonyOf : i));
    colorsRef.current = map.countries.map((c, i) => { const g = groupRef.current[i] ?? -1; return hex(g >= 0 ? al[g]!.color : c.color); });
    drawAll();
  }, [map, p.revision, p.selected, p.allied, drawAll]);
  useEffect(() => () => cancelAnimationFrame(raf.current), []);

  // ---- view ----
  const fit = useCallback(() => {
    const el = wrapRef.current;
    if (!el) return;
    const W = el.clientWidth, H = el.clientHeight, k = Math.min(W / map.w, H / map.h) * 0.98;
    setView({ k, x: (W - map.w * k) / 2, y: (H - map.h * k) / 2 });
  }, [map]);
  useEffect(() => { fit(); }, [fit]);
  useEffect(() => {
    const el = wrapRef.current;
    if (!el || typeof ResizeObserver === "undefined") return;
    let w = el.clientWidth, h = el.clientHeight;
    const ro = new ResizeObserver(() => {
      // Keep the map centre in place when the area resizes (side panel toggled, phone rotated).
      const nw = el.clientWidth, nh = el.clientHeight;
      if (nw === w && nh === h) return;
      setView((v) => ({ ...v, x: v.x + (nw - w) / 2, y: v.y + (nh - h) / 2 }));
      w = nw; h = nh;
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const zoomAt = useCallback((px: number, py: number, factor: number) => {
    setView((v) => {
      const k = clamp(v.k * factor, MIN_K, MAX_K), f = k / v.k;
      return { k, x: px - (px - v.x) * f, y: py - (py - v.y) * f };
    });
  }, []);

  useEffect(() => {
    const el = wrapRef.current;
    if (!el) return;
    const onWheel = (e: WheelEvent) => {
      e.preventDefault();
      const r = el.getBoundingClientRect();
      const dy = e.deltaY * (e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? 100 : 1);
      zoomAt(e.clientX - r.left, e.clientY - r.top, Math.exp(-dy * 0.0015));
    };
    el.addEventListener("wheel", onWheel, { passive: false });
    return () => el.removeEventListener("wheel", onWheel);
  }, [zoomAt]);

  // ---- pointer input ----
  const pointers = useRef(new Map<number, { x: number; y: number }>());
  const gesture = useRef<
    | { kind: "pan"; sx: number; sy: number; vx: number; vy: number; moved: boolean }
    | { kind: "paint"; last: { x: number; y: number }; rec: Map<number, number> }
    | { kind: "pinch"; d0: number; k0: number; cx: number; cy: number }
    | null
  >(null);

  const local = (e: { clientX: number; clientY: number }) => {
    const r = wrapRef.current!.getBoundingClientRect();
    return { x: e.clientX - r.left, y: e.clientY - r.top };
  };
  const toCell = (pt: { x: number; y: number }) => {
    const v = viewRef.current;
    return { x: (pt.x - v.x) / v.k, y: (pt.y - v.y) / v.k };
  };
  const cellAt = (c: { x: number; y: number }) => {
    const x = Math.floor(c.x), y = Math.floor(c.y);
    return x < 0 || y < 0 || x >= map.w || y >= map.h ? -1 : y * map.w + x;
  };

  const brushFn = (): ((v: number) => number | null) | null => {
    const { tool, selected, landJoins } = props.current;
    if (tool === "country") return selected === null ? null : brushRule("country", selected);
    const mode = tool as BrushMode;
    if (tool === "land") return brushRule(mode, landJoins && selected !== null ? selected : NEUTRAL);
    if (tool === "neutral" || tool === "sea") return brushRule(mode, 0);
    return null;
  };

  const paintSeg = (a: { x: number; y: number }, b: { x: number; y: number }, rec: Map<number, number>) => {
    const fn = brushFn();
    if (!fn) return;
    const r = Math.max(0.5, props.current.brushSize);
    brushLine(map.cells, map.w, map.h, a.x, a.y, b.x, b.y, r, fn, (i, before) => { if (!rec.has(i)) rec.set(i, before); mark(i); });
  };

  const clickTool = (c: { x: number; y: number }) => {
    const { tool, selected, onStroke, onSelect, onCapital, onHint } = props.current;
    const i = cellAt(c);
    if (i < 0) return;
    const v = map.cells[i];
    if (tool === "pick" || tool === "pan") { onSelect(v >= 0 ? v : null); return; }
    if (tool === "capital") {
      if (v < 0) { onHint("Place a capital on a country's land"); return; }
      onCapital(v, i); return;
    }
    const rec = new Map<number, number>();
    const record = (k: number, before: number) => { rec.set(k, before); };
    if (tool === "fill") {
      if (selected === null) { onHint("Select or create a country first"); return; }
      if (v === SEA_CELL) { onHint("Fill works on land — draw land first"); return; }
      fillRegion(map.cells, map.w, map.h, i, selected, record);
    } else if (tool === "deleteLand") {
      if (v === SEA_CELL) { onHint("Tap a landmass to sink it"); return; }
      deleteLandmass(map.cells, map.w, map.h, i, record);
    }
    if (rec.size) { if (rec.size > 20000) drawAll(); else for (const k of rec.keys()) mark(k); onStroke(rec); }
  };

  const onDown = (e: React.PointerEvent) => {
    e.currentTarget.setPointerCapture(e.pointerId);
    const pt = local(e);
    pointers.current.set(e.pointerId, pt);
    if (pointers.current.size === 2) {
      // A second finger turns any stroke into a pinch; keep what was painted.
      const g = gesture.current;
      if (g?.kind === "paint" && g.rec.size) props.current.onStroke(g.rec);
      const [a, b] = [...pointers.current.values()];
      const c = toCell({ x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 });
      gesture.current = { kind: "pinch", d0: Math.hypot(a.x - b.x, a.y - b.y) || 1, k0: viewRef.current.k, cx: c.x, cy: c.y };
      return;
    }
    if (pointers.current.size > 2) return;
    const { tool, selected, onHint } = props.current;
    if (e.button === 1 || e.button === 2 || tool === "pan" || tool === "pick" || tool === "capital" || tool === "fill" || tool === "deleteLand") {
      gesture.current = { kind: "pan", sx: pt.x, sy: pt.y, vx: viewRef.current.x, vy: viewRef.current.y, moved: false };
      return;
    }
    if (tool === "country" && selected === null) { onHint("Select or create a country to paint"); gesture.current = { kind: "pan", sx: pt.x, sy: pt.y, vx: viewRef.current.x, vy: viewRef.current.y, moved: false }; return; }
    const c = toCell(pt);
    const rec = new Map<number, number>();
    gesture.current = { kind: "paint", last: c, rec };
    paintSeg(c, c, rec);
  };

  const onMove = (e: React.PointerEvent) => {
    const pt = local(e);
    const c = toCell(pt);
    if (e.pointerType !== "touch") setHover(c);
    if (!pointers.current.has(e.pointerId)) return;
    pointers.current.set(e.pointerId, pt);
    const g = gesture.current;
    if (!g) return;
    if (g.kind === "pinch" && pointers.current.size >= 2) {
      const [a, b] = [...pointers.current.values()];
      const k = clamp(g.k0 * (Math.hypot(a.x - b.x, a.y - b.y) / g.d0), MIN_K, MAX_K);
      const mx = (a.x + b.x) / 2, my = (a.y + b.y) / 2;
      setView({ k, x: mx - g.cx * k, y: my - g.cy * k });
    } else if (g.kind === "pan") {
      if (Math.hypot(pt.x - g.sx, pt.y - g.sy) > 5) g.moved = true;
      if (g.moved) setView((v) => ({ ...v, x: g.vx + pt.x - g.sx, y: g.vy + pt.y - g.sy }));
    } else if (g.kind === "paint") {
      paintSeg(g.last, c, g.rec);
      g.last = c;
    }
  };

  const onUp = (e: React.PointerEvent) => {
    const g = gesture.current;
    pointers.current.delete(e.pointerId);
    if (g?.kind === "pinch") { if (pointers.current.size === 0) gesture.current = null; return; }
    if (pointers.current.size) return;
    gesture.current = null;
    if (!g) return;
    if (g.kind === "pan" && !g.moved && e.button === 0) clickTool(toCell(local(e)));
    if (g.kind === "paint" && g.rec.size) props.current.onStroke(g.rec);
  };

  // ---- labels & capitals ----
  const anchors = useMemo(() => countryAnchors(map), [map, p.labelsRev, p.revision]); // eslint-disable-line react-hooks/exhaustive-deps
  const k = view.k;
  const pixelated = k >= 2;

  return (
    <div ref={wrapRef} className="relative h-full w-full touch-none overflow-hidden bg-muted"
      style={{ cursor: p.tool === "pan" ? "grab" : p.tool === "pick" || p.tool === "capital" || p.tool === "fill" || p.tool === "deleteLand" ? "pointer" : "crosshair" }}
      onPointerDown={onDown} onPointerMove={onMove} onPointerUp={onUp} onPointerCancel={onUp}
      onPointerLeave={() => setHover(null)} onContextMenu={(e) => e.preventDefault()}>
      <div className="absolute left-0 top-0 origin-top-left" style={{ transform: `translate(${view.x}px, ${view.y}px) scale(${k})`, width: map.w, height: map.h }}>
        <canvas ref={canvasRef} width={map.w} height={map.h} className="block" style={{ imageRendering: pixelated ? "pixelated" : "auto" }} />
        <svg className="pointer-events-none absolute inset-0 overflow-visible" width={map.w} height={map.h} viewBox={`0 0 ${map.w} ${map.h}`}>
          {anchors.map((a, i) => {
            const c = map.countries[i];
            if (!c || a.cell < 0) return null;
            const fs = Math.max(2, Math.sqrt(a.count) * 0.22);
            if (fs * k < 8 && i !== p.selected) return null;
            const size = i === p.selected ? Math.max(fs, 12 / k) : fs;
            return (
              <text key={i} x={a.cell % map.w} y={Math.floor(a.cell / map.w)} fontSize={size} textAnchor="middle" dominantBaseline="middle"
                fill="#fff" stroke="rgba(0,0,0,.65)" strokeWidth={size * 0.18} paintOrder="stroke" fontWeight={600}>{c.name}</text>
            );
          })}
          {map.countries.map((c, i) => {
            if (c.capital === undefined || map.cells[c.capital] !== i) return null;
            const x = c.capital % map.w + 0.5, y = Math.floor(c.capital / map.w) + 0.5, r = (i === p.selected ? 7 : 4.5) / k;
            return <g key={`cap${i}`} transform={`translate(${x} ${y})`}>
              <circle r={r} fill={i === p.selected ? "#fff" : "#1b1b1b"} stroke={i === p.selected ? "#1b1b1b" : "#fff"} strokeWidth={1.2 / k} />
              <circle r={r * 0.4} fill={i === p.selected ? "#d1495b" : "#f5c542"} />
            </g>;
          })}
          {hover && ["country", "neutral", "land", "sea"].includes(p.tool) && (
            <circle cx={hover.x} cy={hover.y} r={Math.max(0.5, p.brushSize)} fill="none" stroke="#fff" strokeWidth={1.5 / k} strokeDasharray={`${4 / k} ${3 / k}`} />
          )}
        </svg>
      </div>
      <div className="hud-panel absolute bottom-2 right-2 flex flex-col p-0.5" onPointerDown={(e) => e.stopPropagation()}>
        <Button size="icon" variant="ghost" className="size-9" aria-label="Zoom in" onClick={() => { const el = wrapRef.current!; zoomAt(el.clientWidth / 2, el.clientHeight / 2, 1.5); }}><Plus /></Button>
        <Button size="icon" variant="ghost" className="size-9" aria-label="Zoom out" onClick={() => { const el = wrapRef.current!; zoomAt(el.clientWidth / 2, el.clientHeight / 2, 1 / 1.5); }}><Minus /></Button>
        <Button size="icon" variant="ghost" className="size-9" aria-label="Show whole map" onClick={fit}><Maximize /></Button>
      </div>
    </div>
  );
}
