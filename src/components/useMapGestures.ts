import { PointerEvent, MouseEvent, KeyboardEvent, RefObject, useEffect, useRef } from "react";
import { Point } from "@/lib/model";

type Move = (factor: number, px?: number, pz?: number, dx?: number, dz?: number) => void;

/** Wheel, pinch, drag and keyboard navigation for a map canvas; `pick` receives clicks that aren't drags. */
export function useMapGestures(canvas: RefObject<HTMLCanvasElement | null>, move: Move, pick: (at: Point) => void) {
  const pointers = useRef(new Map<number, Point>()), travel = useRef(0);
  // React's wheel listener is passive, so the page would scroll or zoom with the map.
  useEffect(() => {
    const element = canvas.current!;
    const wheel = (e: WheelEvent) => {
      e.preventDefault();
      const box = element.getBoundingClientRect();
      // Trackpad pinches arrive as small ctrl+wheel steps.
      const delta = e.deltaY * (e.deltaMode === 1 ? 16 : 1) * (e.ctrlKey ? 8 : 1);
      move(Math.exp(-delta * .0015), e.clientX - box.left, e.clientY - box.top);
    };
    element.addEventListener("wheel", wheel, { passive: false });
    return () => element.removeEventListener("wheel", wheel);
  }, [canvas, move]);

  const local = (event: PointerEvent<HTMLCanvasElement> | MouseEvent<HTMLCanvasElement>): Point => {
    const box = event.currentTarget.getBoundingClientRect();
    return [event.clientX - box.left, event.clientY - box.top];
  };
  const release = (event: PointerEvent<HTMLCanvasElement>) => { pointers.current.delete(event.pointerId); };
  return {
    onPointerDown(event: PointerEvent<HTMLCanvasElement>) {
      if (event.button) return;
      if (!pointers.current.size) travel.current = 0;
      else travel.current = Infinity;
      pointers.current.set(event.pointerId, local(event));
      event.currentTarget.setPointerCapture(event.pointerId);
    },
    onPointerMove(event: PointerEvent<HTMLCanvasElement>) {
      const from = pointers.current.get(event.pointerId);
      if (!from) return;
      const to = local(event), other = [...pointers.current].find(([id]) => id !== event.pointerId)?.[1];
      pointers.current.set(event.pointerId, to);
      travel.current += Math.hypot(to[0] - from[0], to[1] - from[1]);
      if (!other) { move(1, undefined, undefined, to[0] - from[0], to[1] - from[1]); return; }
      // Two fingers: zoom by how far they spread, and follow their midpoint.
      const spread = Math.hypot(from[0] - other[0], from[1] - other[1]);
      move(spread ? Math.hypot(to[0] - other[0], to[1] - other[1]) / spread : 1,
        (from[0] + other[0]) / 2, (from[1] + other[1]) / 2, (to[0] - from[0]) / 2, (to[1] - from[1]) / 2);
    },
    onPointerUp: release, onPointerCancel: release, onLostPointerCapture: release,
    // The click that ends a drag or pinch places nothing.
    onClick(event: MouseEvent<HTMLCanvasElement>) { if (travel.current <= 6) pick(local(event)); },
    onKeyDown(event: KeyboardEvent) {
      const pan: Record<string, Point> = { ArrowLeft: [80, 0], ArrowRight: [-80, 0], ArrowUp: [0, 80], ArrowDown: [0, -80] };
      if (event.key === "+" || event.key === "=") move(1.5);
      else if (event.key === "-") move(1 / 1.5);
      else if (event.key === "0") move(0);
      else if (pan[event.key]) move(1, undefined, undefined, ...pan[event.key]);
      else return;
      event.preventDefault();
    }
  };
}
