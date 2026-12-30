import assert from "node:assert/strict";
import { describe, it } from "vitest";
import { collectBuildChangesets } from "../src/jenkins/changesets/collectBuildChangesets";
import type { JenkinsChangeSetItem } from "../src/jenkins/types";

function changesetItem(
  commitId: string | undefined,
  msg: string,
  fullName: string
): JenkinsChangeSetItem {
  return {
    commitId,
    msg,
    author: { fullName }
  };
}

describe("collectBuildChangesets", () => {
  it("preserves order and ID-less repeats while deduping commits across both fields", () => {
    const first = changesetItem("abc", "First", "Ada");
    const anonymous = changesetItem(undefined, "No ID", "Ada");
    const result = collectBuildChangesets({
      changeSet: { items: [first, anonymous] },
      changeSets: [
        { items: [first, changesetItem("def", "Second", "Ada")] },
        { items: [anonymous] }
      ]
    });

    assert.deepEqual(
      result.map((item) => item.message),
      ["First", "No ID", "Second", "No ID"]
    );
  });

  it("dedupes exact duplicate items in a single change set", () => {
    const item = changesetItem("abc123", "Update pipeline", "Ada Lovelace");

    const result = collectBuildChangesets({
      changeSet: {
        items: [item, item]
      }
    });

    assert.deepEqual(result, [
      {
        message: "Update pipeline",
        author: "Ada Lovelace",
        commitId: "abc123"
      }
    ]);
  });

  it("keeps distinct items from different change sets when commit ids collide", () => {
    const result = collectBuildChangesets({
      changeSets: [
        {
          items: [changesetItem("123", "Update app", "Ada Lovelace")]
        },
        {
          items: [changesetItem("123", "Update infra", "Grace Hopper")]
        }
      ]
    });

    assert.deepEqual(result, [
      {
        message: "Update app",
        author: "Ada Lovelace",
        commitId: "123"
      },
      {
        message: "Update infra",
        author: "Grace Hopper",
        commitId: "123"
      }
    ]);
  });

  it("does not conflate delimiters in messages and authors", () => {
    const first = changesetItem(undefined, "a|b", "c");
    const second = changesetItem(undefined, "a", "b|c");

    const result = collectBuildChangesets({
      changeSet: { items: [first, second, first] }
    });

    assert.deepEqual(result, [
      { message: "a|b", author: "c", commitId: undefined },
      { message: "a", author: "b|c", commitId: undefined },
      { message: "a|b", author: "c", commitId: undefined }
    ]);
  });

  it("keeps distinct items with no commit id and matching display text", () => {
    const result = collectBuildChangesets({
      changeSet: {
        items: [
          changesetItem(undefined, "Update pipeline", "Ada Lovelace"),
          changesetItem(undefined, "Update pipeline", "Ada Lovelace")
        ]
      }
    });

    assert.deepEqual(result, [
      { message: "Update pipeline", author: "Ada Lovelace", commitId: undefined },
      { message: "Update pipeline", author: "Ada Lovelace", commitId: undefined }
    ]);
  });
});
