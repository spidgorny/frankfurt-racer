"use client";

import { RefObject, useEffect, useRef, useState } from "react";
import WorldMap from "@/components/WorldMap";
import { MIN_PICKED_GAP, Graph, distance, nearestNode } from "@/lib/graph";
import { Point } from "@/lib/model";
import { WaterPolygon } from "@/lib/water";

type Props = {
  graph: Graph; origin: Point; water: WaterPolygon[]; start: string; end: string;
  car: { x: number; z: number; heading: number } | null;
  nickname: string; nicknameError: string; onNickname: (value: string) => void;
  // Lets Enter and the gamepad start the race from outside the dialog.
  confirmRef: RefObject<() => void>;
  onConfirm: (start: string, end: string) => void; onClose: () => void;
};
const streetAt = (graph: Graph, id: string) =>
  graph.edges.find(e => e.enabled && (e.a === id || e.b === id) && e.name !== "Unnamed street")?.name ?? "Unnamed street";

export default function MapPicker({ graph, origin, water, start, end, car, nickname, nicknameError, onNickname, confirmRef, onConfirm, onClose }: Props) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [points, setPoints] = useState({ start, end }), [placing, setPlacing] = useState<"start" | "end">("start");
  const [message, setMessage] = useState("");
  const apart = distance(graph.nodes.get(points.start)!, graph.nodes.get(points.end)!);

  useEffect(() => {
    const element = dialog.current!;
    element.showModal();
    return () => element.close();
  }, []);

  function confirm() {
    if (apart < MIN_PICKED_GAP) { setMessage(`Pick a destination at least ${MIN_PICKED_GAP} m from the start.`); return; }
    onConfirm(points.start, points.end);
  }
  useEffect(() => { confirmRef.current = confirm; });

  const pick = (point: Point) => {
    const node = nearestNode(graph, point, 150);
    if (!node) { setMessage("No loaded driving street there. Zoom into the dashed driving area, or choose another city from the home screen."); return; }
    setMessage(""); setPoints(previous => ({ ...previous, [placing]: node }));
    if (placing === "start") setPlacing("end");
  };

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
    <WorldMap origin={origin} bounds={graph.bounds} graph={graph} water={water} start={points.start} end={points.end} car={car} onPick={pick} />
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
