# Changelog

All notable changes to Jenkins Workbench will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

## [1.80.0] - 2026-12-30

### Added

- feat(search): find builds by full or abbreviated Git SHA across a job, multibranch pipeline or environment. Inspect checkout, pull request, merge and changelog evidence as results arrive.
- feat(watch): browse watched jobs under each environment and configure notification categories or mutes for one or more jobs. Global watches sync preferences and absolute mute expiries through Settings Sync.
- feat(watch): distinguish unstable results and notify on recovery to success. The new unstable setting inherits completion notifications by default.

### Changed

- feat(follow): restore explicitly followed builds and queue items in the originating workspace by default, including builds that finished while VS Code was closed. Set `jenkinsWorkbench.persistFollowedBuilds` to `false` to opt out.
- fix(watch): retain unavailable jobs and their preferences after HTTP 404 and retry with backoff. Preserve completed-build transitions when runs overlap.

## [1.79.2] - 2026-12-30

### Fixed

- fix: save job configuration and build description drafts before closing them after submission. Keep the editor open if saving fails or the draft contains newer edits.
- fix: show decoded branch names in labels while preserving the original Jenkins job URLs.
- fix(history): keep the stage matrix at the same scroll position when **Job History → Stages** refreshes.

### Changed

- refactor: share queue fields, checkout metadata and configuration readers across Jenkins workflows, and reuse pipeline step filters and console follow behavior across panels.

## [1.79.1] - 2026-12-27

### Security

- fix: prevent sensitive build parameters from appearing in Build Compare and tree tooltips. Build Details, Build Compare and tooltips now require safe build metadata and a matching job definition before showing values. Build Compare masks both sides of protected pairs and labels them **Not compared**.

## [1.79.0] - 2026-12-27

### Added

- feat(build-compare): inspect Git commits and changed files between verified build revisions in **Source Changes**. Open read-only historical diffs in VS Code and review each build’s **Jenkins Changelog** separately.

## [1.78.0] - 2026-12-26

### Added

- feat(history): trace Pipeline stage failures and slowdowns across recent builds in **Job History → Stages**. Open a stage log in Build Details or compare two runs.

## [1.77.0] - 2026-12-26

### Added

- feat(watch): open the original build, preview its log, or visit Jenkins from watched-job notifications. Review pending inputs in **Build Details** and open **Environment Diagnostics** from polling warnings.

## [1.76.0] - 2026-12-23

### Added

- feat(build-details): inspect build causes, recorded parameters, queue and execution times, and agent allocations in **Build Details → Details**. Open adjacent builds or jump to the latest, last successful or last failed run.
- feat(build-details): review source revisions separately from the changelog in **Changes**. Search all available commits, inspect affected files and compare a verified local revision with workspace `HEAD`.
- feat(build-details): browse **Artifacts** by folder or path, copy paths and links, and download selected files together.

### Changed

- feat(build-details): apply the existing parameter filters and masking settings before displaying values in Build Details. Known password and credential values stay protected even when their names match no masking pattern.
- feat(build-details): running builds use lighter status requests. The Overview previews now lead to paged lists of changes and artifacts beyond the first 20 entries.

## [1.75.0] - 2026-12-20

### Added

- feat(build-details): show the number of failed stages in the build header. The count excludes stages the completed console log confirms Jenkins skipped after an earlier failure.
- feat(build-details): open failed tests from the build header, or see all tests when none failed.

### Changed

- feat(build-details): keep stage names visible in long pipelines and let tall headers scroll out of view.

## [1.74.0] - 2026-12-18

### Added

- feat(tree): show the active status filter and the number of matching jobs at the current level. Choose **Show All Jobs** on the **Jobs** row to clear the filter.

### Changed

- feat(tree): group context menu actions under **Manage Job**, **Copy Link**, **Replay and Rebuild**, and **Manage Build**.
- feat(tree): show parent folders in **Pinned** and **Activity**, put status and warnings first in tree rows, and expand screen reader labels.

### Fixed

- fix(builds): hide **Trigger Build** and reject trigger requests for disabled or unavailable jobs.

## [1.73.1] - 2026-12-13

### Changed

- refactor(panels): replace nested cards with dividers and plain metric labels across all six panels. Remove redundant headings, status icons, and pulse animations, and update loading placeholders to match.
- chore(dev): require Node.js 26 or later to build the extension.

## [1.73.0] - 2026-12-13

### Added

- feat(activity): limit folder requests per scan with `jenkinsWorkbench.activity.maxFolderRequests` (default 100, including retries). Activity flags incomplete results when a scan reaches the job or folder limit.
- feat(builds): jump from the Build Details overview to failed tests or coverage. Each tab remembers its scroll position, and test filters stay in place when you switch tabs.
- feat(nodes): highlight running builds and monitor warnings in Node Details, flag unavailable queues, and use Jenkins disk space thresholds. Jump to the latest agent log entry or keep your place as the log refreshes.

