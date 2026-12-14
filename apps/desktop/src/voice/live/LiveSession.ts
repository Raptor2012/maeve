// oxlint-disable effecttsgo/global-timers, effecttsgo/global-date -- Live audio runs on WebSocket and microphone callbacks outside Effect.
// A live spoken conversation with Maeve through llama-server's realtime endpoint (LFM3-Audio).
// Each turn is also transcribed and routed: chat is answered by the voice model, requests for
// project work go to the coding agent, and the agent's replies come back as short spoken updates.

import { SAMPLE_RATE, TurnTaker } from "@t3tools/client-runtime/voice-input/turnTaking";

export type LiveState = "starting" | "listening" | "hearing" | "thinking" | "speaking";

export interface HeardWords {
  readonly text: string;
  readonly agent: boolean;
}

export interface LiveSessionOptions {
  /** llama-server's base URL, for example http://127.0.0.1:8080. */
  readonly url: string;
  readonly play: (pcm: Float32Array, sampleRate: number) => void;
  readonly flush: () => void;
  readonly hear: (samples: Float32Array, agentSaid: string | undefined) => Promise<HeardWords>;
  readonly sendToAgent: (text: string) => Promise<void>;
  readonly onState: (state: LiveState) => void;
  readonly onWords: (who: "you" | "maeve", text: string) => void;
  /** The connection ended without `close()`. */
  readonly onClosed: (reason: string) => void;
  readonly log: (message: string, detail?: Record<string, unknown>) => void;
}

// LFM3-Audio was trained on the last line. Without it, or with rules about tagged messages, the
// 2B model tends to repeat the user's words or the tags.
const LIVE_INSTRUCTIONS = `You are Maeve, the voice of T3 Code, talking with a software developer. Speak naturally and warmly, like a quick-witted colleague. Keep every reply short: one to three spoken sentences, with no lists, markdown or code.
A separate coding agent runs T3 Code and does all work on the developer's project. You cannot see or change code yourself, so never claim to have done project work or invent its results.

Respond with interleaved text and audio.`;

const AGENT_CONTEXT_MS = 120_000;
const APPEND_BLOCKS = 5;
const MAX_RELAY_CHARS = 1500;

interface Reply {
  /** Held until the turn is routed; dropped when the turn went to the agent or was talked over. */
  gate: "held" | "open" | "drop";
  held: Float32Array[];
  started: boolean;
  text: string;
}

const toBase64 = (samples: Float32Array) => {
  const pcm = new Int16Array(samples.length);
  for (let index = 0; index < samples.length; index++) {
    pcm[index] = Math.max(-1, Math.min(1, samples[index]!)) * 0x7fff;
  }
  return Buffer.from(pcm.buffer).toString("base64");
};

const fromBase64 = (payload: string) => {
  const bytes = Buffer.from(payload, "base64");
  const pcm = new Int16Array(bytes.buffer, bytes.byteOffset, bytes.byteLength >> 1);
  const samples = new Float32Array(pcm.length);
  for (let index = 0; index < pcm.length; index++) samples[index] = pcm[index]! / 0x8000;
  return samples;
};

const join = (chunks: readonly Float32Array[]) => {
  const joined = new Float32Array(chunks.reduce((sum, chunk) => sum + chunk.length, 0));
  let offset = 0;
  for (const chunk of chunks) {
    joined.set(chunk, offset);
    offset += chunk.length;
  }
  return joined;
};

export class LiveSession {
  readonly ready: Promise<void>;
  private readonly socket: WebSocket;
  private readonly taker: TurnTaker;
  private outputRate = 24000;
  private closed = false;
  private state: LiveState = "starting";
  private turn: Float32Array[] = [];
  private turnSeq = 0;
  private batch: Float32Array[] = [];
  private waiting: Float32Array[] = [];
  private generating = false;
  private afterDone: Array<() => void> = [];
  /** The newest reply asked for, which may wait behind one still generating. */
  private reply: Reply | undefined;
  /** The reply the server is generating now. */
  private active: Reply | undefined;
  private routing: Float32Array | undefined;
  private playUntil = 0;
  private relays: Array<{ kind: "reply" | "notice"; text: string }> = [];
  private agentSaid: { text: string; at: number } | undefined;
  private timer: ReturnType<typeof setTimeout> | undefined;

  private readonly options: LiveSessionOptions;

