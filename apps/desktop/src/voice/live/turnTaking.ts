// Decides from microphone energy when the user starts and finishes a turn in a live
// conversation, including speaking over the assistant (barge-in).

export const SAMPLE_RATE = 16000;
const BLOCK = SAMPLE_RATE / 50;
const PRE_ROLL_BLOCKS = 10;
const ONSET_BLOCKS = 3;
const BARGE_IN_BLOCKS = 5;
const END_QUIET_BLOCKS = 32;
const MAX_TURN_BLOCKS = 50 * 30;
const MIN_THRESHOLD = 0.01;
// Speech must clear the room's noise floor by this much.
const FLOOR_MARGIN = 3.5;
// Leftover echo of the assistant's voice must not count as the user talking over it.
const ECHO_MARGIN = 1.8;

export interface TurnEvents {
  /** The user started a turn; `preRoll` holds the audio just before it was detected. */
  readonly start: (preRoll: Float32Array, bargeIn: boolean) => void;
  readonly audio: (block: Float32Array) => void;
  readonly end: () => void;
}

export class TurnTaker {
  private pending = new Float32Array(0);
  private preRoll: Float32Array[] = [];
  private floor = 0.003;
  private speechRun = 0;
  private quietRun = 0;
  private turnBlocks = 0;
  private inTurn = false;
  level = 0;

  private readonly events: TurnEvents;

  constructor(events: TurnEvents) {
    this.events = events;
  }

  get speaking(): boolean {
    return this.inTurn;
  }

  /** Feeds 16 kHz microphone samples; `assistantAudible` while the assistant's voice plays. */
  push(samples: Float32Array, assistantAudible: boolean): void {
    const joined = new Float32Array(this.pending.length + samples.length);
    joined.set(this.pending);
    joined.set(samples, this.pending.length);
    let offset = 0;
    for (; offset + BLOCK <= joined.length; offset += BLOCK) {
      this.block(joined.slice(offset, offset + BLOCK), assistantAudible);
    }
    this.pending = joined.slice(offset);
  }

  /** Drops any turn in progress, as when the microphone is muted or handed to dictation. */
  reset(): void {
    this.pending = new Float32Array(0);
    this.preRoll = [];
    this.speechRun = 0;
    this.quietRun = 0;
    this.inTurn = false;
  }

  private block(block: Float32Array, assistantAudible: boolean) {
    let energy = 0;
    for (const sample of block) energy += sample * sample;
    const rms = Math.sqrt(energy / block.length);
    this.level = rms;
    const threshold =
      Math.max(MIN_THRESHOLD, this.floor * FLOOR_MARGIN) * (assistantAudible ? ECHO_MARGIN : 1);
    if (this.inTurn) {
      this.events.audio(block);
      this.turnBlocks++;
      this.quietRun = rms >= threshold * 0.6 ? 0 : this.quietRun + 1;
      if (this.quietRun >= END_QUIET_BLOCKS || this.turnBlocks >= MAX_TURN_BLOCKS) {
        this.inTurn = false;
        this.speechRun = 0;
        this.events.end();
      }
      return;
    }
    const voiced = rms >= threshold;
    if (!voiced) this.floor += (rms - this.floor) * 0.05;
    this.preRoll.push(block);
    if (this.preRoll.length > PRE_ROLL_BLOCKS) this.preRoll.shift();
    this.speechRun = voiced ? this.speechRun + 1 : 0;
    if (this.speechRun < (assistantAudible ? BARGE_IN_BLOCKS : ONSET_BLOCKS)) return;
    this.inTurn = true;
    this.quietRun = 0;
    this.turnBlocks = this.preRoll.length;
    const preRoll = new Float32Array(this.preRoll.length * BLOCK);
    this.preRoll.forEach((buffered, index) => preRoll.set(buffered, index * BLOCK));
    this.preRoll = [];
    this.events.start(preRoll, assistantAudible);
  }
}
