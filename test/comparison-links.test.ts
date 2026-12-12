import { beforeEach, describe, expect, it, vi } from "vitest";
import { HistoryService } from "../src/history/HistoryService";
import type { WorkbenchComparisonLink } from "../src/extension/WorkbenchDeepLinks";
import { JenkinsRequestError } from "../src/jenkins/errors";
import type { BuildComparePanelLaunchRequest } from "../src/panels/BuildComparePanelLauncher";
import type { EnvironmentWithScope } from "../src/storage/JenkinsEnvironmentStore";
import * as shim from "./helpers/vscodeStub";

const writeText = vi.fn();
const showErrorMessage = vi.fn();
const showQuickPick = vi.fn();
const cancel = vi.fn();
const scheme = "vscode-insiders";
vi.doMock("vscode", () => ({
  ...shim,
  env: { uriScheme: scheme, clipboard: { writeText } },
  window: { showErrorMessage, showQuickPick, setStatusBarMessage: vi.fn() },
  CancellationTokenSource: class {
    token = {};
    cancel = cancel;
    dispose() {}
  }
}));

const { comparisonLinks, copyComparisonLink } = await import(
  "../src/services/links/ComparisonShareLinks"
);
const { formatWorkbenchComparisonLink, parseWorkbenchComparisonLink } = await import(
  "../src/extension/WorkbenchDeepLinks"
);
const { JenkinsEnvironmentUrlResolver } = await import(
  "../src/extension/JenkinsEnvironmentUrlResolver"
);
const { JenkinsWorkbenchDeepLinkCompareHandler } = await import(
  "../src/extension/JenkinsWorkbenchDeepLinkCompareHandler"
);
const { JenkinsWorkbenchUriHandler } = await import("../src/extension/JenkinsWorkbenchUriHandler");

const base = "https://ci.example/team/jenkins/";
const job = `${base}job/app%20%5Bbeta%5D/job/feature%252Fbranch/`;
const from = `${job}25/`;
const to = `${job}912/`;
const fields: WorkbenchComparisonLink = {
  environmentUrl: base,
  baselineBuildUrl: from,
  targetBuildUrl: to
};
const local: EnvironmentWithScope = {
  id: "local-only",
  scope: "workspace",
  url: base,
  username: "local-user"
};
const globalCopy: EnvironmentWithScope = { ...local, id: "global-only", scope: "global" };

function pair(swapped = false, first = from, second = to): BuildComparePanelLaunchRequest {
  return {
    environment: {
      environmentId: local.id,
      url: base,
      scope: local.scope,
      username: local.username
    },
    baselineBuildUrl: swapped ? second : first,
    targetBuildUrl: swapped ? first : second,
    expectedRuns: new Map([
      [first, { buildNumber: 25, completion: { result: "SUCCESS" } }],
      [second, { buildNumber: 912, completion: { result: "FAILURE" } }]
    ])
  };
}

function payload(value: unknown) {
  return `payload=${Buffer.from(JSON.stringify(value)).toString("base64url")}`;
}

function controller(environments = [local]) {
  const current = vi.fn(() => true);
  const signIn = vi.fn(async () => "none");
  const resolver = new JenkinsEnvironmentUrlResolver({
    listEnvironmentsWithScope: async () => environments,
    getSignInRequirement: signIn,
    isCurrentController: current
  } as never);
  const getBuildDetails = vi.fn(async (_environment: unknown, url: string) => {
    const number = url === from ? 25 : 912;
    return { number, url, queueId: number + 7, building: false, result: "SUCCESS" };
  });
  const show = vi.fn(async (_pair: BuildComparePanelLaunchRequest) => {});
  let currentIntent: AbortController | undefined;
  const beginSelection = () => {
    currentIntent?.abort();
    currentIntent = new AbortController();
    return currentIntent;
  };
  const history = new HistoryService({ getBuildDetails } as never);
  const compare = new JenkinsWorkbenchDeepLinkCompareHandler(
    resolver,
    { getBuildDetails },
    { show, beginSelection },
    history
  );
  const handler = new JenkinsWorkbenchUriHandler(resolver, {} as never, {} as never, compare);
  const open = (value: object = fields) =>
    handler.handleUri(
      shim.Uri.parse(
        `${scheme}://airizom.jenkins-workbench/compare?${payload({ version: 1, ...value })}`
      ) as never
    );
  return { getBuildDetails, show, signIn, current, open, handler, beginSelection, history };
}

