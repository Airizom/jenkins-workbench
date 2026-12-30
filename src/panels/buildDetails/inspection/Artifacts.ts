import { randomUUID } from "node:crypto";
import * as vscode from "vscode";
import { PANEL_PREVIEW_LIMIT } from "../../../jenkins/client/JenkinsBuildTreeBuilders";
import type { JenkinsBuildDetails } from "../../../jenkins/types";
import { buildArtifactDownloadUrl } from "../../../jenkins/urls";
import { normalizePosixRelativePath } from "../../../shared/posixPaths";
import {
  ARTIFACTS_PAGE_SIZE,
  type ArtifactFile,
  type ArtifactFolder,
  type ArtifactsModel,
  type ArtifactsRequest
} from "../shared/Artifacts";
import type { BuildFailureArtifact } from "../shared/BuildDetailsContracts";
import { InconsistentBuildResponse, type InspectionContext } from "./InspectionContext";

type LoadRequest = Extract<ArtifactsRequest, { kind: "load" }>;

export type ArtifactSnapshot = Pick<JenkinsBuildDetails, "artifacts" | "artifactsTruncated">;

function validArtifactPath(path: unknown): path is string {
  return (
    typeof path === "string" &&
    path.length > 0 &&
    normalizePosixRelativePath(path) === path &&
    !/\p{Cc}/u.test(path) &&
    !/^[a-z]:\//i.test(path)
  );
}

class ArtifactIndex {
  readonly files = new Map<string, ArtifactFile>();
  private readonly folders = new Map<string, string>();
  private readonly byPath = new Map<string, ArtifactFolder>();
  status: ArtifactsModel["status"];

  constructor(details: ArtifactSnapshot, previous?: ArtifactIndex) {
    if (!Array.isArray(details.artifacts)) {
      this.status = "unavailable";
      return;
    }
    const existing = new Map<string, string>();
    for (const file of previous?.files.values() ?? [])
      existing.set(file.relativePath, file.targetId);
    const invalidPaths = this.addFiles(details.artifacts, existing);
    const partial = invalidPaths || details.artifactsTruncated === true;
    // An incomplete projection cannot invalidate previously admitted paths.
    if (partial && previous) {
      for (const [id, file] of previous.files) if (!this.files.has(id)) this.files.set(id, file);
    }
    this.status = partial ? "partial" : this.files.size ? "available" : "empty";
  }

  retainMissing(artifacts: NonNullable<ArtifactSnapshot["artifacts"]>) {
    const paths = new Set<string>();
    for (const file of this.files.values()) paths.add(file.relativePath);
    this.addFiles(artifacts, undefined, paths);
    this.status = "partial";
  }

  private addFiles(
    artifacts: NonNullable<ArtifactSnapshot["artifacts"]>,
    existing?: Map<string, string>,
    paths = new Set<string>()
  ) {
    let partial = false;
    for (const artifact of artifacts) {
      const path = artifact?.relativePath;
      if (!validArtifactPath(path)) {
        partial = true;
        continue;
      }
      if (paths.has(path)) continue;
      paths.add(path);
      const name = path.slice(path.lastIndexOf("/") + 1);
      const size = artifact.size;
      const targetId = existing?.get(path) ?? randomUUID();
      this.files.set(targetId, {
        targetId,
        relativePath: path,
        name,
        ...(typeof size === "number" && Number.isSafeInteger(size) && size >= 0 && { size })
      });
    }
    return partial;
  }

  // Materialize folder targets only on demand. Neither a query nor a folder
  // name from the webview can become the path of a privileged operation.
  private folder(path: string): ArtifactFolder {
    const known = this.byPath.get(path);
    if (known) return known;
    const folder = { folderId: randomUUID(), name: path.slice(path.lastIndexOf("/") + 1) };
    this.byPath.set(path, folder);
    this.folders.set(folder.folderId, path);
    return folder;
  }

  private breadcrumbs(path: string) {
    const breadcrumbs: ArtifactFolder[] = [];
    if (path) {
      for (let slash = path.indexOf("/"); slash >= 0; slash = path.indexOf("/", slash + 1)) {
        breadcrumbs.push(this.folder(path.slice(0, slash)));
      }
      breadcrumbs.push(this.folder(path));
    }

    return breadcrumbs;
  }

  private *flatFiles(search: string) {
    for (const file of this.files.values()) {
      if (!search || file.relativePath.toLowerCase().includes(search))
        yield { file, folderPath: undefined };
    }
  }

  private *folderEntries(prefix: string) {
    const seen = new Set<string>();
    for (const file of this.files.values()) {
      const name = file.relativePath;
      if (!name.startsWith(prefix)) continue;
      const slash = name.indexOf("/", prefix.length);
      const folderPath = slash < 0 ? undefined : name.slice(0, slash);
      if (folderPath !== undefined) {
        if (seen.has(folderPath)) continue;
        seen.add(folderPath);
      }
      yield { file, folderPath };
    }
  }