### Changed

- perf(tree): reduce Jenkins requests by batching pending input updates, reusing build rows when paging, and loading tooltips on demand.

## [1.72.0] - 2026-12-12

### Added

- feat(compare): select two completed builds of the same job in the Jenkins tree and choose **Compare Selected Builds**.
- feat(compare): change either run in Build Compare or copy a Workbench or Markdown link that preserves the displayed order.

### Changed

- feat(compare): use the same picker in Build Details, the Jenkins tree, and the Command Palette. Choose the previous completed, last successful, or last failed build, or enter a number or URL to reach builds beyond the latest 500 summaries. Manage cross-job baselines in Job History.

## [1.71.0] - 2026-12-11

### Added

- feat(palette): run Jenkins commands from the Command Palette with the sidebar closed. Search jobs and builds, compare historical runs, manage active work and nodes, and browse artifacts or workspace files. Pickers include environment names, branch and pin suggestions, and keyboard navigation.
- feat(replay): choose a completed source build for **Replay with Local Jenkinsfile** from the palette. The editor shortcut continues to use the latest completed build.

### Changed

- feat(logs): follow running builds until completion with **Preview Build Logs**.
- feat(palette): select saved entries directly in **Unwatch Job** and **Unpin Job**.

## [1.70.0] - 2026-12-11

### Added

- feat(builds): stop, rebuild, replay, or compare the displayed build from **Actions…** in Build Details. Open Job History or reveal the build or job in the Jenkins tree from the same menu.

### Fixed

- fix(theme): respect VS Code theme colors, high contrast, and reduced motion across all six panels.
- fix(preview): update the Build Details and Node Capacity preview data to match the current panel contracts.

## [1.69.1] - 2026-12-11

### Fixed

- fix(console): limit memory use when reading the end of large console logs and cancel stale reads.
- fix(builds): reduce Jenkins requests by polling only for build status while Build Details is hidden and refreshing only the caches affected by watched job changes.
- fix(history): limit cached test reports to the selected history window and reuse unchanged test rows.

## [1.69.0] - 2026-12-06

### Added

- feat(panels): group build and node actions in keyboard-accessible menus in Build Details and Node Details.

### Changed

- feat(panels): keep build numbers visible in narrow headers, label the baseline and target builds in Build Compare, and show the Environment Diagnostics result in the panel header.

## [1.68.2] - 2026-11-21

### Fixed

- fix(jobs): display decoded branch names in the Jenkins job picker.

### Changed

- refactor(src): simplify webview state and run independent environment checks, cache lookups, and console reads in parallel.

## [1.68.1] - 2026-11-19

### Fixed

- fix(artifacts): close expired artifact preview tabs restored when VS Code starts.
- fix(scans): show the log replacement notice only after the requested multibranch scan is confirmed, and preserve branch filter details in accessible tree labels while showing scan status.

## [1.68.0] - 2026-11-19

### Added

- feat(builds): follow running builds from the Jenkins tree or Build Details and receive a completion notification even after closing the panel.
- feat(builds): follow queued runs from the tree and automatically switch to tracking the build when Jenkins assigns it a number.
- feat(builds): open the status bar’s followed-builds list to see tracked queue items and builds, open a started build, or stop following it.

## [1.67.0] - 2026-11-15

### Added

- feat(environments): declare shared Jenkins environments in user, workspace, or folder settings, with workspace trust checks, server confirmation, and per-user sign-in.
- feat(environments): add Import Environments, Export Environments, and Share Environment in Settings commands, sharing server details and authentication hints without credentials.
- feat(environments): link existing environments to shared definitions while preserving credentials and saved job records, and hide or restore shared environments locally.
- feat(sync): sync Global environments, pinned jobs, and watched jobs through Settings Sync, keeping credentials and workspace environments local.

## [1.66.0] - 2026-11-15

### Added

- feat(jenkinsfile): add context-aware declarative completions and `env.`, `params.`, and `currentBuild.` member completions, including environment keys and parameters declared in the file.
- feat(jenkinsfile): show stages, sections, and methods in the Outline view, breadcrumbs, and Go to Symbol.
- feat(jenkinsfile): discover local shared libraries and support configured checkouts with library-name and global completions, hover documentation, parameter hints, and Go to Definition.

### Fixed

- fix(jenkinsfile): improve Groovy string and interpolation handling, including slashy and dollar-slashy literals.

### Changed

- refactor(jenkinsfile): share a cached document model across language providers and load local shared libraries lazily while keeping library intelligence separate from declarative validation.

## [1.65.1] - 2026-11-08

### Fixed

- fix(builds): strip Jenkins annotations from running-build console previews and show elapsed time for active builds.
- fix(tests): resolve test sources using suite file paths and prioritize exact path matches.
- fix(tasks): show tasks for globally stored Jenkins environments in Run Task by using workspace task scope.
- fix(environments): remove unsupported bold markup from the first-environment welcome text.

