import assert from "node:assert/strict";
import { describe, it, vi } from "vitest";
import { parseJenkinsfileGdsl } from "../src/jenkinsfile/JenkinsfileGdslParser";
import {
  DECLARATIVE_DIRECTIVE_GUARD_NAMES,
  resolveDeclarativeGrammar
} from "../src/jenkinsfile/declarative/JenkinsfileDeclarativeGrammar";
import {
  isNonStepGuardList,
  scanContributorBlocks,
  scanMethodCalls
} from "../src/jenkinsfile/gdsl/JenkinsfileGdslBlockScanner";
import { readGdslString, skipString } from "../src/jenkinsfile/gdsl/JenkinsfileGdslScannerUtils";
import { toStepDefinition } from "../src/jenkinsfile/gdsl/JenkinsfileGdslStepBuilder";
import { GdslTokenizer } from "../src/jenkinsfile/gdsl/JenkinsfileGdslTokenizer";

describe("Jenkinsfile GDSL parser", () => {
  it("skips unnamed entries and uses the last value in method arguments and bracket maps", () => {
    const [method] = scanMethodCalls(
      "method(name: 'old', 'ignored', name: 'echo', params: [message: Object, 42, message: String])"
    );
    const step = toStepDefinition(method.call, false);
    assert.equal(step?.signatures[0].label, "echo(message: String)");
  });

  it("distinguishes nested calls from identifiers and literals", () => {
    const [method] = scanMethodCalls("method([parameter(name: 'x'), String, true, false, null])");
    assert.deepEqual(method.call.args[0].value, [
      { kind: "call", name: "parameter", args: [{ name: "name", value: "x" }] },
      "String",
      true,
      false,
      null
    ]);
    for (const literal of ["true", "false", "null"]) {
      assert.throws(() => scanMethodCalls(`method(${literal}())`));
    }
  });

  it("ignores contributor declarations inside comments and strings", () => {
    const examples = [
      "// contributor(context: 'line') { method(name: 'fake') }",
      "/* contributor(context: 'block') { method(name: 'fake') } */",
      `"contributor(context: 'string') { method(name: 'fake') }"`,
      `'''contributor(context: 'triple') { method(name: 'fake') }'''`,
      "// contributor(context: 'unfinished') {"
    ];

    for (const example of examples) {
      assert.deepEqual(scanContributorBlocks(example), []);
    }

    const text = `${examples.join("\n")}\ncontributor(context: 'real') { method(name: 'real') }`;
    assert.deepEqual(scanContributorBlocks(text), [{ body: " method(name: 'real') " }]);
  });

  it("parses method parameters with negative numeric literals", () => {
    const catalog = parseJenkinsfileGdsl(`
contributor(context(type: 'org.jenkinsci.plugins.workflow.cps.CpsScript')) {
  method(name: 'retryWithBackoff', params: [attempts: -1])
}
`);

    const step = catalog.steps.get("retryWithBackoff");

    assert.ok(step);
    assert.deepEqual(step.signatures[0], {
      label: "retryWithBackoff(attempts: -1)",
      parameters: [
        {
          name: "attempts",
          type: "-1",
          required: true,
          isBody: false
        }
      ],
      usesNamedArgs: false,
      takesClosure: false
    });
  });

  it("preserves named and positional signatures with identical labels", () => {
    const catalog = parseJenkinsfileGdsl(`
contributor(context(type: 'org.jenkinsci.plugins.workflow.cps.CpsScript')) {
  method(
    name: 'echoValue',
    params: [value: 'String'],
    namedParams: [parameter(name: 'value', type: 'String')]
  )
}
`);

    const step = catalog.steps.get("echoValue");

    assert.ok(step);
    assert.deepEqual(
      step.signatures.map(({ label, usesNamedArgs }) => ({ label, usesNamedArgs })),
      [
        { label: "echoValue(value: String)", usesNamedArgs: true },
        { label: "echoValue(value: String)", usesNamedArgs: false }
      ]
    );
  });

  it("recognizes method calls only at identifier boundaries", () => {
    const calls = scanMethodCalls(`
amethod(name: 'prefixed')
methodCall(name: 'suffixed')
method(name: 'valid')
`);

    assert.deepEqual(
      calls.map(({ call }) => call.args[0]?.value),
      ["valid"]
    );
  });

  it("does not treat negated enclosing-call guards as positive context", () => {
    const calls = scanMethodCalls(`
if (!enclosingCall('stage')) { method(name: 'outsideStage') }
if (!enclosingCall('node')) { method(name: 'outsideNode') }
def outsideNode = !enclosingCall('node')
if (outsideNode) { method(name: 'aliasedOutsideNode') }
if (enclosingCall('node')) { method(name: 'insideNode') }
`);

    assert.deepEqual(
      calls.map(({ call, requiresNodeContext }) => ({
        name: call.args[0]?.value,
        requiresNodeContext
      })),
      [
        { name: "outsideStage", requiresNodeContext: false },
        { name: "outsideNode", requiresNodeContext: false },
        { name: "aliasedOutsideNode", requiresNodeContext: false },
        { name: "insideNode", requiresNodeContext: true }
      ]
    );
  });

  it.each([
    "/* explanation */",
    "// explanation\n",
    "/* multiline\n explanation */",
    "/* first */ // second\n /* third */",
    "/* documentation mentions /* syntax */",
    "// see 'quoted' /* text\n",
    "/* a // b */"
  ])("preserves guard constraints across comments: %s", (comment) => {
    for (const guardName of ["node", "options"]) {
      const condition = `(enclosingCall('${guardName}'))`;
      const body = "{ method(name: 'sh', type: 'Object') }";
      const expected = scanMethodCalls(`if ${condition} ${body}`);
      assert.equal(expected.length, 1);
      assert.equal(expected[0].requiresNodeContext, guardName === "node");
      assert.deepEqual(expected[0].guardNames, [guardName]);

      for (const [beforeCondition, beforeBody] of [
        [comment, ""],
        ["", comment],
        [comment, comment]
      ]) {
        assert.deepEqual(
          scanMethodCalls(`if ${beforeCondition} ${condition} ${beforeBody} ${body}`),
          expected
        );
      }
    }
  });

  it.each(["'// marker'", '"/* marker"', "'''line\n/* marker'''", String.raw`'\'// marker'`])(
    "respects string boundaries when skipping guard comments: %s",
    (literal) => {
      const guard = "if /* keyword */ (enclosingCall('node')) /* body */";
      const body = "{ method(name: 'sh') }";
      const calls = scanMethodCalls(`${literal}\n${guard} ${body}`);
      assert.equal(calls.length, 1);
      assert.equal(calls[0].requiresNodeContext, true);

      const interrupted = scanMethodCalls(`${guard} ${literal} ${body}`);
      assert.equal(interrupted.length, 1);
      assert.equal(interrupted[0].requiresNodeContext, false);
    }
  );

  it.each(["options", "node"])("clears reassigned %s guard aliases", (guardName) => {
    for (const value of ["true", "isEnabled()"]) {
      const calls = scanMethodCalls(`
def guarded = enclosingCall('${guardName}')
guarded = ${value}
if (guarded) { method(name: 'echo', type: 'Object') }
`);

      assert.equal(calls.length, 1);
      assert.equal(calls[0].call.args[0]?.value, "echo");
      assert.equal(calls[0].requiresNodeContext, false);
      assert.deepEqual(calls[0].guardNames, []);
    }
  });

  it.each(["options", "node"])(
    "shadows outer %s aliases with unconstrained locals",
    (guardName) => {
      const calls = scanMethodCalls(`
def guarded = enclosingCall('${guardName}')
{
  def guarded = true
  if (guarded) { method(name: 'inner') }
}
if (guarded) { method(name: 'outer') }
`);

      assert.deepEqual(
        calls.map(({ call, requiresNodeContext, guardNames }) => ({
          name: call.args[0]?.value,
          requiresNodeContext,
          guardNames
        })),
        [
          { name: "inner", requiresNodeContext: false, guardNames: [] },
          { name: "outer", requiresNodeContext: guardName === "node", guardNames: [guardName] }
        ]
      );
    }
  );

  it.each(["options", "node"])(
    "clears %s guard aliases reassigned in a nested block",
    (guardName) => {
      const calls = scanMethodCalls(`
def guarded = enclosingCall('${guardName}')
if (true) { guarded = true }
if (guarded) { method(name: 'echo', type: 'Object') }
`);

      assert.equal(calls.length, 1);
      assert.equal(calls[0].requiresNodeContext, false);
      assert.deepEqual(calls[0].guardNames, []);
    }
  );

  it.each(["options", "node"])(
    "shadows outer %s aliases with uninitialized local declarations",
    (guardName) => {
      const calls = scanMethodCalls(`
def guarded = enclosingCall('${guardName}')
if (true) {
  def guarded
  guarded = true
  if (guarded) { method(name: 'inner') }
}
if (guarded) { method(name: 'outer') }
`);

      assert.deepEqual(
        calls.map(({ call, requiresNodeContext, guardNames }) => ({
          name: call.args[0]?.value,
          requiresNodeContext,
          guardNames
        })),
        [
          { name: "inner", requiresNodeContext: false, guardNames: [] },
          { name: "outer", requiresNodeContext: guardName === "node", guardNames: [guardName] }
        ]
      );
    }
  );

  it("reports de-duplicated active guard names without suppressing directive methods", () => {
    const calls = scanMethodCalls(`
if (enclosingCall('options')) {
  method(name: 'timeout')
  if (enclosingCall('options') && enclosingCall('when')) { method(name: 'nested') }
}
if (enclosingCall('node') && enclosingCall('stage')) { method(name: 'mixed') }
`);

    assert.deepEqual(
      calls.map(({ call, requiresNodeContext, guardNames }) => ({
        name: call.args[0]?.value,
        requiresNodeContext,
        guardNames
      })),
      [
        { name: "timeout", requiresNodeContext: false, guardNames: ["options"] },
        { name: "nested", requiresNodeContext: false, guardNames: ["options", "when"] },
        { name: "mixed", requiresNodeContext: true, guardNames: ["node", "stage"] }
      ]
    );
  });

  it("catalogs methods guarded only by non-step calls as directives", () => {
    const catalog = parseJenkinsfileGdsl(`
contributor(context(type: 'org.jenkinsci.plugins.workflow.cps.CpsScript')) {
  if (enclosingCall('options')) {
    method(name: 'timeout', namedParams: [parameter(name: 'time', type: 'int')], doc: 'Timeout')
  }
  if (enclosingCall('when')) { method(name: 'branch', params: [pattern: 'String']) }
  if (enclosingCall('options') && enclosingCall('when')) { method(name: 'shared') }
  if (enclosingCall('node') && enclosingCall('stage')) { method(name: 'mixed') }
  method(name: 'echo', params: [message: 'String'])
}
`);

    assert.deepEqual([...catalog.steps.keys()].sort(), ["echo", "mixed"]);
    assert.equal(catalog.steps.get("mixed")?.requiresNodeContext, true);
    assert.deepEqual([...catalog.directives.keys()].sort(), ["options", "when"]);
    assert.deepEqual([...(catalog.directives.get("options")?.keys() ?? [])].sort(), [
      "shared",
      "timeout"
    ]);
    assert.deepEqual([...(catalog.directives.get("when")?.keys() ?? [])].sort(), [
      "branch",
      "shared"
    ]);
    const timeout = catalog.directives.get("options")?.get("timeout");
    assert.equal(timeout?.documentation, "Timeout");
    assert.equal(timeout?.requiresNodeContext, false);
    assert.ok(!catalog.steps.has("timeout"));
  });

  it("still scans methods declared in unconstrained assignment values", () => {
    const calls = scanMethodCalls(`
def declared = method(name: 'assigned', type: 'Object')
`);

    assert.deepEqual(
      calls.map(({ call }) => call.args[0]?.value),
      ["assigned"]
    );
  });

  it("does not clear guard aliases when comparing their values", () => {
    const calls = scanMethodCalls(`
def guarded = enclosingCall('node')
if (guarded == true) { method(name: 'comparison') }
if (guarded) { method(name: 'nodeOnly') }
`);

    assert.deepEqual(
      calls.map(({ call, requiresNodeContext }) => ({
        name: call.args[0]?.value,
        requiresNodeContext
      })),
      [
        { name: "comparison", requiresNodeContext: false },
        { name: "nodeOnly", requiresNodeContext: true }
      ]
    );
  });

  it("infers only guards required by boolean conditions", () => {
    const calls = scanMethodCalls(`
if (enclosingCall('stage') || enclosingCall('node')) { method(name: 'either') }
if (enclosingCall('node') && !enclosingCall('stage')) { method(name: 'nodeOnly') }
if (enclosingCall('stage') == false) { method(name: 'comparison') }
`);

    assert.deepEqual(
      calls.map(({ call, requiresNodeContext }) => ({
        name: call.args[0]?.value,
        requiresNodeContext
      })),
      [
        { name: "either", requiresNodeContext: false },
        { name: "nodeOnly", requiresNodeContext: true },
        { name: "comparison", requiresNodeContext: false }
      ]
    );
  });

  it("ignores quoted and commented parentheses when resolving guards", () => {
    const calls = scanMethodCalls(`
if (enclosingCall('node') && check(')')) { method(name: 'quoted') }
if (enclosingCall('node') && check(/* ) */ true)) { method(name: 'commented') }
`);

    assert.deepEqual(
      calls.map(({ call, requiresNodeContext }) => ({
        name: call.args[0]?.value,
        requiresNodeContext
      })),
      [
        { name: "quoted", requiresNodeContext: true },
        { name: "commented", requiresNodeContext: true }
      ]
    );
  });

  it("does not search the remaining suffix at each position", () => {
    const indexOf = vi.spyOn(String.prototype, "indexOf");
    try {
      assert.deepEqual(scanMethodCalls("x".repeat(10_000)), []);
      assert.equal(indexOf.mock.calls.length, 0);
    } finally {
      indexOf.mockRestore();
    }
  });

  it("resolves guards for many if blocks without rescanning the body", () => {
    const count = 5_000;
    const body = "if (enclosingCall('node')) { method(name: 'x') }\n".repeat(count);
    const started = performance.now();
    const calls = scanMethodCalls(body);
    const elapsed = performance.now() - started;

    assert.equal(calls.length, count);
    assert.ok(calls.every((call) => call.requiresNodeContext));
    assert.ok(elapsed < 2_000, `scanMethodCalls took ${elapsed}ms`);
  });

  it("uses the shared string reader for escaped and triple-quoted strings", () => {
    const escaped = String.raw`'escaped \' quote' trailing`;
    const escapedResult = readGdslString(escaped, 0);

    assert.deepEqual(escapedResult, {
      value: "escaped ' quote",
      end: escaped.indexOf(" trailing"),
      terminated: true
    });
    assert.deepEqual(new GdslTokenizer(escaped.slice(0, escapedResult.end)).next(), {
      type: "string",
      value: "escaped ' quote"
    });

    const tripleQuoted = `'''line one\n) } line two''' trailing`;
    const tripleResult = readGdslString(tripleQuoted, 0);

    assert.deepEqual(tripleResult, {
      value: "line one\n) } line two",
      end: tripleQuoted.indexOf(" trailing"),
      terminated: true
    });
  });

  it.each([
    [String.raw`first\nsecond`, "first\nsecond"],
    [String.raw`left\tright`, "left\tright"],
    [String.raw`\b\f\r\s`, "\b\f\r "],
    [String.raw`\u0041\u00e9\uD83D\uDE80`, "Aé🚀"],
    [String.raw`\'\"\\\$`, "'\"\\$"],
    [String.raw`\\n`, String.raw`\n`]
  ])("decodes ordinary string escapes in %s", (source, expected) => {
    for (const quote of ["'", '"']) {
      const text = `${quote}${source}${quote}`;
      assert.deepEqual(readGdslString(text, 0), {
        value: expected,
        end: text.length,
        terminated: true
      });
      assert.deepEqual(new GdslTokenizer(text).next(), { type: "string", value: expected });
    }
  });

  it("preserves decoded documentation and display names in step definitions", () => {
    const catalog = parseJenkinsfileGdsl(String.raw`
contributor(context(type: 'org.jenkinsci.plugins.workflow.cps.CpsScript')) {
  method(name: 'echo', doc: 'first\nsecond\t\u0041 \'quoted\' \\path')
}
`);
    const expected = "first\nsecond\tA 'quoted' \\path";
    const step = catalog.steps.get("echo");

    assert.ok(step);
    assert.equal(step.documentation, expected);
    assert.equal(step.displayName, expected);
  });

  it("preserves caller-specific behavior for unterminated strings", () => {
    const unterminated = "'unterminated";

    assert.deepEqual(readGdslString(unterminated, 0), {
      value: "unterminated",
      end: unterminated.length,
      terminated: false
    });
    assert.equal(skipString(unterminated, 0), unterminated.length);
    assert.throws(() => new GdslTokenizer(unterminated), /Unterminated GDSL string/);
  });
});

