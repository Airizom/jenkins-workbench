import type * as React from "react";
import { cn } from "../lib/utils";

type PanelHeaderProps = {
  environmentLabel?: string;
  title: React.ReactNode;
  /**
   * Native tooltip with the full title. Defaults to `title` when it is a
   * string; pass it when `title` is a node so a truncated title stays readable.
   */
  titleTooltip?: string;
  /**
   * Let a long title wrap (breaking anywhere, e.g. long job paths) instead of
   * truncating to one line with an ellipsis.
   */
  wrapTitle?: boolean;
  /** Badges rendered inline after the title. */
  titleAdornment?: React.ReactNode;
  meta?: React.ReactNode;
  actions?: React.ReactNode;
  /** Constrains the header content to the same width as the panel body. */
  maxWidthClassName?: string;
  className?: string;
};

export function PanelHeader({
  environmentLabel,
  title,
  titleTooltip,
  wrapTitle = false,
  titleAdornment,
  meta,
  actions,
  maxWidthClassName = "max-w-6xl",
  className
}: PanelHeaderProps): React.JSX.Element {
  return (
    <header className={cn("panel-header", className)}>
      <div
        className={cn(
          "mx-auto flex w-full flex-wrap items-center justify-between gap-x-4 gap-y-2 px-4 py-3",
          maxWidthClassName
        )}
      >
        <div className="flex min-w-0 flex-[1_1_14rem] flex-wrap items-center gap-x-2 gap-y-1">
          <h1
            className={cn(
              "min-w-0 text-base font-semibold leading-tight sm:text-lg",
              wrapTitle ? "[overflow-wrap:anywhere]" : "truncate"
            )}
            title={titleTooltip ?? (typeof title === "string" ? title : undefined)}
          >
            {title}
          </h1>
          {titleAdornment}
          {environmentLabel ? (
            <span
              className="min-w-0 line-clamp-2 wrap-anywhere text-xs text-muted-foreground"
              title={environmentLabel}
            >
              {environmentLabel}
            </span>
          ) : null}
        </div>
        {meta || actions ? (
          <div className="flex shrink-0 items-center gap-2">
            {meta ? <span className="text-xs text-muted-foreground">{meta}</span> : null}
            {actions}
          </div>
        ) : null}
      </div>
    </header>
  );
}
