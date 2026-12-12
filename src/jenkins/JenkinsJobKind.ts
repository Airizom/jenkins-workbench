import type { JenkinsJob, JenkinsJobKind } from "./types";

const JOB_CLASSIFIER_TOKENS: Array<{ readonly token: string; readonly kind: JenkinsJobKind }> = [
  { token: "organizationfolder", kind: "folder" },
  { token: "folder", kind: "folder" },
  { token: "workflowmultibranchproject", kind: "multibranch" },
  { token: "workflowjob", kind: "pipeline" },
  { token: "job", kind: "job" }
];

export function classifyJenkinsJob(job: JenkinsJob): JenkinsJobKind {
  const className = job._class;
  if (!className) {
    return "unknown";
  }

  const normalized = className.toLowerCase();
  const kind = JOB_CLASSIFIER_TOKENS.find((c) => normalized.includes(c.token))?.kind;
  if (kind) {
    return kind;
  }

  // Jenkins exposes many concrete job subclasses that are still job-like
  // from the tree's perspective, such as FreeStyleProject and MatrixProject.
  return className.trim() ? "job" : "unknown";
}
