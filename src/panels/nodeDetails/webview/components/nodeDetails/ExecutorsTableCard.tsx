import * as React from "react";
import { EmptyState } from "../../../../shared/webview/components/EmptyState";
import { Badge } from "../../../../shared/webview/components/ui/badge";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue
} from "../../../../shared/webview/components/ui/select";
import {
  Table,
  TableBody,
  TableHead,
  TableHeader,
  TableRow
} from "../../../../shared/webview/components/ui/table";
import {
  ToggleGroup,
  ToggleGroupItem
} from "../../../../shared/webview/components/ui/toggle-group";
import { CpuIcon } from "../../../../shared/webview/icons";
import type { NodeDetailsState } from "../../state/nodeDetailsState";
import { ExecutorTableRow } from "./ExecutorTableRow";
import { countBusyExecutors, formatFreeExecutorLabel } from "./executorUtilization";

type ExecutorsTableCardProps = {
  title: string;
  entries: NodeDetailsState["executors"];
  isOffline: boolean;
  onOpenExternal: (url: string) => void;
};
export function ExecutorsTableCard({
  title,
  entries,
  isOffline,
  onOpenExternal
}: ExecutorsTableCardProps): React.JSX.Element {
  const filterOptions = [
    { value: "all", label: "All" },
    { value: "busy", label: "Busy" },
    { value: "idle", label: formatFreeExecutorLabel(isOffline) }
  ] as const;
  type ExecutorFilter = (typeof filterOptions)[number]["value"];
  const [filter, setFilter] = React.useState<ExecutorFilter>("all");
  const busyCount = countBusyExecutors(entries);
  // Filtering only helps when the table mixes busy and free executors. When it
  // is hidden, show everything so a stale choice cannot leave the table empty.
  const showFilter = busyCount > 0 && busyCount < entries.length;
  const activeFilter: ExecutorFilter = showFilter ? filter : "all";
  const filteredEntries = React.useMemo(() => {
    if (activeFilter === "all") {
      return entries;
    }
    if (activeFilter === "busy") {
      return entries.filter((entry) => !entry.isIdle);
    }
    return entries.filter((entry) => entry.isIdle);
  }, [entries, activeFilter]);

  if (entries.length === 0) {
    return (
      <EmptyState
        icon={<CpuIcon className="h-4 w-4" />}
        title={`No ${title.toLowerCase()}`}
        className="py-6"
      />
    );
  }

  function handleFilterChange(value: string) {
    const option = filterOptions.find((item) => item.value === value);
    if (option) {
      setFilter(option.value);
    }
  }

  return (
    <div className="overflow-hidden rounded-lg border border-card-border bg-card">
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border bg-surface-raised px-3 py-2">
        <div className="flex items-center gap-1.5">
          <CpuIcon className="h-3.5 w-3.5 text-muted-foreground" />
          <span className="text-xs font-medium">{title}</span>
          <span className="text-caption text-muted-foreground">({entries.length})</span>
          {/* Busy executors are normal work: progress tone, never warning. */}
          {busyCount > 0 ? (
            <Badge variant="info" size="sm">
              {busyCount} busy
            </Badge>
          ) : (
            <Badge variant="muted" size="sm">
              {isOffline ? "all offline" : "all idle"}
            </Badge>
          )}
        </div>
        {showFilter ? (
          <div className="flex items-center gap-1.5">
            <div className="hidden sm:block">
              <ToggleGroup
                type="single"
                value={activeFilter}
                onValueChange={handleFilterChange}
                aria-label="Executor filter"
              >
                {filterOptions.map(({ value, label }) => (
                  <ToggleGroupItem key={value} value={value}>
                    {label}
                  </ToggleGroupItem>
                ))}
              </ToggleGroup>
            </div>
            <div className="sm:hidden w-24">
              <Select value={activeFilter} onValueChange={handleFilterChange}>
                <SelectTrigger className="h-7 text-xs" aria-label="Executor filter">
                  <SelectValue placeholder="Filter" />
                </SelectTrigger>
                <SelectContent>
                  {filterOptions.map(({ value, label }) => (
                    <SelectItem key={value} value={value}>
                      {label}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
          </div>
        ) : null}
      </div>
      <div className="overflow-x-auto">
        {/* Fixed column widths keep the Executors and One-off tables aligned. */}
        <Table className="table-fixed max-sm:block max-sm:[&_td]:p-0">
          <TableHeader className="max-sm:sr-only">
            <TableRow>
              <TableHead className="w-7 py-1.5 pl-3 pr-0">
                <span className="sr-only">Status</span>
              </TableHead>
              <TableHead className="w-24 py-1.5 md:w-28">Executor</TableHead>
              <TableHead className="py-1.5">Build</TableHead>
              <TableHead className="w-24 py-1.5">Duration</TableHead>
              <TableHead className="w-24 py-1.5 md:w-44">Progress</TableHead>
              <TableHead className="w-16 py-1.5">
                <span className="sr-only">Actions</span>
              </TableHead>
            </TableRow>
          </TableHeader>
          <TableBody className="max-sm:block">
            {filteredEntries.map((entry) => (
              <ExecutorTableRow
                key={entry.id}
                entry={entry}
                isOffline={isOffline}
                onOpenExternal={onOpenExternal}
              />
            ))}
          </TableBody>
        </Table>
      </div>
    </div>
  );
}