## [1.65.0] - 2026-11-08

### Added

- feat(environments): add Test Connection / Environment Diagnostics to check connectivity, TLS, authentication, API access, and Jenkins capabilities, with findings that explain which features are affected.
- feat(environments): offer targeted connection recovery actions for URLs, credentials, Browser SSO, and TLS settings, and automatically retest saved changes in the same panel. Test Connection is also offered after saving an environment.
- feat(diagnostics): copy sanitized troubleshooting reports without credentials, cookies, crumb values, custom header values, or raw response bodies.

## [1.64.0] - 2026-11-05

### Added

- feat(scans): track multibranch scans from folder actions, linked repositories, and newly created pipelines, showing requested, queued, running, and completed status. Repeat requests follow active scans, and completion notifications accompany automatic branch and current-branch refreshes.
- feat(scans): add View Scan Log to open searchable, read-only indexing logs that update while a scan runs, with bounded output, truncation notices, and links to Jenkins. Opening a log also follows scans started outside Workbench.

## [1.63.0] - 2026-11-01

### Added

- feat(jobs): New Item creates Folders and Multibranch Pipelines. A Multibranch Pipeline is created with a Git branch source from a workspace remote or a typed URL, an optional credentials ID, and a Jenkinsfile path; Workbench starts the first branch scan, offers to link the workspace repository, and offers Open in Jenkins. When Jenkins rejects a Folder or Multibranch Pipeline, the error names the plugins it needs.

### Fixed

- fix(jobs): New Item and Copy Job report the new item's URL instead of the `configure` page Jenkins redirects to.

## [1.62.0] - 2026-10-31

### Added

- feat(builds): load 20 more builds at a time in the tree, up to 500 per job, preserving expanded build counts through refreshes until the window reloads.
- feat(builds): offer Terminate and then Kill when a Pipeline build keeps running after Stop, mirroring the Jenkins web UI. Stop and Terminate re-check the builds for 15 seconds and show one combined prompt; Terminate Build (Pipeline) and Kill Build (Pipeline) are also available for running builds and multi-selections. Non-Pipeline builds are reported as unsupported and never receive `/term` or `/kill`.

## [1.61.0] - 2026-10-28

### Added

- feat(builds): add Open Build by URL or Number..., which opens Build Details from a pasted Jenkins build, job, permalink, Blue Ocean, or Workbench URL, or from a build number of the selected, open, or current-branch job.
- feat(builds): add Copy Jenkins Link and Copy Workbench Link for builds and jobs, plus a Copy link... button in Build Details that also copies Markdown and keeps the selected pipeline stage.
- feat(links): offer Add Environment... when a link or pasted URL matches no configured Jenkins environment.
- feat(builds): add Rebuild with Changes..., which opens the selected build's parameters in an editable list (passwords and files must be re-entered) and triggers a followed build.
- feat(inputs): reuse build parameter controls for pending input approvals, including multi-select and multiline text, hide sensitive defaults, and open unsupported input types in Jenkins.

### Changed

- docs: expand the README with job management, node administration, and commit-aware build status guidance.

## [1.60.0] - 2026-10-25

### Added

- feat(builds): follow triggered, rebuilt, replayed, and restarted builds until they start, then offer View Build Details, a live log preview, and completion notifications. Manage completion tracking with Show Followed Builds, or disable follow-up with `jenkinsWorkbench.followTriggeredBuilds`.

### Fixed

- fix(diagnostics): align Build Details console source links with rendered HTML, including CRLF line breaks and Jenkins-annotated text, so links land on the file path instead of later text.
- fix(builds): match replay and restart causes across localized descriptions and custom display names, preserve proxy URLs, and recover exhausted log polling.

### Changed

- refactor: consolidate polling, concurrency, HTTP handling, storage, tree caches, Jenkinsfile parsing, artifact previews, and panel state contracts; expand regression coverage.

## [1.59.1] - 2026-10-25

### Changed

- docs: refresh the README with screenshots of build details, comparison, failure history, diagnostics, and node capacity, plus updated Marketplace and CI badges.
- chore(dev): add a seeded Jenkins showcase, build history fixtures, and an isolated VS Code launcher with screenshot capture tools.

## [1.59.0] - 2026-10-25

### Added

- feat(artifacts): download all build artifacts as a Jenkins-generated ZIP from build context menus or Build Details, with cancellable progress and the existing workspace download size limit.

- feat(nodes): edit permanent-agent labels, disconnect agents, follow bounded agent logs in Node Details, create inbound agents, copy agent configuration, and delete idle permanent agents from tree and panel actions.

- feat(builds): navigate direct upstream and downstream builds from Related Builds in Build Details, with same-panel Back/Forward history, configurable bounded downstream discovery, and explicit partial-result notices.

