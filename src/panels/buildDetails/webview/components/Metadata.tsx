import { Button } from "../../../shared/webview/components/ui/button";
import { ClampedText } from "../../../shared/webview/components/ui/clamped-text";
import type { SectionProps } from "../../shared/InspectionSection";
import {
  type BuildLink,
  CAUSES_PER_PAGE,
  type MetadataModel,
  type MetadataRequest
} from "../../shared/Metadata";

type MetadataProps = SectionProps<MetadataModel, MetadataRequest>;

export function Metadata({ model, loading, error, request }: MetadataProps) {
  const navigate = ({ label, targetId }: BuildLink) => (
    <Button
      key={targetId}
      variant="link"
      className="whitespace-normal text-left text-xs [overflow-wrap:anywhere]"
      disabled={loading}
      onClick={() => request({ kind: "navigate", targetId })}
    >
      {label}
    </Button>
  );
  const offset = model?.causeOffset ?? 0;
  const total = model?.causeCount;
  return (
    <section
      aria-label="Build metadata"
      aria-busy={loading}
      className="space-y-3 text-xs [overflow-wrap:anywhere]"
    >
      <h3 className="text-sm font-semibold">Build information</h3>
      {error && (
        <p role="alert">
          {error}{" "}
          <Button variant="link" onClick={() => request({ kind: "load" })}>
            Retry
          </Button>
        </p>
      )}
      {!model && loading && <p role="status">Loading build information…</p>}
      {model && (
        <>
          {model.navigation.length > 0 && (
            <nav aria-label="Other builds" className="flex flex-wrap gap-x-4 gap-y-2">
              {model.navigation.map(navigate)}
            </nav>
          )}
          {model.notice && <p role="status">{model.notice}</p>}
          <dl className="grid grid-cols-[minmax(0,30%)_minmax(0,1fr)] gap-x-4 gap-y-1.5">
            {model.fields.map((field) => (
              <div key={field.label} className="contents">
                <dt className="text-muted-foreground">{field.label}</dt>
                <dd>
                  {field.label === "Description" ? (
                    <ClampedText text={field.value} textClassName="whitespace-pre-line" />
                  ) : (
                    field.value
                  )}
                </dd>
              </div>
            ))}
          </dl>
          <h3 className="pt-2 text-sm font-semibold">Build causes</h3>
          {model.causes.length ? (
            <ul className="space-y-2">
              {model.causes.map((cause, index) => (
                // biome-ignore lint/suspicious/noArrayIndexKey: Cause order is fixed and identical triggers are distinct events.
                <li key={offset + index}>
                  <div className="flex flex-wrap items-baseline gap-x-2">
                    <span className="font-semibold">{cause.label}</span>
                    {cause.user && <span>Triggered by {cause.user}</span>}
                    {cause.source && navigate(cause.source)}
                  </div>
                  {cause.description && (
                    <ClampedText
                      text={cause.description}
                      textClassName="whitespace-pre-line text-muted-foreground"
                    />
                  )}
                </li>
              ))}
            </ul>
          ) : (
            <p className="text-muted-foreground">
              {total === 0 ? "Jenkins reported no build causes." : "Build causes are unavailable."}
            </p>
          )}
          {total !== undefined && total > CAUSES_PER_PAGE && (
            <div className="flex flex-wrap items-center gap-2">
              <Button
                variant="outline"
                size="sm"
                disabled={loading || offset === 0}
                onClick={() => request({ kind: "load", offset: offset - CAUSES_PER_PAGE })}
              >
                Previous causes
              </Button>
              <span role="status">
                {offset + 1}–{offset + model.causes.length} of {total}
              </span>
              <Button
                variant="outline"
                size="sm"
                disabled={loading || offset + model.causes.length >= total}
                onClick={() => request({ kind: "load", offset: offset + CAUSES_PER_PAGE })}
              >
                Next causes
              </Button>
            </div>
          )}
        </>
      )}
    </section>
  );
}
