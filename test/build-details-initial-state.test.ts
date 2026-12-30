import { expect, it } from "vitest";
import { resolvePanelTitle } from "../src/panels/buildDetails/BuildDetailsInitialState";

it("prefers the full build name, then the display name, then the optional label", () => {
  const build = { number: 1, url: "https://jenkins.example/job/demo/1/", displayName: "#1" };
  expect(resolvePanelTitle({ ...build, fullDisplayName: "demo #1" })).toBe("demo #1");
  expect(resolvePanelTitle(build, "Loading")).toBe("#1");
  expect(resolvePanelTitle(undefined, "Loading")).toBe("Loading");
  expect(resolvePanelTitle(undefined)).toBeUndefined();
});
