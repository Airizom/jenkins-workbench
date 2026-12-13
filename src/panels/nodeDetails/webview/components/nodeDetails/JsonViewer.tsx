import { cn } from "../../../../shared/webview/lib/utils";

export function JsonViewer({
  label,
  text,
  compact = false
}: {
  label: string;
  text: string;
  compact?: boolean;
}) {
  return (
    <section
      aria-label={label}
      // biome-ignore lint/a11y/noNoninteractiveTabindex: this region scrolls independently and must support keyboard scrolling
      tabIndex={0}
      className={cn(
        "focus-ring-inset overflow-auto",
        compact
          ? "max-h-48 rounded border border-border bg-muted-strong px-2.5 py-1.5 text-muted-foreground"
          : "max-h-72 px-3 py-2"
      )}
    >
      <pre className="m-0 text-caption font-mono whitespace-pre">{text}</pre>
    </section>
  );
}
