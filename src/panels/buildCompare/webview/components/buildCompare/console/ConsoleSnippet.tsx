import { cn } from "../../../../../shared/webview/lib/utils";
import type { BuildCompareConsoleSnippetLine } from "../../../../shared/BuildCompareContracts";

export function consoleRowProps(highlight: boolean | undefined, layout: string) {
  return {
    "data-divergence-line": highlight ? "true" : undefined,
    className: cn(
      "console-line grid border-l-2 font-mono text-vscode-editor leading-5",
      layout,
      highlight ? "border-l-warning bg-warning-soft" : "border-l-transparent"
    )
  };
}

export function ConsoleLineNumber({ line }: { line: BuildCompareConsoleSnippetLine }) {
  return (
    <span className="flex select-none justify-end gap-1 text-terminal-foreground">
      {line.highlight ? (
        <span aria-hidden="true" className="font-semibold">
          ▸
        </span>
      ) : null}
      {line.lineNumber}
    </span>
  );
}

export function ConsoleLineText({ line }: { line: BuildCompareConsoleSnippetLine }) {
  return (
    <span className="whitespace-pre-wrap wrap-break-word text-terminal-foreground">
      {line.highlight ? <span className="sr-only">Diverges here: </span> : null}
      {line.text.length > 0 ? line.text : " "}
    </span>
  );
}

/** One build's log window, used when the panel is too narrow for side-by-side. */
export function ConsoleSnippet({
  title,
  lines
}: {
  title: string;
  lines: BuildCompareConsoleSnippetLine[];
}) {
  return (
    <div className="overflow-hidden rounded-lg border border-border bg-terminal">
      <div className="border-b border-border px-3 py-2 text-sm font-medium text-terminal-foreground">
        {title}
      </div>
      <div className="max-h-112 overflow-auto" data-console-snippet="true">
        {lines.map((line) => (
          <div
            key={`${title}:${line.lineNumber}`}
            {...consoleRowProps(line.highlight, "grid-cols-[3.5rem_1fr] gap-3 px-3 py-0.5")}
          >
            <ConsoleLineNumber line={line} />
            <ConsoleLineText line={line} />
          </div>
        ))}
      </div>
    </div>
  );
}
