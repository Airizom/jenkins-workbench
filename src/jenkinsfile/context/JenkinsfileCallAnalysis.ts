import { BARE_CALL_PREFIX_KEYWORDS } from "./JenkinsfileContextConstants";
import {
  findNextMeaningfulIndex,
  findPreviousMeaningfulIndex,
  isValidStepStart,
  readIdentifier
} from "./JenkinsfileContextNavigation";
import type { JenkinsfileActiveCall, JenkinsfileArgumentContext } from "./JenkinsfileContextTypes";

const BARE_CALL_PREFIX_PAREN_KEYWORDS = new Set(["catch", "for", "if", "switch", "while"]);
const BARE_CALL_PREFIX_DECLARATION_KEYWORDS = new Set(["def", "final"]);
const LEADING_NAMED_ARG_PATTERN = /^\s*([A-Za-z_$][\w$]*)\s*:/;

interface GroupingDepth {
  brace: number;
  bracket: number;
  paren: number;
}

function extractLeadingNamedArgName(segmentText: string): string | undefined {
  const match = LEADING_NAMED_ARG_PATTERN.exec(segmentText);
  if (!match) {
    return undefined;
  }
  return match[1];
}

export function analyzeActiveCallArguments(
  maskedText: string,
  activeCall: JenkinsfileActiveCall,
  offset: number
): JenkinsfileArgumentContext {
  const segment =
    activeCall.syntax === "paren"
      ? maskedText.slice((activeCall.openParen ?? activeCall.callStart) + 1, offset)
      : maskedText.slice(activeCall.callStart + activeCall.name.length, offset);
  const depth = createGroupingDepth();
  let commaCount = 0;
  let currentSegmentStart = 0;
  let hasNamedArgs = false;

  for (let index = 0; index < segment.length; index += 1) {
    const character = segment[index];
    if (updateGroupingDepth(depth, character)) {
      continue;
    }
    if (character === "," && isTopLevel(depth)) {
      if (!hasNamedArgs) {
        const segmentText = segment.slice(currentSegmentStart, index);
        hasNamedArgs = Boolean(extractLeadingNamedArgName(segmentText));
      }
      commaCount += 1;
      currentSegmentStart = index + 1;
    }
  }

  const currentSegment = segment.slice(currentSegmentStart);
  const activeName = extractLeadingNamedArgName(currentSegment);

  return {
    activeIndex: commaCount,
    activeName,
    usesNamedArgs: hasNamedArgs || Boolean(activeName)
  };
}

function createGroupingDepth(): GroupingDepth {
  return { brace: 0, bracket: 0, paren: 0 };
}

function updateGroupingDepth(depth: GroupingDepth, character: string): boolean {
  if (character === "(") {
    depth.paren += 1;
    return true;
  }
  if (character === ")") {
    depth.paren = Math.max(0, depth.paren - 1);
    return true;
  }
  if (character === "[") {
    depth.bracket += 1;
    return true;
  }
  if (character === "]") {
    depth.bracket = Math.max(0, depth.bracket - 1);
    return true;
  }
  if (character === "{") {
    depth.brace += 1;
    return true;
  }
  if (character === "}") {
    depth.brace = Math.max(0, depth.brace - 1);
    return true;
  }
  return false;
}

function isTopLevel(depth: GroupingDepth): boolean {
  return depth.paren === 0 && depth.bracket === 0 && depth.brace === 0;
}

export function findBareActiveCall(
  maskedText: string,
  offset: number
): JenkinsfileActiveCall | undefined {
  const statementStart = findBareCallStatementStart(maskedText, offset);
  const callStart = resolveBareCallStart(maskedText, statementStart, offset);
  if (callStart === undefined) {
    return undefined;
  }
  const name = readIdentifier(maskedText, callStart).name;

  const afterNameIndex = callStart + name.length;
  const nextMeaningful = findNextMeaningfulIndex(maskedText, afterNameIndex);
  if (
    nextMeaningful !== undefined &&
    nextMeaningful < offset &&
    maskedText[nextMeaningful] === "("
  ) {
    return undefined;
  }

  if (offset <= afterNameIndex) {
    return undefined;
  }

  return {
    name,
    syntax: "bare",
    callStart
  };
}

