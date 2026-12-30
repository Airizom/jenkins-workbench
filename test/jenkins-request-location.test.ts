import { expect, it, vi } from "vitest";
import { requestVoidWithLocation } from "../src/jenkins/request";
import { request } from "../src/jenkins/request/standardRequest";

vi.mock("../src/jenkins/request/standardRequest", () => ({ request: vi.fn() }));

it("forwards the POST body and returns the Jenkins queue location", async () => {
  const url = "https://jenkins.example/job/demo/buildWithParameters";
  const options = { method: "POST", body: "branch=main" } as const;
  const location = "/queue/item/42/";
  vi.mocked(request).mockResolvedValue({ text: "", headers: { location } });

  expect(await requestVoidWithLocation(url, options)).toEqual({ location });
  expect(request).toHaveBeenCalledWith(url, expect.objectContaining(options));
});
