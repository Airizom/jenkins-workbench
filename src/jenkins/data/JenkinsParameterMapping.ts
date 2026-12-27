import { trimToUndefined } from "../../shared/stringValues";
import type {
  JenkinsParameterDefinition,
  JenkinsPendingInputAction,
  JenkinsPendingInputParameterDefinition
} from "../JenkinsClient";
import { formatParameterDefaultValue } from "../parameterDefaultValueFormat";
import type { JobParameter, JobParameterKind, PendingInputAction } from "./JenkinsDataTypes";

export function mapJobParameter(parameter: JenkinsParameterDefinition): JobParameter {
  const classification = classifyParameterKind(parameter.type, {
    choices: parameter.choices
  });

  return {
    name: parameter.name,
    kind: classification.kind,
    defaultValue: parameter.defaultValue,
    choices: parameter.choices,
    description: parameter.description,
    rawType: parameter.type,
    ...(parameter._class !== undefined && { rawClass: parameter._class }),
    isSensitive: classification.isSensitive,
    runProjectName: parameter.projectName,
    multiSelectDelimiter: parameter.multiSelectDelimiter,
    allowsMultiple: classification.allowsMultiple,
    ...(classification.isUnrecognizedType ? { isUnrecognizedType: true } : {})
  };
}

export function mapPendingInputActions(actions: JenkinsPendingInputAction[]): PendingInputAction[] {
  const results: PendingInputAction[] = [];
  for (const action of actions) {
    const id = (action.id ?? action.inputId ?? "").trim();
    if (!id) {
      continue;
    }
    const message = (action.message ?? "").trim() || "Input required";
    const submitter = trimToUndefined(action.submitter);
    const proceedText = trimToUndefined(action.proceedText);
    const proceedUrl = trimToUndefined(action.proceedUrl);
    const abortUrl = trimToUndefined(action.abortUrl);
    const parameters = mapPendingInputParameters(action);
    results.push({
      id,
      message,
      submitter,
      proceedText,
      proceedUrl,
      abortUrl,
      parameters
    });
  }
  return results;
}

function mapPendingInputParameters(action: JenkinsPendingInputAction): JobParameter[] {
  const rawParameters = Array.isArray(action.parameters) ? action.parameters : action.inputs;
  if (!Array.isArray(rawParameters)) {
    return [];
  }

  const results: JobParameter[] = [];
  for (const parameter of rawParameters) {
    if (!parameter?.name) {
      continue;
    }
    results.push(mapPendingInputParameter(parameter));
  }
  return results;
}

function mapPendingInputParameter(parameter: JenkinsPendingInputParameterDefinition): JobParameter {
  const definition = parameter.definition;
  const rawChoices = parameter.choices ?? definition?.choices;
  const choices = Array.isArray(rawChoices)
    ? rawChoices.map((choice) => String(choice))
    : undefined;
  const classification = classifyParameterKind(parameter.type, {
    choices,
    includeLooseTokens: true
  });

  // wfapi reports password defaults in plaintext. Approval never prefills sensitive values, so
  // drop them here rather than carry them into summaries and the Build Details card.
  const rawDefault = classification.isSensitive
    ? undefined
    : (parameter.defaultParameterValue?.value ?? parameter.defaultValue ?? definition?.defaultVal);
  const defaultValue = formatParameterDefaultValue(rawDefault);

  return {
    name: parameter.name ?? "parameter",
    kind: classification.kind,
    defaultValue,
    choices,
    description: parameter.description,
    rawType: parameter.type,
    isSensitive: classification.isSensitive,
    runProjectName: parameter.projectName ?? definition?.projectName,
    multiSelectDelimiter: parameter.multiSelectDelimiter,
    allowsMultiple: classification.allowsMultiple,
    ...(classification.isUnrecognizedType ? { isUnrecognizedType: true } : {})
  };
}

// Raw types that really are plain strings. Any other type that falls through to "string" is a
// plugin parameter (Git Parameter, Active Choices, ...) that only gets a text-box fallback.
const CORE_STRING_TYPE_TOKENS = ["string", "whideparameterdefinition"];

interface ParameterKindClassification {
  kind: JobParameterKind;
  isSensitive: boolean;
  allowsMultiple: boolean;
  isUnrecognizedType?: boolean;
}

function classifyParameterKind(
  rawType: string | undefined,
  options?: { choices?: string[]; includeLooseTokens?: boolean }
): ParameterKindClassification {
  const normalizedType = (rawType ?? "").toLowerCase();
  const hasChoices = Boolean(options?.choices && options.choices.length > 0);
  const includeLooseTokens = options?.includeLooseTokens === true;

  if (normalizedType.includes("credentialsparameterdefinition")) {
    return { kind: "credentials", isSensitive: true, allowsMultiple: false };
  }
  if (normalizedType.includes("runparameterdefinition")) {
    return { kind: "run", isSensitive: false, allowsMultiple: false };
  }
  if (normalizedType.includes("fileparameterdefinition")) {
    return { kind: "file", isSensitive: false, allowsMultiple: false };
  }
  if (normalizedType.includes("textparameterdefinition")) {
    return { kind: "text", isSensitive: false, allowsMultiple: false };
  }
  if (
    normalizedType.includes("extendedchoice") ||
    normalizedType.includes("multiselect") ||
    normalizedType.includes("multichoice")
  ) {
    return { kind: "multiChoice", isSensitive: false, allowsMultiple: true };
  }
  if (
    normalizedType.includes("booleanparameterdefinition") ||
    (includeLooseTokens && normalizedType.includes("boolean"))
  ) {
    return { kind: "boolean", isSensitive: false, allowsMultiple: false };
  }
  if (
    normalizedType.includes("choiceparameterdefinition") ||
    (includeLooseTokens && normalizedType.includes("choice")) ||
    hasChoices
  ) {
    return { kind: "choice", isSensitive: false, allowsMultiple: false };
  }
  if (
    normalizedType.includes("passwordparameterdefinition") ||
    (includeLooseTokens && normalizedType.includes("password"))
  ) {
    return { kind: "password", isSensitive: true, allowsMultiple: false };
  }
  const isUnrecognizedType =
    normalizedType.trim().length > 0 &&
    !CORE_STRING_TYPE_TOKENS.some((token) => normalizedType.includes(token));
  return { kind: "string", isSensitive: false, allowsMultiple: false, isUnrecognizedType };
}
