import * as vscode from "vscode";
import { getGitApi } from "../git/GitExtensionApi";
import type { JenkinsModifiedCoverageFile } from "../jenkins/coverage/JenkinsCoverageTypes";
import type { JenkinsEnvironmentRef } from "../jenkins/JenkinsEnvironmentRef";
import { normalizePosixPathForComparison } from "../shared/posixPaths";
import type { JenkinsRepositoryLinkStore } from "../storage/JenkinsRepositoryLinkStore";
import { buildTestSourceNavigationContext } from "./TestSourceResolver";

interface CoverageDecorationContext {
  environment: JenkinsEnvironmentRef;
  buildUrl: string;
  modifiedFiles: readonly JenkinsModifiedCoverageFile[];
}

type DecorationRanges = Record<
  JenkinsModifiedCoverageFile["blocks"][number]["type"],
  vscode.Range[]
>;

const MAX_SUFFIX_SEARCH_RESULTS = 5;

/**
 * Line tint plus a gutter-side bar, using the extension's contributed colors.
 * VS Code's `testing.covered*` colors are not used because they postdate the
 * supported engine. High-contrast defaults leave the tint transparent, so the
 * bar keeps coverage visible there.
 */
function createCoverageDecorationType(
  backgroundColorId: string,
  gutterColorId: string
): vscode.TextEditorDecorationType {
  const gutterColor = new vscode.ThemeColor(gutterColorId);
  return vscode.window.createTextEditorDecorationType({
    isWholeLine: true,
    backgroundColor: new vscode.ThemeColor(backgroundColorId),
    borderColor: gutterColor,
    borderStyle: "solid",
    borderWidth: "0 0 0 2px",
    overviewRulerColor: gutterColor,
    overviewRulerLane: vscode.OverviewRulerLane.Full
  });
}

export class CoverageDecorationService implements vscode.Disposable {
  private readonly coveredDecorationType = createCoverageDecorationType(
    "jenkinsWorkbench.coverage.coveredBackground",
    "jenkinsWorkbench.coverage.coveredGutterBackground"
  );

  private readonly missedDecorationType = createCoverageDecorationType(
    "jenkinsWorkbench.coverage.uncoveredBackground",
    "jenkinsWorkbench.coverage.uncoveredGutterBackground"
  );

  private readonly partialDecorationType = createCoverageDecorationType(
    "jenkinsWorkbench.coverage.partialBackground",
    "jenkinsWorkbench.coverage.partialGutterBackground"
  );

  private readonly decorationTypes = [
    this.coveredDecorationType,
    this.missedDecorationType,
    this.partialDecorationType
  ];
  private readonly subscriptions: vscode.Disposable[] = [];
  private readonly coverageContexts = new Map<string, CoverageDecorationContext>();
  private activationOrder: string[] = [];
  private activeOwnerId: string | undefined;
  private resolveGeneration = 0;
  private readonly resolvedFileMap = new Map<string, vscode.Uri | null>();
  private linkedRepositoryRootsPromise: Promise<readonly vscode.Uri[]> | undefined;

  constructor(private readonly repositoryLinkStore: JenkinsRepositoryLinkStore) {
    this.subscriptions.push(
      this.repositoryLinkStore.onDidChange(() => {
        this.refreshActiveDecorations();
      }),
      vscode.workspace.onDidChangeWorkspaceFolders(() => {
        this.refreshActiveDecorations();
      }),
      vscode.window.onDidChangeVisibleTextEditors(() => {
        void this.applyDecorationsToVisibleEditors(this.resolveGeneration);
      })
    );
    void this.initializeGitRepositoryListeners().catch((error: unknown) => {
      console.warn("Failed to observe Git repositories for coverage decorations.", error);
    });
  }

  dispose(): void {
    this.coverageContexts.clear();
    this.switchActiveOwner(undefined);
    while (this.subscriptions.length > 0) {
      this.subscriptions.pop()?.dispose();
    }
    for (const decorationType of this.decorationTypes) {
      decorationType.dispose();
    }
  }

  setCoverageContext(ownerId: string, context: CoverageDecorationContext): void {
    this.coverageContexts.set(ownerId, context);
    if (this.activeOwnerId !== ownerId) {
      return;
    }
    this.refreshActiveDecorations();
  }

  activateOwner(ownerId: string): void {
    if (!this.coverageContexts.has(ownerId)) {
      this.deactivateOwner(ownerId);
      return;
    }
    this.activationOrder = [ownerId, ...this.activationOrder.filter((id) => id !== ownerId)];
    if (this.activeOwnerId === ownerId) {
      return;
    }
    this.switchActiveOwner(ownerId);
  }