it("skips to the same GDSL string boundary as decoding", () => {
  for (const literal of ["'it\\'s'", '"\\u0022"', "'\\u12'", "'''a''b'''", "'unfinished\\"]) {
    const text = `doc: ${literal}${literal.endsWith("\\") ? "" : ", next"}`;
    const end = readGdslString(text, 5).end;
    assert.equal(end, 5 + literal.length);
    assert.equal(skipString(text, 5), end);
  }
});

describe("GDSL directive guards", () => {
  it("are the declarative grammar contexts plus environment", () => {
    assert.deepEqual([...DECLARATIVE_DIRECTIVE_GUARD_NAMES].sort(), [
      "agent",
      "environment",
      "input",
      "options",
      "parameters",
      "post",
      "stage",
      "stages",
      "tools",
      "triggers",
      "when"
    ]);
    for (const name of DECLARATIVE_DIRECTIVE_GUARD_NAMES) {
      if (name !== "environment") {
        assert.equal(resolveDeclarativeGrammar(name, ["pipeline", name])?.key, name, name);
      }
    }
  });

  it("marks methods guarded only by directive contexts as non-steps", () => {
    assert.equal(isNonStepGuardList(["options"]), true);
    assert.equal(isNonStepGuardList(["environment", "when"]), true);
    assert.equal(isNonStepGuardList(["options", "node"]), false);
    assert.equal(isNonStepGuardList(["libraries"]), false);
    assert.equal(isNonStepGuardList([]), false);
  });
});