- feat(bulk): stop builds, cancel queue items, watch or unwatch jobs, and pin or unpin jobs from multi-selection, with deduplication, batch confirmation, cancellation, and result reporting.

- feat(watch): configure watch notifications and mute all notifications while polling and tree updates continue.

## [1.58.0] - 2026-10-25

### Added

- feat(builds): manage individual builds from the tree and the Build Details header: delete a completed build (kept builds offer Stop Keeping and Delete, and deletion is verified), keep forever or release, and edit the display name or description. Multi-line descriptions open in a draft editor that checks for remote changes before submitting. The tree and Build Details show custom display names, descriptions as plain text, and the kept-forever state.
- feat(environments): edit environment names, URLs, and credentials while preserving saved job references. URL changes rebase pins, watches, presets, bindings, repository links, baselines, and view state; other workspaces update on activation.
- feat(replay): replay with a local Jenkinsfile from the editor or a build context menu, including unsaved changes, while preserving the source build's parameters and loaded Groovy scripts.
- feat(environments): configure TLS certificate verification per HTTPS environment, with explicit confirmation for insecure TLS and certificate verification retained for cross-origin redirects.

### Changed

- refactor: share build retention, environment, panel, draft editor, and watch helpers; expand regression and integration coverage.

## [1.57.0] - 2026-10-24

### Changed

- feat(panels): Build Details adds a progress card for running builds, shows when a build is paused for input, and scrolls the stage strip to the failed or running stage. Failed builds show the failure count first instead of the test donut.
- feat(panels): Build Compare keeps the header and section nav pinned, shows test groups as tables, highlights the changed words in parameters, shows console logs side by side, and flags stages that newly fail.
- feat(panels): Job History adds a Started column with relative and absolute times, marks the selected build, shows which rows are visible, and collapses correctly when embedded in Build Details.
- feat(panels): Node Capacity adds a label/node/job filter, a needs-attention toggle, a per-pool node limit with Show all, Build Details links for running builds, and a section for builds tied to one agent.
- feat(panels): Node Details reuses an in-flight diagnostics fetch, stops repeating overview facts, shows how long an offline node has been offline, and warns only about blocked or stuck queue items.
- feat(theme): status and coverage colors are contributed theme colors shared by the tree and panels, console AnsiColor output uses the terminal ANSI colors, and animations respect VS Code's reduce-motion setting.
- chore(deps): bump Biome, Vitest, Vite, @types/vscode, Radix, and js-yaml 5.x; move Vite and Vitest configs to `.mts`; validate contributed color ids in the manifest script.

## [1.56.1] - 2026-10-11

### Fixed

- fix(panels): correct refresh races, persisted state, nested pipeline rendering, console streaming, test search, coverage updates, and offline node capacity.
- fix(jenkins): harden authentication, request headers, URL handling, revision evidence, cache invalidation, and concurrent node updates.
- fix(diagnostics): bound log scans and path resolution, preserve console references, and reset oversized multiline parser state.
- fix(jenkinsfile): correct Groovy lexing, GDSL scope handling, pipeline discovery, quick-fix placement, and validation cancellation.
- fix(workflows): correct current-branch target resolution, independent environment polling, tree refresh coordination, history cancellation, and task retry cleanup.
- fix(storage): preserve parameter defaults, preset secrets, artifact paths, export destinations, and preview leases across failures and concurrent updates.

### Changed

- refactor: consolidate shared guards, formatters, loaders, and webview helpers; simplify custom matcher workers and remove redundant infrastructure.
- chore(release): harden cross-platform publishing tools, inline manifest schemas, avoid duplicate CI compilation, and expand regression coverage.

## [1.56.0] - 2026-10-01

### Changed

- feat(panels): Build Compare collapses sections with no differences, adds search and paging to the test diff, and offers buttons to open each build when console logs are too large to diff or fail to load.
- feat(panels): Build Details shows a build summary card on the Overview tab when a build reports no tests, coverage, changes, or artifacts, with shortcuts to the console and pipeline. Long changelog messages expand with Show more, and the full commit id can be copied.
- feat(panels): Build Details console search returns focus to the search button when it closes, keeps focus in the search field after Clear, and no longer jumps back to the active match while the log streams. Focus moves to the new tab when the active tab disappears, for example after approving the last input.
- feat(panels): Job History tests can be sorted by relevance, failure rate, transitions, or name, and job names use Jenkins' ` » ` separator. Compare always uses the older build as the baseline, and history paused by hiding the panel resumes when it becomes visible again.
- feat(panels): Node Details keeps the last data, marked stale, when a refresh fails, and always refreshes after node actions. Node panels share the same Updated labels.
- feat(panels): Node Capacity opens pools that report problems once and leaves them open after they recover, so polling no longer collapses a pool you are reading.
- feat(nodes): the take-offline prompt explains that running builds continue and shows how many executors are busy.
- ci(.github): pin runners to `ubuntu-24.04` and bump the release workflow actions.