  deactivateOwner(ownerId: string): void {
    this.activationOrder = this.activationOrder.filter((id) => id !== ownerId);
    if (this.activeOwnerId !== ownerId) {
      return;
    }
    this.switchActiveOwner(this.findFallbackOwnerId());
  }

  clearCoverageContext(ownerId: string): void {
    const removed = this.coverageContexts.delete(ownerId);
    if (!removed) {
      return;
    }
    this.activationOrder = this.activationOrder.filter((id) => id !== ownerId);
    if (this.activeOwnerId === ownerId) {
      this.switchActiveOwner(this.findFallbackOwnerId());
    }
  }

  private switchActiveOwner(ownerId: string | undefined): void {
    this.activeOwnerId = ownerId;
    this.resetActiveResolution();
    this.clearVisibleDecorations();
    if (ownerId) {
      void this.applyDecorationsToVisibleEditors(this.resolveGeneration);
    }
  }

  private resetActiveResolution(): void {
    this.resolveGeneration += 1;
    this.resolvedFileMap.clear();
    this.linkedRepositoryRootsPromise = undefined;
  }

  private refreshActiveDecorations(): void {
    this.resetActiveResolution();
    if (!this.getActiveContext()) {
      return;
    }
    this.clearVisibleDecorations();
    void this.applyDecorationsToVisibleEditors(this.resolveGeneration);
  }

  private clearVisibleDecorations(): void {
    for (const editor of vscode.window.visibleTextEditors) {
      for (const decorationType of this.decorationTypes) {
        editor.setDecorations(decorationType, []);
      }
    }
  }

  private async applyDecorationsToVisibleEditors(generation: number): Promise<void> {
    if (generation !== this.resolveGeneration) {
      return;
    }

    const context = this.getActiveContext();
    if (!context || context.modifiedFiles.length === 0) {
      this.clearVisibleDecorations();
      return;
    }

    const editors = vscode.window.visibleTextEditors.filter(
      (editor) => editor.document.uri.scheme === "file"
    );
    if (editors.length === 0) {
      return;
    }

    const editorMap = new Map(editors.map((editor) => [editor.document.uri.toString(), editor]));
    const editorDecorations = new Map<string, DecorationRanges>();

    for (const file of context.modifiedFiles) {
      // eslint-disable-next-line react-doctor/async-await-in-loop -- Keep workspace searches serial while checking whether the generation is still current.
      const targetUri = await this.resolveWorkspaceFile(file.path, generation);
      if (generation !== this.resolveGeneration) {
        return;
      }
      if (!targetUri) {
        continue;
      }

      const editor = editorMap.get(targetUri.toString());
      if (!editor) {
        continue;
      }

      const ranges = editorDecorations.get(targetUri.toString()) ?? {
        covered: [],
        missed: [],
        partial: []
      };
      for (const block of file.blocks) {
        ranges[block.type].push(new vscode.Range(block.startLine - 1, 0, block.endLine - 1, 0));
      }
      editorDecorations.set(targetUri.toString(), ranges);
    }

    if (generation !== this.resolveGeneration) {
      return;
    }

    for (const editor of editors) {
      const ranges = editorDecorations.get(editor.document.uri.toString());
      editor.setDecorations(this.coveredDecorationType, ranges?.covered ?? []);
      editor.setDecorations(this.missedDecorationType, ranges?.missed ?? []);
      editor.setDecorations(this.partialDecorationType, ranges?.partial ?? []);
    }
  }

  private async resolveWorkspaceFile(
    relativePath: string,
    generation: number
  ): Promise<vscode.Uri | undefined> {
    const cacheKey = normalizePosixPathForComparison(relativePath);
    const cached = this.resolvedFileMap.get(cacheKey);
    if (cached !== undefined) {
      return cached ?? undefined;
    }

    const repositoryRoots = await this.getLinkedRepositoryRoots();
    if (generation !== this.resolveGeneration) {
      return undefined;
    }
    if (repositoryRoots.length === 0) {
      this.resolvedFileMap.set(cacheKey, null);
      return undefined;
    }

    const directMatch = await this.findDirectRepositoryMatch(repositoryRoots, cacheKey);
    if (generation !== this.resolveGeneration) {
      return undefined;
    }
    if (directMatch) {
      this.resolvedFileMap.set(cacheKey, directMatch);
      return directMatch;
    }

    const suffixMatch = await this.findSuffixRepositoryMatch(repositoryRoots, cacheKey);
    if (generation !== this.resolveGeneration) {
      return undefined;
    }
    this.resolvedFileMap.set(cacheKey, suffixMatch ?? null);
    return suffixMatch;
  }

