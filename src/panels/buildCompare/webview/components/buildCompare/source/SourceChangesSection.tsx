import { useState } from "react";
import { Button } from "../../../../../shared/webview/components/ui/button";
import {
  Tabs,
  TabsContent,
  TabsList,
  TabsTrigger
} from "../../../../../shared/webview/components/ui/tabs";
import type {
  SourceChangesModel,
  SourceRepository,
  SourceRequest,
  SourceView
} from "../../../../shared/SourceChanges";
import {
  readBuildCompareUiState,
  writeBuildCompareUiState
} from "../../../lib/buildComparePanelState";
import { SectionCard, type SectionCardDisclosureProps } from "../shared/SectionCard";
import { SourceCommits } from "./SourceCommits";
import { SourceFiles } from "./SourceFiles";
import { LineStats } from "./SourceList";

interface Props {
  section: SourceChangesModel;
  busy: boolean;
  request: (request: SourceRequest) => void;
}

function Revision({ label, sha, pull }: { label: string; sha: string; pull?: string }) {
  return (
    <div className="min-w-0">
      <dt className="text-muted-foreground">
        {label}
        {pull && " · Tested merge"}
      </dt>
      <dd>
        <code className="select-all break-all">{sha}</code>
      </dd>
      {pull && (
        <dd className="text-muted-foreground">
          PR source <code className="select-all break-all">{pull}</code>
        </dd>
      )}
    </div>
  );
}

function Repository({
  repo,
  selected,
  choose,
  disabled,
  compact
}: {
  repo: SourceRepository;
  selected: boolean;
  choose?: () => void;
  disabled: boolean;
  compact: boolean;
}) {
  return (
    <div className="space-y-1">
      <div className="flex flex-wrap items-center gap-2">
        <strong className="wrap-anywhere">{repo.repository}</strong>
        {selected && <span className="text-muted-foreground">Selected</span>}
        {!repo.local ? (
          <span className="text-muted-foreground">No matching local checkout</span>
        ) : (
          choose && (
            <Button
              variant="outline"
              size="xs"
              aria-label={
                selected ? `Change checkout for ${repo.repository}` : `Compare ${repo.repository}`
              }
              disabled={disabled}
              onClick={choose}
            >
              {selected ? "Change checkout…" : repo.multipleClones ? "Choose checkout…" : "Compare"}
            </Button>
          )
        )}
      </div>
      {!compact && (
        <dl className="grid gap-x-4 gap-y-1 sm:grid-cols-2">
          <Revision label="Baseline" sha={repo.baseline} pull={repo.baselinePull} />
          <Revision label="Target" sha={repo.target} pull={repo.targetPull} />
        </dl>
      )}
    </div>
  );
}

function Results({ section, busy, request, repositoryId }: Props & { repositoryId: string }) {
  const [view, setView] = useState<SourceView>(
    () => readBuildCompareUiState().sourceView ?? "commits"
  );
  const { commitCount, fileCount, commits, files } = section;
  const actions = { repositoryId, busy, request };
  return (
    <Tabs
      value={view}
      onValueChange={(value) => {
        if (value !== "files" && value !== "commits") return;
        setView(value);
        writeBuildCompareUiState({ ...readBuildCompareUiState(), sourceView: value });
      }}
    >
      <TabsList aria-label="Source changes">
        <TabsTrigger value="commits">
          Commits
          {commitCount !== undefined && (
            <span className="tabular-nums text-xs">{commitCount.toLocaleString()}</span>
          )}
        </TabsTrigger>
        <TabsTrigger value="files">
          Changed Files
          {fileCount !== undefined && (
            <span className="tabular-nums text-xs">{fileCount.toLocaleString()}</span>
          )}
        </TabsTrigger>
      </TabsList>
      <TabsContent value="commits">
        <SourceCommits commits={commits} total={commitCount} {...actions} />
      </TabsContent>
      <TabsContent value="files">
        <SourceFiles files={files} total={fileCount} {...actions} />
      </TabsContent>
    </Tabs>
  );
}

export function SourceChangesSection({
  section,
  busy,
  request,
  ...disclosure
}: Props & SectionCardDisclosureProps) {
  const { status, selectedId, repositories, notices } = section;
  const loading = status === "loading";
  const ready = status === "available" && selectedId;
  const retry =
    !loading &&
    (status === "error" ||
      status === "unavailable" ||
      status === "tooLarge" ||
      notices.length > 0 ||
      repositories.some((repo) => !repo.local) ||
      (ready && (section.commitCount === undefined || section.fileCount === undefined)));
  return (
    <SectionCard
      title="Source Changes"
      summary={section.summaryLabel}
      detail={section.detail}
      status={status}
      {...disclosure}
    >
      <div className="space-y-3 text-xs" aria-busy={loading}>
        <div role="status" className="sr-only">
          {section.summaryLabel}
        </div>
        {repositories.map((repo) => {
          const selected = repo.id === selectedId;
          return (
            <Repository
              key={repo.id}
              repo={repo}
              selected={selected}
              compact={!!selectedId && !selected}
              disabled={busy}
              choose={
                !selected || repo.multipleClones
                  ? () => request({ kind: "select", repositoryId: repo.id })
                  : undefined
              }
            />
          );
        })}
        {section.ancestor === false && (
          <p className="rounded-md border border-border bg-muted-soft px-3 py-2">
            The baseline is not an ancestor of the target. The commit list shows commits reachable
            from the target only. The file list compares both snapshots directly, so it also
            reflects changes unique to the baseline.
          </p>
        )}
        {notices.map((notice) => (
          <p key={notice} className="wrap-anywhere text-muted-foreground">
            {notice}
          </p>
        ))}
        {retry && (
          <Button variant="link" disabled={busy} onClick={() => request({ kind: "retry" })}>
            Retry source changes
          </Button>
        )}
        {ready && (
          <div className="space-y-1">
            <LineStats additions={section.additions} deletions={section.deletions} />
            <Results
              key={ready}
              repositoryId={ready}
              section={section}
              busy={busy}
              request={request}
            />
          </div>
        )}
      </div>
    </SectionCard>
  );
}