beforeEach(() => {
  vi.clearAllMocks();
  showQuickPick.mockReset();
});

describe("comparison sharing", () => {
  it.each([false, true])("round-trips the committed pair with swap=%s", (swapped) => {
    const { workbench, markdown } = comparisonLinks(pair(swapped));
    expect(workbench).toMatch(
      /^vscode-insiders:\/\/airizom\.jenkins-workbench\/compare\?payload=[A-Za-z0-9_-]+$/
    );
    const query = shim.Uri.parse(workbench).query;
    expect(parseWorkbenchComparisonLink(query)).toEqual({
      ...fields,
      ...(swapped && { swapped: true })
    });
    const direction = swapped ? "#912 → #25" : "#25 → #912";
    expect(markdown).toBe(`[Compare app \\[beta\\]/feature%2Fbranch ${direction}](${workbench})`);
    expect(Buffer.from(query.slice(8), "base64url").toString()).not.toMatch(
      /local-only|local-user/
    );
  });

  it("only shares public numbered routes and omits credentials, tokens, queries and fragments", () => {
    const dirty = (url: string) => `${url.replace("://", "://alice:secret@")}?token=private#other`;
    const workbench = formatWorkbenchComparisonLink("cursor", {
      ...fields,
      environmentUrl: dirty(base),
      baselineBuildUrl: dirty(from),
      targetBuildUrl: dirty(to)
    });
    expect(workbench).toMatch(/^cursor:/);
    expect(parseWorkbenchComparisonLink(shim.Uri.parse(workbench as string).query)).toEqual(fields);
    const view = pair(false, from.replace(base, `${base}view/team/`), to);
    expect(comparisonLinks(view).workbench).toBe(comparisonLinks(pair()).workbench);
    expect(
      formatWorkbenchComparisonLink("vscode", {
        ...fields,
        environmentUrl: `${base}${"x".repeat(16384)}`
      })
    ).toBeUndefined();
  });

  it("disallows unverified and cross-job pairs", () => {
    expect(() => comparisonLinks({ ...pair(), expectedRuns: undefined })).toThrow(/verify/);
    expect(() => comparisonLinks(pair(false, `${base}job/other/25/`))).toThrow(/same Jenkins job/);
  });

  it("copies the chosen format and skips cancelled, superseded and stale selections", async () => {
    const action = new AbortController();
    showQuickPick.mockImplementationOnce((rows) => rows[1]);
    await copyComparisonLink(pair(), action.signal);
    expect(writeText).toHaveBeenCalledWith(comparisonLinks(pair()).markdown);
    showQuickPick.mockResolvedValueOnce(undefined);
    await copyComparisonLink(pair(), action.signal);
    const current = vi.fn().mockReturnValueOnce(true).mockReturnValueOnce(false);
    showQuickPick.mockImplementationOnce((rows) => rows[0]);
    await copyComparisonLink(pair(), action.signal, current);
    showQuickPick.mockImplementationOnce((rows) => {
      action.abort();
      return rows[0];
    });
    await copyComparisonLink(pair(), action.signal);
    expect(cancel).toHaveBeenCalledOnce();
    expect(writeText).toHaveBeenCalledOnce();
  });

  it.each([
    "payload=***",
    "payload=abc&foo=1",
    `payload=${"a".repeat(16385)}`,
    payload(fields),
    payload({ ...fields, version: 2 }),
    payload({ ...fields, version: 1, swapped: "yes" }),
    payload({ ...fields, version: 1, token: "sensitive" }),
    payload({ ...fields, version: 1, targetBuildUrl: "file:///12/" }),
    payload({ ...fields, version: 1, baselineBuildUrl: "https://secret@ci.example/job/other/1/" })
  ])("rejects malformed, unsupported and credential-bearing payloads (%#)", (query) => {
    expect(parseWorkbenchComparisonLink(query)).toBeUndefined();
  });
});

