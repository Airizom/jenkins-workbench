import * as React from "react";
import { ActionMenu } from "../../../../../shared/webview/components/ActionMenu";
import { BuildResultStatusIcon } from "../../../../../shared/webview/components/BuildResultStatusIcon";
import { ResultBadge } from "../../../../../shared/webview/components/ResultBadge";
import { Badge } from "../../../../../shared/webview/components/ui/badge";
import { Button } from "../../../../../shared/webview/components/ui/button";
import { ClampedText } from "../../../../../shared/webview/components/ui/clamped-text";
import { Progress } from "../../../../../shared/webview/components/ui/progress";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger
} from "../../../../../shared/webview/components/ui/tooltip";
import {
  CheckIcon,
  ExternalLinkIcon,
  EyeIcon,
  LinkIcon,
  LockIcon,
  PauseCircleIcon
} from "../../../../../shared/webview/icons";
import { resolveBuildResultStyle } from "../../../../../shared/webview/lib/statusStyles";
import { cn } from "../../../../../shared/webview/lib/utils";
import type { BuildAction } from "../../../../shared/BuildActionContracts";
import type {
  BuildNavigationViewModel,
  BuildTestsSummaryViewModel
} from "../../../../shared/BuildDetailsContracts";
import { BuildDetailsMetaFields } from "../BuildDetailsMetaFields";
import { AwaitingInputBanner } from "./AwaitingInputBanner";
import { type AwaitingInputSummary } from "./awaitingInputSummary";
import { buildActionMenuItems } from "./buildActionMenu";
import { describeTestsPill } from "./testsPill";

const AWAITING_INPUT_LABEL = "Waiting for input";

const { useEffect, useRef } = React;

// Secondary sticky toolbars dock below the hero via this custom property.
function useStickyHeroOffset(): React.RefObject<HTMLElement | null> {
  const heroRef = useRef<HTMLElement>(null);

  useEffect(() => {
    const hero = heroRef.current;
    if (!hero) {
      return;
    }
    const publishOffset = () => {
      document.documentElement.style.setProperty("--sticky-hero-offset", `${hero.offsetHeight}px`);
    };
    publishOffset();
    const observer = new ResizeObserver(publishOffset);
    observer.observe(hero);
    return () => {
      observer.disconnect();
      document.documentElement.style.removeProperty("--sticky-hero-offset");
    };
  }, []);

  return heroRef;
}

// A build paused on an input step is not making progress, so it drops the
// running pulse and takes the same warning tone as its "Waiting for input" badge.
const PAUSED_VISUAL_CLASS = "unstable";

function HeroStatusGlyph({
  resultClass,
  isRunning,
  paused
}: {
  resultClass: string;
  isRunning: boolean;
  paused: boolean;
}): React.JSX.Element {
  const resultStyle = resolveBuildResultStyle(paused ? PAUSED_VISUAL_CLASS : resultClass);
  const iconClassName = cn("h-6 w-6", resultStyle.iconText);
  return (
    <div
      className={cn(
        "flex h-10 w-10 shrink-0 items-center justify-center rounded-xl border shadow-xs",
        resultStyle.badge,
        isRunning && !paused && "hero-status-glyph--running"
      )}
    >
      {paused ? (
        <PauseCircleIcon className={iconClassName} />
      ) : (
        <BuildResultStatusIcon status={resultClass} className={iconClassName} />
      )}
    </div>
  );
}

type HeroMetaProps = {
  durationLabel: string;
  timestampLabel: string;
  culpritsLabel: string;
};

