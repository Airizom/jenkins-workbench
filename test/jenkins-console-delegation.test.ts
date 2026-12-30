import { expect, it, vi } from "vitest";
import { JenkinsBuildsApi } from "../src/jenkins/client/JenkinsBuildsApi";
import { JenkinsBuildDataOperations } from "../src/jenkins/data/JenkinsBuildDataOperations";
import { JenkinsClient } from "../src/jenkins/JenkinsClient";
import type { JenkinsClientProvider } from "../src/jenkins/JenkinsClientProvider";
import { JenkinsDataService } from "../src/jenkins/JenkinsDataService";

it("returns the original progressive console promise from each Jenkins facade", () => {
  const url = "https://jenkins.example/";
  const environment = { environmentId: "env", scope: "workspace" as const, url };
  const buildUrl = `${url}job/demo/1/`;
  const client = new JenkinsClient({ baseUrl: url });
  const service = new JenkinsDataService({} as JenkinsClientProvider, {
    buildParameterRequestPreparer: { prepareBuildParameters: vi.fn() }
  });
  const read = Promise.resolve({ text: "", textSize: 0, moreData: false, bytesRead: 0 });
  using _api = vi
    .spyOn(JenkinsBuildsApi.prototype, "getConsoleTextProgressive")
    .mockReturnValue(read);
  using _operations = vi
    .spyOn(JenkinsBuildDataOperations.prototype, "getConsoleTextProgressive")
    .mockReturnValue(read);

  expect(client.getConsoleTextProgressive(buildUrl, 0)).toBe(read);
  expect(service.getConsoleTextProgressive(environment, buildUrl, 0)).toBe(read);
});
