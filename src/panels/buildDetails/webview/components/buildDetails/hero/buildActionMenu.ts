import type { MenuAction } from "../../../../../shared/webview/components/ActionMenu";
import {
  AlertTriangleIcon,
  ClockIcon,
  FileIcon,
  GitCommitIcon,
  LockIcon,
  PencilIcon,
  PlayCircleIcon,
  PlayIcon,
  RefreshIcon,
  SearchIcon,
  StopCircleIcon,
  StopSquareIcon,
  TrashIcon,
  UnlockIcon,
  WorkflowIcon
} from "../../../../../shared/webview/icons";
import type { BuildAction } from "../../../../shared/BuildActionContracts";

type MenuGroup = "control" | "start" | "history" | "reveal" | "manage";

const commands: Record<BuildAction, [MenuGroup, string, typeof PlayIcon]> = {
  stop: ["control", "Abort/Stop Build", StopSquareIcon],
  terminate: ["control", "Terminate Build (Pipeline)", StopCircleIcon],
  kill: ["control", "Kill Build (Pipeline)", AlertTriangleIcon],
  rebuild: ["start", "Rebuild", RefreshIcon],
  rebuildWithChanges: ["start", "Rebuild with Changes…", PencilIcon],
  replay: ["start", "Replay Build", PlayCircleIcon],
  quickReplay: ["start", "Quick Replay Build", PlayIcon],
  localReplay: ["start", "Replay with Local Jenkinsfile", FileIcon],
  comparePrevious: ["history", "Compare with Previous Build", GitCommitIcon],
  compareSuccessful: ["history", "Compare with Last Successful Build", GitCommitIcon],
  compareWithBuild: ["history", "Compare With Build…", GitCommitIcon],
  jobHistory: ["history", "Open Job History", ClockIcon],
  revealJob: ["reveal", "Reveal Job in Jenkins Tree", WorkflowIcon],
  revealBuild: ["reveal", "Reveal Build in Jenkins Tree", SearchIcon],
  keepForever: ["manage", "Keep this build forever", LockIcon],
  releaseKeep: ["manage", "Stop keeping this build forever", UnlockIcon],
  editBuild: ["manage", "Edit display name or description…", PencilIcon],
  deleteBuild: ["manage", "Delete build…", TrashIcon]
};

export function buildActionMenuItems(
  available: readonly BuildAction[],
  run: (action: BuildAction) => void
): MenuAction[] {
  const items: MenuAction[] = [];
  let previousGroup: MenuGroup | undefined;
  for (const id of Object.keys(commands) as BuildAction[]) {
    const disabled = !available.includes(id);
    // Retain the existing explanation while a build is running.
    if (disabled && !(id === "deleteBuild" && available.includes("stop"))) continue;
    const [group, label, icon] = commands[id];
    items.push({
      id,
      label: disabled ? "Delete build (unavailable while running)" : label,
      icon,
      separatorBefore: previousGroup !== undefined && previousGroup !== group,
      disabled,
      run: () => run(id)
    });
    previousGroup = group;
  }
  return items;
}
