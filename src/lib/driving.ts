import { Challenge, HIGHWAY_SPEED, MAX_SPEED, PENALTY_SECONDS, Point, STEP } from "./model";
import { Graph, cellKey, distance, forbidsTurn, project, shortestPath } from "./graph";
export type Controls = {
  throttle: boolean; brake: boolean; left: boolean; right: boolean; handbrake?: boolean;
  // Analog gamepad input; digital keys take precedence.
  steerAxis?: number; gas?: number; stop?: number;
};
export type Car = {
  x: number; z: number; y: number; heading: number; speed: number; edge: number;
  vx: number; vz: number; vy: number; drifting: boolean;
  elapsed: number; travelled: number; phase: "ready" | "running" | "finished"; hits: number;
  yawRate: number; steer: number; gasPedal: number; brakePedal: number;
  gear: "D" | "R"; shift: number; ax: number; ay: number;
  surface: string; wrongWay: number; trail: { way: string; x: number; z: number; dx: number; dz: number } | null;
  checkpoint: number; penalties: number; notice: string; noticeUntil: number;
};
const MASS = 1300, INERTIA = 1800, FRONT = 1.25, REAR = 1.45, WHEELBASE = FRONT + REAR;
const FRONT_STIFFNESS = 100000, REAR_STIFFNESS = 125000, GRIP = 1.35, G = 9.81, CG_HEIGHT = .5;
const SUBSTEPS = 4, SHIFT_DELAY = .2;
// Grip relative to asphalt for OSM surface values; anything unlisted drives like asphalt.
export const SURFACES: Record<string, { grip: number; label: string }> = {
  concrete: { grip: .97, label: "Concrete" }, "concrete:plates": { grip: .95, label: "Concrete slabs" },
  paving_stones: { grip: .92, label: "Paving stones" }, sett: { grip: .85, label: "Stone setts" },
  cobblestone: { grip: .8, label: "Cobblestones" }, unhewn_cobblestone: { grip: .75, label: "Rough cobbles" },
  compacted: { grip: .78, label: "Gravel" }, fine_gravel: { grip: .75, label: "Gravel" }, gravel: { grip: .7, label: "Gravel" },
  unpaved: { grip: .7, label: "Unpaved" }, ground: { grip: .65, label: "Earth" }, dirt: { grip: .65, label: "Earth" },
  grass: { grip: .6, label: "Grass" }
};
const resting = () => ({ yawRate: 0, steer: 0, gasPedal: 0, brakePedal: 0, gear: "D" as const, shift: 0, ax: 0, ay: 0,
  surface: "", wrongWay: 0, trail: null });
const clamp = (value: number, min: number, max: number) => Math.max(min, Math.min(max, value));
const approach = (value: number, target: number, step: number) => value + clamp(target - value, -step, step);

