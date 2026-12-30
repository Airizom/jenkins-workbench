# Local Jenkins test fixture

This fixture runs the official Jenkins LTS image on Java 21 and installs the plugins used by Jenkins Workbench. It is for local development only: ports bind to `127.0.0.1`, the setup wizard is disabled, and the default credentials are intentionally simple.

## Start

From the repository root:

```bash
docker compose -f dev/jenkins/compose.yaml up --detach --build --wait
```

Open <http://localhost:8080> and sign in with:

- Username: `admin`
- Password: `jenkins-workbench`

In the extension, add a Basic-auth environment using:

- URL: `http://127.0.0.1:8080`
- Username: `admin`
- API token: `11decafbaddecafbaddecafbaddecafbad`

The API token intentionally has a fixed development-only value so Jenkins POST actions work without a browser session cookie.

To use different credentials or ports, provide Compose variables when starting the service:

```bash
JENKINS_ADMIN_ID=tester \
JENKINS_ADMIN_PASSWORD='local-password' \
JENKINS_API_TOKEN='111234567890abcdef1234567890abcdef' \
JENKINS_HTTP_PORT=8081 \
docker compose -f dev/jenkins/compose.yaml up --detach --build --wait
```

The seeded jobs cover successful, failed, unstable, and not-built results; Pipeline stages; pending inputs; long-running and queued builds; artifacts; JUnit results; folders; parameters; and classic workspace browsing. Run `Workbench - Success` twice to populate Build Compare. Trigger `Workbench - Slow Queue` twice to leave its second run queued.

## Operate

```bash
# Follow Jenkins logs
docker compose -f dev/jenkins/compose.yaml logs --follow jenkins

# Stop Jenkins but preserve jobs and build history
docker compose -f dev/jenkins/compose.yaml down

# Delete the local Jenkins home and return to a clean fixture
docker compose -f dev/jenkins/compose.yaml down --volumes
```

An API token must use Jenkins' 34-character format: `11` followed by 32 hexadecimal characters. Changing credentials does not update an existing user or token in a persisted Jenkins home. Reset the volume if you need to recreate them with different values.

## Local Jenkinsfile replay validation

