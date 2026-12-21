import * as React from "react";
import { CalendarIcon, ClockIcon, UserIcon } from "../../../../shared/webview/icons";
import { hasMetaValue } from "./buildDetailsMetaValues";

export function BuildDetailsMetaFields({
  idSuffix = "",
  durationLabel,
  timestampLabel,
  culpritsLabel,
  className,
  showSeparators = true
}: {
  idSuffix?: string;
  durationLabel: string;
  timestampLabel: string;
  culpritsLabel: string;
  className?: string;
  showSeparators?: boolean;
}): React.JSX.Element {
  // Duration and timestamp render unless blank (their "Unknown" is informative
  // while loading); culprits are omitted when there are none. Separators only
  // sit between rendered items.
  const items = [
    { id: "duration", icon: ClockIcon, label: durationLabel, show: durationLabel.trim() !== "" },
    {
      id: "timestamp",
      icon: CalendarIcon,
      label: timestampLabel,
      show: timestampLabel.trim() !== ""
    },
    { id: "culprits", icon: UserIcon, label: culpritsLabel, show: hasMetaValue(culpritsLabel) }
  ].filter((item) => item.show);

  return (
    <div className={className}>
      {items.map(({ id, icon: Icon, label }, index) => (
        <React.Fragment key={id}>
          {showSeparators && index > 0 ? (
            <span aria-hidden="true" className="opacity-40">
              ·
            </span>
          ) : null}
          {/* Containers wrap between items, never inside one; a culprits list
           * longer than the row truncates instead. */}
          <span
            className="inline-flex min-w-0 max-w-full items-center gap-1 whitespace-nowrap"
            id={`detail-${id}${idSuffix}`}
          >
            <Icon className="h-3 w-3 shrink-0" />
            <span
              className="truncate"
              title={
                id === "culprits"
                  ? `Jenkins culprits (changes since the last successful build): ${label}`
                  : label
              }
            >
              {id === "culprits" ? "Changes by " : null}
              {label}
            </span>
          </span>
        </React.Fragment>
      ))}
    </div>
  );
}
