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

const groups: BuildAction[][] = [
  ["stop", "terminate", "kill"],
  ["rebuild", "rebuildWithChanges", "replay", "quickReplay", "localReplay"],
  ["comparePrevious", "compareSuccessful", "compareWithBuild", "jobHistory"],
  ["revealJob", "revealBuild"],
  ["keepForever", "releaseKeep", "editBuild", "deleteBuild"]
];

const commands: Record<BuildAction, [string, typeof PlayIcon]> = {
  stop: ["Abort/Stop Build", StopSquareIcon],
  terminate: ["Terminate Build (Pipeline)", StopCircleIcon],
  kill: ["Kill Build (Pipeline)", AlertTriangleIcon],
  rebuild: ["Rebuild", RefreshIcon],
  rebuildWithChanges: ["Rebuild with Changes…", PencilIcon],
  replay: ["Replay Build", PlayCircleIcon],
  quickReplay: ["Quick Replay Build", PlayIcon],
  localReplay: ["Replay with Local Jenkinsfile", FileIcon],
  comparePrevious: ["Compare with Previous Build", GitCommitIcon],
  compareSuccessful: ["Compare with Last Successful Build", GitCommitIcon],
  compareWithBuild: ["Compare With Build…", GitCommitIcon],
  jobHistory: ["Open Job History", ClockIcon],
  revealJob: ["Reveal Job in Jenkins Tree", WorkflowIcon],
  revealBuild: ["Reveal Build in Jenkins Tree", SearchIcon],
  keepForever: ["Keep this build forever", LockIcon],
  releaseKeep: ["Stop keeping this build forever", UnlockIcon],
  editBuild: ["Edit display name or description…", PencilIcon],
  deleteBuild: ["Delete build…", TrashIcon]
};

export function buildActionMenuItems(
  available: readonly BuildAction[],
  run: (action: BuildAction) => void
): MenuAction[] {
  const items: MenuAction[] = [];
  for (const group of groups) {
    let separatorBefore = items.length > 0;
    for (const id of group) {
      const disabled = !available.includes(id);
      // Retain the existing explanation while a build is running.
      if (disabled && !(id === "deleteBuild" && available.includes("stop"))) continue;
      const [label, icon] = commands[id];
      items.push({
        id,
        label: disabled ? "Delete build (unavailable while running)" : label,
        icon,
        separatorBefore,
        disabled,
        run: () => run(id)
      });
      separatorBefore = false;
    }
  }
  return items;
}