  constructor(options: LiveSessionOptions) {
    this.options = options;
    this.taker = new TurnTaker({
      start: (preRoll, bargeIn) => this.startTurn(preRoll, bargeIn),
      audio: (block) => {
        this.turn.push(block);
        this.append(block);
      },
      end: () => this.endTurn(),
    });
    const url = new URL("/v1/realtime", options.url);
    url.protocol = url.protocol === "https:" ? "wss:" : "ws:";
    this.socket = new WebSocket(url);
    this.ready = new Promise((resolve, reject) => {
      this.socket.addEventListener("message", ({ data }) => {
        let event: Record<string, any>;
        try {
          event = JSON.parse(String(data));
        } catch {
          return;
        }
        if (event.type === "session.updated") resolve();
        this.receive(event);
      });
      this.socket.addEventListener("close", () => {
        reject(new Error("The live voice server closed the connection."));
        if (!this.closed) {
          this.closed = true;
          this.stopTimer();
          this.options.onClosed("The live voice server disconnected.");
        }
      });
    });
  }

  /** Feeds microphone audio at 16 kHz. */
  push(samples: Float32Array): void {
    if (this.closed || this.state === "starting") return;
    this.taker.push(samples, this.audible());
    this.updateState();
  }

  get level(): number {
    return this.taker.level;
  }

  /** Stops listening without ending the session, as while the user dictates or mutes. */
  pause(): void {
    if (this.taker.speaking) this.turnSeq++;
    this.taker.reset();
    this.turn = [];
    this.updateState();
  }

  /** Speaks the agent's reply once the user is not talking. */
  relay(text: string): void {
    const prose = text.trim().slice(0, MAX_RELAY_CHARS);
    if (!prose) return;
    this.relays.push({ kind: "reply", text: prose });
    this.agentSaid = { text: prose, at: Date.now() };
    this.drainRelays();
  }

  /** Speaks a short status update, such as a thread finishing, once the user is not talking. */
  announce(text: string): void {
    const notice = text.trim();
    if (!notice || this.relays.some((relay) => relay.text === notice)) return;
    this.relays.push({ kind: "notice", text: notice });
    this.drainRelays();
  }

  /** Stops the assistant's voice and any reply being generated. */
  interrupt(): void {
    this.options.flush();
    this.playUntil = 0;
    if (this.reply) this.drop(this.reply);
    this.updateState();
  }

  close(): void {
    if (this.closed) return;
    this.closed = true;
    this.stopTimer();
    this.options.flush();
    this.socket.close();
  }

  private send(event: Record<string, unknown>) {
    if (this.socket.readyState === WebSocket.OPEN) this.socket.send(JSON.stringify(event));
  }

  private receive(event: Record<string, any>) {
    switch (event.type) {
      case "session.created":
        this.send({
          type: "session.update",
          session: {
            audio: { input: { format: { rate: SAMPLE_RATE } } },
            instructions: LIVE_INSTRUCTIONS,
            output_modalities: ["text", "audio"],
            max_output_tokens: 320,
          },
        });
        break;
      case "session.updated":
        this.outputRate = event.session?.audio?.output?.format?.rate ?? this.outputRate;
        if (this.state === "starting") this.setState("listening");
        break;
      case "response.output_audio.delta": {
        const reply = this.active;
        if (!reply || reply.gate === "drop" || typeof event.delta !== "string") break;
        const pcm = fromBase64(event.delta);
        if (reply.gate === "held") reply.held.push(pcm);
        else this.play(pcm);
        break;
      }
      case "response.output_text.delta":
        if (this.active && typeof event.delta === "string") this.active.text += event.delta;
        break;
      case "response.done": {
        this.generating = false;
        const reply = this.active;
        this.active = undefined;
        if (reply?.gate === "open" && reply.text.trim()) {
          this.options.onWords("maeve", reply.text.trim());
        }
        if (reply && reply === this.reply && reply.gate !== "held") this.reply = undefined;
        for (const block of this.waiting) this.append(block);
        this.waiting = [];
        const actions = this.afterDone;
        this.afterDone = [];
        for (const action of actions) action();
        this.updateState();
        this.drainRelays();
        break;
      }
      case "error":
        this.options.log("live voice error", { message: String(event.error?.message ?? "") });
        break;
    }
  }

  private play(pcm: Float32Array) {
    const now = Date.now();
    this.playUntil = Math.max(now, this.playUntil) + (pcm.length / this.outputRate) * 1000;
    this.options.play(pcm, this.outputRate);
    this.updateState();
  }

  private audible() {
    return Date.now() < this.playUntil || this.reply?.gate === "open";
  }

  private startTurn(preRoll: Float32Array, bargeIn: boolean) {
    this.turnSeq++;
    if (bargeIn || this.reply) this.interrupt();
    // Talking on after a short pause continues the same turn.
    this.turn = this.routing ? [this.routing, preRoll] : [preRoll];
    this.routing = undefined;
    this.append(preRoll);
  }

  private append(block: Float32Array) {
    if (this.generating) {
      this.waiting.push(block);
      return;
    }
    this.batch.push(block);
    if (this.batch.length >= APPEND_BLOCKS) this.flushAppend();
  }

