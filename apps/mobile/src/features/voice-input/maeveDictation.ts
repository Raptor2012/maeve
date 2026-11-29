import { runAtomCommand } from "@t3tools/client-runtime/state/runtime";
import type { EnvironmentId } from "@t3tools/contracts";
import * as Base64 from "effect/encoding/Base64";
import { AsyncResult } from "effect/reactivity";
import { File, Paths } from "expo-file-system";
import { msg } from "gt-react-native";

import { m } from "../../i18n/messages";
import { uuidv4 } from "../../lib/uuid";
import { getLocalVoiceTranscriber } from "../../native/voiceTranscription";
import { appAtomRegistry } from "../../state/atom-registry";
import { voiceSpeechEnvironment } from "../../state/voiceSpeech";
import { pcmWave } from "./maeveVoice.logic";

// Bundle ~125 ms of audio per RPC, with at most one push in flight.
const PUSH_BYTES = 4000;

export function createMaeveDictation(environmentId: EnvironmentId, signal: AbortSignal) {
  const sessionId = uuidv4();
  const target = { environmentId, input: { sessionId } };
  const options = { reportFailure: false, reportDefect: false };
  const started = runAtomCommand(
    appAtomRegistry,
    voiceSpeechEnvironment.dictationStart,
    target,
    options,
  ).then(AsyncResult.isSuccess, () => false);
  let cancelled = false;
  const cancel = () => {
    if (cancelled) return;
    cancelled = true;
    // The start RPC may still be committing when the screen closes.
    void started
      .then((available) => {
        if (available)
          return runAtomCommand(
            appAtomRegistry,
            voiceSpeechEnvironment.dictationCancel,
            target,
            options,
          );
      })
      .catch(() => {});
  };
  signal.addEventListener("abort", cancel, { once: true });

  const recording: Uint8Array[] = [];
  let sent = 0;
  let pendingBytes = 0;
  let hostAvailable = true;
  let pushing: Promise<void> | undefined;
  const flush = () => {
    if (pushing || !hostAvailable || pendingBytes === 0 || signal.aborted) return;
    pushing = started
      .then(async (available) => {
        if (signal.aborted) return;
        if (!available) {
          hostAvailable = false;
          return;
        }
        const pcm = new Uint8Array(pendingBytes);
        let offset = 0;
        for (; sent < recording.length; sent++) {
          const chunk = recording[sent]!;
          pcm.set(chunk, offset);
          offset += chunk.length;
        }
        pendingBytes = 0;
        const result = await runAtomCommand(
          appAtomRegistry,
          voiceSpeechEnvironment.dictationPush,
          { environmentId, input: { sessionId, pcmBase64: Base64.encode(pcm) } },
          { ...options, signal },
        );
        hostAvailable = AsyncResult.isSuccess(result);
      })
      .catch(() => {
        hostAvailable = false;
      })
      .finally(() => {
        pushing = undefined;
        if (pendingBytes >= PUSH_BYTES) flush();
      });
  };

  return {
    append(samples: Float32Array) {
      const chunk = new Uint8Array(samples.length * 2);
      const view = new DataView(chunk.buffer);
      for (let i = 0; i < samples.length; i++)
        view.setInt16(i * 2, Math.max(-32768, Math.min(32767, samples[i]! * 32768)), true);
      recording.push(chunk);
      pendingBytes += chunk.length;
      if (pendingBytes >= PUSH_BYTES) flush();
    },
    async finish() {
      try {
        flush();
        for (let pending = pushing; pending; pending = pushing) {
          await pending;
          flush();
        }
        signal.throwIfAborted();
        if (hostAvailable && (await started)) {
          const result = await runAtomCommand(
            appAtomRegistry,
            voiceSpeechEnvironment.dictationFinish,
            target,
            { ...options, signal },
          );
          if (AsyncResult.isSuccess(result)) return result.value.text;
        }
        signal.throwIfAborted();
        cancel();
        const local = await getLocalVoiceTranscriber();
        signal.throwIfAborted();
        if (!local) throw new Error(m(msg("Voice transcription is unavailable.")));
        const transcriber = await local.prepare({ signal });
        signal.throwIfAborted();
        const file = new File(Paths.cache, `maeve-${sessionId}.wav`);
        try {
          file.create();
          await file.write(pcmWave(recording));
          signal.throwIfAborted();
          return await transcriber.transcribe(file.uri, { signal });
        } finally {
          try {
            if (file.exists) file.delete();
          } catch {}
        }
      } finally {
        signal.removeEventListener("abort", cancel);
      }
    },
  };
}
