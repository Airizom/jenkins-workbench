import { Button } from "../../../shared/webview/components/ui/button";

interface Props {
  offset: number;
  count: number;
  total: number;
  pageSize: number;
  onPage: (offset: number) => void;
  emptyMessage?: string;
  statusClassName?: string;
  standalone?: boolean;
  disabled?: boolean;
  previousLabel?: string;
  nextLabel?: string;
}

export function OffsetPagination({
  offset,
  count,
  total,
  pageSize,
  onPage,
  emptyMessage,
  statusClassName,
  standalone = false,
  disabled = false,
  previousLabel = "Previous",
  nextLabel = "Next"
}: Props) {
  const end = offset + count;
  const status = (
    <span role="status" className={statusClassName}>
      {total ? `${offset + 1}–${end} of ${total}` : emptyMessage}
    </span>
  );
  if (total <= pageSize) return standalone ? null : status;

  const size = standalone ? "sm" : "xs";
  const previous = (
    <Button
      variant="outline"
      size={size}
      disabled={disabled || offset === 0}
      onClick={() => onPage(offset - pageSize)}
    >
      {previousLabel}
    </Button>
  );
  const next = (
    <Button
      variant="outline"
      size={size}
      disabled={disabled || end >= total}
      onClick={() => onPage(offset + pageSize)}
    >
      {nextLabel}
    </Button>
  );
  return standalone ? (
    <div className="flex flex-wrap items-center gap-2">
      {previous}
      {status}
      {next}
    </div>
  ) : (
    <>
      {status}
      {previous}
      {next}
    </>
  );
}
