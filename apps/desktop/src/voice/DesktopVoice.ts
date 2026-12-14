// oxlint-disable effecttsgo/node-builtin-import -- Checks bundled voice resources on disk.

import * as NodeFS from "node:fs";

import type { DesktopVoiceSetupStatus } from "@t3tools/contracts";
import * as Electron from "electron";

import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Ref from "effect/Ref";

import * as DesktopEnvironment from "../app/DesktopEnvironment.ts";
import * as DesktopObservability from "../app/DesktopObservability.ts";
import * as ElectronWindow from "../electron/ElectronWindow.ts";
import * as IpcChannels from "../ipc/channels.ts";
import { VoiceController } from "./VoiceController.ts";
import { resolveLiveVoiceConfig, resolveVoiceEngineConfig, spawnableFile } from "./voiceModels.ts";
import { VoiceSetup } from "./voiceSetup.ts";

const { logInfo, logWarning } = DesktopObservability.makeComponentLogger("desktop-voice");

/** Local voice: hold-to-dictate into T3 threads and Maeve reading replies aloud. */
export class DesktopVoice extends Context.Service<
  DesktopVoice,
  {
    readonly initialize: Effect.Effect<void>;
    readonly dispose: Effect.Effect<void>;
  }
>()("@t3tools/desktop/voice/DesktopVoice") {}

const make = Effect.gen(function* () {
  const environment = yield* DesktopEnvironment.DesktopEnvironment;
  const electronWindow = yield* ElectronWindow.ElectronWindow;
  const context = yield* Effect.context<ElectronWindow.ElectronWindow>();
  const runSync = Effect.runSyncWith(context);
  const runFork = Effect.runForkWith(context);
  const controllerRef = yield* Ref.make<VoiceController | undefined>(undefined);
  const path = environment.path;

  // Offered only when the bundled speech helper is here and just the downloadable models are not.
  let setup: VoiceSetup | undefined;
  let setupIpcRegistered = false;
  const sendSetupStatus = (status: DesktopVoiceSetupStatus | null) => {
    const main = Option.getOrUndefined(runSync(electronWindow.main));
    if (main && !main.isDestroyed())
      main.webContents.send(IpcChannels.VOICE_SETUP_STATUS_CHANNEL, status);
  };
  const registerSetupIpc = () => {
    if (setupIpcRegistered) return;
    setupIpcRegistered = true;
    Electron.ipcMain.handle(IpcChannels.VOICE_SETUP_GET_CHANNEL, () => setup?.current() ?? null);
    Electron.ipcMain.on(IpcChannels.VOICE_SETUP_COMMAND_CHANNEL, (_event, action: unknown) => {
      if (action === "start") void setup?.start();
      else if (action === "cancel") setup?.cancel();
    });
  };

  const resource = (name: string) =>
    environment.resolveResourcePathCandidates(name).find((path) => NodeFS.existsSync(path));

  const initialize = Effect.gen(function* () {
    if ((yield* Ref.get(controllerRef)) !== undefined) return;
    const voiceDirectory = path.join(environment.baseDir, "voice");
    const speechBinary = spawnableFile(
      environment.resolveResourcePathCandidates(
        path.join("voice", environment.platform === "win32" ? "t3-maeve-tts.exe" : "t3-maeve-tts"),
      ),
    );
    const orbPage = resource(path.join("voice", "orb.html"));
    if (!orbPage) {
      yield* logWarning("voice orb page not found; voice is off");
      return;
    }
    const models = resolveVoiceEngineConfig({
      voiceDirectory,
      platform: environment.platform,
      speechBinary,
    });
    // Voice is opt-in: without its models there is no orb, hotkey or engine at all.
    registerSetupIpc();
    if (!models.ok) {
      yield* logInfo("voice is off: models not installed", { missing: models.missing.join(", ") });
      if (speechBinary && !setup) {
        setup = new VoiceSetup({
          modelsDirectory: path.join(voiceDirectory, "models"),
          platform: environment.platform,
          arch: environment.processArch,
          onStatus: sendSetupStatus,
          onInstalled: () => {
            setup = undefined;
            sendSetupStatus(null);
            runFork(initialize);
          },
          log: (message, detail) =>
            runFork(logInfo(message, detail ?? {}).pipe(Effect.withSpan("desktop.voice.setup"))),
        });
        sendSetupStatus(setup.current());
      }
      return;
    }
    const controller = new VoiceController({
      platform: environment.platform,
      voiceDirectory,
      workerDirectory: environment.dirname,
      orbPage,
      engineConfig: models.config,
      missingModels: [],
      liveConfig: resolveLiveVoiceConfig(voiceDirectory, environment.platform),
      mainWindow: () => Option.getOrUndefined(runSync(electronWindow.main)),
      createWindow: (options) =>
        runSync(Effect.orDie(electronWindow.create(options, { auxiliary: true }))),
      log: (message, detail) => {
        // Log events outside a span never reach desktop.trace.ndjson.
        runFork(logInfo(message, detail ?? {}).pipe(Effect.withSpan("desktop.voice.event")));
      },
    });
    controller.start();
    yield* Ref.set(controllerRef, controller);
  }).pipe(Effect.withSpan("desktop.voice.initialize"));

  const dispose = Effect.gen(function* () {
    const controller = yield* Ref.get(controllerRef);
    controller?.dispose();
    yield* Ref.set(controllerRef, undefined);
  });

  return DesktopVoice.of({ initialize, dispose });
});

export const layer = Layer.effect(DesktopVoice, make);
