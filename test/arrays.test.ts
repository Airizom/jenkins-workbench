import { expect, it } from "vitest";
import { uniqueNonEmptyStrings } from "../src/shared/arrays";

it("keeps unique trimmed non-empty strings in first-occurrence order", () => {
  const values = [" beta\t", "", null, "  ", 42, "\nalpha", "beta", " alpha "];
  expect(uniqueNonEmptyStrings(values)).toEqual(["beta", "alpha"]);
});