function HeroIdentity({
  displayName,
  buildNumber,
  badgeLabel,
  badgeStatus,
  resultClass,
  isRunning,
  paused,
  keptForever,
  meta
}: {
  displayName: string;
  buildNumber?: number;
  badgeLabel: string;
  badgeStatus: string;
  resultClass: string;
  isRunning: boolean;
  paused: boolean;
  keptForever: boolean;
  meta: HeroMetaProps;
}): React.JSX.Element {
  // Older models may carry the build number only in the Jenkins display name.
  const suffix = /(?:^|\s)(#\d+)$/.exec(displayName.trimEnd());
  const numberLabel = buildNumber === undefined ? suffix?.[1] : `#${buildNumber}`;
  const name =
    suffix && suffix[1] === numberLabel ? displayName.slice(0, suffix.index) : displayName;
  return (
    <div className="flex min-w-0 flex-[1_1_26rem] items-center gap-3">
      <HeroStatusGlyph resultClass={resultClass} isRunning={isRunning} paused={paused} />
      <div className="flex-1 min-w-0">
        <div className="flex min-w-0 flex-wrap items-center gap-x-2.5 gap-y-1">
          <h1
            className="flex min-w-0 max-w-full items-baseline gap-x-1 text-base font-semibold leading-tight sm:text-lg"
            id="detail-title"
            title={displayName}
          >
            {name && <span className="min-w-0 line-clamp-2 [overflow-wrap:anywhere]">{name}</span>}
            {numberLabel && <span className="shrink-0 tabular-nums"> {numberLabel}</span>}
          </h1>
          <ResultBadge
            id="detail-result"
            label={badgeLabel}
            status={badgeStatus}
            className="shrink-0"
          />
          {keptForever ? (
            <Badge variant="muted" size="sm" id="detail-kept-forever" className="shrink-0">
              <LockIcon className="h-3 w-3" />
              Kept forever
            </Badge>
          ) : null}
        </div>
        {/* No dot separators: when the row wraps one would dangle at a line end,
         * and each item's icon already marks where it starts. */}
        <BuildDetailsMetaFields
          {...meta}
          showSeparators={false}
          className="flex flex-wrap items-center gap-x-3 gap-y-0.5 mt-1 text-xs text-muted-foreground"
        />
      </div>
    </div>
  );
}

type HeroMenuProps = {
  actionTargetToken?: number;
  actions: BuildAction[];
  actionBusy: boolean;
  onBuildAction: (action: BuildAction) => void;
};

/**
 * Icon-only action with a tooltip. The trigger is a wrapping span because a disabled
 * button receives no pointer or focus events, and the tooltip must still explain why
 * the action is unavailable; the span takes the tab stop only while the button is disabled.
 */
function HeroIconAction({
  label,
  tooltip,
  disabled,
  pressed,
  onClick,
  children
}: {
  label: string;
  tooltip: string;
  disabled?: boolean;
  pressed?: boolean;
  onClick: () => void;
  children: React.ReactNode;
}): React.JSX.Element {
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <span className="inline-flex rounded-md" tabIndex={disabled ? 0 : undefined}>
          <Button
            variant="secondary"
            size="sm"
            className="px-2"
            onClick={onClick}
            disabled={disabled}
            aria-label={label}
            aria-pressed={pressed}
          >
            {children}
          </Button>
        </span>
      </TooltipTrigger>
      <TooltipContent>{tooltip}</TooltipContent>
    </Tooltip>
  );
}

function HeroActions({
  testsSummary,
  stageCount,
  buildUrl,
  onOpenBuild,
  onCopyLink,
  followAction,
  menu
}: {
  testsSummary: BuildTestsSummaryViewModel;
  stageCount: number;
  buildUrl?: string;
  onOpenBuild: () => void;
  onCopyLink: () => void;
  followAction?: BuildStatusHeroProps["followAction"];
  menu: HeroMenuProps;
}): React.JSX.Element {
  const testsPill = describeTestsPill(testsSummary);
  const followLabel = followAction?.following ? "Stop Following" : "Follow This Build";
  return (
    <div className="flex max-w-full flex-wrap items-center gap-2">
      {testsPill ? (
        <Badge
          variant="outline"
          className={cn("hidden sm:inline-flex text-caption font-medium", testsPill.className)}
        >
          {testsPill.label}
        </Badge>
      ) : null}
      {stageCount > 0 ? (
        <Badge
          variant="outline"
          className="hidden sm:inline-flex text-caption font-medium border-border bg-muted-strong text-foreground"
        >
          {stageCount === 1 ? "1 stage" : `${stageCount} stages`}
        </Badge>
      ) : null}
      {followAction && (
        <HeroIconAction
          label={followLabel}
          tooltip={followLabel}
          pressed={followAction.following}
          onClick={followAction.onClick}
        >
          {followAction.following ? (
            <CheckIcon className="h-3.5 w-3.5" />
          ) : (
            <EyeIcon className="h-3.5 w-3.5" />
          )}
          <span className="hidden lg:inline">{followLabel}</span>
        </HeroIconAction>
      )}
      <ActionMenu
        key={menu.actionTargetToken}
        label="Build actions"
        disabled={menu.actions.length === 0}
        busy={menu.actionBusy}
        actions={buildActionMenuItems(menu.actions, menu.onBuildAction)}
      />
      <HeroIconAction
        label="Copy link"
        tooltip="Copy link…"
        disabled={!buildUrl}
        onClick={onCopyLink}
      >
        <LinkIcon className="h-3.5 w-3.5" />
      </HeroIconAction>
      <Tooltip>
        <TooltipTrigger asChild>
          <Button
            variant="secondary"
            size="sm"
            onClick={onOpenBuild}
            disabled={!buildUrl}
            aria-label="Open in Jenkins"
          >
            <ExternalLinkIcon className="h-3.5 w-3.5" />
            <span className="hidden sm:inline">Open in Jenkins</span>
          </Button>
        </TooltipTrigger>
        {/* Only needed while the button is icon-only. */}
        <TooltipContent className="sm:hidden">Open in Jenkins</TooltipContent>
      </Tooltip>
    </div>
  );
}

