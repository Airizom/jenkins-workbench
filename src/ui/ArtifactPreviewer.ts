import * as path from "node:path";
import type { JenkinsDataService } from "../jenkins/JenkinsDataService";
import type { JenkinsEnvironmentRef } from "../jenkins/JenkinsEnvironmentRef";
import type { ArtifactPreviewProvider } from "./ArtifactPreviewProvider";
import { openBufferedContentPreview } from "./BufferedContentPreviewer";

export interface ArtifactPreviewRequest {
  assertCurrent?: () => void;
  environment: JenkinsEnvironmentRef;
  buildUrl: string;
  relativePath: string;
  fileName?: string;
}

export interface ArtifactPreviewOptions {
  maxBytes?: number;
}

export type ArtifactPreviewOptionsProvider = () => ArtifactPreviewOptions;

export class ArtifactPreviewer {
  constructor(
    private readonly dataService: Pick<JenkinsDataService, "getArtifact">,
    private readonly previewProvider: ArtifactPreviewProvider,
    private readonly optionsProvider: ArtifactPreviewOptionsProvider
  ) {}

  async preview(request: ArtifactPreviewRequest): Promise<void> {
    const options = this.optionsProvider();
    const previewPath = resolvePreviewPath(request);

    const response = await this.dataService.getArtifact(
      request.environment,
      request.buildUrl,
      request.relativePath,
      { maxBytes: options.maxBytes }
    );

    request.assertCurrent?.();
    await openBufferedContentPreview(this.previewProvider, response, previewPath, "artifact");
  }
}

function resolvePreviewPath(request: ArtifactPreviewRequest): string {
  const fileName = normalizeOptionalName(request.fileName);
  const relativePath = normalizeOptionalName(request.relativePath);

  if (!fileName) {
    return relativePath ?? "artifact";
  }

  if (
    relativePath &&
    path.extname(fileName).length === 0 &&
    path.extname(relativePath).length > 0
  ) {
    return relativePath;
  }

  return fileName;
}

function normalizeOptionalName(value?: string): string | undefined {
  if (!value) {
    return undefined;
  }
  const trimmed = value.trim();
  return trimmed || undefined;
}