function resolveBareCallStart(
  maskedText: string,
  statementStart: number,
  offset: number
): number | undefined {
  let current = findNextMeaningfulIndex(maskedText, statementStart);
  while (current !== undefined && current < offset) {
    const assignmentStart = resolveAssignmentValueStart(maskedText, current, offset);
    if (assignmentStart !== undefined && assignmentStart !== current) {
      current = assignmentStart;
      continue;
    }

    const identifier = readIdentifier(maskedText, current);
    const nextMeaningful = findNextMeaningfulIndex(maskedText, identifier.end);

    if (
      BARE_CALL_PREFIX_PAREN_KEYWORDS.has(identifier.name) &&
      nextMeaningful !== undefined &&
      maskedText[nextMeaningful] === "("
    ) {
      current = findNextMeaningfulIndex(
        maskedText,
        skipBalancedParentheses(maskedText, nextMeaningful)
      );
      continue;
    }

    if (BARE_CALL_PREFIX_KEYWORDS.has(identifier.name)) {
      current = nextMeaningful;
      continue;
    }

    if (isValidStepStart(maskedText, current)) {
      return current;
    }

    current = nextMeaningful;
  }
  return undefined;
}

function findBareCallStatementStart(maskedText: string, offset: number): number {
  const groupClosers: string[] = [];
  let current = Math.max(0, offset - 1);
  while (current >= 0) {
    const character = maskedText[current];
    if (character === ")" || character === "]") {
      groupClosers.push(character);
    }
    if (groupClosers.length > 0) {
      const closer = groupClosers[groupClosers.length - 1];
      if ((character === "(" && closer === ")") || (character === "[" && closer === "]")) {
        groupClosers.pop();
      }
      current -= 1;
      continue;
    }
    if (character === "}") {
      const interpolationStart = findInterpolationStart(maskedText, current);
      if (interpolationStart !== undefined) {
        current = interpolationStart - 1;
        continue;
      }
      return current + 1;
    }
    if (character === "\n") {
      const previous = findPreviousMeaningfulIndex(maskedText, current - 1) ?? -1;
      let next = current + 1;
      while (next < offset && !maskedText[next].trim()) {
        next += 1;
      }
      if (maskedText[previous] === "," || (next < offset && maskedText[next] === ",")) {
        current = previous;
        continue;
      }
      return current + 1;
    }
    if (character === ";" || character === "{") {
      return current + 1;
    }
    current -= 1;
  }
  return 0;
}

function findInterpolationStart(maskedText: string, closeBrace: number): number | undefined {
  let depth = 0;
  let index = closeBrace;
  while (index >= 0) {
    const character = maskedText[index];
    if (character === "}") {
      depth += 1;
    } else if (character === "{") {
      depth -= 1;
      if (depth === 0) {
        return index > 0 && maskedText[index - 1] === "$" ? index - 1 : undefined;
      }
    }
    index -= 1;
  }
  return undefined;
}

function resolveAssignmentValueStart(
  maskedText: string,
  start: number,
  offset: number
): number | undefined {
  let current = start;
  while (current < offset) {
    const identifier = readIdentifier(maskedText, current);
    const nextMeaningful = findNextMeaningfulIndex(maskedText, identifier.end);
    if (nextMeaningful === undefined || nextMeaningful >= offset) {
      return undefined;
    }

    if (
      maskedText[nextMeaningful] === "=" &&
      maskedText[nextMeaningful + 1] !== "=" &&
      maskedText[nextMeaningful - 1] !== "!"
    ) {
      const valueStart = findNextMeaningfulIndex(maskedText, nextMeaningful + 1);
      return valueStart !== undefined && valueStart < offset ? valueStart : undefined;
    }

    if (BARE_CALL_PREFIX_DECLARATION_KEYWORDS.has(identifier.name)) {
      current = nextMeaningful;
      continue;
    }

    if (/[A-Za-z_$]/.test(maskedText[nextMeaningful])) {
      current = nextMeaningful;
      continue;
    }

    return undefined;
  }

  return undefined;
}

function skipBalancedParentheses(maskedText: string, openParen: number): number {
  let depth = 0;
  let index = openParen;
  while (index < maskedText.length) {
    const character = maskedText[index];
    if (character === "$" && maskedText[index + 1] === "{") {
      index = skipInterpolation(maskedText, index + 2);
      continue;
    }
    if (character === "(") {
      depth += 1;
    } else if (character === ")") {
      depth -= 1;
      if (depth === 0) {
        return index + 1;
      }
    }
    index += 1;
  }
  return maskedText.length;
}

function skipInterpolation(maskedText: string, start: number): number {
  let depth = 1;
  let index = start;
  while (index < maskedText.length) {
    const character = maskedText[index];
    if (character === "{") {
      depth += 1;
    } else if (character === "}") {
      depth -= 1;
      if (depth === 0) {
        return index + 1;
      }
    }
    index += 1;
  }
  return maskedText.length;
}
