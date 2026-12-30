import { expect, it } from "vitest";
import { classifyJenkinsJob } from "../src/jenkins/JenkinsJobKind";

it.each([
  ["jenkins.branch.OrganizationFolder", "folder"],
  ["com.cloudbees.hudson.plugins.folder.Folder", "folder"],
  ["WorkflowJob", "pipeline"],
  ["WorkflowMultiBranchProject", "multibranch"],
  ["hudson.model.Job", "job"],
  ["hudson.model.FreeStyleProject", "job"],
  ["   ", "unknown"],
  ["", "unknown"]
])("classifies %j as %s", (_class, expected) => {
  expect(classifyJenkinsJob({ name: "example", url: "/job/example/", _class })).toBe(expected);
});