describe("comparison URI handling", () => {
  it.each([true, false])(
    "validates both runs before showing the displayed direction (swap=%s)",
    async (swapped) => {
      const { getBuildDetails, show, open } = controller();
      await open({ ...fields, swapped });
      expect(showErrorMessage).not.toHaveBeenCalled();
      expect(getBuildDetails).toHaveBeenCalledTimes(2);
      for (const url of [from, to])
        expect(getBuildDetails).toHaveBeenCalledWith(
          expect.objectContaining({ environmentId: local.id }),
          url,
          { bypassCache: true, statusOnly: true }
        );
      const request = show.mock.calls[0][0];
      expect(request.baselineBuildUrl).toBe(swapped ? to : from);
      expect(request.targetBuildUrl).toBe(swapped ? from : to);
      expect(request.expectedRuns?.get(from)).toMatchObject({
        queueId: 32,
        completion: { result: "SUCCESS" }
      });
      expect(request.expectedRuns?.get(to)).toMatchObject({ queueId: 919 });
    }
  );

  it("prompts once for equal controllers and respects the chosen scope", async () => {
    const { open, show } = controller([local, globalCopy]);
    showQuickPick.mockImplementationOnce((rows) => rows[1]);
    await open();
    expect(showQuickPick).toHaveBeenCalledOnce();
    expect(show.mock.calls[0][0].environment.scope).toBe("global");
    await open();
    expect(show).toHaveBeenCalledOnce();
    expect(showErrorMessage).not.toHaveBeenCalled();
  });

  it.each([
    { ...fields, baselineBuildUrl: to },
    { ...fields, baselineBuildUrl: to, targetBuildUrl: from },
    { ...fields, baselineBuildUrl: `${base}job/other/24/` },
    { ...fields, targetBuildUrl: "https://other.example/job/app/912/" },
    { ...fields, targetBuildUrl: `${job}lastBuild/` },
    { ...fields, targetBuildUrl: `${job}912/console/` },
    { ...fields, targetBuildUrl: `${base}plugin/api/912/` },
    { ...fields, targetBuildUrl: `${job}912/?credential=foo` }
  ])("rejects incompatible runs before requests (%#)", async (value) => {
    const { open, getBuildDetails, show } = controller();
    await open(value);
    expect(getBuildDetails).not.toHaveBeenCalled();
    expect(show).not.toHaveBeenCalled();
    expect(showErrorMessage).toHaveBeenCalledOnce();
  });

  it("respects the active editor URI scheme and rejects extra route segments", async () => {
    const { handler, getBuildDetails } = controller();
    const uri = shim.Uri.parse(comparisonLinks(pair()).workbench);
    for (const change of [
      { scheme: "file" },
      { path: "/compare/other" },
      { authority: "other.extension" },
      { fragment: "bad" }
    ])
      await handler.handleUri(uri.with(change) as never);
    expect(getBuildDetails).not.toHaveBeenCalled();
    expect(showErrorMessage).toHaveBeenCalledTimes(4);
  });

  it.each([
    { name: "unknown", environments: [] },
    { name: "controller path mismatch", environments: [{ ...local, url: "https://ci.example/" }] },
    { name: "more specific", environments: [local, { ...globalCopy, url: to }] },
    { name: "changed", environments: [local], changed: true },
    { name: "signed out", environments: [local], requirement: "credentials" },
    { name: "missing origin acknowledgment", environments: [local], requirement: "confirm-origin" }
  ])("refuses $name controllers", async ({ environments, changed, requirement }) => {
    const { current, signIn, getBuildDetails, open } = controller(environments);
    if (changed) current.mockReturnValue(false);
    if (requirement) signIn.mockResolvedValue(requirement);
    await open();
    expect(getBuildDetails).not.toHaveBeenCalled();
    expect(showQuickPick).not.toHaveBeenCalled();
    expect(showErrorMessage).toHaveBeenCalledOnce();
  });

  it("ignores pending status verification when another comparison starts", async () => {
    const { open, show, beginSelection, getBuildDetails } = controller();
    getBuildDetails.mockImplementationOnce(async () => {
      beginSelection();
      return { number: 25, url: from, queueId: 32, result: "SUCCESS", building: false };
    });
    await open();
    expect(show).not.toHaveBeenCalled();
    expect(showErrorMessage).not.toHaveBeenCalled();
  });

  it.each([false, true])(
    "shares and resolves a literal controller build zero (swap=%s)",
    async (swapped) => {
      const zero = `${job}0/`;
      const source = pair(swapped, zero);
      source.expectedRuns?.set(zero, { buildNumber: 0, completion: { result: "SUCCESS" } });
      const link = comparisonLinks(source);
      const { handler, show, getBuildDetails } = controller();
      getBuildDetails.mockResolvedValueOnce({
        number: 0,
        url: zero,
        queueId: 1,
        result: "SUCCESS",
        building: false
      });
      await handler.handleUri(shim.Uri.parse(link.workbench) as never);
      expect(show).toHaveBeenCalledWith(
        expect.objectContaining({
          baselineBuildUrl: source.baselineBuildUrl,
          targetBuildUrl: source.targetBuildUrl
        })
      );
    }
  );
  it("shares the three-read history budget and ignores superseded verification", async () => {
    const { open, show, getBuildDetails, history } = controller();
    let release!: () => void;
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    const job = { environment: pair().environment, active: () => true };
    const reads = [history.run(job, () => held), history.run(job, () => held)];
    getBuildDetails.mockImplementationOnce(async () => {
      await held;
      return { number: 25, url: from, queueId: 32, result: "SUCCESS", building: false };
    });
    const older = open();
    await vi.waitFor(() => expect(getBuildDetails).toHaveBeenCalledOnce());
    const newer = open({ ...fields, swapped: true });
    await new Promise((resolve) => setImmediate(resolve));
    expect(getBuildDetails).toHaveBeenCalledOnce();
    release();
    await Promise.all([...reads, older, newer]);
    expect(getBuildDetails).toHaveBeenCalledTimes(3);
    expect(show).toHaveBeenCalledOnce();
    expect(show.mock.calls[0][0].baselineBuildUrl).toBe(to);
  });

  it.each([
    { number: 999 },
    { building: true },
    { result: "" },
    { url: `${base}job/different/25/` }
  ])("refuses incompatible Jenkins observations (%#)", async (change) => {
    const { open, show, getBuildDetails } = controller();
    getBuildDetails.mockResolvedValueOnce({
      number: 25,
      url: from,
      queueId: 33,
      result: "SUCCESS",
      building: false,
      ...change
    });
    await open();
    expect(show).not.toHaveBeenCalled();
    expect(showErrorMessage).toHaveBeenCalledOnce();
  });

  it("reports missing or inaccessible builds without revealing Jenkins responses", async () => {
    const { open, getBuildDetails, show } = controller();
    getBuildDetails.mockRejectedValueOnce(new JenkinsRequestError("never display", 404));
    await open();
    expect(show).not.toHaveBeenCalled();
    expect(showErrorMessage).toHaveBeenCalledWith(
      expect.stringMatching(/#25.*missing or inaccessible/)
    );
  });

  it("does not launch after an environment edit during verification", async () => {
    const { open, getBuildDetails, current, show } = controller();
    getBuildDetails.mockImplementationOnce(async () => {
      current.mockReturnValue(false);
      return { number: 25, url: from, queueId: 32, result: "SUCCESS", building: false };
    });
    await open();
    expect(show).not.toHaveBeenCalled();
    expect(showErrorMessage).toHaveBeenCalledWith(expect.stringMatching(/environment changed/));
  });
});