  private async getLinkedRepositoryRoots(): Promise<readonly vscode.Uri[]> {
    if (!this.linkedRepositoryRootsPromise) {
      this.linkedRepositoryRootsPromise = this.collectLinkedRepositoryRoots();
    }
    return this.linkedRepositoryRootsPromise;
  }

  private async collectLinkedRepositoryRoots(): Promise<readonly vscode.Uri[]> {
    const context = this.getActiveContext();
    if (!context) {
      return [];
    }
    const navigationContext = buildTestSourceNavigationContext(
      context.environment,
      context.buildUrl
    );
    if (!navigationContext.multibranchFolderUrl) {
      return [];
    }

    const linkedRootKeys = new Set(
      this.repositoryLinkStore
        .findLinksForMultibranch(context.environment, navigationContext.multibranchFolderUrl)
        .map((link) => toRepositoryRootKey(vscode.Uri.parse(link.repositoryUri)))
    );

    if (linkedRootKeys.size === 0) {
      return [];
    }

    const roots = new Map<string, vscode.Uri>();
    for (const folder of vscode.workspace.workspaceFolders ?? []) {
      addLinkedRoot(roots, linkedRootKeys, folder.uri);
    }

    const gitApi = await getGitApi();
    for (const repository of gitApi?.repositories ?? []) {
      addLinkedRoot(roots, linkedRootKeys, repository.rootUri);
    }

    return Array.from(roots.values());
  }

  private async initializeGitRepositoryListeners(): Promise<void> {
    const gitApi = await getGitApi();
    if (!gitApi) {
      return;
    }
    this.subscriptions.push(
      gitApi.onDidOpenRepository(() => {
        this.refreshActiveDecorations();
      }),
      gitApi.onDidCloseRepository(() => {
        this.refreshActiveDecorations();
      })
    );
  }

  private getActiveContext(): CoverageDecorationContext | undefined {
    return this.activeOwnerId ? this.coverageContexts.get(this.activeOwnerId) : undefined;
  }

  private findFallbackOwnerId(): string | undefined {
    for (const ownerId of this.activationOrder) {
      if (this.coverageContexts.has(ownerId)) {
        return ownerId;
      }
    }
    return undefined;
  }

  private async findDirectRepositoryMatch(
    repositoryRoots: readonly vscode.Uri[],
    relativePath: string
  ): Promise<vscode.Uri | undefined> {
    const segments = relativePath.split("/").filter(Boolean);
    if (segments.length === 0) {
      return undefined;
    }

    for (const root of repositoryRoots) {
      const candidate = vscode.Uri.joinPath(root, ...segments);
      try {
        const stat = await vscode.workspace.fs.stat(candidate);
        if (stat.type === vscode.FileType.File) {
          return candidate;
        }
      } catch {}
    }

    return undefined;
  }

  private async findSuffixRepositoryMatch(
    repositoryRoots: readonly vscode.Uri[],
    relativePath: string
  ): Promise<vscode.Uri | undefined> {
    const matches: vscode.Uri[] = [];
    for (const root of repositoryRoots) {
      // eslint-disable-next-line react-doctor/async-await-in-loop -- Stop searching roots once the aggregate result budget is reached.
      const found = await vscode.workspace.findFiles(
        new vscode.RelativePattern(root, `**/${relativePath}`),
        undefined,
        MAX_SUFFIX_SEARCH_RESULTS
      );
      matches.push(...found);
      if (matches.length >= MAX_SUFFIX_SEARCH_RESULTS) {
        break;
      }
    }

    if (matches.length === 0) {
      return undefined;
    }

    matches.sort(
      (left, right) =>
        left.fsPath.length - right.fsPath.length || left.fsPath.localeCompare(right.fsPath)
    );
    return matches[0];
  }
}

function addLinkedRoot(
  roots: Map<string, vscode.Uri>,
  linkedRootKeys: ReadonlySet<string>,
  uri: vscode.Uri
): void {
  const key = toRepositoryRootKey(uri);
  if (linkedRootKeys.has(key)) {
    roots.set(key, uri);
  }
}

function toRepositoryRootKey(uri: vscode.Uri): string {
  if (uri.scheme !== "file") {
    return uri.toString();
  }

  let normalizedPath = uri.fsPath.replace(/\\/g, "/").replace(/\/+$/, "");
  if (process.platform === "win32") {
    normalizedPath = normalizedPath.toLowerCase();
  }
  return normalizedPath;
}
