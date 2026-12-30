"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { useMapGestures } from "@/components/useMapGestures";
import { Bounds, MapView, boundsView, fitScale, moveBounds } from "@/game/minimap";
import { Point } from "@/lib/model";
import type { Highways } from "@/lib/region";
import { tileBounds } from "@/lib/tiles";
import { assetPath } from "@/lib/runtime";

type Data = { region: Highways; bounds: Bounds; quick: Bounds[] };
type Props = { onPick: (lat: number, lon: number) => void; onClose: () => void };

async function loadData(signal: AbortSignal): Promise<Data> {
  const json = async <T,>(url: `/${string}`) => {
    const response = await fetch(assetPath(url), { signal });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    return await response.json() as T;
  };
  const [region, areas] = await Promise.all([
    json<Highways>("/data/highways.json"),
    json<[number, number, string][]>("/data/areas.json").catch(() => [])
  ]);
  const [lon0, lat0] = region.origin, east = 111320 * Math.cos(lat0 * Math.PI / 180);
  const at = (lon: number, lat: number): Point => [(lon - lon0) * east, (lat0 - lat) * 111320];
  const bounds = { minX: Infinity, minZ: Infinity, maxX: -Infinity, maxZ: -Infinity };
  for (const [x, z] of Object.values(region.nodes)) {
    bounds.minX = Math.min(bounds.minX, x); bounds.maxX = Math.max(bounds.maxX, x);
    bounds.minZ = Math.min(bounds.minZ, z); bounds.maxZ = Math.max(bounds.maxZ, z);
  }
  // The imported tiles around each spawn point, which load in seconds.
  const quick = areas.map(([x, y]) => {
    const [west, , , north] = tileBounds(x - 1, y - 1), [, south, right] = tileBounds(x, y);
    const [minX, minZ] = at(west, north), [maxX, maxZ] = at(right, south);
    return { minX, minZ, maxX, maxZ };
  });
  return { region, bounds, quick };
}

