# Contributing to Jenkins Workbench

Fork the repository and create a feature branch. Use [Conventional Commits](https://www.conventionalcommits.org/) such as `feat(tree): add folder icons` or `fix(auth): handle expired tokens`.

In your pull request, summarize the changes, link related issues, and list the checks you ran. Include screenshots for UI changes.

## Development Setup

Use Node.js 26 or later and VS Code. If you use nvm, run `nvm install` from the repository root to select the version pinned in `.nvmrc` for CI and releases.

Install dependencies and build the extension from the repository root.

```bash
npm ci
npm run compile
```

Press **F5** in VS Code to launch the Extension Development Host. For a local Jenkins LTS server with sample jobs and plugins, follow the [fixture guide](dev/jenkins/README.md) or start it with Docker Compose.

```bash
docker compose -f dev/jenkins/compose.yaml up --detach --build --wait
```

### How the build works

The TypeScript extension host loads six React panels from one [Vite build](vite.config.mts). The entries are Build Compare, Build Details, Environment Diagnostics, Job History, Node Capacity, and Node Details. The panels use Tailwind CSS and Radix UI.

`npm run compile` builds the webviews, typechecks the webviews and extension, then bundles the extension host and diagnostic worker with [esbuild](scripts/build-extension.mjs). The host resolves panel assets through `out/webview/manifest.json`. After changing an entry point or output name, check all six entries in the manifest and open each panel in the Extension Development Host.

### Development and verification commands

| Command | Purpose |
|---------|---------|
| `npm run watch` | Rebuild the webviews and extension host and typecheck the host as you edit. |
| `npm run check` | Check formatting and lint with [Biome](https://biomejs.dev/). |
| `npm run check:fix` | Apply Biome fixes and formatting. |
| `npm run test:unit` | Run the Vitest unit suite. |
| `npm test` | Validate the manifest and workflows, typecheck tests, and run unit tests with coverage. |
| `npm run test:integration` | Compile and run smoke tests in a VS Code extension host. |
| `npm run fallow:audit` | Check changed code against the committed Fallow baselines. |
| `npm run fallow` | Generate the full Fallow report for cleanup work. |

CI runs the Fallow audit after coverage. Shrink the files in `fallow-baselines/` as you resolve dead code, duplication, and complexity findings.

### Live scan test

With the [local Jenkins fixture](dev/jenkins/README.md) running and Git available, `JENKINS_SCAN_LIVE=1 npm run test:integration` exercises multibranch scan tracking and the live log editor against real Jenkins. The test creates a unique multibranch job and temporary HTTP Git repository, verifies success and credential failure, then removes them. Override the loopback connection with `JENKINS_SCAN_URL`, `JENKINS_SCAN_USER`, and `JENKINS_SCAN_TOKEN`. The Git fixture defaults to `host.docker.internal` for Docker Desktop. Set `JENKINS_SCAN_GIT_HOST` to the test host's Jenkins-reachable address for other layouts.

## Manual Testing Checklist

Use the [README troubleshooting guide](README.md#troubleshooting) to investigate unexpected results. Use disposable jobs and agents for destructive actions.

### Keyboard-only Command Palette workflows

Use the [local fixture](dev/jenkins/README.md). Keep the Jenkins sidebar closed for the first pass. Use only disposable development work for commands that change server state.

- [ ] Start the Extension Development Host. Verify no new picker requests at activation. Check that only one **Filter Jobs** entry appears and that inline and draft commands stay contextual.
- [ ] Trigger **Workbench - Success** with parameters, then repeat with a saved preset. Check the notification and build follow-up.
- [ ] Open a historical build by number beyond the first 100, page through history, and compare two completed runs. Check self-comparison is unavailable.
- [ ] Preview a running log through completion. Rebuild a failed parameterized run with changed values. Replay an unsaved Jenkinsfile with a selected source build and check the editor shortcut separately.
- [ ] Start **Workbench - Slow Queue** twice. Cancel the queued item and stop the running build after confirming their identities. Verify completed or replaced targets are skipped. Approve or reject **Workbench - Input**.
- [ ] Watch, unwatch, pin, and unpin individual and multiple jobs. Check that local removal works for inaccessible jobs. Follow queued and running builds and stop following.
- [ ] Open Node Details, check management eligibility, and browse a classic workspace. Preview an artifact without a workspace and download it with a workspace folder open.
- [ ] Use Back and Escape at each selection step, including while loading. Verify no submission, late picker updates, or unnecessary requests after cancellation.
- [ ] Repeat with duplicate names across workspace and global environments. Check active and hidden panels, multi-root branch suggestions, sign-in recovery, and partial results.
- [ ] Reopen the sidebar and check context menus, bulk selection, and single-row inline actions. Continue with the panel and refresh checks below.

### Setup and environment diagnostics

- [ ] Run `npm run compile`, `npm run check`, and `npm test`, then press F5 to launch the Extension Development Host.
- [ ] Add a workspace and a global environment.
- [ ] Verify jobs, builds, and nodes load correctly.
- [ ] Open Environment Diagnostics from the palette, environment context menu, and post-save offer. Verify successful authenticated and anonymous setups, rejected credentials, expired SSO, incorrect context paths, certificate errors, and restricted API permissions. Exercise recovery and automatic retesting, cancel a run, hide/reveal the panel, edit/remove the environment during a run, and inspect Copy Report for secret exclusion. Confirm all six panels load and existing tree/watch/queue and artifact behavior remains intact.

### Build actions and notifications

- [ ] Test Trigger Build, Stop, Replay, Quick Replay, Rebuild, and Rebuild with Changes.
  - [ ] Replay a local Jenkinsfile from the editor, the build context menu, and Build Details. Verify unsaved edits, retained parameters and loaded scripts, missing completed builds, and denied replay access.
  - [ ] In Rebuild with Changes, change one parameter and confirm the others match the source build. Check that Run waits for passwords and file selections (a file can be left empty). Confirm a job without parameters offers Rebuild.
- [ ] Open Build Details from the tree, a notification, a deep link, current-branch actions, Job History, and a related build. Check the displayed job and number before and after Back and Forward, including a moving permalink.
  - [ ] Check **Actions…** for running, successful, failed, unstable, and aborted Pipelines, freestyle jobs, and parameterized builds. Confirm the menu makes no requests when opened. Test missing plugins and permissions, cancel prompts, and check Stop, Terminate, and Kill safeguards on disposable runs.
  - [ ] Compare with previous, last successful, and a picked build for targets more than 40 and 100 runs back. Confirm the baseline is earlier in the same job. Check empty, incomplete, and limited history. Open Job History and verify baseline selection.
  - [ ] Reveal nested jobs and paged builds. Check fallback beyond 500 builds, missing jobs, and filtered branches. Confirm filters stay unchanged.
  - [ ] Try repeated clicks, navigate or close the panel during a prompt, and verify the next build stays usable. Test keyboard activation, arrows, Home, End, Tab, Escape, scrolling, and focus return in narrow panels under light and dark themes.
- [ ] Trigger, rebuild, rebuild with changes, replay, and restart from stage. Confirm the "started" notification names the new build and that View Build Details, Preview Log (live until completion), and Notify When Finished (status bar count) work. Cancel a queued item and expect the cancelled message. With `jenkinsWorkbench.followTriggeredBuilds` off, expect the previous messages.
- [ ] Verify watch notifications work.
- [ ] Keep a build forever and release it from the tree and from Build Details. Delete a kept build with Stop Keeping and Delete and confirm an open Build Details panel for it closes.
- [ ] Edit a build's display name (and reset it), a single-line description, and a multi-line description in the draft editor, including a remote-change conflict.

### Jobs, nodes, queue, and artifacts

- [ ] Test node actions and node details.
- [ ] Open Node Capacity and verify queue, executor, offline-node, and label-pool summaries. Filter pools by label, node, or job. Open a running build in Build Details. Check builds pinned to a single node.
- [ ] Trigger a multibranch scan from the folder, current-branch action, and new-item flow. Verify queued/running/completed status, live View Scan Log, completion notifications, automatic branch/current-branch refresh, and preserved branch filters. Repeat a request while active, close the log before completion, and attach to an externally started scan. Exercise a credentials/discovery failure, a delayed scan, and a reload followed by reopening the log.
- [ ] Preview or download a build artifact.
- [ ] Browse a classic job workspace, expand nested folders, and preview a workspace file.
- [ ] Pin and unpin a job or pipeline, then verify the pinned section and remove any missing pins.
- [ ] Multi-select jobs, running builds, and queue items with Ctrl/Cmd-click and Shift-click, including rows from different environments and repeated jobs in different sections. Exercise bulk actions from the context menu and Command Palette, verify mixed watched/pinned states and row-only inline icons, decline a stop/cancel confirmation, cancel in-progress work, and check partial-failure details and refreshed tree/watch/queue state.

### Tasks

- [ ] Run a successful Jenkins task and confirm it streams console output, exits with code 0, and allows a dependent task or `preLaunchTask` to continue.
- [ ] Run failure, unstable, aborted, and not-built jobs and confirm the documented exit codes.
- [ ] Run a task while its required executor is unavailable and confirm the Jenkins queue reason appears.
- [ ] Cancel one task while queued and another while running. Confirm queued work remains active and Jenkins only stops a build with a single verified trigger.
- [ ] Exercise input-step `"wait"`, `"abort"`, and timeout behavior. Confirm a shared build stays active when the task cannot enforce a stop.
- [ ] Configure a built-in or custom problem matcher and confirm Jenkins compiler or test output populates the Problems panel.
- [ ] Set `waitForCompletion` to `false` and confirm the task returns after Jenkins accepts the trigger.
- [ ] Confirm a trigger response without an attributable queue item fails without attaching to a different build.

### Diagnostics, comparison, and coverage

- [ ] Fail a current-branch build without a diagnostics profile and confirm Problems populates automatically.
- [ ] Open a different Build Details build and confirm its Problems replace current-branch findings immediately.
- [ ] Hide Build Details while editing source and confirm its diagnostic ownership remains. Close it and confirm current-branch findings return.
- [ ] Complete the current-branch build successfully and confirm prior Problems clear.
- [ ] Configure one multibranch parent binding and verify both branch and PR builds use it.
- [ ] Verify prefix and regex mappings open the intended local range while ambiguous suffixes stay non-clickable and absent from Problems.
- [ ] Exercise compiler warnings/errors, grouped stack traces, a custom multiline matcher, malformed matcher validation, and a running build that appends findings without duplicates.
- [ ] Exercise a long/noisy console and verify the byte and Problem caps are reported explicitly.
- [ ] In both plain and Jenkins-annotated HTML console modes, verify source links compose with search highlighting, ANSI styling, and external Jenkins links.
- [ ] Compare failed runs with previous completed and last successful runs. Pick an older failure for a successful target. Check duplicate suggestions, gaps, running builds, and unstable results.
- [ ] In the tree, Build Details, Command Palette, and Build Compare, filter and page through builds. Enter numbers with and without `#` beyond 500 summaries. Paste Jenkins, permalink, Blue Ocean, and Workbench build URLs. Correct bad input and test Back, Escape, incomplete history, and unavailable builds.
- [ ] Select two completed tree rows in both orders. Check duplicate aliases, mixed types, running builds, and different jobs or controllers. Confirm bulk actions still work.
- [ ] Change each side, including a target that requires another baseline. Cancel and retry during loading. Check direction, disclosure state, test search, refresh, and restoration. Confirm an older console scan cannot replace newer data.
- [ ] Compare parameters, commits, stage timings, missing test reports, and large console logs. Navigate by keyboard at narrow widths under light, dark, and high-contrast themes.
- [ ] Open copied Workbench and Markdown comparisons before and after Swap sides. Reject malformed links and unknown controllers. Verify existing build and job links.
- [ ] Open automatic and custom cross-job baselines from Job History, swap, refresh, open both details, and return to Job History. Confirm same-job editing and sharing are unavailable for these pairs.
- [ ] Open Job History, change the sample window, select and reset a baseline, then hide the panel and verify that history work stops.
- [ ] Open a completed build with Jenkins Coverage data and verify its summary, modified-file data, and editor decorations.

### Jenkinsfile editing and cleanup

- [ ] In a declarative Jenkinsfile, check completions in `pipeline`, `stage`, `post`, `options`, and `when`, plus `env.`, `params.`, and `currentBuild.`. Confirm the Outline view, breadcrumbs, and Go to Symbol list stages.
- [ ] With a local shared library (auto-discovered `vars/` folder and a `jenkinsWorkbench.jenkinsfile.sharedLibraries` entry), check `@Library('` name completion, var completion/hover/parameter hints, Go to Definition for vars and `var.method`, and the unmapped-library hover. Open a `vars/*.groovy` file and confirm completions work without linter diagnostics or CodeLens. Turn `jenkinsWorkbench.jenkinsfile.intelligence.enabled` off and confirm all of it stops.
- [ ] Confirm removing an environment clears it from the tree.
