import { ReplyReader } from "@t3tools/client-runtime/voice-input";

export interface VoiceReplyMessage {
  readonly id: string;
  readonly role: string;
  readonly text: string;
  readonly streaming: boolean;
}

/** Hands a thread's new agent replies to `speak`, but only once a spoken turn has armed it. */
export class VoiceReplyFollower {
  private readonly speak: (text: string) => void;
  private readonly reader = new ReplyReader();
  private readonly seen = new Set<string>();
  private armed = false;
  private primed = false;

  constructor(speak: (text: string) => void) {
    this.speak = speak;
  }

  arm(): void {
    this.armed = true;
  }

  disarm(): void {
    this.armed = false;
  }

  get isArmed(): boolean {
    return this.armed;
  }

  update(messages: ReadonlyArray<VoiceReplyMessage>): void {
    // Whatever is there when the thread first loads is history, even with read-aloud on.
    if (!this.primed) {
      if (messages.length === 0) return;
      this.primed = true;
      for (const message of messages) this.seen.add(message.id);
      return;
    }
    for (const message of messages) {
      if (message.role !== "assistant") continue;
      if (!this.armed) {
        this.seen.add(message.id);
        continue;
      }
      if (this.seen.has(message.id)) continue;
      const chunk = this.reader.next(message.id, message.text, !message.streaming);
      if (chunk) this.speak(chunk);
    }
  }
}