## [1.55.1] - 2026-10-01

### Changed

- perf(src): bundle the extension host with esbuild into `out/extension.js`; `package.json` dependencies stay external and ship in the VSIX `node_modules`.
- perf(src): activation does less up front. Command, task, and panel-launcher services resolve on first use, the first watch and commit-watch polls are delayed, and output channels are created on first write.
- perf(src): Jenkinsfile language providers only register for configured Jenkinsfile patterns instead of whole schemes. Cold-cache secret reads are shared, and commit-watch state skips writes when nothing changed.

## [1.55.0] - 2026-09-27

### Changed

- feat(panels): Build Compare refreshes and swaps builds in place instead of reloading the panel, keeps the last good result when a refresh fails, and remembers collapsed sections. Tests with duplicate suite/class/name identities are flagged as ambiguous.
- feat(panels): Build Details gets a reworked status hero with an awaiting-input banner, a redesigned pipeline section and stage log pane, and improved console output scrolling. Restart from stage now asks for confirmation, and input approve/reject buttons stay disabled until the action finishes.
- feat(panels): Job History splits into builds, outcomes, and tests sections, and the baseline section shows whether the baseline job was chosen by you or picked automatically from the multibranch `main`/`master` branch.
- feat(panels): Node Capacity and Node Details panels get reworked layouts for pools, executors, and utilization. Pools with problems open by default, and running work on busy nodes refreshes with every capacity update.
- feat(tree): list environments at the root instead of under a "Jenkins Instances" node, and add Collapse All to the view title.
- feat(tree): context menus drop the "Jenkins:" prefix (commands now use the `Jenkins` category), destructive environment actions move to their own group, and Open in Jenkins works on environments, folders, views, and queue items.
- feat(tree): section headers keep plain labels with counts in the description; truncated Activity counts show as `N+`.
- feat(tree): build rows show when a build finished, running builds show elapsed time against the estimate (and when they overrun it) instead of a character progress bar, and healthy jobs no longer repeat "Success".
- feat(tree): expanding a build lists its artifacts directly; text artifacts preview on click and artifacts/workspace files use the file icon theme. Builds are listed before the job workspace, with an "Older builds…" link to Job History.
- feat(tree): the view shows the active job filter, the running-jobs badge keeps one meaning, and the banner only appears for watch errors. Empty filter results offer to clear the filter.
- feat(tree): authentication and connection failures mark the environment row, and error rows retry on click. Environment rows show the username.
- feat(tree): awaiting-input builds use orange instead of running blue; approve and reject come first among inline build actions; Clear Branch Filter only appears on filtered multibranch folders.

### Fixed

- fix(tree): Open Job History was missing from job and pipeline context menus.
- fix(tree): multibranch branch jobs in Activity and Pinned showed URL-encoded names (`feature%2Fx`).

## [1.54.2] - 2026-09-27

### Changed

- chore(resources): refresh the extension icon, use an SVG activity bar icon, and add a README hero image.

## [1.54.1] - 2026-09-26

### Fixed

- fix(release): package production dependencies in the VSIX. 1.54.0 failed to activate with `Cannot find module 'redos-detector'`, so no views or commands were registered. Packaging now fails if the VSIX `node_modules` differs from the production dependency tree, and the manifest check rejects extension-host imports of undeclared packages.
- fix(release): remove extraneous packages before packaging. npm 11.6 on Linux installs helpers of skipped wasm32 optional dependencies, which vsce would otherwise ship.

## [1.54.0] - 2026-09-26

### Added

- feat: Job History panel and Build Details failure history with baseline controls, tracking new, continuing, and intermittent test failures without treating gaps as passes.
- feat: page through `allBuilds` for history with bounded requests, cache reporting, and sampling; history work stops while panels are hidden.

### Changed

- refactor(src): split diagnostics parser, current-branch commands, and Build Details panel activation, loading, and message contracts into focused modules.

## [1.53.0] - 2026-09-26

### Added

- feat: commit-aware current-branch status, based on full Git revisions and repository identity in the newest 50 Jenkins builds.
- feat: Open Build for Current Commit and persistent, opt-in commit completion watches that retain their original identity across checkout changes and restarts.
- feat: working-tree and locally known upstream qualifiers, last-pass revision context, and conservative PR merge verification with an explicit unverified fallback.

### Changed

- fix: automatic current-branch diagnostics follow the verified commit build and clear when checkout verification changes.

### Fixed

- fix: handle browser SSO callback failures and prevent stale sign-ins from replacing current authentication.

## [1.52.0] - 2026-09-26

### Added

- feat(buildCompare): render parameter and stage diffs as tables and flag stage status regressions
- feat(buildDetails): label skipped stages "Did not run" and list pending input parameters
- feat(nodeCapacity): add a pool executor capacity bar
- feat(nodeDetails): show human-readable monitor names
- feat: add `npm run preview:webview` to render panels with fixtures and VS Code themes

