import { StackActions } from "@react-navigation/native";
import { useGT } from "gt-react-native";

import { rootNavigationRef } from "../../lib/rootNavigation";
import { appAtomRegistry } from "../../state/atom-registry";
import { environmentThreadShells } from "../../state/threads";
import { useWorkspaceEnvironments } from "../../state/workspace";
import { useHomeListOptions } from "../home/home-list-options";
import { mostRecentlyActiveThread } from "./maeveVoice.logic";

export function useMaeveVoiceAction() {
  const gt = useGT();
  const environments = useWorkspaceEnvironments().filter((environment) => environment.isEnabled);
  const ids = new Set(environments.map((environment) => environment.environmentId));
  const { options } = useHomeListOptions(ids);
  if (environments.length === 0) return null;

  return {
    accessibilityLabel: gt("Talk to Maeve"),
    icon: "mic" as const,
    onPress: () => {
      if (!rootNavigationRef.isReady()) return;
      const state = rootNavigationRef.getRootState();
      if (!state || state.routes[state.index]?.name === "MaeveVoice") return;
      const params = state.routes.findLast((route) => route.name === "Thread")?.params;
      const activeId = params && "environmentId" in params ? params.environmentId : undefined;
      const selected = environments.find((environment) => environment.environmentId === activeId);
      const connected = environments.filter(
        (environment) => environment.connectionState === "connected",
      );
      const recent = mostRecentlyActiveThread(
        appAtomRegistry
          .get(environmentThreadShells.threadShellsAtom)
          .filter((thread) =>
            connected.some((environment) => environment.environmentId === thread.environmentId),
          ),
      );
      const environmentId =
        options.selectedEnvironmentId ??
        selected?.environmentId ??
        recent?.environmentId ??
        connected[0]?.environmentId ??
        environments[0]!.environmentId;
      rootNavigationRef.dispatch({
        ...StackActions.push("MaeveVoice", { environmentId }),
        target: state.key,
      });
    },
  };
}
