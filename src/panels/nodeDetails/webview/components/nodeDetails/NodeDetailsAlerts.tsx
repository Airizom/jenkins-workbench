import type * as React from "react";
import { PanelErrorList } from "../../../../shared/webview/components/PanelErrorList";

type NodeDetailsAlertsProps = {
  errors: string[];
  /** The latest refresh failed and the panel shows the last loaded details. */
  refreshFailed: boolean;
  queueUnavailable?: boolean;
  loading: boolean;
  onRetry: () => void;
};
export function NodeDetailsAlerts({
  errors,
  refreshFailed,
  queueUnavailable,
  loading,
  onRetry
}: NodeDetailsAlertsProps): React.JSX.Element | null {
  if (errors.length === 0) {
    return null;
  }

  // A failed refresh still shows the last loaded details, so it warns rather
  // than presenting the panel as broken.
  return (
    <PanelErrorList
      errors={errors}
      tone={refreshFailed || queueUnavailable ? "warning" : "destructive"}
      title={
        refreshFailed
          ? "Refresh failed. Showing the last loaded details."
          : queueUnavailable
            ? "Queue unavailable"
            : "Unable to load full node details"
      }
      className="mb-3 flex flex-col gap-1 py-2"
      onRetry={onRetry}
      retryDisabled={loading}
    />
  );
}