  page({ query = "", flat = false, offset = 0, folderId }: LoadRequest): ArtifactsModel {
    const search = query.trim().toLowerCase();
    const path = folderId ? this.folders.get(folderId) : "";
    if (path === undefined) throw new Error("Artifact folder is no longer available.");
    const prefix = path ? `${path}/` : "";
    const breadcrumbs = this.breadcrumbs(path);
    const items: ArtifactsModel["items"] = [];
    let matches = 0;
    const entries = search || flat ? this.flatFiles(search) : this.folderEntries(prefix);
    for (const { file, folderPath } of entries) {
      if (matches++ >= offset && items.length < ARTIFACTS_PAGE_SIZE) {
        items.push(folderPath ? this.folder(folderPath) : file);
      }
    }
    return {
      status: this.status,
      total: this.files.size,
      matches,
      offset,
      query,
      flat,
      breadcrumbs,
      items
    };
  }
}

export class ArtifactsSection {
  private index: ArtifactIndex;
  private downloading = false;
  private previewOnly: boolean;

  constructor(
    private readonly ctx: InspectionContext,
    previous?: ArtifactSnapshot
  ) {
    const { details } = ctx;
    this.previewOnly =
      details.artifacts?.length === PANEL_PREVIEW_LIMIT || details.artifactsTruncated === true;
    // Only the validated index can determine whether the incoming list
    // is complete. Reissue all IDs, including retained paths.
    this.index = new ArtifactIndex(details);
    if (previous?.artifacts?.length && (this.previewOnly || this.partial || this.unavailable)) {
      this.index.retainMissing(previous.artifacts);
      this.previewOnly = true;
    }
  }

  preview(): BuildFailureArtifact[] {
    const items: BuildFailureArtifact[] = [];
    for (const { targetId, relativePath, name } of this.index.files.values()) {
      items.push({ targetId, relativePath, name, fileName: name });
      if (items.length === 20) break;
    }
    return items;
  }

  snapshot(): ArtifactSnapshot {
    return {
      artifacts: this.unavailable
        ? undefined
        : Array.from(this.index.files.values(), (file) => ({
            relativePath: file.relativePath,
            fileName: file.name,
            size: file.size
          })),
      artifactsTruncated: this.partial
    };
  }

  get unavailable() {
    return this.index.status === "unavailable";
  }

  get partial() {
    return this.index.status === "partial";
  }

  count(): number {
    return this.index.files.size;
  }

  private file(id: string) {
    const file = this.index.files.get(id);
    if (!file) throw new Error("Artifact is no longer available.");
    return { relativePath: file.relativePath, fileName: file.name };
  }

  private async refresh(signal: AbortSignal) {
    let details: JenkinsBuildDetails | undefined;
    try {
      details = await this.ctx.read("artifacts", signal);
    } catch (error) {
      if (error instanceof InconsistentBuildResponse || !this.index.files.size) throw error;
    }
    signal.throwIfAborted();
    this.ctx.assertCurrent();
    this.previewOnly = false;
    if (!Array.isArray(details?.artifacts) && this.index.files.size) this.index.status = "partial";
    else if (details) this.index = new ArtifactIndex(details, this.index);
    this.ctx.onArtifactsChanged?.();
  }

  private transferContext() {
    const { environment, buildUrl, details } = this.ctx;
    const context = {
      environment,
      buildUrl,
      buildNumber: details.number,
      jobNameHint: [details.fullDisplayName, details.displayName]
        .find((name) => typeof name === "string" && name.trim())
        ?.trim(),
      assertCurrent: this.ctx.assertTransferCurrent ?? (() => this.ctx.assertCurrent())
    };

    return context;
  }

  async handle(
    request: ArtifactsRequest,
    signal: AbortSignal
  ): Promise<ArtifactsModel | undefined> {
    signal.throwIfAborted();
    this.ctx.assertCurrent();
    if (
      request.kind === "refresh" ||
      (request.kind === "load" && (this.previewOnly || this.index.status === "unavailable"))
    ) {
      await this.refresh(signal);
      return this.index.page(
        request.kind === "load" ? request : { kind: "load", flat: request.flat }
      );
    }
    if (request.kind === "load") return this.index.page(request);
    const { artifacts, buildUrl } = this.ctx;
    const context = this.transferContext();
    if (request.kind === "downloadSelected") {
      if (this.downloading) return;
      const files = request.targetIds.map((id) => this.file(id));
      this.downloading = true;
      try {
        await artifacts.handle({ ...context, action: "downloadSelected", files });
      } finally {
        this.downloading = false;
      }
      return;
    }
    if (request.kind === "downloadAll") {
      await artifacts.handle({ ...context, action: "downloadAll" });
      return;
    }
    const file = this.file(request.targetId);
    if (request.kind === "copyPath" || request.kind === "copyUrl") {
      const url = new URL(buildUrl);
      url.username = url.password = url.hash = url.search = "";
      const text =
        request.kind === "copyPath"
          ? file.relativePath
          : buildArtifactDownloadUrl(url.toString(), file.relativePath);
      await vscode.env.clipboard.writeText(text);
      return;
    }
    await artifacts.handle({ ...context, ...file, action: request.kind });
    return undefined;
  }
}