  private flushAppend() {
    if (this.batch.length === 0) return;
    this.send({ type: "input_audio_buffer.append", audio: toBase64(join(this.batch)) });
    this.batch = [];
  }

  private whenIdle(action: () => void) {
    if (this.generating) this.afterDone.push(action);
    else action();
  }

  private respond(gate: Reply["gate"]): Reply {
    const reply: Reply = { gate, held: [], started: false, text: "" };
    this.reply = reply;
    this.whenIdle(() => {
      if (reply.gate === "drop" || this.reply !== reply) return;
      this.flushAppend();
      reply.started = true;
      this.active = reply;
      this.generating = true;
      this.send({ type: "response.create" });
    });
    return reply;
  }

  private open(reply: Reply) {
    if (reply.gate !== "held") return;
    reply.gate = "open";
    for (const pcm of reply.held) this.play(pcm);
    reply.held = [];
    if (reply.started && this.active !== reply && this.reply === reply) this.reply = undefined;
  }

  private drop(reply: Reply) {
    reply.gate = "drop";
    reply.held = [];
    if (this.active === reply) this.send({ type: "response.cancel" });
    if (this.reply === reply && this.active !== reply) this.reply = undefined;
  }

  private note(text: string) {
    this.whenIdle(() => {
      this.send({
        type: "conversation.item.create",
        item: { type: "message", role: "user", content: [{ type: "input_text", text }] },
      });
      this.respond("open");
    });
  }

  private endTurn() {
    const seq = this.turnSeq;
    const samples = join(this.turn);
    this.turn = [];
    // The voice model starts on its answer at once; it is only heard if the turn is chat.
    const reply = this.respond("held");
    this.routing = samples;
    this.updateState();
    const agentSaid =
      this.agentSaid && Date.now() - this.agentSaid.at < AGENT_CONTEXT_MS
        ? this.agentSaid.text
        : undefined;
    const started = Date.now();
    this.options.hear(samples, agentSaid).then(
      (heard) => this.routed(seq, reply, heard, Date.now() - started),
      (error: Error) => {
        this.options.log("live voice hearing failed", { error: error.message });
        this.routed(seq, reply, { text: "", agent: false }, Date.now() - started);
      },
    );
  }

  private routed(seq: number, reply: Reply, heard: HeardWords, ms: number) {
    if (seq !== this.turnSeq) return;
    this.routing = undefined;
    this.options.log("live voice turn", {
      agent: heard.agent,
      words: heard.text.split(/\s+/).length,
      hearMs: ms,
    });
    if (!heard.text) {
      this.drop(reply);
    } else if (!heard.agent) {
      this.options.onWords("you", heard.text);
      this.open(reply);
    } else {
      this.options.onWords("you", heard.text);
      this.drop(reply);
      this.options.sendToAgent(heard.text).then(
        () =>
          this.note(
            "(I just sent that request to the coding agent.) Tell me in a few words that the agent is on it.",
          ),
        (error: Error) =>
          this.note(
            `(Sending that to the coding agent failed: ${error.message}) Tell me that in one short sentence.`,
          ),
      );
    }
    this.updateState();
    this.drainRelays();
  }

  private drainRelays() {
    this.stopTimer();
    if (this.closed || this.relays.length === 0) return;
    const wait = this.playUntil - Date.now();
    if (this.taker.speaking || this.routing || this.reply || this.generating || wait > 0) {
      this.timer = setTimeout(() => this.drainRelays(), Math.max(300, wait));
      return;
    }
    const replies = this.relays.filter((relay) => relay.kind === "reply").map((r) => r.text);
    const notices = this.relays.filter((relay) => relay.kind === "notice").map((r) => r.text);
    this.relays = [];
    const parts = [
      replies.length > 0 ? `The coding agent just replied:\n"${replies.join("\n\n")}"` : "",
      notices.length > 0 ? `News from T3 Code: ${notices.join(" ")}` : "",
    ].filter(Boolean);
    this.note(`${parts.join("\n\n")}\n\nTell me that in one to three short spoken sentences.`);
  }

  private stopTimer() {
    if (this.timer) clearTimeout(this.timer);
    this.timer = undefined;
  }

  private updateState() {
    if (this.state === "starting") return;
    const next: LiveState = this.taker.speaking
      ? "hearing"
      : this.routing || this.reply?.gate === "held"
        ? "thinking"
        : this.audible()
          ? "speaking"
          : "listening";
    this.setState(next);
    if (next === "speaking" && !this.timer) {
      this.timer = setTimeout(
        () => {
          this.timer = undefined;
          this.updateState();
          this.drainRelays();
        },
        Math.max(50, this.playUntil - Date.now() + 20),
      );
    }
  }

  private setState(state: LiveState) {
    if (state === this.state) return;
    this.state = state;
    this.options.onState(state);
  }
}