type BuildStatusHeroProps = HeroMenuProps & {
  keptForever: boolean;
  followAction?: { following: boolean; onClick: () => void };
  navigation?: BuildNavigationViewModel;
  onNavigateBuild?: (direction: "back" | "forward") => void;
  displayName: string;
  buildNumber?: number;
  /** Plain text; rendered as text, never as HTML. */
  description?: string;
  resultLabel: string;
  resultClass: string;
  durationLabel: string;
  timestampLabel: string;
  culpritsLabel: string;
  loading: boolean;
  isRunning: boolean;
  buildUrl?: string;
  testsSummary: BuildTestsSummaryViewModel;
  stageCount: number;
  /** Set while a running build is paused on one or more input steps. */
  awaitingInput?: AwaitingInputSummary;
  /** Omitted when the Inputs tab is already showing. */
  onReviewInputs?: () => void;
  onOpenBuild: () => void;
  /** Opens the Jenkins/Workbench/Markdown link picker in the extension host. */
  onCopyLink: () => void;
  children?: React.ReactNode;
};
function resolveHeroBadge(
  awaitingInput: AwaitingInputSummary | undefined,
  resultLabel: string,
  resultClass: string
): { label: string; status: string } {
  return awaitingInput
    ? { label: AWAITING_INPUT_LABEL, status: "unstable" }
    : { label: resultLabel, status: resultClass };
}

type HeroContentProps = Omit<BuildStatusHeroProps, "loading" | "children">;

function HeroContent(props: HeroContentProps): React.JSX.Element {
  const { resultClass, isRunning, awaitingInput } = props;
  const badge = resolveHeroBadge(awaitingInput, props.resultLabel, resultClass);
  const meta: HeroMetaProps = {
    durationLabel: props.durationLabel,
    timestampLabel: props.timestampLabel,
    culpritsLabel: props.culpritsLabel
  };

  return (
    <div className="mx-auto max-w-6xl px-4 py-3">
      {props.onNavigateBuild && (props.navigation?.canGoBack || props.navigation?.canGoForward) ? (
        <nav aria-label="Build history" className="mb-2 flex items-center gap-1">
          <Button
            variant="ghost"
            size="sm"
            disabled={!props.navigation.canGoBack || props.navigation.busy}
            onClick={() => props.onNavigateBuild?.("back")}
          >
            Back
          </Button>
          <Button
            variant="ghost"
            size="sm"
            disabled={!props.navigation.canGoForward || props.navigation.busy}
            onClick={() => props.onNavigateBuild?.("forward")}
          >
            Forward
          </Button>
        </nav>
      ) : null}
      <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-2">
        <HeroIdentity
          displayName={props.displayName}
          buildNumber={props.buildNumber}
          badgeLabel={badge.label}
          badgeStatus={badge.status}
          resultClass={resultClass}
          isRunning={isRunning}
          paused={awaitingInput !== undefined}
          keptForever={props.keptForever}
          meta={meta}
        />
        <HeroActions
          testsSummary={props.testsSummary}
          stageCount={props.stageCount}
          buildUrl={props.buildUrl}
          onOpenBuild={props.onOpenBuild}
          onCopyLink={props.onCopyLink}
          followAction={props.followAction}
          menu={{
            actionTargetToken: props.actionTargetToken,
            actions: props.actions,
            actionBusy: props.actionBusy,
            onBuildAction: props.onBuildAction
          }}
        />
      </div>
      {props.description ? (
        <ClampedText
          text={props.description}
          lines={2}
          className="mt-2"
          textClassName="whitespace-pre-line text-xs text-muted-foreground"
        />
      ) : null}
      {awaitingInput ? (
        <AwaitingInputBanner summary={awaitingInput} onReview={props.onReviewInputs} />
      ) : null}
    </div>
  );
}

export function BuildStatusHero(props: BuildStatusHeroProps): React.JSX.Element {
  const { loading, children, ...contentProps } = props;
  const { resultClass, isRunning, awaitingInput } = contentProps;
  const heroRef = useStickyHeroOffset();
  const paused = awaitingInput !== undefined;
  const resultStyle = resolveBuildResultStyle(paused ? PAUSED_VISUAL_CLASS : resultClass);
  const showActivity = (isRunning && !paused) || loading;

  return (
    <header ref={heroRef} className="sticky-header build-details-hero">
      {showActivity ? (
        <Progress
          indeterminate
          aria-label={isRunning && !paused ? "Build in progress" : "Loading build details"}
          className="h-px rounded-none"
        />
      ) : null}
      <div
        style={{
          background: resultStyle.graphBackground,
          borderBottom: `1px solid ${resultStyle.borderColor}`
        }}
      >
        <HeroContent {...contentProps} />
        {children}
      </div>
      <div className={cn("h-0.5", resultStyle.accent)} />
    </header>
  );
}
