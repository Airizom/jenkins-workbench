import assert from "node:assert/strict";
import { describe, it, vi } from "vitest";
import * as vscode from "vscode";
import type { JenkinsBuild } from "../src/jenkins/JenkinsClient";
import { buildBuildTooltip } from "../src/tree/BuildTooltips";

function createBuild(overrides: Partial<JenkinsBuild> = {}): JenkinsBuild {
  return {
    number: 7,
    url: "https://jenkins.example/job/demo/7/",
    ...overrides
  };
}

function causeTooltipValue(build: JenkinsBuild): string {
  return buildBuildTooltip(build).value;
}

const ordinary = (name: string) => ({
  name,
  rawType: "hudson.model.StringParameterDefinition",
  kind: "string" as const
});
const definitions = ["BRANCH", "API_TOKEN", "MODE"].map(ordinary);

function parameterBuild(): JenkinsBuild {
  return createBuild({
    actions: [
      {
        parameters: [
          { name: "BRANCH", type: "StringParameterValue", value: "main" },
          { name: "API_TOKEN", type: "StringParameterValue", value: "sensitive" },
          { name: "MODE", type: "StringParameterValue", value: "fast" }
        ]
      }
    ]
  });
}

function parameterTooltipValue(maxParameterCount: number): string {
  return buildBuildTooltip(
    parameterBuild(),
    {
      includeParameters: true,
      maxParameterCount,
      parameterMaskPatterns: ["token"]
    },
    definitions
  ).value;
}

describe("buildBuildTooltip cause summaries", () => {
  it("falls back to the build url when there are no actions", () => {
    const build = createBuild();

    assert.equal(causeTooltipValue(build), build.url);
  });

  it("ignores null actions and actions without a causes array", () => {
    const build = createBuild({
      actions: [null, { _class: "hudson.model.ParametersAction" }, { causes: undefined }]
    });

    assert.equal(causeTooltipValue(build), build.url);
  });

  it("renders a cause description without a user suffix when no user is present", () => {
    const build = createBuild({
      actions: [{ causes: [{ shortDescription: "Started by an SCM change" }] }]
    });

    assert.equal(causeTooltipValue(build), "**Cause:** Started by an SCM change");
  });

  it("appends the user when the description does not mention them", () => {
    const build = createBuild({
      actions: [{ causes: [{ shortDescription: "Replayed #6", userName: "alice" }] }]
    });

    assert.equal(causeTooltipValue(build), "**Cause:** Replayed #6 (alice)");
  });

  it("omits the user suffix when the description already contains the user", () => {
    const build = createBuild({
      actions: [{ causes: [{ shortDescription: "Started by user alice", userName: "alice" }] }]
    });

    assert.equal(causeTooltipValue(build), "**Cause:** Started by user alice");
  });

  it("matches the user in the description case-insensitively", () => {
    const build = createBuild({
      actions: [{ causes: [{ shortDescription: "Started by user Alice", userName: "alice" }] }]
    });

    assert.equal(causeTooltipValue(build), "**Cause:** Started by user Alice");
  });

  it("falls back to a triggered-by summary when only a user name is present", () => {
    const build = createBuild({
      actions: [{ causes: [{ userName: "alice" }] }]
    });

    assert.equal(causeTooltipValue(build), "**Cause:** Triggered by alice");
  });

  it("uses the user id when no user name is present", () => {
    const build = createBuild({
      actions: [{ causes: [{ userId: "uid-42" }] }]
    });

    assert.equal(causeTooltipValue(build), "**Cause:** Triggered by uid-42");
  });

  it("skips causes with neither description nor user", () => {
    const build = createBuild({
      actions: [{ causes: [{}, { shortDescription: "   " }, { userName: " " }] }]
    });

    assert.equal(causeTooltipValue(build), build.url);
  });

  it("joins causes from multiple actions with a separator", () => {
    const build = createBuild({
      actions: [
        { causes: [{ shortDescription: "Started by timer" }] },
        { causes: [{ userName: "alice" }, { shortDescription: "Rebuilds #5", userName: "bob" }] }
      ]
    });

    assert.equal(
      causeTooltipValue(build),
      "**Cause:** Started by timer | Triggered by alice | Rebuilds #5 (bob)"
    );
  });

  it("normalizes whitespace inside cause descriptions and user names", () => {
    const build = createBuild({
      actions: [{ causes: [{ shortDescription: "Started\n by   timer ", userName: "  bo b " }] }]
    });

    assert.equal(causeTooltipValue(build), "**Cause:** Started by timer (bo b)");
  });
});

