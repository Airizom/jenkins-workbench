export function SummaryStat({ label, value }: { label: string; value: string }) {
  return (
    <div className="min-w-0 wrap-anywhere">
      <p className="text-xs font-medium text-muted-foreground">{label}</p>
      <p className="mt-0.5 text-sm font-medium tabular-nums">{value}</p>
    </div>
  );
}