## [1.51.3] - 2026-09-26

### Fixed

- fix: prevent stale asynchronous results across authentication, caches, polling, pending inputs, drafts, and panel refreshes
- fix: improve Jenkins response handling, console streaming and exports, artifact downloads and previews, and task completion tracking
- fix: correct tree expansion, current-branch actions, job search, node capacity, build comparisons, pipeline logs, and test result presentation
- fix: strengthen Jenkinsfile parsing, completion, validation, build diagnostics, and webview message validation

### Changed

- chore: expand regression coverage and tighten release workflow validation

## [1.51.2] - 2026-08-29

### Fixed

- fix: make console regex safety analysis deterministic across machines while preserving conservative ReDoS protection

## [1.51.1] - 2026-08-29

### Changed

- refactor: streamline diagnostics, Jenkins services, task execution, panel components, and release tooling to improve maintainability and performance

## [1.51.0] - 2026-08-09

### Added

- feat(diagnostics): publish failed Jenkins build locations as local Problems with safe path mappings, configurable parsers, Build Details insights, and clickable console source links

### Tests

- test(diagnostics): cover profile validation, built-in and custom parsing, worker isolation, scoped bindings, path resolution, bounded scanning, aggregation, ownership, panel contracts, and console link rendering

## [1.50.0] - 2026-07-26

### Added

- feat(tasks): run Jenkins tasks through the full queue and build lifecycle with console streaming, pending inputs, restarts, and replay handling

### Fixed

- fix: harden task-related URL and identifier handling, artifact paths, response parsing, typechecking, and release validation

### Tests

- test: expand unit and integration coverage for queued Jenkins task execution

## [1.49.1] - 2026-07-26

### Fixed

- fix: harden Jenkins URL handling, changeset deduplication, stale test refreshes, tree restoration, reveal retries, console output, and persisted panel state
- fix: keep VS Code API types aligned with the extension's minimum supported VS Code version

### Changed

- refactor: consolidate Jenkins clients, caching, build actions, configuration, tree, current-branch, validation, and panel architecture
- refactor: share UI primitives across Build Compare, Build Details, Node Capacity, and Node Details while reducing redundant data loading and workspace scans
- chore: upgrade React, TypeScript, Biome, Vite, Tailwind, Radix, and related tooling
- chore: preserve dynamically dispatched runtime interfaces for Fallow and clean up unused webview primitives
- chore: make VSIX packaging independent of optional development dependency tree reporting

### Tests

- test: expand unit coverage and panel validation documentation

## [1.49.0] - 2026-07-12

### Added

- feat: enhance current-branch workflows and build, compare, node, and tree interactions

### Fixed

- fix: harden Jenkins requests, authentication, replay, console streaming, artifact, and validation flows
- fix: prevent stale state across panels, polling, tree refreshes, and persisted settings

### Changed

- refactor: consolidate shared services, panel state, storage, and UI helpers
- chore: upgrade Fallow to 3.3.0 and align its audit configuration

### Tests

- test: expand Vitest coverage, VS Code integration smoke tests, and release safeguards

## [1.48.2] - 2026-06-12

### Fixed

- fix: stabilize watch, pending-input, queue, tree expansion, and refresh invalidation behavior
- fix: prevent stale build details, node details, workflow polling, and panel state updates
- fix: harden Jenkins URL handling, replay parsing, crumb fetching, and cached job invalidation
- fix: preserve sensitive parameter masking and accept documented task parameter array values
- fix: enforce artifact preview cache limits and response size caps
- fix: improve changeset deduping, executor filtering, progress values, and restored log targets
- fix: guard credential storage rollback, remote config changes, and repository link mutations
- fix: pin release workflow actions to immutable commit SHAs

### Changed

- refactor: rebuild build and node detail panel layouts
- refactor: internalize unused helpers and remove dead exports
- chore: add audit and runtime interface contracts

### Tests

- test: add queue poller, SSO refresh retry, watch polling, Jenkinsfile parsing, and shared helper regression coverage

## [1.48.1] - 2026-05-30

### Fixed

- fix: reset Jenkins crumb retry state after crumb fetch errors
- fix: prevent stale build details, stage log, node details, and webview state updates
- fix: improve pending-input, watch, refresh, and queue update handling
- fix: harden Jenkins Browser SSO callback validation and webview nonce generation
- fix: preserve scoped job, preset secret, artifact preview, and workspace path behavior
- fix: improve Jenkinsfile parsing, validation, hover links, and parameter handling
- fix: correct panel loading, badges, summaries, checkbox, skeleton, and empty-state UI

### Changed

- refactor: consolidate shared panel, tree, build, formatter, and Jenkins helper modules
- chore: require Node 24 or newer in package engine fields

### Tests

