import {
  resolveMetricDotClass,
  resolveMetricToneClass,
  type StatusVisualTone
} from "../../TestStatusStyles";
import { cn } from "../lib/utils";
export function ToneMetricCard({
  label,
  value,
  tone,
  showDot = false
}: {
  label: string;
  value?: number | string;
  tone: StatusVisualTone;
  showDot?: boolean;
}) {
  const displayValue =
    value === undefined
      ? "Unavailable"
      : typeof value === "number"
        ? value.toLocaleString()
        : value;
  // Zero counts keep the neutral text color.
  const valueTone = value === 0 ? "neutral" : tone;

  return (
    <div className="min-w-0 wrap-anywhere">
      <div className="flex items-center gap-1.5">
        {showDot && tone !== "neutral" ? (
          <span
            className={cn("inline-block h-1.5 w-1.5 rounded-full", resolveMetricDotClass(tone))}
          />
        ) : null}
        <span className="text-xs text-muted-foreground">{label}</span>
      </div>
      <div className={cn("text-lg font-semibold tabular-nums", resolveMetricToneClass(valueTone))}>
        {displayValue}
      </div>
    </div>
  );
}
