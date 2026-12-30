import { describe, expect, it, vi } from "vitest";
import { createAudio, drivingMix } from "../src/game/audio";

const idle = { phase: "running" as const, speed: 0, gasPedal: 0, drifting: false, surface: "", hits: 0, checkpoint: 0 };
describe("synthesized driving audio", () => {
  it("responds to speed, throttle, drift and loose surfaces", () => {
    const base = drivingMix(idle), fast = drivingMix({ ...idle, speed: 28, gasPedal: 1 });
    expect(fast.engine).toBeGreaterThan(base.engine);
    expect(fast.frequency).toBeGreaterThan(base.frequency);
    expect(fast.wind).toBeGreaterThan(base.wind);
    expect(fast.skid).toBe(0);
    expect(drivingMix({ ...idle, speed: 28, drifting: true }).skid).toBeGreaterThan(0);
    expect(drivingMix({ ...idle, speed: 28, surface: "gravel" }).rolling).toBeGreaterThan(fast.rolling);
    expect(drivingMix({ ...idle, speed: -8 })).toEqual(drivingMix({ ...idle, speed: 8 }));
  });
  it("waits for a gesture, stays lazy when muted and reports unsupported audio", () => {
    const construct = vi.fn(function () { throw new Error("unsupported"); });
    vi.stubGlobal("AudioContext", construct);
    const report = vi.fn(), audio = createAudio(report);
    audio.update(idle, false);
    expect(construct).not.toHaveBeenCalled();
    audio.setMuted(true); audio.unlock();
    expect(construct).not.toHaveBeenCalled();
    const warning = vi.spyOn(console, "warn").mockImplementation(() => {});
    audio.setMuted(false); audio.unlock(); audio.unlock();
    expect(construct).toHaveBeenCalledTimes(1);
    expect(report).toHaveBeenCalledWith(expect.stringContaining("unavailable"));
    audio.dispose(); warning.mockRestore(); vi.unstubAllGlobals();
  });
});