- test: add package manifest validation and container regression coverage
- test: remove compiled-output node tests

## [1.48.0] - 2026-05-03

### Added

- feat: add pipeline node log selection and export in build details

### Changed

- refactor: consolidate duplicate helpers across panels and services

## [1.47.0] - 2026-05-03

### Added

- feat: add node capacity panel and queued-work insights

## [1.46.0] - 2026-05-03

### Added

- feat: add browser SSO sign-in and reauth flow

## [1.45.0] - 2026-05-01

### Added

- feat: add activity groups to environment tree

### Fixed

- fix: include crumb cookie in Jenkins POST headers

### Changed

- refactor: split Jenkins tree loading into handler modules
- refactor: split JenkinsBuildsApi into focused client classes
- refactor: split build details view-model into helper modules
- refactor: extract build details test-results into modules
- refactor: split build handlers into focused command modules

## [1.44.0] - 2026-04-15

### Added

- feat: add build compare panel for completed builds

## [1.43.0] - 2026-04-15

### Added

- feat: add build coverage summary and coverage decorations

## [1.42.0] - 2026-04-14

### Added

- feat: add workspace browsing and file preview

## [1.41.0] - 2026-04-14

### Added

- feat: add build details pipeline graph view

## [1.40.0] - 2026-04-13

### Added

- feat: add build details test results tab and source navigation

## [1.39.0] - 2026-04-12

### Added

- feat: add Jenkinsfile step intelligence

### Documentation

- docs: update feature list and development notes

## [1.38.0] - 2026-04-12

### Added

- feat: add editable replay drafts for Jenkins builds

### Changed

- chore: ignore .pi/settings.json

## [1.37.0] - 2026-04-05

### Added

- feat: add PR-aware current-branch target resolution

## [1.36.0] - 2026-03-23

### Added

- feat: add missing-pins cleanup and canonical pin matching

## [1.35.0] - 2026-03-21

### Added

- feat: add current-branch Jenkins workflow with shared status refresh

### Changed

- refactor: extract request lifecycle and tree state helpers

## [1.34.2] - 2026-03-19

### Fixed

- refactor: split tree children cache/mapping modules for maintainability

### Documentation

- docs: clarify first-run Jenkins welcome prompt

## [1.34.1] - 2026-03-14

### Fixed

- fix: surface Jenkinsfile validation request failures

### Documentation

- docs: document curated Jenkins views and node actions

### Changed

- chore: format ui, tree, and command runtime source files

## [1.34.0] - 2026-03-13

### Added

- feat: add curated Jenkins views and scope-aware tree caching
- feat: add advanced build parameters with reusable presets
- feat: add multibranch scan command to trigger repository indexing
- feat: add pipeline restart-from-stage flow in build details

### Fixed

- fix: respect auto-validation toggle and state tracking

### Changed

- refactor: split extension startup into container-driven runtime modules
- refactor: split data service and build details into focused modules

## [1.33.0] - 2026-02-16

### Added

- feat: add Jenkins new item workflow for jobs and pipelines

### Fixed

- fix: stabilize panel loading state and refresh webview skeletons
- fix: harden Jenkins redirect handling and external URL opens

### Changed

- refactor: centralize scoped job store updates
- refactor: extract scoped job store and normalize duration formatting

## [1.32.0] - 2026-02-12

### Added

- feat: refactor and compact build and node detail webviews

## [1.31.0] - 2026-02-09

### Added

- feat: migrate build/node webviews to Vite ESM bundles

## [1.30.0] - 2026-02-03

### Added

- feat: migrate webview UI primitives to Radix and cva
- feat: adopt Radix collapsible for richer panel toggles

## [1.29.0] - 2026-02-02

### Added

- feat: preserve tree expansion state during refresh

## [1.28.0] - 2026-02-02

### Added

- feat: add node offline/online actions and agent launch flow

## [1.27.0] - 2026-02-02

### Added

- feat: restore build and node detail panels on reload

## [1.26.1] - 2026-02-01

### Changed

- refactor: refresh webview styling and layout polish
- refactor: refine panel theming tokens and surface styles

## [1.26.0] - 2026-02-01

### Added

- feat: improve build details controls with clear aria labels
- feat: add step toggle for parallel pipeline branches
- feat: add Jenkins task provider for Run Task integration
- feat: add deep link handling for build and job URLs
- feat: surface tree summary badges for running, queue, and watch errors

### Fixed

- fix: clarify artifact labels and tooltips in build failures
- fix: make console output height adapt to viewport
- fix: make tabs list scrollable without wrapping
- fix: scroll console output without jumping the whole page

### Changed

- refactor: centralize label parsing for nodes and tree items

## [1.25.0] - 2026-01-27

### Added

- feat: surface multibranch filters in folder labels
- feat: enhance node details with executor timing and offline hints

## [1.24.2] - 2026-01-26

### Changed