// Rear-wheel-drive bicycle model in the body frame: u forward, v to the left, r anticlockwise.
function vehicle(car: Car, input: Controls, dt: number, top: number) {
  const sinH = Math.sin(car.heading), cosH = Math.cos(car.heading);
  let u = car.vx * sinH + car.vz * cosH, v = car.vx * cosH - car.vz * sinH, r = car.yawRate;
  let { gear, shift, steer, gasPedal, brakePedal, ax, ay } = car, heading = car.heading;
  const gas = input.throttle ? 1 : clamp(input.gas ?? 0, 0, 1), stop = input.brake ? 1 : clamp(input.stop ?? 0, 0, 1);
  // Select the other gear by holding its pedal while (nearly) stationary.
  const wantsOther = gear === "D" ? stop > .1 && gas < .1 && u < .5 : gas > .1 && stop < .1 && u > -.5;
  shift = wantsOther ? shift + dt : 0;
  if (shift >= SHIFT_DELAY) { gear = gear === "D" ? "R" : "D"; shift = 0; }
  const drive = gear === "D" ? gas : stop, braking = gear === "D" ? stop : gas;
  gasPedal = approach(gasPedal, wantsOther ? 0 : drive, (drive > gasPedal ? 3.5 : 8) * dt);
  brakePedal = approach(brakePedal, braking, (braking > brakePedal ? 6 : 10) * dt);

  const turn = input.left || input.right ? (input.left ? 1 : 0) - (input.right ? 1 : 0) : clamp(input.steerAxis ?? 0, -1, 1);
  const speed = Math.hypot(u, v);
  const surface = SURFACES[car.surface]?.grip ?? 1, grip = GRIP * surface;
  // Speed-sensitive rack: full lock when parking, about the grip limit at speed.
  const lock = Math.min(.61, Math.atan(WHEELBASE * grip * G / Math.max(speed * speed, 1)) * (input.handbrake ? 1.25 : 1.15));
  const target = turn * lock;
  steer = approach(steer, target, (Math.abs(target) < Math.abs(steer) ? 3 : 1.8) * dt);

  const h = dt / SUBSTEPS;
  for (let i = 0; i < SUBSTEPS; i++) {
    const transfer = MASS * ax * CG_HEIGHT / WHEELBASE;
    const frontLoad = clamp(MASS * G * REAR / WHEELBASE - transfer, MASS * G * .2, MASS * G * .8);
    const rearLoad = clamp(MASS * G * FRONT / WHEELBASE + transfer, MASS * G * .2, MASS * G * .8);
    const rolling = clamp(u / .3, -1, 1);
    const engine = gear === "D" ? gasPedal * Math.min(6500, 110000 / Math.max(Math.abs(u), 1))
      : u > -10 ? -gasPedal * 4500 : 0;
    const brakes = -brakePedal * 11000 * rolling;
    const coast = -(.45 * u * Math.abs(u) + (200 + (gasPedal ? 0 : 500) + (1 - surface) * 1500) * rolling);
    const frontX = clamp(brakes * .6, -grip * frontLoad, grip * frontLoad);
    const rearX = clamp(engine + brakes * .4 - (input.handbrake ? 3500 * rolling : 0), -grip * rearLoad, grip * rearLoad);
    const divisor = Math.max(Math.abs(u), 3);
    const frontSlip = Math.atan((v + FRONT * r - u * steer) / divisor), rearSlip = Math.atan((v - REAR * r) / divisor);
    const frontLimit = Math.sqrt((grip * frontLoad) ** 2 - frontX ** 2);
    // Traction control: engine power never costs rear cornering grip, so only the handbrake drifts.
    // Grippier rear tyres give road-car understeer rather than a knife edge.
    const rearLimit = 1.15 * grip * rearLoad;
    const frontY = clamp(-FRONT_STIFFNESS * frontSlip, -frontLimit, frontLimit);
    const rearY = clamp(-REAR_STIFFNESS * rearSlip, -rearLimit, rearLimit) * (input.handbrake ? .7 : 1);
    const forceX = rearX + frontX * Math.cos(steer) - frontY * Math.sin(steer) + coast;
    const forceY = rearY + frontY * Math.cos(steer) + frontX * Math.sin(steer);
    ax = forceX / MASS; ay = forceY / MASS;
    const du = ax + v * r, dv = ay - u * r;
    const dr = (FRONT * (frontY * Math.cos(steer) + frontX * Math.sin(steer)) - REAR * rearY) / INERTIA;
    u += du * h; v += dv * h; r += dr * h;
    if (!input.handbrake) {
      // Stability assist: once the rear slides, damp yaw towards what the steering asks for.
      const sliding = clamp((Math.abs(rearSlip) - .05) / .1, 0, 1);
      const limit = grip * G / Math.max(Math.abs(u), 3);
      r += (clamp(u * Math.tan(steer) / WHEELBASE, -limit, limit) - r) * (1 - Math.exp(-10 * sliding * h));
      v *= Math.exp(-3 * h);
    }
    // Tyre slip is ill-defined near standstill, so blend into rolling geometry.
    const blend = clamp((Math.hypot(u, v) - 1) / 4, 0, 1);
    if (blend < 1) {
      const rollingYaw = u * Math.tan(steer) / WHEELBASE, settle = 1 - Math.exp(-(1 - blend) * 30 * h);
      r += (rollingYaw - r) * settle; v += (rollingYaw * REAR - v) * settle;
    }
    if (!gasPedal && Math.hypot(u, v) < .15) { u = v = r = ax = ay = 0; }
    heading += r * h;
  }
  u = clamp(u, -10, top);
  const sin = Math.sin(heading), cos = Math.cos(heading);
  let vx = u * sin + v * cos, vz = u * cos - v * sin;
  const limit = Math.max(1, Math.hypot(vx, vz) / top);
  vx /= limit; vz /= limit;
  return { vx, vz, heading, yawRate: r, steer, gasPedal, brakePedal, gear, shift, ax, ay };
}
export function createCar(graph: Graph, challenge: Challenge): Car {
  const p = graph.nodes.get(challenge.start)!;
  // A picked spawn faces its destination; seeded routes keep their original heading.
  const first = challenge.custom ? shortestPath(graph, challenge.start, challenge.end).path[0] : undefined;
  const outgoing = graph.adj.get(challenge.start)!.find(link => link.edge === first) ??
    graph.adj.get(challenge.start)!.find(link => graph.component.has(link.to));
  // A picked spawn can be where a one-way street ends at the map edge, with no legal way out.
  const edge = outgoing?.edge ?? graph.edges.find(e => e.enabled && (e.a === challenge.start || e.b === challenge.start))!.id;
  const { a, b } = graph.edges[edge], q = graph.nodes.get(a === challenge.start ? b : a)!;
  return { x: p[0], z: p[1], y: graph.elevations.get(challenge.start) ?? 0,
    heading: Math.atan2(q[0] - p[0], q[1] - p[1]), speed: 0, edge,
    vx: 0, vz: 0, vy: 0, drifting: false, elapsed: 0, travelled: 0, phase: "ready", hits: 0, ...resting(),
    checkpoint: 0, penalties: 0, notice: "", noticeUntil: 0 };
}
// Where the driver is heading next: the following checkpoint on a tour, otherwise the finish.
export const targetNode = (car: Car, challenge: Challenge) =>
  challenge.checkpoints?.[car.checkpoint]?.node ?? challenge.end;

