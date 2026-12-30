import { JenkinsDataCache } from "../jenkins/data/JenkinsDataCache";
import type { JenkinsEnvironmentRef } from "../jenkins/JenkinsEnvironmentRef";

export class ScopedCache extends JenkinsDataCache {
  buildEnvironmentKey(environment: JenkinsEnvironmentRef): string {
    return `${environment.environmentId}:${environment.scope}`;
  }

  override environmentPrefix(environment: JenkinsEnvironmentRef): string {
    return `${this.buildEnvironmentKey(environment)}:`;
  }

  clearForEnvironmentKind(environment: JenkinsEnvironmentRef, kind: string): void {
    this.clearByPrefix(this.buildKey(environment, kind));
  }
}