- refactor: use text labels for job status badges

## [1.24.1] - 2026-01-25

### Fixed

- fix: align replay and rebuild endpoints with plugin expectations

### Documentation

- docs: document Jenkinsfile validation and job management commands

## [1.24.0] - 2026-01-25

### Added

- feat: surface validation status in Jenkinsfile CodeLens

## [1.23.0] - 2026-01-25

### Added

- feat: add Jenkinsfile validation workflow and editor integration

## [1.22.0] - 2026-01-24

### Added

- feat: improve loading UX for the build details webview

## [1.21.0] - 2026-01-23

### Added

- feat: refresh build and node details webview layouts

## [1.20.0] - 2026-01-23

### Added

- feat: polish tree placeholders, tooltips, and artifact icons

## [1.19.0] - 2026-01-21

### Added

- feat: add job lifecycle commands and metadata handling

## [1.18.0] - 2026-01-21

### Added

- feat: refresh webview design tokens and component styling

## [1.17.0] - 2026-01-21

### Added

- feat: add editable job config drafts with safe submit flow

## [1.16.0] - 2026-01-19

### Added

- feat: add node details panel with webview and data service

## [1.15.0] - 2026-01-18

### Added

- feat: add job config preview and shared text preview flow
- feat: add build log preview command in tree view

## [1.14.0] - 2026-01-17

### Added

- feat: add configurable artifact preview caching

## [1.13.0] - 2026-01-16

### Added

- feat: add in-memory artifact previews with size limits

### Changed

- refactor: standardize command titles for Jenkins actions

## [1.12.1] - 2026-01-15

### Fixed

- fix: swap environment item actions and placement

### Changed

- chore: regroup tree item actions for clearer context menus

## [1.12.0] - 2026-01-15

### Added

- feat: add job filter picker and toolbar state toggle
- feat: add terminal icon for build details panel

## [1.11.0] - 2026-01-14

### Added

- feat: add scroll-to-top control for build details

### Fixed

- fix: prevent switch thumb from catching pointer events

## [1.10.1] - 2026-01-12

### Changed

- refactor: drop unused settings environment section

## [1.10.0] - 2026-01-12

### Added

- feat: add console search button with focus shortcut for build details
- feat: show pipeline stage loading feedback in build details
- feat: show empty state for build failure insights
- feat: tailor build insights titles for failures vs non-failures

### Changed

- refactor: modularize build failure insights cards
- chore: reflow build failure insights markup for consistency

## [1.9.0] - 2026-01-08

### Added

- feat: add pending input approvals and build queue awareness

## [1.8.0] - 2026-01-07

### Added

- feat: enrich build details with optional test case logs

## [1.7.0] - 2026-01-07

### Added

- feat: add console search and export for build details
- feat: add progressive HTML console streaming to build details
- feat: refresh build details UI with reusable components

### Changed

- refactor: split build details webview into focused modules

### Documentation

- docs: add CI and release workflow badges

## [1.6.0] - 2026-01-06

### Added

- feat: improve parameterized build triggering and fallback

## [1.5.0] - 2026-01-06

### Added

- feat: move build details webview to React with bundled assets
- feat: add artifact preview/download and richer build artifact flows

### Changed

- refactor: extract build details panel state and callbacks

## [1.4.0] - 2026-01-05

### Added

- feat: open Jenkins node links from the tree

## [1.3.1] - 2026-01-05

### Changed

- chore: refresh activity bar icon

## [1.3.0] - 2026-01-05

### Added

- feat: add pinning for jobs and pipelines in the tree
- feat: surface build progress using estimated duration
- feat: add configurable build tooltips with richer Jenkins data

## [1.2.0] - 2026-01-05

### Added

- feat: enhance Jenkins Workbench commands and UI
- feat: add duration and executor details to Jenkins types and formatting
- feat: enhance job and pipeline item formatting

## [1.1.0] - 2026-01-05

### Added

- feat: enhance authentication methods and improve security features

## [1.0.0] - 2026-01-04

### Added

- Activity Bar container with dedicated Jenkins Workbench view
- Support for multiple Jenkins environments (workspace and global scope)
- Browse folders, multibranch pipelines, jobs, builds, and nodes
- Global "Go to Job..." search across all configured environments
- View-level filters for failing and running jobs
- Per-multibranch branch filtering
- Trigger, stop, replay, and rebuild builds from the tree view
- Open jobs, pipelines, or builds directly in Jenkins
- Parameter prompts for parameterized builds
- Build details panel with console log streaming
- Watch jobs for status change notifications
- Build queue visibility and queue item cancellation
- Cached API responses with configurable TTL
- Basic Auth support with username and API token
- CSRF crumb handling for secured Jenkins instances
- Secure credential storage via VS Code SecretStorage

### Security

- API tokens stored in VS Code SecretStorage (never in plain text)
- Credentials transmitted only via HTTPS when configured
