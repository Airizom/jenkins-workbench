import type { ArtifactTreeItem, BuildTreeItem } from "./TreeBuildItems";
import type {
  JenkinsFolderTreeItem,
  JenkinsViewTreeItem,
  JobTreeItem,
  StalePinnedJobTreeItem
} from "./TreeJobItems";
import type { NodeTreeItem } from "./TreeNodeItems";
import type { PlaceholderTreeItem } from "./TreePlaceholderItem";
import type { QueueItemTreeItem } from "./TreeQueueItems";
import type {
  ActivityFolderTreeItem,
  ActivityGroupTreeItem,
  BuildQueueFolderTreeItem,
  InstanceTreeItem,
  JobsFolderTreeItem,
  NodesFolderTreeItem,
  PinnedJobsFolderTreeItem,
  PinnedSectionTreeItem,
  ViewsFolderTreeItem,
  WatchedJobsFolderTreeItem
} from "./TreeRootItems";
import type {
  WorkspaceDirectoryTreeItem,
  WorkspaceFileTreeItem,
  WorkspaceRootTreeItem
} from "./TreeWorkspaceItems";

export type WorkbenchTreeElement =
  | InstanceTreeItem
  | ActivityFolderTreeItem
  | ActivityGroupTreeItem
  | ViewsFolderTreeItem
  | JobsFolderTreeItem
  | BuildQueueFolderTreeItem
  | NodesFolderTreeItem
  | PinnedJobsFolderTreeItem
  | WatchedJobsFolderTreeItem
  | JenkinsViewTreeItem
  | PinnedSectionTreeItem
  | JenkinsFolderTreeItem
  | JobTreeItem
  | StalePinnedJobTreeItem
  | BuildTreeItem
  | ArtifactTreeItem
  | WorkspaceRootTreeItem
  | WorkspaceDirectoryTreeItem
  | WorkspaceFileTreeItem
  | NodeTreeItem
  | QueueItemTreeItem
  | PlaceholderTreeItem;
