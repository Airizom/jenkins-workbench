import { expect, it } from "vitest";
import { parseBuildLog } from "../src/buildDiagnostics/BuildDiagnosticLogParser";
import { BuildDiagnosticRetention } from "../src/buildDiagnostics/BuildDiagnosticRetention";

it("counts displaced and rejected diagnostics once and clears retention on reset", async () => {
  const retention = new BuildDiagnosticRetention(1, undefined, () => false);
  const [warning, error] = parseBuildLog("a.c:1: warning: unused\na.c:2: error: missing");

  await retention.accept([warning, { ...warning, logLine: 3 }]);
  expect(retention.diagnostics).toEqual([warning]);
  expect(retention.omittedCount).toBe(0);

  await retention.accept([error]);
  expect(retention.diagnostics).toEqual([error]);
  expect(retention.omittedCount).toBe(1);

  await retention.accept([warning]);
  expect(retention.diagnostics).toEqual([error]);
  expect(retention.omittedCount).toBe(2);

  retention.reset();
  expect(retention.diagnostics).toEqual([]);
  expect(retention.omittedCount).toBe(0);

  await retention.accept([error]);
  expect(retention.diagnostics).toEqual([error]);
  expect(retention.omittedCount).toBe(0);
});