/** An overview of the whole region: click anywhere to drive there. */
export default function RegionPicker({ onPick, onClose }: Props) {
  const dialog = useRef<HTMLDialogElement>(null), canvas = useRef<HTMLCanvasElement>(null);
  const view = useRef<MapView | null>(null), frame = useRef(0), redraw = useRef(() => {});
  const [data, setData] = useState<Data | null>(null), [failed, setFailed] = useState(false);

  useEffect(() => {
    const controller = new AbortController();
    loadData(controller.signal).then(setData).catch(() => { if (!controller.signal.aborted) setFailed(true); });
    return () => controller.abort();
  }, []);

  const draw = useCallback(() => {
    const element = canvas.current, ctx = element?.getContext("2d");
    if (!element || !ctx || !data) return;
    const ratio = window.devicePixelRatio || 1, width = element.clientWidth, height = element.clientHeight;
    element.width = width * ratio; element.height = height * ratio;
    ctx.setTransform(ratio, 0, 0, ratio, 0, 0);
    const { region, bounds, quick } = data, seen = view.current ??= boundsView(bounds);
    const scale = fitScale(bounds, width, height) * seen.zoom;
    const x = (n: number) => width / 2 + (n - seen.x) * scale;
    const z = (n: number) => height / 2 + (n - seen.z) * scale;
    ctx.fillStyle = "#d3e2c8";
    for (const a of quick) ctx.fillRect(x(a.minX), z(a.minZ), (a.maxX - a.minX) * scale + .5, (a.maxZ - a.minZ) * scale + .5);
    ctx.fillStyle = "#93c3d4";
    for (const { outer, holes } of region.water) {
      ctx.beginPath();
      for (const ring of [outer, ...holes]) ring.forEach(([a, b], i) => i ? ctx.lineTo(x(a), z(b)) : ctx.moveTo(x(a), z(b)));
      ctx.fill("evenodd");
    }
    ctx.strokeStyle = "#8da69d"; ctx.lineWidth = Math.max(.7, Math.min(5, scale * 25)); ctx.lineCap = "round";
    ctx.beginPath();
    for (const road of region.roads) road.nodes.forEach((id, i) => {
      const [a, b] = region.nodes[id];
      if (i) ctx.lineTo(x(a), z(b)); else ctx.moveTo(x(a), z(b));
    });
    ctx.stroke();
    ctx.font = "700 11px system-ui, sans-serif"; ctx.textAlign = "center"; ctx.textBaseline = "middle";
    ctx.lineJoin = "round"; ctx.lineWidth = 3; ctx.strokeStyle = "#f4f6ef"; ctx.fillStyle = "#1d3532";
    const placed: Point[] = [];
    for (const [name, px, pz] of [...region.places].sort((a, b) => b[3] - a[3])) {
      const a = x(px), b = z(pz);
      if (a < 20 || a > width - 20 || b < 8 || b > height - 8 || placed.some(([c, d]) => Math.abs(a - c) < 70 && Math.abs(b - d) < 16)) continue;
      placed.push([a, b]); ctx.strokeText(name, a, b); ctx.fillText(name, a, b);
    }
  }, [data]);

  const move = useCallback((factor: number, px?: number, pz?: number, dx?: number, dz?: number) => {
    const element = canvas.current!;
    if (!data || !view.current) return;
    view.current = moveBounds(data.bounds, element.clientWidth, element.clientHeight, view.current, factor, px, pz, dx, dz);
    frame.current ||= requestAnimationFrame(() => { frame.current = 0; redraw.current(); });
  }, [data]);

  const gestures = useMapGestures(canvas, move, ([px, pz]) => {
    const element = canvas.current!, seen = view.current;
    if (!data || !seen) return;
    const scale = fitScale(data.bounds, element.clientWidth, element.clientHeight) * seen.zoom;
    const x = (px - element.clientWidth / 2) / scale + seen.x, z = (pz - element.clientHeight / 2) / scale + seen.z;
    const [lon0, lat0] = data.region.origin;
    onPick(lat0 - z / 111320, lon0 + x / (111320 * Math.cos(lat0 * Math.PI / 180)));
  });

  useEffect(() => {
    const element = dialog.current!;
    element.showModal(); canvas.current!.focus();
    return () => element.close();
  }, []);
  useEffect(() => {
    redraw.current = draw; draw();
    const observer = new ResizeObserver(draw);
    observer.observe(canvas.current!);
    return () => { observer.disconnect(); cancelAnimationFrame(frame.current); frame.current = 0; };
  }, [draw]);

  // Strict mode's effect cleanup closes and reopens the dialog; ignore that stale close event.
  return <dialog ref={dialog} className="map-picker" aria-label="Pick a place to drive" onClose={() => { if (!dialog.current?.open) onClose(); }}>
    <header>
      <strong>Where do you want to drive?</strong>
      <button type="button" className="map-close" onClick={onClose} aria-label="Close map">×</button>
    </header>
    <div className="map-view">
      <canvas ref={canvas} tabIndex={0} {...gestures}
        aria-label="Map of greater Frankfurt. Click to drive there. Plus and minus zoom, arrow keys pan, 0 shows the whole region." />
      <div className="map-zoom" role="group" aria-label="Map zoom">
        <button type="button" onClick={() => move(1.6)} aria-label="Zoom in">+</button>
        <button type="button" onClick={() => move(1 / 1.6)} aria-label="Zoom out">−</button>
        <button type="button" onClick={() => move(0)} aria-label="Show the whole region">⤢</button>
      </div>
    </div>
    <footer>
      <p role="status">{failed ? "The region map is unavailable. Search for a city instead." : !data ? "Loading the region map…"
        : "Click anywhere to drive there. Green areas load in seconds; elsewhere the first visit can take a few minutes."}</p>
    </footer>
  </dialog>;
}
