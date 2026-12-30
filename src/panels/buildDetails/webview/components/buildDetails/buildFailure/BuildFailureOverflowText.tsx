import { Button } from "../../../../../shared/webview/components/ui/button";

const PREVIEW_ROWS = 3;

export function getCardPreview<T>(items: T[], overflowCount: number, onShowAll?: () => void) {
  return {
    visibleItems: onShowAll ? items.slice(0, PREVIEW_ROWS) : items,
    total: items.length + overflowCount
  };
}

export function OverflowText({
  partial,
  value,
  total,
  label,
  onShowAll
}: {
  partial?: boolean;
  value: number;
  total: number;
  label: string;
  onShowAll?: () => void;
}) {
  if (onShowAll && total > 0) {
    return (
      <Button
        variant="link"
        size="sm"
        className="self-start h-auto p-0 text-xs"
        onClick={onShowAll}
      >
        {label} ({total.toLocaleString()}
        {partial ? "+" : ""})
      </Button>
    );
  }

  if (!Number.isFinite(value) || value <= 0) {
    return null;
  }
  return (
    <div className="inline-flex items-center rounded-full border border-mutedBorder bg-muted-soft px-2 py-0.5 text-caption font-medium text-muted-foreground">
      {`+${value.toLocaleString()} more`}
    </div>
  );
}
