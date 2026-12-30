import type { Car } from "@/lib/driving";

type Frame = Pick<Car, "phase" | "speed" | "gasPedal" | "drifting" | "surface" | "hits" | "checkpoint">;
const clamp = (n: number) => Math.max(0, Math.min(1, n));

export function drivingMix(car: Frame) {
  const speed = Math.abs(car.speed), gear = Math.min(5, Math.floor(speed / 10));
  const loose = /gravel|compacted|dirt|ground|unpaved|grass/.test(car.surface);
  return {
    frequency: 29 + (speed - gear * 10) * 3.2 + gear * 3 + car.gasPedal * 14,
    engine: .045 + car.gasPedal * .07,
    rolling: clamp(speed / 35) * (loose ? .09 : .025),
    skid: car.drifting ? clamp(speed / 12) * .075 : 0,
    wind: clamp(speed / 60) ** 2 * .055
  };
}

/** Small synthesized soundscape; no network, samples, or AudioContext before a user gesture. */
export function createAudio(onError: (message: string) => void) {
  let context: AudioContext | undefined, master: GainNode, compressor: DynamicsCompressorNode;
  let engine: OscillatorNode, harmonic: OscillatorNode, engineGain: GainNode;
  let rolling: GainNode, skid: GainNode, wind: GainNode, noise: AudioBuffer;
  let muted = false, disposed = false, failed = false, paused = true;
  let previous: Frame | undefined, lastImpact = -Infinity;
  const sources = new Set<AudioScheduledSourceNode>();
  const retain = <T extends AudioScheduledSourceNode>(source: T) => {
    sources.add(source); source.onended = () => { sources.delete(source); source.disconnect(); };
    return source;
  };
  const gain = (value: number, destination: AudioNode) => {
    const node = context!.createGain(); node.gain.value = value; node.connect(destination); return node;
  };
  const smooth = (param: AudioParam, value: number, time = .07) =>
    param.setTargetAtTime(value, context!.currentTime, time);
  const oscillator = (frequency: number, type: OscillatorType, destination: AudioNode) => {
    const node = retain(context!.createOscillator());
    node.type = type; node.frequency.value = frequency; node.connect(destination); node.start(); return node;
  };
  const hiss = (frequency: number, type: BiquadFilterType) => {
    const level = gain(0, compressor), filter = context!.createBiquadFilter();
    filter.type = type; filter.frequency.value = frequency; filter.Q.value = .7; filter.connect(level);
    const source = retain(context!.createBufferSource());
    source.buffer = noise; source.loop = true; source.connect(filter); source.start();
    return level;
  };
  const tones = (frequencies: number[]) => {
    if (!context || muted || paused || context.state !== "running") return;
    frequencies.forEach((frequency, index) => {
      const start = context!.currentTime + index * .13, end = start + .23;
      const envelope = gain(0, compressor), tone = retain(context!.createOscillator());
      tone.type = "sine"; tone.frequency.value = frequency;
      envelope.gain.setValueAtTime(0, start);
      envelope.gain.linearRampToValueAtTime(.12, start + .012);
      envelope.gain.exponentialRampToValueAtTime(.001, end);
      tone.connect(envelope); tone.onended = () => { sources.delete(tone); tone.disconnect(); envelope.disconnect(); };
      tone.start(start); tone.stop(end);
    });
  };
  const impact = (strength: number) => {
    if (!context || muted || paused || context.currentTime - lastImpact < .22) return;
    lastImpact = context.currentTime;
    const envelope = gain(0, compressor), filter = context.createBiquadFilter();
    filter.type = "lowpass"; filter.frequency.value = 550;
    const source = retain(context.createBufferSource()); source.buffer = noise;
    envelope.gain.setValueAtTime(.08 + strength * .2, context.currentTime);
    envelope.gain.exponentialRampToValueAtTime(.001, context.currentTime + .2);
    source.connect(filter); filter.connect(envelope);
    source.onended = () => { sources.delete(source); source.disconnect(); filter.disconnect(); envelope.disconnect(); };
    source.start(); source.stop(context.currentTime + .22);
  };
  return {
    unlock() {
      if (disposed || failed || muted) return;
      try {
        if (!context) {
          context = new AudioContext();
          master = gain(0, context.destination);
          compressor = context.createDynamicsCompressor(); compressor.connect(master);
          compressor.threshold.value = -16; compressor.ratio.value = 5;
          noise = context.createBuffer(1, context.sampleRate * 2, context.sampleRate);
          const samples = noise.getChannelData(0);
          for (let i = 0; i < samples.length; i++) samples[i] = Math.random() * 2 - 1;
          engineGain = gain(0, compressor);
          const filter = context.createBiquadFilter(); filter.type = "lowpass"; filter.frequency.value = 550; filter.connect(engineGain);
          engine = oscillator(30, "sawtooth", filter);
          harmonic = oscillator(60, "triangle", gain(.35, filter));
          rolling = hiss(650, "lowpass"); skid = hiss(1800, "bandpass"); wind = hiss(300, "lowpass");
        }
        void context.resume().catch(error => {
          console.warn("Audio resume failed", error); onError("Sound could not start. Tap Sound to try again.");
        });
      } catch (error) {
        failed = true; console.warn("Audio unavailable", error);
        onError("Sound is unavailable in this browser. You can still play silently.");
      }
    },
    setMuted(value: boolean) {
      muted = value;
      if (context) smooth(master.gain, muted || paused ? 0 : .6, .025);
    },
    update(car: Frame, suspended: boolean) {
      paused = suspended;
      if (context && !failed) {
        smooth(master.gain, muted || paused ? 0 : .6, .025);
        const mix = drivingMix(car), running = car.phase === "running";
        smooth(engine.frequency, mix.frequency); smooth(harmonic.frequency, mix.frequency * 2);
        smooth(engineGain.gain, running ? mix.engine : 0);
        smooth(rolling.gain, running ? mix.rolling : 0);
        smooth(skid.gain, running ? mix.skid : 0, .035);
        smooth(wind.gain, running ? mix.wind : 0);
        if (car.phase === "running" && previous?.phase !== "running") tones([330, 440, 660]);
        if (car.phase === "finished" && previous?.phase === "running") tones([523, 659, 784, 1047]);
        if (running && previous?.phase === "running") {
          if (car.hits > previous.hits) impact(clamp(Math.abs(previous.speed) / 30));
          if (car.checkpoint > previous.checkpoint) tones([660, 880]);
        }
      }
      previous = { ...car };
    },
    dispose() {
      disposed = true;
      for (const source of sources) source.stop();
      sources.clear();
      if (context) void context.close();
    }
  };
}