function penalise(car: Car, notice: string) {
  car.penalties++; car.elapsed += PENALTY_SECONDS;
  car.notice = `${notice} +${PENALTY_SECONDS} s`; car.noticeUntil = car.elapsed + 3;
}

// Wrong-way driving and banned turns cost time rather than blocking the car.
function trafficRules(car: Car, graph: Graph, moved: number) {
  const speed = Math.hypot(car.vx, car.vz);
  if (speed < 3) return;
  const dx = car.vx / speed, dz = car.vz / speed;
  const aligned = (graph.cells.get(cellKey(car.x, car.z)) ?? []).map(e => {
    const pr = project([car.x, car.z], e);
    return { e, pr, along: (dx * (e.q[0] - e.p[0]) + dz * (e.q[1] - e.p[1])) / e.length };
  }).filter(({ e, pr, along }) => pr.distance <= e.width / 2 && Math.abs(pr.y - car.y) < .8 && Math.abs(along) > .8)
    .sort((a, b) => a.pr.distance - b.pr.distance);
  if (!aligned.length) return;
  if (aligned.some(({ e, along }) => along > 0 ? e.forward : e.backward)) car.wrongWay = 0;
  else if (car.wrongWay >= 0) {
    car.wrongWay += moved;
    if (car.wrongWay > 12) { penalise(car, "Wrong way"); car.wrongWay = -1; }
  }
  const way = (aligned.find(({ e }) => e.way === car.trail?.way) ?? aligned[0]).e.way;
  const last = car.trail;
  if (last && last.way !== way) for (const [node, rules] of graph.restrictions) {
    const via = graph.nodes.get(node)!;
    if (distance([car.x, car.z], via) < 30 && distance([last.x, last.z], via) < 40 &&
        (via[0] - last.x) * last.dx + (via[1] - last.z) * last.dz > 0 && forbidsTurn(rules, last.way, way)) {
      penalise(car, "Illegal turn"); break;
    }
  }
  car.trail = { way, x: car.x, z: car.z, dx, dz };
}
export function stepCar(car: Car, input: Controls, graph: Graph, challenge: Challenge,
  collides: (p: Point, y: number) => boolean, dt = STEP,
  contactNormal?: (p: Point, y: number, from: Point) => Point | null): Car {
  if (car.phase !== "running") return car;
  const magnitude = Math.hypot(car.vx, car.vz);
  // Autobahns allow more speed; leaving one bleeds the excess off rather than cutting it.
  const kind = graph.edges[car.edge]?.kind ?? "";
  const fast = kind === "motorway" || kind === "motorway_link" || kind === "trunk";
  const top = fast ? HIGHWAY_SPEED : Math.max(MAX_SPEED, magnitude - 6 * dt);
  const next = { ...car, ...vehicle(car, input, dt, top), elapsed: car.elapsed + dt };
  const sin = Math.sin(next.heading), cos = Math.cos(next.heading);

  const support = (p: Point) => {
    const { minX, minZ, maxX, maxZ } = graph.bounds;
    if (p[0] < minX + 1.1 || p[0] > maxX - 1.1 || p[1] < minZ + 1.1 || p[1] > maxZ - 1.1) return null;
    const open = !graph.open || graph.open(p);
    const near = (graph.cells.get(cellKey(...p)) ?? []).map(e => ({ e, pr: project(p, e) }))
      .filter(({ e, pr }) => pr.distance <= e.width / 2 + (open ? .5 : 1.5));
    const road = near.filter(({ pr }) => Math.abs(pr.y - car.y) < .8).sort((a, b) => a.pr.distance - b.pr.distance)[0];
    // Keep underground cars inside their trench and out-of-town cars on the carriageway.
    if (!road && (car.y < -.5 || !open)) return null;
    // The river and the retaining walls of open ramps are solid; bridges and tunnels leave the ground free.
    if (!road && car.y < .5 && (graph.inWater(p) ||
        near.some(({ e, pr }) => !e.bridge && !e.tunnel && Math.abs(pr.y - car.y) >= .8))) return null;
    const floor = road?.pr.y ?? 0;
    const falling = car.y > floor + .3;
    const vy = falling ? car.vy - 20 * dt : 0;
    const y = falling ? Math.max(floor, car.y + vy * dt) : floor;
    if (collides(p, y)) return null;
    return { y, vy: y === floor ? 0 : vy, edge: road?.e.id ?? car.edge, surface: road?.e.surface ?? "" };
  };
  // Outward-facing wall of the open area: towards the nearest road, else square to the city edge.
  const wallNormal = (p: Point): Point | null => {
    if (!graph.open || graph.open(p)) return null;
    let best: Point | null = null, gap = 25;
    for (const e of [...graph.cells.get(cellKey(...p)) ?? [], ...graph.cells.get(cellKey(car.x, car.z)) ?? []]) {
      const pr = project(p, e);
      if (Math.abs(pr.y - car.y) >= .8 || pr.distance - e.width / 2 >= gap || pr.distance < 1e-6) continue;
      gap = pr.distance - e.width / 2;
      best = [(pr.point[0] - p[0]) / pr.distance, (pr.point[1] - p[1]) / pr.distance];
    }
    if (best) return best;
    if (!graph.open([car.x, car.z])) return null;
    return graph.open([p[0], car.z]) ? [0, Math.sign(car.z - p[1])] : [Math.sign(car.x - p[0]), 0];
  };
  const p: Point = [car.x + next.vx * dt, car.z + next.vz * dt];
  let accepted = support(p);
  if (!accepted) {
    const normal = collides(p, car.y) ? contactNormal?.(p, car.y, [car.x, car.z]) : wallNormal(p);
    if (normal) {
      // Stop at the first contact, reflect the normal component, and retain wall-parallel motion.
      let low = 0, high = 1;
      for (let i = 0; i < 12; i++) {
        const mid = (low + high) / 2;
        if (support([car.x + (p[0] - car.x) * mid, car.z + (p[1] - car.z) * mid])) low = mid;
        else high = mid;
      }
      const impactX = car.x + (p[0] - car.x) * low, impactZ = car.z + (p[1] - car.z) * low;
      const into = Math.min(0, next.vx * normal[0] + next.vz * normal[1]);
      const tangent: Point = [-normal[1], normal[0]];
      let along = next.vx * tangent[0] + next.vz * tangent[1];
      const previousAlong = car.vx * tangent[0] + car.vz * tangent[1];
      // Tyre forces keep pushing into a wall; don't turn that into repeated tangential braking.
      if (next.brakePedal < .05 && !input.handbrake && along * previousAlong > 0 &&
          Math.abs(along) < Math.abs(previousAlong) * .997)
        along = previousAlong * .997;
      next.vx = along * tangent[0] - into * normal[0] * .22;
      next.vz = along * tangent[1] - into * normal[1] * .22;
      const remaining = dt * (1 - low);
      const out: Point = [impactX + next.vx * remaining, impactZ + next.vz * remaining];
      accepted = support(out);
      if (accepted) { p[0] = out[0]; p[1] = out[1]; }
      else { p[0] = impactX; p[1] = impactZ; accepted = support(p); }
    } else {
      const xOnly: Point = [p[0], car.z], zOnly: Point = [car.x, p[1]];
      const xSupport = support(xOnly), zSupport = support(zOnly);
      if (xSupport && (!zSupport || Math.abs(next.vx) >= Math.abs(next.vz))) {
        p[1] = car.z; next.vz = 0; accepted = xSupport;
      } else if (zSupport) {
        p[0] = car.x; next.vx = 0; accepted = zSupport;
      } else {
        p[0] = car.x; p[1] = car.z; next.vx = 0; next.vz = 0;
      }
    }
    next.yawRate *= .5;
    if (magnitude > 3) next.hits++;
  }
  if (accepted) {
    next.x = p[0]; next.z = p[1]; next.y = accepted.y; next.vy = accepted.vy; next.edge = accepted.edge;
    next.surface = accepted.surface;
    const moved = distance([car.x, car.z], p);
    next.travelled += moved;
    trafficRules(next, graph, moved);
  }
  next.speed = Math.hypot(next.vx, next.vz) * (next.vx * sin + next.vz * cos < 0 ? -1 : 1);
  next.drifting = Math.abs(next.speed) > 3 && (!!input.handbrake || Math.abs(next.vx * cos - next.vz * sin) > 3);
  const stop = challenge.checkpoints?.[next.checkpoint];
  const stops = challenge.checkpoints?.length ?? 0;
  if (stop && next.checkpoint < stops - 1 && distance([next.x, next.z], graph.nodes.get(stop.node)!) < 15) {
    next.checkpoint++; next.notice = `Reached ${stop.name}`; next.noticeUntil = next.elapsed + 3;
  }
  const goal = graph.nodes.get(challenge.end)!;
  if (distance([next.x, next.z], goal) < 10 && next.checkpoint >= stops - 1 &&
      Math.abs(next.y - (graph.elevations.get(challenge.end) ?? 0)) < 2 &&
      next.travelled >= challenge.minimumDistance - 10) {
    next.phase = "finished"; next.speed = 0; next.vx = 0; next.vz = 0; next.vy = 0; next.drifting = false;
    Object.assign(next, resting());
  }
  return next;
}
export function recoverCar(car: Car, graph: Graph, blocked?: (p: Point, y: number) => boolean): Car {
  let edge = graph.edges[car.edge], pr = project([car.x, car.z], edge);
  let best = pr.distance + Math.abs(pr.y - car.y) * 20;
  for (const candidate of graph.edges) {
    if (!candidate.enabled || !graph.component.has(candidate.a) || !graph.component.has(candidate.b)) continue;
    const candidatePoint = project([car.x, car.z], candidate);
    const score = candidatePoint.distance + Math.abs(candidatePoint.y - car.y) * 20;
    if (score < best) { edge = candidate; pr = candidatePoint; best = score; }
  }
  const heading = Math.atan2(edge.q[0] - edge.p[0], edge.q[1] - edge.p[1]) + (edge.forward ? 0 : Math.PI);
  // Back up past a parked obstacle rather than recovering inside it.
  let [x, z] = pr.point;
  for (let back = 2; blocked?.([x, z], pr.y) && back <= 40; back += 2) {
    x = pr.point[0] - Math.sin(heading) * back; z = pr.point[1] - Math.cos(heading) * back;
  }
  return { ...car, ...resting(), x, z, y: pr.y, speed: 0, edge: edge.id,
    vx: 0, vz: 0, vy: 0, drifting: false, heading,
    elapsed: car.elapsed + (car.phase === "running" ? 3 : 0) };
}
