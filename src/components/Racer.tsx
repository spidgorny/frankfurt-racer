"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { CITIES, Challenge, MODES, Mode, RULES, STEP, Snapshot, snapshotSchema } from "@/lib/model";
import { CoverageError, Graph, buildGraph, customChallenge, distance, generateChallenge } from "@/lib/graph";
import MapPicker from "@/components/MapPicker";
import RegionPicker from "@/components/RegionPicker";
import { prepareBuildings } from "@/lib/buildings";
import { TramFile, prepareRoutes, tramPlatforms } from "@/lib/trams";
import { Life, boxDistance, createTraffic, lifeBoxes, pushOut } from "@/lib/traffic";
import { Car, Controls, SURFACES, createCar, recoverCar, stepCar, targetNode } from "@/lib/driving";
import { fetchLod2 } from "@/lib/lod2";
import { Area, areaAt, areaId, parseAreaId } from "@/lib/areas";
import { mapCoordinates } from "@/lib/mapCoordinates";
import { prepareSpawn } from "@/lib/spawn";
import { CityDetails, NO_DETAILS, createScene } from "@/game/scene";
import { drawMinimap, drawRegionMap } from "@/game/minimap";
import { loadRegion } from "@/game/loadRegion";
import { createAudio } from "@/game/audio";
import { STATIC_SITE, assetPath } from "@/lib/runtime";
import { Highways, Rect, cityRects, rectGap } from "@/lib/region";
type Region = { graph: Graph; rects: Rect[]; region: { places: Highways["places"] } };

type World = { data: Snapshot; graph: Graph; challenge: Challenge; buildings: ReturnType<typeof prepareBuildings>; details: CityDetails };
type Score = { nickname: string; durationMs: number; challengeId?: string; verified?: boolean };
type SearchResult = { name: string; country: string; city: string | null; lat: number; lon: number };
type Button = "throttle" | "brake" | "left" | "right" | "handbrake";
const emptyControls = (): Controls => ({ throttle: false, brake: false, left: false, right: false, handbrake: false });
const NEXT_ROUTE_DELAY = 8000;
const randomSeed = () => crypto.getRandomValues(new Uint32Array(1))[0];
const challengeParams = (city: string, c: Challenge) => new URLSearchParams({ city, seed: String(c.seed), snapshot: c.snapshot,
  rules: c.rules, ...(c.mode ? { mode: c.mode } : {}), ...(c.custom ? { from: c.start, to: c.end } : {}) });
function isAddressOf(search: string, city: string, c: Challenge) {
  const address = new URLSearchParams(search), wanted = challengeParams(city, c);
  if (!address.has("seed") && !address.has("from")) return false;
  return (address.get("city") || "frankfurt") === city &&
    ["seed", "mode", "from", "to"].every(key => !address.has(key) || address.get(key) === wanted.get(key));
}
// Standard mapping: left stick steers, triggers are the pedals, A is the handbrake, Start races.
function readGamepad(keys: Controls) {
  const pad = navigator.getGamepads?.().find(p => p?.connected && p.mapping === "standard");
  if (!pad) return { input: keys, start: false };
  const stick = pad.axes[0] ?? 0;
  return {
    input: { ...keys, steerAxis: Math.abs(stick) > .08 ? -stick : 0, gas: pad.buttons[7]?.value, stop: pad.buttons[6]?.value,
      handbrake: keys.handbrake || !!pad.buttons[0]?.pressed },
    start: !!pad.buttons[9]?.pressed
  };
}
export const timeLabel = (ms: number) => `${Math.floor(ms / 60000).toString().padStart(2, "0")}:${((ms % 60000) / 1000).toFixed(2).padStart(5, "0")}`;
async function request<T>(url: `/${string}`, body?: unknown, signal?: AbortSignal): Promise<T> {
  const res = await fetch(assetPath(url), {
    ...(body ? { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) } : {}),
    signal: signal ?? AbortSignal.timeout(8000), cache: "no-store"
  });
  const value = await res.json();
  if (!res.ok) throw new Error(value.error || "The server could not complete this request.");
  return value;
}

