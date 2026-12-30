"use client";

import { useEffect, useRef, useState } from "react";
import WorldMap from "@/components/WorldMap";
import { Bounds } from "@/game/minimap";
import { Point } from "@/lib/model";
import type { Highways } from "@/lib/region";
import { tileBounds } from "@/lib/tiles";
import { assetPath } from "@/lib/runtime";
import { mapCoordinates } from "@/lib/mapCoordinates";

type Data = { region: Highways; bounds: Bounds; quick: Bounds[]; roads: Point[][] };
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
  return { region, bounds, quick, roads: region.roads.map(road => road.nodes.map(id => region.nodes[id])) };
}

/** An overview of the whole region: click anywhere to drive there. */
export default function RegionPicker({ onPick, onClose }: Props) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [data, setData] = useState<Data | null>(null), [failed, setFailed] = useState(false);

  useEffect(() => {
    const controller = new AbortController();
    loadData(controller.signal).then(setData).catch(() => { if (!controller.signal.aborted) setFailed(true); });
    return () => controller.abort();
  }, []);

  useEffect(() => {
    const element = dialog.current!;
    element.showModal();
    return () => element.close();
  }, []);

  // Strict mode's effect cleanup closes and reopens the dialog; ignore that stale close event.
  return <dialog ref={dialog} className="map-picker" aria-label="Pick a place to drive" onClose={() => { if (!dialog.current?.open) onClose(); }}>
    <header>
      <strong>Where do you want to drive?</strong>
      <button type="button" className="map-close" onClick={onClose} aria-label="Close map">×</button>
    </header>
    {data ? <WorldMap origin={data.region.origin} bounds={data.bounds} areas={data.quick} water={data.region.water} roads={data.roads}
      onPick={point => { const [lat, lon] = mapCoordinates(data.region.origin).latLng(point); onPick(lat, lon); }} />
      : <div className="map-view" />}
    <footer>
      <p role="status">{failed ? "The region map is unavailable. Search for a city instead." : !data ? "Loading the region map…"
        : "Click anywhere to drive there. Green areas load in seconds; elsewhere the first visit can take a few minutes."}</p>
    </footer>
  </dialog>;
}