Open the local Jenkins [Script Console](http://127.0.0.1:8080/script), paste the contents of [local-replay-validation.groovy](local-replay-validation.groovy), and run it. The script creates `Workbench Local Replay Validation` and `Workbench Local Replay Empty` only when absent; it does not change existing jobs or permissions. Wait for the validation job's seed build to finish successfully. It records a loaded Groovy script and the `GREETING=retained-parameter` parameter for the replay test. Leave the Empty job unbuilt.

Compile the extension, then run the live replay test in an Extension Development Host:

```bash
npm run compile
JENKINS_REPLAY_LIVE=1 \
JENKINS_REPLAY_URL='http://127.0.0.1:8080/' \
JENKINS_REPLAY_USER=admin \
JENKINS_REPLAY_TOKEN='11decafbaddecafbaddecafbaddecafbad' \
JENKINS_REPLAY_JOB_URL='http://127.0.0.1:8080/job/Workbench%20Local%20Replay%20Validation/' \
JENKINS_REPLAY_EMPTY_JOB_URL='http://127.0.0.1:8080/job/Workbench%20Local%20Replay%20Empty/' \
npm run test:integration:ci
```

Use a valid API token for the local instance if its persisted credentials differ. `JENKINS_REPLAY_EMPTY_JOB_URL` is optional; supplying it also checks that a job without completed builds never receives a replay request. The test starts a real replay build and verifies that unsaved editor text runs while the original parameters and loaded script remain intact.

To check denied replay access, also supply `JENKINS_REPLAY_READER_USER` and `JENKINS_REPLAY_READER_TOKEN` for your own fixture account that can read the job/build but cannot replay it. The fixture script does not create accounts or change authorization. Both reader variables are optional; omit them to skip this permission check.

## Job History validation

Run [history-validation.groovy](history-validation.groovy) once in the disposable controller's Script Console. It creates a multibranch project with a completed main baseline and three feature builds, then runs 501 empty freestyle builds to exercise the history lookup limit. It refuses to overwrite existing history jobs.

Run `JENKINS_HISTORY_LIVE=1 npm run test:integration` to check the reports, baseline timing, and history limit. Add `JENKINS_HISTORY_LIVE_COMPLETION=1` to check a visible build through completion and queue a second run. Let both finish before repeating the test. Use `JENKINS_HISTORY_URL`, `JENKINS_HISTORY_USER`, and `JENKINS_HISTORY_TOKEN` for a different local fixture connection.

## Build relationship validation

Run [relationship-validation.groovy](relationship-validation.groovy) in the local Jenkins Script Console. It creates a dedicated folder and seeds a Pipeline fan-out with two builds of one child job plus a child in a nested folder, and a freestyle parent/child pair. Existing fixture jobs and history are preserved.

Open the Fanout build in Build Details and expand Downstream builds. Confirm that all three child builds link back to the same parent, that Back/Forward restores the selected tab, and that collapsing the section or hiding the panel stops an active search. The Classic Parent build exercises configured downstream-job discovery. A small `buildDetails.relatedBuilds.maxJobs` limit exercises partial-result notices.

## Node management validation

Run [node-management-validation.groovy](node-management-validation.groovy) in the local Jenkins Script Console. It creates `Workbench Node Management Agent` and `Workbench Node Management Busy` only when absent, without changing existing nodes, jobs, or permissions.

Open the new agent's Jenkins page and follow its inbound-agent connection instructions. Its remote root is `/tmp/workbench-node-management-agent`, and it has one executor. Run the Busy job to occupy that executor for one minute. In Jenkins Workbench, verify that deletion is blocked while the job runs, label edits preserve the agent configuration, and Disconnect warns about interrupting work. Also test Disconnect after Take Offline: a temporarily offline agent can still be connected. Stop or finish the job before testing idle deletion.

Open the Agent Log tab to check live output, Pause/Follow, Refresh, Copy, and hide/show behavior. Copy the agent under a new name, confirm that Jenkins opens its configuration for review, and remove only the validation resources when finished. The fixture's default authorization grants every authenticated user full control, so use unauthenticated requests for denied-access checks; do not change global permissions on a shared fixture merely to run this test.

With the fixture running, execute the automated node round-trip and panel smoke checks:

```bash
JENKINS_NODE_LIVE=1 JENKINS_PANELS_LIVE=1 npm run test:integration
```

The node test creates uniquely named agents and removes them afterward. The panel test runs the existing Success, Failure, and Slow Queue sample jobs and checks all five panels, tree/watch/queue refresh, artifacts, baseline selection, and hidden-history cancellation. Sample build history remains available for inspection. Override the fixture connection with `JENKINS_NODE_URL`, `JENKINS_NODE_USER`, `JENKINS_NODE_TOKEN` and the corresponding `JENKINS_PANELS_*` variables. Both suites require a loopback URL.

## Multibranch scan validation

Run `JENKINS_SCAN_LIVE=1 npm run test:integration` against the local fixture. The test creates a uniquely named multibranch pipeline and a temporary Git repository, then verifies queued/running/completed status, live read-only logs, branch refresh, duplicate suppression, tracking after the editor closes, a repository authentication failure, and attachment to an external scan. It removes its job and temporary repository afterward.

The test invokes [scan-validation.groovy](scan-validation.groovy) automatically. It serves only its temporary Git repository over an ephemeral HTTP port reachable by the Docker fixture. Override the loopback Jenkins connection with `JENKINS_SCAN_URL`, `JENKINS_SCAN_USER`, and `JENKINS_SCAN_TOKEN`; use `JENKINS_SCAN_GIT_HOST` if Jenkins reaches the host through a name other than `host.docker.internal`.
