import type { JenkinsTestReportOptions } from "../JenkinsTestReportOptions";
import type { JenkinsBuildDetailsOptions } from "../types";

const BUILD_CHANGE_SET_FIELDS = [
  "changeSet[items[commitId,msg,author[fullName]]]",
  "changeSets[items[commitId,msg,author[fullName]]]"
];

const BUILD_ACTION_BASE_FIELDS = ["_class", "urlName", "lastBuiltRevision[SHA1]", "remoteUrls"];
const REVISION_FIELDS =
  "_class,lastBuiltRevision[SHA1],remoteUrls,revision[_class,pullHash,mergeHash,head[sourceOwner,sourceRepo,checkoutStrategy]]";
const BUILD_ACTION_CAUSE_FIELD =
  "causes[_class,shortDescription,userId,userName,upstreamProject,upstreamUrl,upstreamBuild]";
const BUILD_ACTION_PARAMETER_FIELD = "parameters[_class,name,value,type,sensitive,isSensitive]";
const BUILD_MANAGEMENT_FIELDS =
  "number,url,queueId,result,building,keepLog,displayName,description";

// Request one extra entry per collection so a limited changelog is never mistaken for complete.
export const COMMIT_SEARCH_CHANGESETS = 10;
export const COMMIT_SEARCH_ITEMS = 100;

export function buildBuildsTree(options?: {
  commitSearch?: boolean;
  offset?: number;
  includeDetails?: boolean;
  includeParameters?: boolean;
  includeRevisions?: boolean;
  includeDescription?: boolean;
}): string {
  if (options?.commitSearch) {
    const changes = `kind,repositoryUrl,remoteUrls,truncated,items[commitId,id,repositoryUrl,remoteUrls]{0,${COMMIT_SEARCH_ITEMS + 1}}`;
    return `allBuilds[${PANEL_IDENTITY},actions[_class,${PANEL_CHECKOUT_FIELDS}],changeSet[${changes}],changeSets[${changes}]{0,${COMMIT_SEARCH_CHANGESETS + 1}}]{limit}`;
  }
  const parts: string[] = [
    options?.offset === undefined ? "builds[" : "allBuilds[",
    "number,url,queueId,result,building,timestamp,duration,estimatedDuration,keepLog,displayName"
  ];

  // Descriptions can be large HTML, so only callers that render them opt in.
  if (options?.includeDescription) {
    parts.push(",description");
  }

  if (options?.includeDetails) {
    parts.push(",", BUILD_CHANGE_SET_FIELDS.join(","));
  }

  const includeCauses = Boolean(options?.includeDetails);
  const includeParameters = Boolean(options?.includeParameters);
  const includeRevisions = Boolean(options?.includeRevisions);
  if (includeRevisions || includeCauses || includeParameters) {
    const actionFields = buildActionFields({ includeCauses, includeParameters, includeRevisions });
    parts.push(`,actions[${actionFields.join(",")}]`);
  }

  parts.push("]{limit}");
  return parts.join("");
}

const PANEL_IDENTITY = "_class,number,url,queueId,result,building,timestamp";
const PANEL_LIVE_FIELDS = "duration,estimatedDuration,keepLog,displayName,fullDisplayName";
const PANEL_ACTION_FIELDS = "_class,urlName,failCount,skipCount,totalCount";
export const PANEL_PAGE_SIZE = 500;
export const PANEL_PREVIEW_LIMIT = 101;
function panelArtifacts(range: string) {
  return `artifacts[fileName,relativePath,size]${range},artifactsTruncated`;
}
const PANEL_CHECKOUT_FIELDS = [
  "lastBuiltRevision[SHA1,branch[name,SHA1]],remoteUrls",
  "revision[_class,pullHash,mergeHash,head[name,number,sourceOwner,sourceRepo,sourceBranch,checkoutStrategy]]"
].join(",");
const PANEL_REFERENCE = "number,url,queueId,result,building,timestamp";

function panelChanges(extended: boolean, range: string): string {
  const detail = extended ? ",comment,paths[file,editType],affectedPaths" : "";
  const fields = `kind,repositoryUrl,remoteUrls,truncated,items[commitId,id,msg,author[fullName],repositoryUrl,remoteUrls${detail}]${range}`;
  return `changeSet[${fields}],changeSets[${fields}]`;
}

