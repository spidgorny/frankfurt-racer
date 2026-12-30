"use client";

import { RefObject, useCallback, useEffect, useRef, useState } from "react";
import { useMapGestures } from "@/components/useMapGestures";
import { MIN_PICKED_GAP, Graph, distance, nearestNode } from "@/lib/graph";
import { Point } from "@/lib/model";
import { WaterPolygon } from "@/lib/water";
import { MapView, drawPickerMap, fullView, moveView } from "@/game/minimap";

type Props = {
  graph: Graph; water: WaterPolygon[]; start: string; end: string;
  car: { x: number; z: number; heading: number } | null;
  nickname: string; nicknameError: string; onNickname: (value: string) => void;
  // Lets Enter and the gamepad start the race from outside the dialog.
  confirmRef: RefObject<() => void>;
  onConfirm: (start: string, end: string) => void; onClose: () => void;
};
const streetAt = (graph: Graph, id: string) =>
  graph.edges.find(e => e.enabled && (e.a === id || e.b === id) && e.name !== "Unnamed street")?.name ?? "Unnamed street";

export default function MapPicker({ graph, water, start, end, car, nickname, nicknameError, onNickname, confirmRef, onConfirm, onClose }: Props) {
  const dialog = useRef<HTMLDialogElement>(null), canvas = useRef<HTMLCanvasElement>(null);
  const toMap = useRef<((x: number, z: number) => Point) | null>(null);
  const [points, setPoints] = useState({ start, end }), [placing, setPlacing] = useState<"start" | "end">("start");
  const [message, setMessage] = useState("");
  const view = useRef<MapView>(fullView(graph)), frame = useRef(0), redraw = useRef(() => {});
  const apart = distance(graph.nodes.get(points.start)!, graph.nodes.get(points.end)!);

  const draw = useCallback(() => {
    const element = canvas.current, ctx = element?.getContext("2d");
    if (!element || !ctx) return;
    const ratio = window.devicePixelRatio || 1, width = element.clientWidth, height = element.clientHeight;
    element.width = width * ratio; element.height = height * ratio;
    ctx.setTransform(ratio, 0, 0, ratio, 0, 0);
    toMap.current = drawPickerMap(ctx, width, height, graph, water, points.start, points.end, car, view.current);
  }, [graph, water, car, points]);

  // Zoom about a canvas pixel (the middle by default) and drag, redrawing at most once a frame.
  const move = useCallback((factor: number, px?: number, pz?: number, dx = 0, dz = 0) => {
    const element = canvas.current!;
    view.current = moveView(graph, element.clientWidth, element.clientHeight, view.current, factor, px, pz, dx, dz);
    frame.current ||= requestAnimationFrame(() => { frame.current = 0; redraw.current(); });
  }, [graph]);
  useEffect(() => { redraw.current = draw; }, [draw]);
  useEffect(() => () => { cancelAnimationFrame(frame.current); frame.current = 0; }, []);

  useEffect(() => {
    const element = dialog.current!;
    element.showModal(); canvas.current!.focus();
    return () => element.close();
  }, []);
  useEffect(() => {
    draw();
    const observer = new ResizeObserver(draw);
    observer.observe(canvas.current!);
    return () => observer.disconnect();
  }, [draw]);

  function confirm() {
    if (apart < MIN_PICKED_GAP) { setMessage(`Pick a destination at least ${MIN_PICKED_GAP} m from the start.`); return; }
    onConfirm(points.start, points.end);
  }
  useEffect(() => { confirmRef.current = confirm; });

  const gestures = useMapGestures(canvas, move, ([px, pz]) => {
    const point = toMap.current?.(px, pz);
    const node = point && nearestNode(graph, point, 150);
    if (!node) { setMessage("No drivable street there. Click closer to a road."); return; }
    setMessage(""); setPoints(previous => ({ ...previous, [placing]: node }));
    if (placing === "start") setPlacing("end");
  });

  // Strict mode's effect cleanup closes and reopens the dialog; ignore that stale close event.
  return <dialog ref={dialog} className="map-picker" aria-label="Pick your start and destination" onClose={() => { if (!dialog.current?.open) onClose(); }}
    onKeyDown={e => {
      if (e.key !== "Enter" || (e.target as HTMLElement).classList.contains("map-close")) return;
      e.preventDefault(); if (!e.repeat) confirm();
    }}>
    <header>
      <div className="map-choice" role="group" aria-label="What the next click places">
        {(["start", "end"] as const).map(value => <button key={value} type="button" aria-pressed={placing === value} onClick={() => setPlacing(value)}>
          <b className={value}>{value === "start" ? "A" : "B"}</b>
          <span><small>{value === "start" ? "SPAWN" : "DESTINATION"}</small>{streetAt(graph, points[value])}</span>
        </button>)}
      </div>
      <button type="button" className="map-close" onClick={onClose} aria-label="Close map">×</button>
    </header>
    <div className="map-view">
      <canvas ref={canvas} tabIndex={0} {...gestures}
        aria-label="City map. Drag to pan, scroll or pinch to zoom. Click to place the selected point. Plus and minus zoom, arrow keys pan, 0 shows the whole city." />
      <div className="map-zoom" role="group" aria-label="Map zoom">
        <button type="button" onClick={() => move(1.6)} aria-label="Zoom in">+</button>
        <button type="button" onClick={() => move(1 / 1.6)} aria-label="Zoom out">−</button>
        <button type="button" onClick={() => move(0)} aria-label="Show the whole city">⤢</button>
      </div>
    </div>
    <footer>
      <p role="status">{message || `Drag to pan · scroll or pinch to zoom. Click to place your ${placing === "start" ? "spawn point" : "destination"}. ${(apart / 1000).toFixed(2)} km apart.`}</p>
      <label>Your driver name
        <input className="nickname" value={nickname} maxLength={20} autoComplete="nickname" placeholder="Choose a nickname"
          onChange={e => onNickname(e.target.value)} aria-invalid={!!nicknameError} />
      </label>
      {nicknameError && <p className="field-error">{nicknameError}</p>}
      <button type="button" className="start-button" onClick={confirm}><span>Race this route</span><span><kbd>Enter</kbd></span></button>
    </footer>
  </dialog>;
}
