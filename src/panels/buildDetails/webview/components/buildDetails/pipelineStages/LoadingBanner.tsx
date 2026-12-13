import type * as React from "react";
export function LoadingBanner(): React.JSX.Element {
  return (
    <div role="status" className="mb-2 text-xs text-muted-foreground">
      Refreshing stages…
    </div>
  );
}
