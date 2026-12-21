import type * as React from "react";
import { ActionMenu } from "../../../../../shared/webview/components/ActionMenu";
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
  TestTubeIcon
} from "../../../../../shared/webview/icons";
import { focusRingOutsetClassName } from "../../../../../shared/webview/lib/focus";
import { cn } from "../../../../../shared/webview/lib/utils";
import type { BuildAction } from "../../../../shared/BuildActionContracts";
import type {
  BuildNavigationViewModel,
  BuildTestsSummaryViewModel
} from "../../../../shared/BuildDetailsContracts";
import { useStickyHeight } from "../../../hooks/useStickyHeight";
import { BuildDetailsMetaFields } from "../BuildDetailsMetaFields";
import { AwaitingInputBanner } from "./AwaitingInputBanner";
import { type AwaitingInputSummary } from "./awaitingInputSummary";
import { buildActionMenuItems } from "./buildActionMenu";
import { describeTestsPill } from "./testsPill";

const AWAITING_INPUT_LABEL = "Waiting for input";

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
  keptForever,
  meta
}: {
  displayName: string;
  buildNumber?: number;
  badgeLabel: string;
  badgeStatus: string;
  keptForever: boolean;
  meta: HeroMetaProps;
}): React.JSX.Element {
  // Older models may carry the build number only in the Jenkins display name.
  const suffix = /(?:^|\s)(#\d+)$/.exec(displayName.trimEnd());
  const numberLabel = buildNumber === undefined ? suffix?.[1] : `#${buildNumber}`;
  const name =
    suffix && suffix[1] === numberLabel ? displayName.slice(0, suffix.index) : displayName;
  return (
    <div className="min-w-0 flex-[1_1_26rem]">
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

type HeroSummaryProps = {
  testsSummary: BuildTestsSummaryViewModel;
  onShowTests: () => void;
  stageCount: number;
  failedStageCount: number;
};

function HeroSummary({
  testsSummary,
  onShowTests,
  stageCount,
  failedStageCount
}: HeroSummaryProps): React.JSX.Element | null {
  const pill = describeTestsPill(testsSummary);
  if (!pill && !stageCount) return null;
  return (
    <div className={cn("items-center gap-3 text-xs", pill ? "flex" : "hidden sm:flex")}>
      {pill ? (
        <button
          type="button"
          onClick={onShowTests}
          aria-label={`${pill.label}. ${testsSummary.failedCount ? "Show failed tests" : "Show all tests"}`}
          className={cn(
            "inline-flex min-h-6 items-center gap-1 whitespace-nowrap rounded-full border px-2.5 py-0.5 text-caption font-medium hover:underline",
            focusRingOutsetClassName,
            pill.className
          )}
        >
          <TestTubeIcon className="h-3.5 w-3.5" />
          <span className="hidden sm:inline">{pill.label}</span>
          <span className="sm:hidden">{pill.compactLabel}</span>
        </button>
      ) : null}
      {stageCount > 0 ? (
        <span className="hidden whitespace-nowrap text-muted-foreground sm:inline">
          {stageCount === 1 ? "1 stage" : `${stageCount} stages`}
          {failedStageCount > 0 ? (
            <span className="text-failure-foreground"> · {failedStageCount} failed</span>
          ) : null}
        </span>
      ) : null}
    </div>
  );
}

function HeroActions({
  buildUrl,
  onOpenBuild,
  onCopyLink,
  followAction,
  menu
}: {
  buildUrl?: string;
  onOpenBuild: () => void;
  onCopyLink: () => void;
  followAction?: BuildStatusHeroProps["followAction"];
  menu: HeroMenuProps;
}): React.JSX.Element {
  const followLabel = followAction?.following ? "Stop Following" : "Follow This Build";
  return (
    <div className="flex max-w-full flex-wrap items-center gap-2">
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

type BuildStatusHeroProps = HeroMenuProps &
  HeroSummaryProps & {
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
  const { resultClass, awaitingInput } = props;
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
          keptForever={props.keptForever}
          meta={meta}
        />
        <div className="flex max-w-full flex-wrap items-center gap-x-4 gap-y-2 sm:gap-x-6">
          <HeroSummary
            testsSummary={props.testsSummary}
            onShowTests={props.onShowTests}
            stageCount={props.stageCount}
            failedStageCount={props.failedStageCount}
          />
          <HeroActions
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
  const { isRunning, awaitingInput } = contentProps;
  const heroRef = useStickyHeight<HTMLElement>("--sticky-hero-offset", true, 0.4);
  const paused = awaitingInput !== undefined;
  const showActivity = (isRunning && !paused) || loading;

  return (
    <header ref={heroRef} className="sticky-header build-details-hero border-b border-border">
      {showActivity ? (
        <Progress
          indeterminate
          aria-label={isRunning && !paused ? "Build in progress" : "Loading build details"}
          className="h-px rounded-none"
        />
      ) : null}
      <HeroContent {...contentProps} />
      {children}
    </header>
  );
}