// Keep the panel's initial read independent of parameter values, full commit
// messages and affected paths. Each optional read carries its own run identity.
function panelTree(panel: NonNullable<JenkinsBuildDetailsOptions["panel"]>, offset = 0): string {
  const range =
    panel === "summary" ? `{0,${PANEL_PREVIEW_LIMIT}}` : `{${offset},${offset + PANEL_PAGE_SIZE}}`;
  switch (panel) {
    case "live":
      return `${PANEL_IDENTITY},${PANEL_LIVE_FIELDS},actions[${PANEL_ACTION_FIELDS}]`;
    case "parameters":
      return `${PANEL_IDENTITY},actions[_class,${BUILD_ACTION_PARAMETER_FIELD}]`;
    case "changes":
      return `${PANEL_IDENTITY},${panelChanges(true, range)}${offset ? "" : `,actions[_class,${PANEL_CHECKOUT_FIELDS}]`}`;
    case "artifacts":
      return `${PANEL_IDENTITY},${panelArtifacts(range)}`;
    case "summary": {
      const actions = [
        PANEL_ACTION_FIELDS,
        "causes[_class,shortDescription,userId,userName,upstreamProject,upstreamUrl,upstreamBuild,originalNumber,originRunNumber,originStage]",
        PANEL_CHECKOUT_FIELDS,
        "queuingDurationMillis,executingTimeMillis"
      ];
      return [
        PANEL_IDENTITY,
        PANEL_LIVE_FIELDS,
        "description,culprits[fullName],builtOn,workspace,executor[number],assignedLabels[name]",
        "startTimeMillis,startTimeInMillis,endTimeMillis,queueDurationMillis,inQueueSince",
        `previousBuild[${PANEL_REFERENCE}],nextBuild[${PANEL_REFERENCE}]`,
        panelArtifacts(range),
        panelChanges(false, range),
        `actions[${actions.join(",")}]`
      ].join(",");
    }
  }
}

export function panelSummaryFallbackTree(): string {
  const range = `{0,${PANEL_PREVIEW_LIMIT}}`;
  const changes = `items[commitId,msg,author[fullName]]${range}`;
  return [
    PANEL_IDENTITY,
    PANEL_LIVE_FIELDS,
    "description,culprits[fullName]",
    `artifacts[fileName,relativePath]${range}`,
    `changeSet[${changes}],changeSets[${changes}]`,
    `actions[${PANEL_ACTION_FIELDS},lastBuiltRevision[SHA1],remoteUrls,${BUILD_ACTION_CAUSE_FIELD}]`
  ].join(",");
}

export function buildBuildDetailsTree(
  options?: JenkinsBuildDetailsOptions & { managementOnly?: boolean }
): string {
  if (options?.panel) return panelTree(options.panel, options.panelOffset);
  if (options?.managementOnly) {
    return BUILD_MANAGEMENT_FIELDS;
  }
  if (options?.revisionsOnly) {
    return `number,url,queueId,result,building,timestamp,actions[${REVISION_FIELDS}]`;
  }
  if (options?.statusOnly) {
    return "number,url,queueId,result,building,timestamp";
  }

  const actionParts = buildActionFields({
    extraFields: ["failCount", "skipCount", "totalCount"],
    includeCauses: options?.includeCauses,
    includeParameters: options?.includeParameters
  });
  return [
    "_class,number,url,queueId,result,building,timestamp,duration,estimatedDuration,",
    "keepLog,displayName,fullDisplayName,description,culprits[fullName],",
    "artifacts[fileName,relativePath],",
    `${BUILD_CHANGE_SET_FIELDS.join(",")},`,
    `actions[${actionParts.join(",")}]`
  ].join("");
}

export function buildTestReportTree(options?: JenkinsTestReportOptions): string {
  const caseFields = ["name", "className", "status", "age", "failedSince"];
  if (options?.projection !== "history") {
    caseFields.push("errorDetails", "duration");
  }
  if (options?.includeCaseLogs && options.projection !== "history") {
    caseFields.push("errorStackTrace", "stdout", "stderr");
  }
  return `passCount,failCount,skipCount,totalCount,suites[name,cases[${caseFields.join(",")}]]`;
}

function buildActionFields(options?: {
  extraFields?: string[];
  includeCauses?: boolean;
  includeParameters?: boolean;
  includeRevisions?: boolean;
}): string[] {
  const fields = [
    ...(options?.includeRevisions ? [REVISION_FIELDS] : BUILD_ACTION_BASE_FIELDS),
    ...(options?.extraFields ?? [])
  ];
  if (options?.includeCauses) {
    fields.push(BUILD_ACTION_CAUSE_FIELD);
  }
  if (options?.includeParameters) {
    fields.push(BUILD_ACTION_PARAMETER_FIELD);
  }
  return fields;
}
