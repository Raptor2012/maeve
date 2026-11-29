import { useNavigation, type StaticScreenProps } from "@react-navigation/native";
import { AuthOrchestrationOperateScope, EnvironmentId } from "@t3tools/contracts";
import { useGT } from "gt-react-native";
import { useEffect, useEffectEvent, useRef, useState } from "react";
import { AppState, Pressable, ScrollView, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { AppBar } from "../../components/ui/AppBar";
import { SymbolView } from "../../components/ui/AppSymbol";
import { AppText } from "../../components/ui/AppText";
import { useEnvironmentScopeDenied } from "../../state/session";
import { useSelectWorkspaceDetail } from "../layout/workspace/useSelectWorkspaceDetail";
import { startMaeveVoiceSession, type MaeveVoicePhase } from "./maeveVoiceSession";

export function MaeveVoiceScreen(props: StaticScreenProps<{ environmentId: string }>) {
  const gt = useGT();
  const navigation = useNavigation();
  const selectDetail = useSelectWorkspaceDetail();
  const insets = useSafeAreaInsets();
  const environmentId = EnvironmentId.make(props.route.params.environmentId);
  const session = useRef<ReturnType<typeof startMaeveVoiceSession> | null>(null);
  const operateDenied = useEnvironmentScopeDenied(environmentId, AuthOrchestrationOperateScope);
  const [sessionPhase, setPhase] = useState<MaeveVoicePhase>("starting");
  const [spoken, setSpoken] = useState("");
  const [reply, setReply] = useState("");
  const [sessionError, setError] = useState<string | null>(null);
  const begin = useEffectEvent((targetEnvironmentId: EnvironmentId, requestPermission: boolean) => {
    setError(null);
    return startMaeveVoiceSession({
      environmentId: targetEnvironmentId,
      requestPermission,
      onPhase: setPhase,
      onTranscript: setSpoken,
      onReply: setReply,
      onError: setError,
      onShow: (threadId) =>
        selectDetail({ name: "Thread", params: { environmentId: targetEnvironmentId, threadId } }),
    });
  });

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- owns mic, playback, and subscriptions while the route is focused and the app is foregrounded
  useEffect(() => {
    if (operateDenied) return;
    let requestPermission = true;
    const resume = () => {
      if (session.current || !navigation.isFocused() || AppState.currentState === "background")
        return;
      session.current = begin(environmentId, requestPermission);
      requestPermission = false;
    };
    const suspend = () => {
      session.current?.stop();
      session.current = null;
    };
    const focus = navigation.addListener("focus", resume);
    const blur = navigation.addListener("blur", suspend);
    const background = AppState.addEventListener("change", (state) => {
      if (state === "background") suspend();
      else if (state === "active") resume();
    });
    resume();
    return () => {
      suspend();
      focus();
      blur();
      background.remove();
    };
  }, [environmentId, navigation, operateDenied]);

  const title = gt("Talk to Maeve");
  const phase = operateDenied ? "paused" : sessionPhase;
  const error = operateDenied ? gt("This connection cannot send messages.") : sessionError;
  const label = {
    starting: gt("Starting microphone…"),
    listening: gt("Listening", { $context: "voice session status" }),
    hearing: gt("Hearing you"),
    thinking: gt("Thinking", { $context: "voice session status" }),
    speaking: gt("Speaking", { $context: "voice session status" }),
    paused: gt("Microphone paused"),
  }[phase];
  const speaking = phase === "speaking";
  const tapLabel = speaking
    ? gt("Stop speaking")
    : phase === "paused" && !operateDenied
      ? gt("Resume listening")
      : undefined;
  const icon = speaking ? "stop.fill" : phase === "thinking" ? "ellipsis" : "mic";
  const close = () => {
    session.current?.stop();
    session.current = null;
    navigation.goBack();
  };

  return (
    <View className="flex-1 bg-screen">
      <AppBar title={title} onClose={close} />
      <ScrollView
        contentInsetAdjustmentBehavior="automatic"
        contentContainerStyle={{ flexGrow: 1, paddingBottom: Math.max(insets.bottom, 24) }}
      >
        <View className="w-full max-w-lg flex-1 items-center justify-center gap-8 self-center px-8 py-8">
          <View className="items-center gap-4">
            <Pressable
              accessible={tapLabel !== undefined}
              accessibilityRole="button"
              accessibilityLabel={tapLabel}
              disabled={tapLabel === undefined}
              onPress={() => session.current?.tap()}
              className={
                phase === "hearing" || speaking
                  ? "size-32 items-center justify-center rounded-full bg-prominent-action"
                  : "size-32 items-center justify-center rounded-full bg-subtle-strong"
              }
            >
              <SymbolView
                name={icon}
                size={38}
                tintColorClassName={
                  phase === "hearing" || speaking
                    ? "accent-prominent-action-foreground"
                    : "accent-icon"
                }
              />
            </Pressable>
            <AppText className="text-base font-t3-semibold text-foreground">{label}</AppText>
          </View>
          {error ? (
            <AppText
              accessibilityRole="alert"
              className="text-center text-sm text-foreground-muted"
            >
              {error}
            </AppText>
          ) : null}
          {spoken || reply ? (
            <View className="w-full gap-5">
              {spoken ? <Transcript label={gt("You said")} text={spoken} /> : null}
              {reply ? <Transcript label={gt("Maeve said")} text={reply} /> : null}
            </View>
          ) : null}
        </View>
      </ScrollView>
    </View>
  );
}

function Transcript({ label, text }: { readonly label: string; readonly text: string }) {
  return (
    <View className="gap-1">
      <AppText className="text-sm font-t3-semibold text-foreground-muted">{label}</AppText>
      <AppText className="text-base text-foreground">{text}</AppText>
    </View>
  );
}
