"use client";

import { useEffect, useRef, useState } from "react";
import type * as Leaflet from "leaflet";
import type { Point } from "@/lib/model";
import type { Bounds } from "@/game/minimap";
import type { Graph } from "@/lib/graph";
import type { WaterPolygon } from "@/lib/water";
import { mapCoordinates } from "@/lib/mapCoordinates";
import "leaflet/dist/leaflet.css";

type Props = {
  origin: Point; bounds: Bounds; graph?: Graph; water?: WaterPolygon[]; areas?: Bounds[]; roads?: Point[][];
  start?: string; end?: string; car?: { x: number; z: number; heading: number } | null;
  pendingSpawn?: Point | null;
  onPick: (point: Point) => void;
};
const NO_WATER: WaterPolygon[] = [], NO_AREAS: Bounds[] = [], NO_ROADS: Point[][] = [];
const BASEMAP = process.env.NEXT_PUBLIC_BASEMAP_URL || "https://tile.openstreetmap.org/{z}/{x}/{y}.png";
const ATTRIBUTION = process.env.NEXT_PUBLIC_BASEMAP_ATTRIBUTION || '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors';

/** Interactive country-to-street overview. Only the current viewport's tiles are requested. */
export default function WorldMap({ origin, bounds, graph, water = NO_WATER, areas = NO_AREAS, roads = NO_ROADS, ...props }: Props) {
  const host = useRef<HTMLDivElement>(null), map = useRef<Leaflet.Map | null>(null);
  const latest = useRef(props); latest.current = props;
  const updateMarkers = useRef(() => {}), fit = useRef(() => {});
  const [message, setMessage] = useState("");

  useEffect(() => {
    let disposed = false, observer: ResizeObserver | undefined;
    void import("leaflet").then(L => {
      if (disposed || !host.current) return;
      const { latLng, point } = mapCoordinates(origin);
      const rectangle = (b: Bounds): Leaflet.LatLngBoundsExpression =>
        [latLng([b.minX, b.minZ]), latLng([b.maxX, b.maxZ])];
      const instance = L.map(host.current, {
        minZoom: 2, maxZoom: 19, zoomControl: false, attributionControl: true,
        worldCopyJump: true, maxBounds: [[-85, -540], [85, 540]]
      });
      map.current = instance;
      instance.attributionControl.setPrefix(false);
      instance.attributionControl.addAttribution('&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors');
      fit.current = () => instance.fitBounds(rectangle(bounds), { padding: [28, 28], maxZoom: 17 });
      fit.current();
      const tiles = L.tileLayer(BASEMAP, {
        attribution: ATTRIBUTION, minZoom: 2, maxZoom: 19, keepBuffer: 0,
        updateWhenIdle: true, updateWhenZooming: false, referrerPolicy: "strict-origin-when-cross-origin"
      }).addTo(instance);
      tiles.on("tileerror", () => {
        if (!disposed) setMessage("Background map unavailable. Loaded driving streets and route markers still work.");
      });
      const renderer = L.canvas({ padding: .2 }), detail = L.layerGroup().addTo(instance);
      for (const b of areas) L.rectangle(rectangle(b), {
        color: "#4b7c54", weight: 1, fillOpacity: .12, interactive: false, renderer
      }).addTo(detail);
      for (const { outer, holes } of water) L.polygon([outer, ...holes].map(ring => ring.map(latLng)), {
        color: "#93c3d4", weight: 0, fillOpacity: .65, interactive: false, renderer
      }).addTo(detail);
      const lines = graph ? graph.edges.filter(edge => edge.enabled && graph.component.has(edge.a) && graph.component.has(edge.b))
        .map(edge => [latLng(edge.p), latLng(edge.q)]) : roads.map(line => line.map(latLng));
      L.polyline(lines, { color: "#53776a", weight: 2, opacity: .7, interactive: false, renderer }).addTo(detail);
      if (graph) {
        L.rectangle(rectangle(bounds), {
          color: "#365d58", weight: 2, dashArray: "6 6", fill: false, interactive: false, renderer
        }).addTo(instance);
      }
      const markers = L.layerGroup().addTo(instance);
      updateMarkers.current = () => {
        markers.clearLayers();
        const { start, end, car, pendingSpawn } = latest.current;
        if (graph) for (const [id, label, colour] of [[start, "A", "#294f44"], [end, "B", "#b97400"]]) {
          const position = label === "A" && pendingSpawn ? pendingSpawn : id && graph.nodes.get(id);
          if (!position) continue;
          L.marker(latLng(position), { keyboard: false, interactive: false, icon: L.divIcon({
            className: "route-map-pin", html: `<span style="background:${colour}">${label}</span>`, iconSize: [28, 28], iconAnchor: [14, 14]
          }) }).addTo(markers);
        }
        if (car) L.marker(latLng([car.x, car.z]), { keyboard: false, interactive: false, icon: L.divIcon({
          className: "route-map-car", html: `<span style="transform:rotate(${-car.heading * 180 / Math.PI}deg)">▼</span>`,
          iconSize: [24, 24], iconAnchor: [12, 12]
        }) }).addTo(markers);
      };
      updateMarkers.current();
      const detailLevel = () => {
        if (instance.getZoom() < 10) instance.removeLayer(detail); else detail.addTo(instance);
      };
      detailLevel(); instance.on("zoomend", detailLevel);
      instance.on("click", event => latest.current.onPick(point(event.latlng.lat, event.latlng.wrap().lng)));
      instance.on("keydown", event => {
        if (event.originalEvent.key === "0") { event.originalEvent.preventDefault(); fit.current(); }
      });
      L.control.scale({ imperial: false }).addTo(instance);
      observer = new ResizeObserver(() => instance.invalidateSize({ pan: false }));
      observer.observe(host.current);
      host.current.focus();
    }).catch(error => {
      console.error("Interactive map initialization failed", error);
      if (!disposed) setMessage("The interactive map could not start. Close it and try again.");
    });
    return () => {
      disposed = true; observer?.disconnect(); map.current?.remove(); map.current = null;
      updateMarkers.current = () => {}; fit.current = () => {};
    };
  }, [origin, bounds, graph, water, areas, roads]);
  useEffect(() => { updateMarkers.current(); }, [props.start, props.end, props.car, props.pendingSpawn]);

  return <div className="map-view">
    <div ref={host} className="interactive-map" tabIndex={0} role="application"
      aria-label="World map. Drag to pan, scroll or pinch to zoom from streets to countries. Click to select a place. 0 returns to the driving area." />
    <div className="map-zoom" role="group" aria-label="Map zoom">
      <button type="button" onClick={() => map.current?.zoomIn()} aria-label="Zoom in">+</button>
      <button type="button" onClick={() => map.current?.zoomOut()} aria-label="Zoom out">−</button>
      <button type="button" onClick={() => fit.current()} aria-label="Show the driving area">⤢</button>
    </div>
    {message && <p className="map-background-notice" role="status">{message}</p>}
  </div>;
}