export default function Racer() {
  const host = useRef<HTMLDivElement>(null), map = useRef<HTMLCanvasElement>(null);
  const region = useRef<Region | null>(null);
  const car = useRef<Car | null>(null), controls = useRef(emptyControls()), token = useRef<string | null>(null);
  const recoveries = useRef(0), submitted = useRef(false), starting = useRef(false);
  const boardSequence = useRef(0), activeChallenge = useRef("");
  const loaded = useRef<Omit<World, "challenge"> | null>(null), actions = useRef({ enter: () => {}, next: () => {} });
  const startRef = useRef(async () => {});
  const obstacles = useRef<(p: [number, number], y: number) => boolean>(() => false);
  // Seconds since the race began; traffic and trams run on this clock so they are the same for everyone.
  const raceTime = useRef(0);
  const [elevation, setElevation] = useState<boolean | null>(null);
  const [world, setWorld] = useState<World | null>(null), [city, setCity] = useState("frankfurt");
  const [mode, setMode] = useState<Mode | undefined>(undefined);
  const [seed, setSeed] = useState(20261228), [initialized, setInitialized] = useState(false);
  const expectedVersion = useRef<string | null>(null);
  const [error, setError] = useState(""), [loading, setLoading] = useState(true);
  const [nickname, setNickname] = useState(""), [nickError, setNickError] = useState("");
  const [phase, setPhase] = useState<Car["phase"]>("ready"), [hud, setHud] = useState({ speed: 0, elapsed: 0, remaining: 0, street: "", town: "", bearing: 0, drifting: false, gear: "D", surface: "", alert: "", checkpoint: 0 });
  const [preparing, setPreparing] = useState(false), [scoreMessage, setScoreMessage] = useState("");
  const [scores, setScores] = useState<Score[]>([]), [boardMessage, setBoardMessage] = useState("Connecting to leaderboard…");
  const [localScores, setLocalScores] = useState<Score[]>([]), [offlineReady, setOfflineReady] = useState(false);
  const [cityPicker, setCityPicker] = useState(false), [query, setQuery] = useState("");
  const [regionOpen, setRegionOpen] = useState(false);
  const [searchResults, setSearchResults] = useState<SearchResult[]>([]), [searchMessage, setSearchMessage] = useState("");
  const [canImport, setCanImport] = useState(false), [importing, setImporting] = useState(false);
  const [quality, setQuality] = useState<"auto" | "low" | "high">("auto"), qualityRef = useRef(quality);
  const [showBoard, setShowBoard] = useState(false), [notice, setNotice] = useState("");
  const [online, setOnline] = useState(true);
  const audio = useRef<ReturnType<typeof createAudio> | null>(null);
  const [muted, setMuted] = useState(false);
  const [picked, setPicked] = useState<{ start: string; end: string } | null>(null);
  const [mapOpen, setMapOpen] = useState(false), mapOpenRef = useRef(false);
  const confirmMap = useRef(() => {}), autoStart = useRef(false);
  // The area drawn at random for a plain visit; it stays out of the address so a reload draws again.
  const randomArea = useRef<string | null>(null);
  useEffect(() => { mapOpenRef.current = mapOpen; if (mapOpen) controls.current = emptyControls(); }, [mapOpen]);

  useEffect(() => {
    const sound = createAudio(setNotice); audio.current = sound;
    try {
      const silent = localStorage.getItem("racer-muted") === "true";
      setMuted(silent); sound.setMuted(silent);
    } catch { setNotice("Sound preference cannot be saved on this browser."); }
    const unlock = () => sound.unlock();
    const silence = () => { if (car.current) sound.update(car.current, true); };
    window.addEventListener("pointerdown", unlock); window.addEventListener("keydown", unlock);
    window.addEventListener("blur", silence); document.addEventListener("visibilitychange", silence);
    return () => {
      window.removeEventListener("pointerdown", unlock); window.removeEventListener("keydown", unlock);
      window.removeEventListener("blur", silence); document.removeEventListener("visibilitychange", silence);
      sound.dispose(); audio.current = null;
    };
  }, []);
  function toggleSound() {
    const next = !muted; setMuted(next); audio.current?.setMuted(next);
    if (!next) audio.current?.unlock();
    try { localStorage.setItem("racer-muted", String(next)); }
    catch { setNotice("Sound preference cannot be saved on this browser."); }
  }

  useEffect(() => {
    const params = new URLSearchParams(location.search);
    const chosenCity = params.get("city") || "frankfurt", rawSeed = params.get("seed");
    if (STATIC_SITE && !CITIES.some(c => c.id === chosenCity)) {
      setError("This static edition supports bundled cities only. Open the home page to drive Frankfurt.");
      setLoading(false); return;
    }
    const chosenSeed = rawSeed === null ? randomSeed() : Number(rawSeed);
    const remoteCity = /^city-[a-f0-9]{12}$/.test(chosenCity) && params.get("snapshot")?.startsWith(`${chosenCity}-v1-`);
    if ((!CITIES.some(c => c.id === chosenCity) && !parseAreaId(chosenCity) && !remoteCity) || !Number.isInteger(chosenSeed) || chosenSeed < 0 || chosenSeed > 4294967295 ||
      (params.has("rules") && params.get("rules") !== RULES)) {
      setError("This challenge URL has an unsupported city, seed, or rules version. Open / to start a new challenge.");
      setLoading(false); return;
    }
    expectedVersion.current = params.get("snapshot");
    const chosenMode = params.get("mode");
    if (chosenMode === "tour" || chosenMode === "chargers") setMode(chosenMode);
    const from = params.get("from"), to = params.get("to");
    if (from && to && /^\d{1,20}$/.test(from) && /^\d{1,20}$/.test(to)) setPicked({ start: from, end: to });
    setSeed(chosenSeed);
    let cancelled = false;
    // A plain visit starts somewhere new in Greater Frankfurt; links keep their place.
    if (STATIC_SITE || ["city", "seed", "from"].some(key => params.has(key))) { setCity(chosenCity); setInitialized(true); }
    else fetch(assetPath("/data/areas.json"), { signal: AbortSignal.timeout(8000) })
      .then(response => response.json() as Promise<[number, number, string][]>)
      .then(areas => {
        const [x, y] = areas[randomSeed() % areas.length];
        randomArea.current = areaId(x, y);
        if (!cancelled) { setCity(randomArea.current); setInitialized(true); }
      })
      .catch(() => { if (!cancelled) setInitialized(true); });
    if (!STATIC_SITE) request<{ cityImports: boolean }>("/api/cities").then(status => setCanImport(status.cityImports))
      .catch(() => setSearchMessage("City import service unavailable. Bundled cities still work."));
    try { setNickname(localStorage.getItem("racer-nickname") || ""); }
    catch { setNotice("Browser storage is disabled. Local scores cannot survive a reload."); }
    const connection = () => setOnline(navigator.onLine);
    connection(); window.addEventListener("online", connection); window.addEventListener("offline", connection);
    if ("serviceWorker" in navigator && process.env.NODE_ENV === "production") {
      navigator.serviceWorker.register(assetPath("/sw.js")).then(async registration => {
        await navigator.serviceWorker.ready;
        const worker = registration.active || navigator.serviceWorker.controller;
        worker?.postMessage({ type: "STATUS" });
      }).catch(() => setNotice("Offline installation failed. Keep this page open or reconnect before reloading."));
    }
    const message = (event: MessageEvent) => { if (event.data?.type === "OFFLINE_READY") setOfflineReady(true); };
    navigator.serviceWorker?.addEventListener("message", message);
    return () => {
      cancelled = true;
      window.removeEventListener("online", connection); window.removeEventListener("offline", connection);
      navigator.serviceWorker?.removeEventListener("message", message);
    };
  }, []);

  useEffect(() => { qualityRef.current = quality; }, [quality]);
  useEffect(() => {
    if (!initialized) return;
    const controller = new AbortController();
    setLoading(true); setError(""); setWorld(null); setPhase("ready"); controls.current = emptyControls();
    const area = parseAreaId(city);
    const url: `/${string}` = area ? `/api/areas/${area.join("/")}`
      : city.startsWith("city-") ? `/api/snapshots/${expectedVersion.current}` : `/data/${city}.json`;
    const cached = loaded.current;
    const prepared = cached && cached.data.city === city && cached.data.version === expectedVersion.current
      ? Promise.resolve(cached)
      : fetch(assetPath(url), { signal: controller.signal }).then(async response => {
        if (!response.ok) throw new Error(area ? "This map area could not be loaded. Try again shortly or pick another city."
          : "This city snapshot is unavailable. Reconnect or select Frankfurt.");
        const body = await response.json();
        const data = snapshotSchema.parse(area ? body.snapshot : body);
        if (data.city !== city) throw new Error("The returned snapshot does not match the requested city.");
        if (expectedVersion.current && expectedVersion.current !== data.version)
          throw new Error("This shared challenge uses an unavailable snapshot. Its score cannot be compared. Open / to use the current snapshot.");
        const buildings = prepareBuildings(data);
        // Map details are decoration for bundled cities; play on without them if unavailable.
        const details: CityDetails = area ? { ...NO_DETAILS, ...body.details }
          : city.startsWith("city-") ? NO_DETAILS : await Promise.all([
          fetch(assetPath(`/data/${city}-props.json`), { signal: controller.signal })
            .then(r => r.ok ? r.json() : null)
            .then(props => props?.version === data.version ? { ...NO_DETAILS, ...props } : NO_DETAILS)
            .catch(() => NO_DETAILS),
          fetchLod2(city, data.version, controller.signal)
        ]).then(([props, lod2]) => ({ ...props, lod2 }));
        return { data, buildings, graph: buildGraph(data, buildings.collides), details };
      });
    prepared.then(({ data, buildings, graph, details }) => {
      if (picked && !graph.component.has(picked.start)) graph = buildGraph(data, buildings.collides, picked.start);
      loaded.current = { data, buildings, graph, details };
      let challenge: Challenge;
      try {
        if (picked) challenge = customChallenge(data, graph, picked.start, picked.end);
        else {
          // A random seed may not yield a route; only a linked seed has to be used as is.
          let next = seed;
          for (let attempt = 0; ; attempt++, next = randomSeed()) {
            try { challenge = generateChallenge(data, graph, next, mode); break; }
            catch (e) { if (attempt === 7 || new URLSearchParams(location.search).has("seed") || !(e instanceof CoverageError)) throw e; }
          }
        }
      }
      catch (e) {
        if ((!mode && !picked) || !(e instanceof CoverageError)) throw e;
        setNotice(e.message); setMode(undefined); setPicked(null); autoStart.current = false; return;
      }
      if (controller.signal.aborted) return;
      setWorld({ data, graph, challenge, buildings, details }); setLoading(false);
      // Keep a shared link while its challenge is shown; otherwise a reload should draw a new route.
      if (!isAddressOf(location.search, city, challenge)) {
        const plain = city === "frankfurt" || (city === randomArea.current && !picked && !mode);
        const params = new URLSearchParams(plain ? {} : { city, ...(city.startsWith("city-") ? { snapshot: data.version } : {}) });
        history.replaceState(null, "", `${assetPath("/")}${params.size ? `?${params}` : ""}`);
      }
    }).catch(e => {
      if (controller.signal.aborted) return;
      // Offline or without the map service, the downloaded city still plays.
      if (city === randomArea.current && !expectedVersion.current) {
        randomArea.current = null; setNotice("New map areas are unavailable right now. Playing downtown Frankfurt."); setCity("frankfurt");
        return;
      }
      setError(e instanceof Error ? e.message : "The map could not be loaded."); setLoading(false);
    });
    return () => controller.abort();
  }, [city, seed, mode, picked, initialized]);

  const refreshBoard = useCallback((challenge: Challenge) => {
    const sequence = ++boardSequence.current;
    setBoardMessage("Connecting to leaderboard…"); setScores([]);
    if (STATIC_SITE) setBoardMessage("Local edition · times stay on this device. No online leaderboard.");
    else request<{ scores: Score[] }>(`/api/leaderboard?challenge=${encodeURIComponent(challenge.id)}`)
      .then(data => {
        if (sequence !== boardSequence.current) return;
        setScores(data.scores); setBoardMessage(data.scores.length ? "Online · all scores unverified" : "No online times yet. Set the first one.");
      })
      .catch(e => { if (sequence === boardSequence.current) setBoardMessage(e instanceof Error ? e.message : "Leaderboard unavailable."); });
    try {
      const parsed: unknown = JSON.parse(localStorage.getItem("racer-scores") || "[]");
      if (!Array.isArray(parsed)) throw new Error("Invalid local score data");
      setLocalScores(parsed.filter((s): s is Score => typeof s === "object" && s !== null &&
        typeof s.nickname === "string" && Number.isFinite(s.durationMs) && s.challengeId === challenge.id).sort((a, b) => a.durationMs - b.durationMs).slice(0, 5));
    } catch { setNotice("Local score storage could not be read. New scores may not persist."); }
  }, []);

  const finish = useCallback(async (state: Car, loaded: World) => {
    if (submitted.current) return;
    submitted.current = true;
    const score: Score = { nickname: nickname.trim(), durationMs: Math.round(state.elapsed * 1000), challengeId: loaded.challenge.id, verified: false };
    let saved = false;
    try {
      const previous: unknown = JSON.parse(localStorage.getItem("racer-scores") || "[]");
      if (!Array.isArray(previous)) throw new Error("Invalid local score data");
      localStorage.setItem("racer-scores", JSON.stringify([score, ...previous].slice(0, 100))); saved = true;
    } catch { setNotice("Local storage failed. This time is only available until you leave the page."); }
    setLocalScores(previous => [score, ...previous].sort((a, b) => a.durationMs - b.durationMs).slice(0, 5));
    if (!token.current) { setScoreMessage(saved ? STATIC_SITE ? "Saved on this device. This edition has no online leaderboard." : "Saved on this device. Not submitted: no online run was started." : "Not submitted. Browser storage is also unavailable."); return; }
    setScoreMessage("Local time retained. Submitting unverified time…");
    try {
      await request("/api/runs/finish", { token: token.current, durationMs: score.durationMs, distance: state.travelled, recoveries: recoveries.current, penalties: state.penalties });
      if (activeChallenge.current !== loaded.challenge.id) return;
      setScoreMessage("Submitted to the casual leaderboard. This result is unverified."); refreshBoard(loaded.challenge);
    } catch (e) {
      if (activeChallenge.current === loaded.challenge.id)
        setScoreMessage(`${saved ? "Saved locally. " : ""}Not submitted: ${e instanceof Error ? e.message : "Connection failed."}`);
    }
  }, [nickname, refreshBoard]);
  const finishRef = useRef(finish);
  useEffect(() => { finishRef.current = finish; }, [finish]);

  useEffect(() => {
    activeChallenge.current = world?.challenge.id || "";
    boardSequence.current++;
    if (!world || !host.current) return;
    const state = createCar(world.graph, world.challenge);
    car.current = state; submitted.current = false; token.current = null; recoveries.current = 0;
    setScoreMessage(""); setPhase("ready"); refreshBoard(world.challenge);
    let view: ReturnType<typeof createScene>;
    setElevation(null);
    const { challenge } = world;
    const goals = [challenge.start, challenge.end, ...(challenge.checkpoints ?? []).map(stop => stop.node)];
    let traffic = createTraffic([], []), life: Life = { trams: [], moving: [], parked: [] };
    raceTime.current = 0;
    try {
      view = createScene(host.current, world.graph, world.buildings, world.challenge, setError, world.details, world.data.water,
        { key: world.data.version, origin: world.data.origin, onElevation: setElevation });
    }
    catch (e) { setError(e instanceof Error ? e.message : "Could not initialize the city graphics."); return; }
    const keepClear = goals.map(id => world.graph.nodes.get(id)!);
    traffic = createTraffic([], keepClear);
    const loadTrams = async () => {
      const get = async (url: string) => {
        const response = await fetch(url);
        if (!response.ok) throw new Error(`HTTP ${response.status}`);
        return await response.json() as TramFile;
      };
      const [west, south, east, north] = world.data.bbox, area = parseAreaId(world.data.city);
      const file = await get(assetPath("/data/trams.json"));
      // The bundled file covers Hesse; streamed areas elsewhere ask OpenStreetMap.
      const near = file.routes.some(route => route.line.some(([x, y]) => x > west && x < east && y > south && y < north));
      return near || !area ? file : get(assetPath(`/api/trams/${area[0]}/${area[1]}`));
    };
    void loadTrams().then(file => {
      if (disposed) return;
      const routes = prepareRoutes(file, world.data.origin);
      traffic = createTraffic(routes, keepClear);
      view.tramStops(tramPlatforms(routes, world.graph));
    }).catch(e => console.warn("Trams unavailable", e));
    let animation = 0, last = performance.now(), accumulator = 0, lastHud = 0, lastMap = 0, disposed = false, padStart = false;
    const still = window.matchMedia("(prefers-reduced-motion: reduce)");
    // The neighbouring towns and the autobahn between them join once their data has arrived.
    let graph = world.graph, stream: ReturnType<typeof view.connect> | null = null;
    region.current = null;
    const home = world.data.city, origin = world.data.origin;
    let tiles: ReturnType<typeof view.stream> | null = null;
    // Beyond the downloaded data, streets and buildings are streamed from OpenStreetMap.
    const explore = (built: Awaited<ReturnType<typeof loadRegion>>) => {
      if (disposed) return;
      const rects = built?.rects ?? cityRects({ [home]: world.data.bbox }, origin);
      if (STATIC_SITE) {
        graph = built?.graph ?? world.graph;
        region.current = { graph, rects, region: { places: built?.region.places ?? [] } };
        return;
      }
      tiles = view.stream({ base: built?.graph ?? world.graph, origin, covered: rects,
        knownBuildings: world.data.buildings.map(b => b.id), ground: !built, onNotice: setNotice });
      graph = tiles.graph;
      region.current = { graph, rects, region: { places: built?.region.places ?? [] } };
    };
    if (CITIES.some(c => c.id === home) || parseAreaId(home)) void loadRegion(world.data, world.buildings.collides).then(built => {
      if (disposed) return;
      if (built) stream = view.connect(built, home, name => setNotice(`Welcome to ${name}.`));
      explore(built);
    }).catch(e => {
      console.error("Region setup failed", e); setNotice("The roads out of town could not be loaded. The city itself still works.");
      explore(null);
    });
    else explore(null);
    const collides = (p: [number, number], y: number) =>
      world.buildings.collides(p, y) || !!stream?.collides(p, y) || !!tiles?.collides(p, y);
    // Recovery must also steer clear of whatever is standing or driving there.
    obstacles.current = (p, y) => collides(p, y) || lifeBoxes(life).some(box => Math.abs(y - box.y) < 2 && boxDistance(p, box) < 2);
    const contactNormal = (p: [number, number], y: number, from: [number, number]) => world.buildings.collides(p, y)
      ? world.buildings.contactNormal(p, y, from)
      : stream?.contactNormal(p, y, from) ?? tiles?.contactNormal(p, y, from) ?? null;
    const away = (c: Car) => {
      const own = region.current?.rects.find(r => r.id === home);
      return own && rectGap([c.x, c.z], own) > 250 ? region.current : null;
    };
    const render = (now: number) => {
      if (disposed || !car.current) return;
      // The open map covers the scene and pauses the race; no time passes until it closes.
      const paused = mapOpenRef.current;
      const delta = paused ? 0 : Math.max(0, (now - last) / 1000); last = now;
      const capped = Math.min(delta, .3);
      if (car.current.phase === "running") car.current.elapsed += delta - capped;
      accumulator += capped;
      const pad = readGamepad(controls.current);
      if (pad.start && !padStart) actions.current.enter();
      padStart = pad.start;
      if (paused) { audio.current?.update(car.current, true); animation = requestAnimationFrame(render); return; }
      while (accumulator >= STEP) {
        const before = car.current.phase;
        raceTime.current += STEP;
        life = traffic.at(graph, [car.current.x, car.current.z], raceTime.current, collides);
        car.current = stepCar(car.current, pad.input, graph, world.challenge, collides, STEP, contactNormal);
        if (car.current.phase === "running") car.current = pushOut(car.current, lifeBoxes(life), (p, y) => !collides(p, y));
        accumulator -= STEP;
        if (before === "running" && car.current.phase === "finished") {
          setPhase("finished"); void finishRef.current(car.current, world);
        }
      }
      audio.current?.update(car.current, document.hidden || !document.hasFocus());
      view.draw(car.current, delta * 1000, qualityRef.current, life);
      if (now - lastHud > 100) {
        const goal = world.graph.nodes.get(targetNode(car.current, world.challenge))!, c = car.current;
        // Name the nearest town once the home city is behind.
        const out = away(c);
        const town = out?.region.places.length ? out.region.places.reduce((best, place) =>
          Math.hypot(place[1] - c.x, place[2] - c.z) < Math.hypot(best[1] - c.x, best[2] - c.z) ? place : best)[0] : "";
        setHud({ speed: Math.abs(c.speed) * 3.6, elapsed: c.elapsed, remaining: distance([c.x, c.z], goal),
          street: graph.edges[c.edge].name, town, bearing: Math.atan2(goal[0] - c.x, goal[1] - c.z) - c.heading, drifting: c.drifting, gear: c.gear,
          surface: SURFACES[c.surface]?.label ?? "", alert: c.phase === "running" && c.elapsed < c.noticeUntil ? c.notice : "", checkpoint: c.checkpoint });
        lastHud = now;
      }
      // The regional map covers far more road, so it refreshes less often.
      const out = away(car.current);
      if (map.current && map.current.offsetWidth > 0 && now - lastMap > (out ? 150 : 33)) {
        if (out) drawRegionMap(map.current, out.graph, out.region.places, car.current, out.graph.nodes.get(targetNode(car.current, world.challenge))!);
        else drawMinimap(map.current, world.graph, world.challenge, car.current, still.matches ? 0 : now, world.data.water, world.data.pois);
        lastMap = now;
      }
      animation = requestAnimationFrame(render);
    };
    animation = requestAnimationFrame(render);
    return () => { disposed = true; cancelAnimationFrame(animation); audio.current?.update(state, true); view.dispose(); car.current = null; };
  }, [world, refreshBoard]);

  const recover = useCallback(() => {
    if (!car.current || !world || car.current.phase === "finished") return;
    car.current = recoverCar(car.current, region.current?.graph ?? world.graph, obstacles.current);
    if (car.current.phase === "running") recoveries.current++;
    controls.current = emptyControls(); setNotice("Back on the road. Recovery adds 3 seconds during a race.");
  }, [world]);
  useEffect(() => {
    const keys: Record<string, Button> = { ArrowUp: "throttle", w: "throttle", ArrowDown: "brake", s: "brake", " ": "handbrake", Shift: "handbrake", ArrowLeft: "left", a: "left", ArrowRight: "right", d: "right" };
    const key = (event: KeyboardEvent, pressed: boolean) => {
      // The map dialog handles its own keys.
      if (pressed && (mapOpenRef.current || (event.target instanceof HTMLElement && event.target.closest("dialog")))) return;
      const tag = event.target instanceof HTMLElement ? event.target.tagName : "";
      const name = event.key.length === 1 ? event.key.toLowerCase() : event.key;
      if (name === "Enter") {
        // Buttons, links and the search form keep their native Enter behaviour.
        const nickname = event.target instanceof HTMLElement && event.target.id === "nickname";
        if (pressed && !event.repeat && (nickname || !["INPUT", "SELECT", "TEXTAREA", "BUTTON", "A", "SUMMARY"].includes(tag))) {
          event.preventDefault(); actions.current.enter();
        }
        return;
      }
      if (["INPUT", "SELECT", "TEXTAREA"].includes(tag) || (name === " " && ["BUTTON", "SUMMARY"].includes(tag))) return;
      if (keys[name]) { event.preventDefault(); controls.current[keys[name]] = pressed; }
      if (pressed && name === "r" && !event.repeat) recover();
      if (pressed && name === "m" && !event.repeat) setMapOpen(true);
    };
    const down = (e: KeyboardEvent) => key(e, true), up = (e: KeyboardEvent) => key(e, false);
    const clear = () => { controls.current = emptyControls(); };
    window.addEventListener("keydown", down); window.addEventListener("keyup", up);
    window.addEventListener("blur", clear); document.addEventListener("visibilitychange", clear);
    return () => {
      window.removeEventListener("keydown", down); window.removeEventListener("keyup", up);
      window.removeEventListener("blur", clear); document.removeEventListener("visibilitychange", clear);
    };
  }, [recover]);

  async function start() {
    if (!world || !car.current || starting.current) return;
    const name = nickname.trim();
    if (!/^[\p{L}\p{N} _-]{2,20}$/u.test(name)) { setNickError("Use 2–20 letters, numbers, spaces, _ or -."); return; }
    setNickError(""); setScoreMessage(""); starting.current = true; setPreparing(true);
    try { localStorage.setItem("racer-nickname", name); } catch { setNotice("Nickname could not be saved on this browser."); }
    if (STATIC_SITE) {
      token.current = null; setNotice("Local run started. Times stay on this device.");
    } else try {
      const result = await request<{ token: string }>("/api/runs/start", { challengeId: world.challenge.id, nickname: name });
      token.current = result.token; setNotice("Online run started. Results are casual and unverified.");
    } catch (e) {
      token.current = null; setNotice(`${e instanceof Error ? e.message : "Online start failed."} Playing locally.`);
    }
    if (car.current) {
      car.current = { ...createCar(world.graph, world.challenge), phase: "running" };
      raceTime.current = 0;
      submitted.current = false; recoveries.current = 0; controls.current = emptyControls(); setPhase("running");
    }
    starting.current = false; setPreparing(false);
    (document.activeElement as HTMLElement | null)?.blur();
  }
  function restart() {
    if (!world || !car.current) return;
    car.current = createCar(world.graph, world.challenge); token.current = null; submitted.current = false; raceTime.current = 0;
    recoveries.current = 0; controls.current = emptyControls(); setPhase("ready"); setScoreMessage("");
  }
  function newRoute() {
    if (!world) return;
    let next = seed;
    for (let attempt = 0; attempt < 8; attempt++) {
      next = randomSeed();
      try { generateChallenge(world.data, world.graph, next, mode); break; }
      catch (e) { if (!(e instanceof CoverageError)) throw e; }
    }
    expectedVersion.current = world.data.version; setLoading(true); setPicked(null); setSeed(next);
  }
  function racePicked(start: string, end: string) {
    if (!world || loading || preparing || importing) return;
    if (!/^[\p{L}\p{N} _-]{2,20}$/u.test(nickname.trim())) {
      setNickError("Use 2–20 letters, numbers, spaces, _ or -.");
      document.querySelector<HTMLInputElement>(".map-picker input")?.focus();
      return;
    }
    mapOpenRef.current = false; setMapOpen(false);
    (document.activeElement as HTMLElement | null)?.blur();
    // Unchanged points keep the current challenge and its leaderboard.
    if (start === world.challenge.start && end === world.challenge.end) { void startRef.current(); return; }
    autoStart.current = true;
    expectedVersion.current = world.data.version; setLoading(true); setMode(undefined); setPicked({ start, end });
  }
  function nextRoute() {
    setNotice(`Finished in ${timeLabel((car.current?.elapsed ?? 0) * 1000)}. New start and destination. Press Enter to race.`);
    newRoute();
  }
  useEffect(() => {
    startRef.current = start;
    actions.current.enter = () => {
      if (mapOpenRef.current) { confirmMap.current(); return; }
      if (!world || regionOpen || loading || error || preparing || importing) return;
      if (phase === "finished") nextRoute();
      else if (phase === "ready") {
        void start();
        if (!/^[\p{L}\p{N} _-]{2,20}$/u.test(nickname.trim())) document.getElementById("nickname")?.focus();
      }
    };
    actions.current.next = nextRoute;
  });
  // Start the picked route once its scene is ready.
  useEffect(() => {
    if (!autoStart.current || !world || loading) return;
    autoStart.current = false; void startRef.current();
  }, [world, loading]);
  useEffect(() => {
    if (phase !== "finished" || mapOpen || regionOpen) return;
    const timer = setTimeout(() => actions.current.next(), NEXT_ROUTE_DELAY);
    return () => clearTimeout(timer);
  }, [phase, mapOpen, regionOpen]);
  function chooseMode(value: Mode | undefined) {
    if (!world || (value === mode && !picked) || preparing || importing || phase === "running") return;
    expectedVersion.current = world.data.version; setLoading(true); setPicked(null); setMode(value);
  }
  function chooseCity(id: string) {
    if (preparing || importing || phase === "running") return;
    if (id === city) { setCityPicker(false); return; }
    setLoading(true);
    expectedVersion.current = null; setPicked(null); setCity(id); setCityPicker(false); setQuery(""); setSearchMessage(""); setSearchResults([]);
  }
  async function loadSpawn(lat: number, lon: number, signal?: AbortSignal) {
    if (STATIC_SITE) throw new Error("Loading new villages requires the server edition. This static edition uses bundled streets only.");
    if (preparing || importing) throw new Error("Another area is loading. Wait for it to finish.");
    const [x, y] = areaAt(lon, lat), id = areaId(x, y);
    setImporting(true);
    try {
      const timeout = AbortSignal.timeout(180000);
      const cancelled = signal ? AbortSignal.any([signal, timeout]) : timeout;
      const area = await request<Area>(`/api/areas/${x}/${y}`, undefined, cancelled);
      const data = snapshotSchema.parse(area.snapshot);
      if (data.city !== id) throw new Error("The returned streets do not match the selected area.");
      const { buildings, graph, challenge } = prepareSpawn(data, mapCoordinates(data.origin).point(lat, lon));
      cancelled.throwIfAborted();
      loaded.current = { data, buildings, graph, details: { ...NO_DETAILS, ...area.details } };
      expectedVersion.current = data.version; autoStart.current = false;
      controls.current = emptyControls();
      setMode(undefined); setPicked({ start: challenge.start, end: challenge.end }); setSeed(0); setCity(id);
      setCityPicker(false); setRegionOpen(false); setMapOpen(true);
      setNotice("Streets loaded. Your spawn is on the nearest driving street. Pick a destination, or race the suggested route.");
    } finally { setImporting(false); }
  }
  /** Search and the place picker share the same cache-first village loader. */
  function spawnAt(lat: number, lon: number) {
    setNotice("Loading this area's streets from cache or OpenStreetMap. A first visit can take a few minutes.");
    void loadSpawn(lat, lon).catch(e => setNotice(e instanceof Error ? e.message : "The selected area could not be loaded."));
  }
  async function search(event: React.FormEvent) {
    event.preventDefault(); setSearchMessage("Searching Tachyon…"); setSearchResults([]);
    try {
      const result = await request<{ results: SearchResult[] }>(`/api/search?q=${encodeURIComponent(query.trim())}`);
      setSearchResults(result.results);
      setSearchMessage(result.results.length
        ? canImport ? "Load a bounded OSM area through the approved Mapsource provider. Coverage may be incomplete."
          : "Greater Frankfurt loads quickly. Elsewhere, the first visit downloads the map from OpenStreetMap and can take a few minutes."
        : "No cities found. Try a different name.");
    } catch (e) { setSearchMessage(e instanceof Error ? e.message : "Search failed. Bundled cities remain available."); }
  }
  async function importCity(result: SearchResult) {
    if (!canImport || importing || phase === "running" || preparing) return;
    setImporting(true); setSearchMessage("Importing and checking real OSM roads/buildings. This can take up to 35 seconds…");
    try {
      const loaded = await request<{ city: string; version: string }>("/api/cities/load",
        { name: result.name, lat: result.lat, lon: result.lon }, AbortSignal.timeout(35000));
      expectedVersion.current = loaded.version;
      setPicked(null); setCity(loaded.city); setCityPicker(false); setSearchResults([]); setQuery(""); setSearchMessage("");
    } catch (e) { setSearchMessage(e instanceof Error ? e.message : "Import failed. No city snapshot was published."); }
    finally { setImporting(false); }
  }
  async function share() {
    if (!world) return;
    const link = `${location.origin}${assetPath("/")}?${challengeParams(city, world.challenge)}`;
    try { await navigator.clipboard.writeText(link); setNotice("Challenge link copied. Everyone gets the same start, finish, snapshot and rules."); }
    catch { setNotice(`Copy this link to share this exact challenge: ${link}`); }
  }
  const touch = (control: Button, label: string, symbol: string) => <button
    type="button" aria-label={label} className={`drive-button ${control}`} disabled={phase !== "running"}
    onPointerDown={e => { e.preventDefault(); e.currentTarget.setPointerCapture(e.pointerId); controls.current[control] = true; }}
    onPointerUp={() => { controls.current[control] = false; }} onPointerCancel={() => { controls.current[control] = false; }}
    onLostPointerCapture={() => { controls.current[control] = false; }}
    onKeyDown={e => { if (e.key === " " || e.key === "Enter") { e.preventDefault(); controls.current[control] = true; } }}
    onKeyUp={() => { controls.current[control] = false; }} onBlur={() => { controls.current[control] = false; }}
  >{symbol}</button>;
  const currentCity = CITIES.find(c => c.id === city) ?? { id: city, name: world?.data.name || "Imported city" };
  const area = parseAreaId(city);
  // Areas nobody imported come straight from OpenStreetMap and have no surveyed roofs.
  const live = !!area && world?.data.provenance.provider === "OpenStreetMap";
  const downloadUrl = assetPath(area ? `/api/areas/${area.join("/")}`
    : city.startsWith("city-") ? `/api/snapshots/${world?.data.version || expectedVersion.current}` : `/data/${city}.json`);
  const originStreet = world ? world.graph.edges[world.graph.adj.get(world.challenge.start)![0].edge].name : "Loading streets…";
  const endStreet = world ? world.graph.edges.find(e => e.a === world.challenge.end || e.b === world.challenge.end)?.name : "";
  const attributionLinks = <><a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noreferrer">© OpenStreetMap contributors</a><a href="https://opendatacommons.org/licenses/odbl/1-0/" target="_blank" rel="noreferrer">ODbL</a><a href={downloadUrl} download>{city.startsWith("city-") ? "Mapsource" : live ? "OpenStreetMap" : "Geofabrik"} snapshot ↗</a>{!city.startsWith("city-") && !live && <a href="https://www.govdata.de/dl-de/by-2-0" target="_blank" rel="noreferrer">Roofs: © HVBG LoD2, dl-de/by-2-0</a>}<a href="https://github.com/tilezen/joerd/blob/master/docs/attribution.md" target="_blank" rel="noreferrer">{elevation === false ? "Elevation unavailable, flat map" : elevation ? "Elevation: Mapzen Terrain Tiles" : "Loading elevation…"}</a></>;

  return <main className={`racer ${phase === "running" ? "is-racing" : ""}`}>
    <header className="topbar">
      <a className="brand" href={assetPath("/")} aria-label="Frankfurt Racer home"><span className="brand-mark" aria-hidden="true">F<span>R</span></span><span>FRANKFURT<span className="brand-light">RACER</span></span></a>
      <div className="header-centre"><span className="live-dot" /> OPEN STREETS. OPEN ROUTES.</div>
      <button className="city-toggle" onClick={() => setCityPicker(v => !v)} disabled={phase === "running" || preparing || importing} aria-expanded={cityPicker}>
        <span aria-hidden="true">◎</span> {currentCity.name} <span aria-hidden="true">⌄</span>
      </button>
    </header>
    {cityPicker && <section className="city-picker" aria-label="Choose a city">
      <div className="section-title"><h2>Find your next city</h2><button className="text-button" disabled={importing} onClick={() => setCityPicker(false)} aria-label="Close city selection">×</button></div>
      {STATIC_SITE ? <p className="small">Static edition: choose a bundled city. Global search and live map streaming need the server edition.</p>
        : <><form onSubmit={search}><label htmlFor="city-search">Search cities via Tachyon</label><div className="search-row"><input id="city-search" placeholder="City name" value={query} minLength={2} maxLength={80} onChange={e => setQuery(e.target.value)} required /><button type="submit">Search</button></div></form>
        <button type="button" className="city-result" disabled={phase === "running" || preparing || importing} onClick={() => setRegionOpen(true)}>
          Pick anywhere on the map<span>Greater Frankfurt and the Rhine-Main region ↗</span></button></>}
      <p className="small">Ready to drive · curated Geofabrik extracts</p>
      {CITIES.filter(c => !query || c.name.toLowerCase().includes(query.toLowerCase())).map(c => <button className="city-result" key={c.id} onClick={() => chooseCity(c.id)}>{c.name}<span>{c.detail} ↗</span></button>)}
      <p className="small" role="status">{searchMessage}</p>
      {searchResults.map((r, i) => <button className="city-result" key={i} disabled={importing} onClick={() => r.city ? chooseCity(r.city) : canImport ? void importCity(r) : spawnAt(r.lat, r.lon)}>
        {r.name}<span>{r.country} · {r.city ? "Bundled snapshot" : canImport ? "Import a pinned OSM area ↗" : "Drive here ↗"}</span>
      </button>)}
    </section>}
    <aside className={`sidebar ${showBoard ? "show-board" : ""}`}>
      <div className="intro"><h1>Your city.<br /><span>Your line.</span></h1><p>One start. One destination.<br />The streets in between are yours.</p></div>
      <section className="challenge-panel" aria-label="Current challenge">
        <div className="section-title"><h2>{mode ? MODES[mode].toUpperCase() : "THE CITY SPRINT"}</h2><span className="pill">FREE ROUTE</span></div>
        {!!world?.data.pois?.length && <div className="mode-picker" role="group" aria-label="Route type">
          {([undefined, "tour", "chargers"] as const).map(value => <button key={value ?? "sprint"} type="button" aria-pressed={mode === value}
            disabled={phase === "running" || preparing || importing || loading} onClick={() => chooseMode(value)}>{value === "tour" ? "Sights" : value === "chargers" ? "Chargers" : "Sprint"}</button>)}
        </div>}
        <div className="route-stops"><div><span className="stop-dot start-dot" /><span><small>START</small><strong>{originStreet}</strong></span></div>
          {world?.challenge.checkpoints ? world.challenge.checkpoints.map((stop, i) => <div key={stop.node} className={i < hud.checkpoint || phase === "finished" ? "visited" : ""}><span className="stop-dot end-dot" /><span><small>STOP {i + 1}</small><strong>{stop.name}</strong></span></div>)
            : <div><span className="stop-dot end-dot" /><span><small>FINISH</small><strong>{endStreet || "Finding destination…"}</strong></span></div>}
        </div>
        <div className="route-meta"><span><strong>{world ? (world.challenge.shortest / 1000).toFixed(2) : "—"}</strong> km by road</span><span>↝ Free roam</span></div>
        <label className="nickname-label" htmlFor="nickname">Your driver name</label>
        <input id="nickname" className="nickname" placeholder="Choose a nickname" maxLength={20} autoComplete="nickname" value={nickname}
          disabled={phase !== "ready" || preparing} onChange={e => setNickname(e.target.value)} aria-invalid={!!nickError} aria-describedby={nickError ? "nick-error" : undefined} />
        {nickError && <p className="field-error" id="nick-error">{nickError}</p>}
        <button className="start-button" disabled={!world || loading || !!error || preparing || importing} onClick={phase === "ready" ? start : restart}>
          <span>{preparing ? "Preparing your run…" : phase === "ready" ? "Start engine" : phase === "finished" ? "Race again" : "Restart run"}</span><span aria-hidden="true">↗</span>
        </button>
        <div className="challenge-actions"><button className="text-button" onClick={share} disabled={!world}>↗ Share challenge</button><button type="button" className="text-button mobile-map-open" disabled={phase === "running" || preparing || importing || !world || loading} onClick={() => setMapOpen(true)}>⌖ Pick on map</button><button className="text-button" disabled={phase === "running" || preparing || importing || !world} onClick={newRoute}>↻ New route</button></div>
      </section>
      <section className="leaderboard" aria-label="Casual leaderboard">
        <div className="section-title"><h2>THE TIME BOARD</h2><span className="unverified">UNVERIFIED</span></div>
        <p className="board-note">{boardMessage}</p>
        {!!scores.length && <ol>{scores.slice(0, 5).map((s, i) => <li key={i}><span>{String(i + 1).padStart(2, "0")}</span><strong>{s.nickname}</strong><time>{timeLabel(s.durationMs)}</time></li>)}</ol>}
        {!!localScores.length && <><h3>On this device · unverified</h3><ol>{localScores.map((s, i) => <li key={i}><span>↳</span><strong>{s.nickname}</strong><time>{timeLabel(s.durationMs)}</time></li>)}</ol></>}
        {!scores.length && !localScores.length && <div className="empty-board"><span aria-hidden="true">⚑</span><p>A clear board.<br />A city full of possibilities.</p></div>}
      </section>
      <div className="sidebar-bottom"><span className="status-dot" />{STATIC_SITE ? "Static edition · local scores only" : !online ? "Offline · local play" : offlineReady ? "Frankfurt installed for offline play" : "Bundled map · no tile requests"}<small>Simplified tyre physics. Not a driving simulator.</small></div>
    </aside>
    <section className="world" aria-label="Race">
      <div ref={host} className="scene" />
      <div className="world-caption"><span>{currentCity.name.toUpperCase()}</span><span>OSM BUILDINGS / PROCEDURAL CITY</span></div>
      {loading && <div className="centre-message" role="status"><span className="loader" /><h2>Building your city</h2><p>Reading roads and real building footprints.</p></div>}
      {error && <div className="centre-message error-message" role="alert"><h2>The city couldn’t load</h2><p>{error}</p><a href={assetPath("/")}>Load the current Frankfurt challenge</a></div>}
      {world && !error && <>
        <div className="race-top"><div className={`phase-badge ${phase}`}><span className="live-dot" />{phase === "ready" ? "YOUR ROUTE AWAITS" : phase === "finished" ? "DESTINATION REACHED" : "TIME TRIAL IN PROGRESS"}</div><div className="timer"><span>ELAPSED</span><time>{timeLabel(hud.elapsed * 1000)}</time></div></div>
        {phase === "ready" && <div className="start-hint"><span className="hint-line" /><p>Find your own way there.</p><span>Press Enter to start the engine. Hold S at a standstill to reverse.</span></div>}
        {phase === "finished" && <div className="finish-panel" role="status"><span className="finish-flag" aria-hidden="true">⚑</span><h2>That was your line.</h2><time>{timeLabel((car.current?.elapsed ?? hud.elapsed) * 1000)}</time><p>{scoreMessage}</p><button className="start-button" onClick={nextRoute}>Next route <span><kbd>Enter</kbd></span></button><p className="next-timer" style={{ animationDuration: `${NEXT_ROUTE_DELAY}ms` }}>A new start and destination load automatically.</p><button className="text-button" onClick={restart}>Drive this one again</button></div>}
        {hud.alert && phase === "running" && <div className="race-alert" role="status">{hud.alert}</div>}
        <div className="driving-hud"><div className="speed"><strong>{Math.round(hud.speed).toString().padStart(2, "0")}</strong><span><b className={`gear ${hud.gear}`}>{hud.gear}</b>{hud.drifting ? "DRIFT · KM/H" : "KM/H"}</span></div><div className="street"><span>{hud.surface ? `NEAREST STREET · ${hud.surface.toUpperCase()}` : "NEAREST STREET"}</span><strong>{hud.street}</strong><button className="text-button" onClick={recover} disabled={phase === "finished"}>Recover car <kbd>R</kbd><small>+3 sec</small></button></div></div>
        <div className="map-panel"><div className="map-heading"><span>{hud.town ? `NEAR ${hud.town.toUpperCase()}` : world.challenge.checkpoints ? `STOP ${Math.min(hud.checkpoint + 1, world.challenge.checkpoints.length)} OF ${world.challenge.checkpoints.length}` : "YOUR DESTINATION"}</span><span>N ↑</span></div><button type="button" className="map-open" onClick={() => setMapOpen(true)} disabled={loading || preparing || importing} title="Open the full map (M)" aria-label={`Open the full map to pick start and destination. Destination ${Math.round(hud.remaining)} metres away in a straight line.`}><canvas ref={map} width={280} height={230} /><span className="map-distance"><span className="direction-arrow" style={{ transform: `rotate(${-hud.bearing * 180 / Math.PI}deg)` }}>↑</span><strong>{hud.remaining > 1000 ? `${(hud.remaining / 1000).toFixed(1)} km` : `${Math.round(hud.remaining)} m`}</strong>{world.challenge.checkpoints && <span className="map-stop">{Math.min(hud.checkpoint + 1, world.challenge.checkpoints.length)}/{world.challenge.checkpoints.length}</span>}<span className="map-crow">as the crow flies</span></span></button>
        </div>
        <div className="touch-controls" aria-label="Touch driving controls"><div>{touch("left", "Steer left", "←")}{touch("right", "Steer right", "→")}</div><div>{touch("handbrake", "Handbrake / drift", "DRIFT")}{touch("brake", "Brake or reverse", "↓")}{touch("throttle", "Accelerate", "↑")}</div></div>
      </>}
      <footer className="map-footer">{attributionLinks}</footer>
    </section>
    <footer className="bottom-bar"><div className="keyboard-help"><kbd>ENTER</kbd><span>start</span><span className="help-divider" /><kbd>W</kbd><kbd>A</kbd><kbd>S</kbd><kbd>D</kbd><span>drive · S brakes, then reverses</span><span className="help-divider" /><kbd>SPACE</kbd><span>handbrake</span><span className="help-divider" /><kbd>R</kbd><span>recover</span></div>
      <button className="mobile-board text-button" onClick={() => setShowBoard(v => !v)}>{showBoard ? "Back to race" : "Challenge & times"}</button>
      <details className="help"><summary>How to play</summary><div><h2>Take the long way. Or don’t.</h2><p>Choose a nickname, then press Enter. W / ↑ is the accelerator, A D / ← → turn the front wheels, S / ↓ is the brake. Hold S once stopped to select reverse, and W to go forward again. The car has weight and tyre grip: brake before corners, expect understeer when too fast, and tap Space to break the rear loose for a drift. A gamepad works too (triggers, left stick, A for handbrake, Start). Phones and tablets have pedal and DRIFT buttons.</p><p>Click the minimap (or press M) to open the full map, pick your start and destination, and press Enter to race. The race is paused while the map is open; zoom with the wheel, a pinch or + and −, and drag to move around. Reach the dancing circle however you like, including open spaces between buildings. Road edges do not block you. Driving the wrong way up a one-way street or making a banned turn costs 5 seconds. Buildings, bollards and the marked city-extract boundary are solid; bridge/tunnel heights still matter. Cobbles, setts and loose surfaces have less grip. Sights and Chargers routes visit numbered stops in order. Signs, signals and crossings are scenery and are not enforced. The arrow shows your next stop, not a required route. R returns you to a nearby road for a 3-second penalty. The timer keeps counting in a background tab.</p><p>Each physics change uses a new rules version and leaderboard. OSM coverage varies. Heights without mapped values use deterministic defaults. In the bundled cities most roof shapes come from Hesse’s LoD2 building model (© Hessische Verwaltung für Bodenmanagement und Geoinformation, dl-de/by-2-0); windows, doors and materials are invented, and solid walls follow the OpenStreetMap footprints. Casual scores are unverified, not cheat-proof. Frankfurt works offline after installation; online sharing and scores need a reachable server.</p><div className="help-mobile-extras"><label className="help-quality">Quality <select aria-label="Graphics quality" value={quality} onChange={e => setQuality(e.target.value as "auto" | "low" | "high")}><option value="auto">Adaptive</option><option value="low">Low</option><option value="high">High</option></select></label><p className="help-attribution">{attributionLinks}</p></div></div></details>
      <button type="button" className="text-button sound-toggle" aria-pressed={!muted} onClick={toggleSound}
        title={muted ? "Enable game sounds" : "Mute game sounds"}>Sound {muted ? "off" : "on"}</button>
      <label className="quality-label">Quality <select aria-label="Graphics quality" value={quality} onChange={e => setQuality(e.target.value as "auto" | "low" | "high")}><option value="auto">Adaptive</option><option value="low">Low</option><option value="high">High</option></select></label>
    </footer>
    {/* Keyed so picked node IDs never outlive the streets they belong to. */}
    {mapOpen && world && <MapPicker key={world.data.version} graph={world.graph} origin={world.data.origin} water={world.data.water ?? []} start={world.challenge.start} end={world.challenge.end}
      car={car.current} nickname={nickname} nicknameError={nickError} onNickname={value => { setNickname(value); setNickError(""); }}
      onLoadSpawn={STATIC_SITE ? undefined : (point, signal) => { const [lat, lon] = mapCoordinates(world.data.origin).latLng(point); return loadSpawn(lat, lon, signal); }}
      confirmRef={confirmMap} onConfirm={racePicked} onClose={() => setMapOpen(false)} />}
    {regionOpen && <RegionPicker onPick={(lat, lon) => { setRegionOpen(false); spawnAt(lat, lon); }} onClose={() => setRegionOpen(false)} />}
    {(notice || scoreMessage) && <div className="notice" role="status"><span>{phase === "finished" ? scoreMessage || notice : notice}</span><button aria-label="Dismiss message" onClick={() => { setNotice(""); if (phase === "finished") setScoreMessage(""); }}>×</button></div>}
  </main>;
}
