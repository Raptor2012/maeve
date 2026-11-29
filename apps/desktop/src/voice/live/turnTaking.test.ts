import { describe, expect, it } from "@effect/vitest";

import { SAMPLE_RATE, TurnTaker } from "./turnTaking.ts";

const tone = (seconds: number, amplitude: number) => {
  const samples = new Float32Array(Math.round(seconds * SAMPLE_RATE));
  for (let index = 0; index < samples.length; index++) {
    samples[index] = amplitude * Math.sin((2 * Math.PI * 220 * index) / SAMPLE_RATE);
  }
  return samples;
};

function record() {
  const log: string[] = [];
  let audio = 0;
  const taker = new TurnTaker({
    start: (preRoll, bargeIn) => log.push(`start ${preRoll.length} ${bargeIn}`),
    audio: (block) => {
      audio += block.length;
    },
    end: () => log.push(`end ${audio}`),
  });
  return { taker, log };
}

describe("TurnTaker", () => {
  it("finds a spoken turn and ends it after a pause", () => {
    const { taker, log } = record();
    taker.push(tone(0.5, 0.001), false);
    taker.push(tone(1, 0.1), false);
    expect(log).toEqual(["start 3200 false"]);
    taker.push(tone(1, 0.001), false);
    expect(log).toHaveLength(2);
    expect(log[1]).toMatch(/^end \d+$/);
    expect(taker.speaking).toBe(false);
  });

  it("ignores a short click", () => {
    const { taker, log } = record();
    taker.push(tone(0.04, 0.2), false);
    taker.push(tone(0.5, 0.001), false);
    expect(log).toEqual([]);
  });

  it("needs louder, longer speech to talk over the assistant", () => {
    const { taker, log } = record();
    taker.push(tone(0.5, 0.001), true);
    // Echo just above the normal threshold does not interrupt.
    taker.push(tone(0.5, 0.013), true);
    expect(log).toEqual([]);
    taker.push(tone(0.2, 0.1), true);
    expect(log).toEqual(["start 3200 true"]);
  });

  it("follows the room's noise floor", () => {
    const { taker, log } = record();
    taker.push(tone(3, 0.006), false);
    expect(log).toEqual([]);
    taker.push(tone(0.2, 0.06), false);
    expect(log).toEqual(["start 3200 false"]);
  });

  it("forgets a turn in progress on reset", () => {
    const { taker, log } = record();
    taker.push(tone(0.3, 0.1), false);
    taker.reset();
    expect(taker.speaking).toBe(false);
    taker.push(tone(1, 0.001), false);
    expect(log).toEqual(["start 960 false"]);
  });
});
