import { displayEnvironment } from "../../jenkins/EnvironmentLabels";
import type { JenkinsNodeInfo } from "../../jenkins/JenkinsDataService";
import type { JenkinsEnvironmentRef } from "../../jenkins/JenkinsEnvironmentRef";
import {
  formatNodeBusyExecutorRatio,
  formatNodeStatusLabel,
  resolveBusyExecutors
} from "../../jenkins/NodeFormatters";
import { canonicalNodeUrl } from "../../jenkins/NodeIdentity";
import { buildNodeActionCapabilities, isBuiltInNode } from "../../jenkins/nodeActionCapabilities";
import { buildActionUrl } from "../../jenkins/urls";
import type { NodeActionTarget } from "../../services/NodeActionService";
import type { PickerFlow } from "../../ui/PickerFlow";
import type { NodeActionMethod } from "../node/NodeCommandHandlers";
import type { PaletteTargets } from "./PaletteTargets";

type NodeAction = NodeActionMethod | "open" | "showNodeDetails" | "showNodeAgentLog";

function busyCount(node: JenkinsNodeInfo) {
  return (
    node.busyExecutors ??
    (node.executors
      ? resolveBusyExecutors(node, node.numExecutors ?? node.executors.length)
      : undefined)
  );
}

function eligible(node: JenkinsNodeInfo, action: NodeAction): boolean {
  const caps = buildNodeActionCapabilities(node);
  switch (action) {
    case "takeNodeOffline":
      return caps.canTakeOffline;
    case "bringNodeOnline":
      return caps.canBringOnline;
    case "launchNodeAgent":
      return !isBuiltInNode(node) && caps.canLaunchAgent;
    case "editNodeLabels":
    case "copyNode":
      return !isBuiltInNode(node);
    case "disconnectNodeAgent":
      return !isBuiltInNode(node) && (!caps.isOffline || caps.isTemporarilyOffline);
    case "deleteNode":
      // Missing executors are not proof of idleness. The delete workflow
      // checks the full executor list and permanent configuration before POST.
      return (
        !isBuiltInNode(node) &&
        !(
          busyCount(node) ||
          [...(node.executors ?? []), ...(node.oneOffExecutors ?? [])].some(
            (executor) =>
              executor.idle === false || executor.currentExecutable || executor.currentWorkUnit
          )
        )
      );
    default:
      return true;
  }
}

// Only offer exact Computer endpoints on the configured controller.
function validNodeUrl(environment: JenkinsEnvironmentRef, nodeUrl: string, name?: string) {
  try {
    const base = buildActionUrl(environment.url, "computer/");
    const url = new URL(nodeUrl);
    if (url.search || url.hash || url.username || url.password || !url.href.startsWith(base))
      return false;
    const end = url.href.slice(base.length);
    if (!/^[^/]+\/?$/.test(end) || /[/\\]/.test(decodeURIComponent(end.replace(/\/$/, ""))))
      return false;
    return (
      !name ||
      canonicalNodeUrl(nodeUrl) === canonicalNodeUrl(buildActionUrl(base, encodeURIComponent(name)))
    );
  } catch {
    return false;
  }
}

export async function pickNode(
  palette: PaletteTargets,
  flow: PickerFlow,
  action: NodeAction = "open"
): Promise<NodeActionTarget> {
  const active = palette.activeNode();
  if (
    active &&
    action === "showNodeAgentLog" &&
    palette.current(active.environment) &&
    validNodeUrl(active.environment, active.nodeUrl)
  )
    return active;

  const environment = await palette.environment(flow);
  const display = displayEnvironment(environment);
  const suggested = new Set<string>();
  for (const item of [active, ...palette.selection()]) {
    if (
      item &&
      "nodeUrl" in item &&
      item.nodeUrl &&
      item.environment.environmentId === environment.environmentId &&
      item.environment.scope === environment.scope &&
      validNodeUrl(environment, item.nodeUrl)
    )
      suggested.add(canonicalNodeUrl(item.nodeUrl));
  }
  function assertCurrent() {
    if (!palette.current(environment))
      throw new Error("The selected Jenkins environment changed. Select the node again.");
  }
  const readOnly =
    action === "open" || action === "showNodeDetails" || action === "showNodeAgentLog";
  const target = await flow.pick<NodeActionTarget>(
    "node",
    `Select a node on ${display}`,
    async () => {
      assertCurrent();
      const nodes = await palette.data.getNodes(environment, { mode: "refresh" });
      return nodes
        .flatMap((node) => {
          if (
            !node.nodeUrl ||
            !validNodeUrl(environment, node.nodeUrl, node.name) ||
            !eligible(node, action)
          )
            return [];
          const busyExecutors = busyCount(node);
          const label = node.displayName || node.name || "Built-in node";
          const labels = node.assignedLabels
            ?.map(({ name }) => name)
            .filter(Boolean)
            .join(", ");
          const isSuggested = suggested.has(canonicalNodeUrl(node.nodeUrl));
          return [
            {
              label,
              description: [
                isSuggested && "Suggested",
                formatNodeStatusLabel(node),
                formatNodeBusyExecutorRatio({ ...node, busyExecutors }, { suffix: " busy" })
              ]
                .filter(Boolean)
                .join(" · "),
              detail: [display, labels].filter(Boolean).join(" · "),
              value: {
                environment,
                nodeUrl: node.nodeUrl,
                label: readOnly ? label : `${label} (${display})`,
                busyExecutors,
                assertCurrent
              },
              isSuggested
            }
          ];
        })
        .sort(
          (a, b) => Number(b.isSuggested) - Number(a.isSuggested) || a.label.localeCompare(b.label)
        );
    },
    `No eligible nodes were found on ${display}.`
  );
  assertCurrent();
  return target;
}