describe("buildBuildTooltip parameter limits", () => {
  it.each([0, 1])(
    "never serializes unsupported objects with a limit of %i",
    (maxParameterCount) => {
      const serializeBranch = vi.fn(() => "main");
      const serializeMode = vi.fn(() => "fast");
      const build = createBuild({
        actions: [
          {
            parameters: [
              { name: "BRANCH", type: "StringParameterValue", value: { toJSON: serializeBranch } },
              { name: "MODE", type: "StringParameterValue", value: { toJSON: serializeMode } }
            ]
          }
        ]
      });

      const tooltip = buildBuildTooltip(
        build,
        { includeParameters: true, maxParameterCount },
        definitions
      );

      assert.equal(
        tooltip.value,
        maxParameterCount === 0
          ? "**Parameters:** +2 more"
          : "**Parameters:** BRANCH=Unavailable +1 more"
      );
      assert.equal(serializeBranch.mock.calls.length, 0);
      assert.equal(serializeMode.mock.calls.length, 0);
    }
  );

  it("supports limits of zero and one", () => {
    assert.equal(parameterTooltipValue(0), "**Parameters:** +3 more");
    assert.equal(parameterTooltipValue(1), "**Parameters:** BRANCH=main +2 more");
  });

  it("clamps negative and non-finite limits to zero", () => {
    assert.equal(parameterTooltipValue(-1), "**Parameters:** +3 more");
    assert.equal(parameterTooltipValue(Number.NaN), "**Parameters:** +3 more");
    assert.equal(parameterTooltipValue(Number.POSITIVE_INFINITY), "**Parameters:** +3 more");
  });

  it("floors fractional limits and preserves masking", () => {
    assert.equal(
      parameterTooltipValue(2.9),
      "**Parameters:** BRANCH=main, API_TOKEN=[redacted] +1 more"
    );
  });
});

describe("buildBuildTooltip build metadata", () => {
  it("shows a custom display name, plain-text description, and kept-forever state", () => {
    const tooltip = buildBuildTooltip(
      createBuild({
        displayName: "release-1.2",
        description: "<p>Deployed to <b>staging</b> &amp; prod</p>",
        keepLog: true
      })
    );
    assert.equal(
      tooltip.value,
      "**Display name:** release-1.2\n\n**Description:** Deployed to staging & prod\n\n**Retention:** Kept forever"
    );
  });

  it("omits the default display name and an empty description", () => {
    const tooltip = buildBuildTooltip(
      createBuild({ displayName: "#7", description: "<p> </p>", keepLog: false })
    );
    assert.equal(tooltip.value, "https://jenkins.example/job/demo/7/");
  });

  it("truncates long descriptions", () => {
    const tooltip = buildBuildTooltip(createBuild({ description: "x".repeat(500) }));
    const value = tooltip.value.replace("**Description:** ", "");
    assert.equal(Array.from(value).length, 300);
    assert.ok(value.endsWith("…"));
  });

  it("routes user-controlled text through appendText only", () => {
    const appendMarkdown = vi.spyOn(vscode.MarkdownString.prototype, "appendMarkdown");
    const appendText = vi.spyOn(vscode.MarkdownString.prototype, "appendText");
    try {
      const description =
        '<a href="command:workbench.action.terminal.new">[run](command:evil)</a> **bold** <img src=x onerror=alert(1)>';
      buildBuildTooltip(
        createBuild({ displayName: "[name](command:evil)", description, keepLog: true })
      );
      const markdown = appendMarkdown.mock.calls.map(([text]) => text).join("");
      assert.doesNotMatch(markdown, /command:|bold|evil|run|<|img/);
      const text = appendText.mock.calls.map(([value]) => value);
      assert.ok(text.includes("[name](command:evil)"));
      assert.ok(text.includes("[run](command:evil) **bold**"));
      assert.ok(text.every((value) => !value.includes("<")));
    } finally {
      appendMarkdown.mockRestore();
      appendText.mockRestore();
    }
  });
});

it("masks all sensitive records before truncating and limits names using the configured filters", () => {
  const hidden = "PRIVATE_VALUE";
  const params = [
    { name: "field1", type: "PasswordParameterValue" },
    { name: "field2", type: "CredentialsParameterValue" },
    { name: "field3", type: "StringParameterValue", sensitive: true },
    { name: "field4", type: "plugin.StringParameterValue" },
    { name: "field5", type: "StringParameterValue" },
    { name: "field6", type: "StringParameterValue" },
    { name: "field7", type: "StringParameterValue" },
    { name: "other", type: "StringParameterValue" },
    { name: "field8", type: "StringParameterValue" }
  ];
  const build = createBuild({
    actions: [
      {
        parameters: [
          ...params.map((entry) => ({ ...entry, value: hidden })),
          { name: "field9", type: "StringParameterValue", value: "visible  line\n2" }
        ]
      },
      { parameters: [{ name: "field5", type: "StringParameterValue", value: hidden }] }
    ]
  });
  const defs = params
    .filter(({ name }) => name !== "field6")
    .map(({ name }) => ordinary(name))
    .concat(ordinary("field9"));
  const tooltip = buildBuildTooltip(
    build,
    {
      includeParameters: true,
      parameterAllowList: ["FIELD"],
      parameterDenyList: ["d7"],
      parameterMaskPatterns: ["D8"],
      parameterMaskValue: "missing",
      maxParameterCount: 9,
      maxParameterValueLength: 11
    },
    defs
  );
  assert.equal(
    tooltip.value,
    "**Parameters:** field1=missing, field2=missing, field3=missing, field4=missing, field5=missing, field6=missing, field8=missing, field9=visible ..."
  );
  assert.doesNotMatch(tooltip.value, /PRIVATE/);
});
