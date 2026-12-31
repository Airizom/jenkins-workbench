# Jenkins Workbench

[![Visual Studio Marketplace Version](https://vsmarketplacebadges.dev/version-short/airizom.jenkins-workbench.svg?label=VS%20Marketplace&style=flat-square)](https://marketplace.visualstudio.com/items?itemName=airizom.jenkins-workbench)
[![Visual Studio Marketplace Installs](https://vsmarketplacebadges.dev/installs-short/airizom.jenkins-workbench.svg?style=flat-square)](https://marketplace.visualstudio.com/items?itemName=airizom.jenkins-workbench)
[![Open VSX Version](https://img.shields.io/open-vsx/v/airizom/jenkins-workbench?style=flat-square&label=Open%20VSX)](https://open-vsx.org/extension/airizom/jenkins-workbench)
[![Open VSX Downloads](https://img.shields.io/open-vsx/dt/airizom/jenkins-workbench?style=flat-square&label=downloads)](https://open-vsx.org/extension/airizom/jenkins-workbench)
[![CI](https://img.shields.io/github/actions/workflow/status/Airizom/jenkins-workbench/ci.yml?branch=main&event=push&style=flat-square&label=CI)](https://github.com/Airizom/jenkins-workbench/actions/workflows/ci.yml?query=branch%3Amain)
[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg?style=flat-square)](LICENSE)

Browse Jenkins jobs, run builds, and trace failures to your source code in VS Code.

[Visual Studio Marketplace](https://marketplace.visualstudio.com/items?itemName=airizom.jenkins-workbench) · [Open VSX](https://open-vsx.org/extension/airizom/jenkins-workbench) · [Changelog](CHANGELOG.md) · [Report an issue](https://github.com/Airizom/jenkins-workbench/issues)

![Jenkins Workbench in VS Code: the Jenkins sidebar lists jobs awaiting input, failing, unstable, and running, next to Build Details for a failed branch build with its stages, failure history, test results, coverage, a TypeScript diagnostic, and the changelog. The status bar shows the failed build for the checked-out branch.](docs/images/hero.png)

**Contents**

[Quick Start](#quick-start) · [Features](#features) · [Common Workflows](#common-workflows) · [Sharing Environments](#sharing-environments) · [Open and Share Builds](#open-and-share-builds) · [Tasks](#tasks) · [Requirements](#requirements) · [Extension Settings](#extension-settings) · [Commands](#commands) · [Security](#security) · [Troubleshooting](#troubleshooting) · [Contributing](#contributing)

## Quick Start

Install **Jenkins Workbench** in VS Code 1.85 or later. If your team already [shares an environment](#sharing-environments), run **Jenkins: Sign In to Environment**, and skip to step 7. Otherwise, have your Jenkins URL and sign-in details ready.

1. Open the Jenkins sidebar and click **+** or run **Jenkins: Add Environment** from the Command Palette.
2. Choose **Workspace** for the current workspace or **Global** for all workspaces. Global environments can [sync across machines](#settings-sync).
3. Enter your Jenkins base URL, including any path prefix (for example, `https://ci.example.com/jenkins/`). Optionally give it a display name.
4. For HTTPS, keep **Verify certificates (recommended)** enabled. For a private certificate, see [TLS Certificate Errors](#tls-certificate-errors).
5. Choose **Basic** for a username and Jenkins API token, or **Browser SSO** to sign in through your browser. Workbench also supports **Bearer token**, **Cookie header**, **Custom headers (JSON)**, and **None** for anonymous access.
6. After saving, choose **Test Connection**. If a check fails, [Environment Diagnostics](#environment-diagnostics) helps you fix the saved connection.
7. Run **Jenkins: View Build Details** and choose a job and build to view its console, stages, and test results. You can also browse **Jobs** in the sidebar.

**Jenkinsfile privacy** — [Automatic validation](#jenkinsfile-validation) can send unsaved edits to Jenkins. To disable the linter, set `jenkinsWorkbench.jenkinsfileValidation.enabled` to `false` before opening a Jenkinsfile.

## Using the Command Palette

Press **F1** or **Ctrl+Shift+P** (**Cmd+Shift+P** on macOS), type `Jenkins:`, and choose a command. You can leave the Jenkins sidebar closed. Type part of a job, folder, branch, or environment name to narrow the results. Use the arrow keys and **Enter** to choose a row. In a checklist, move focus to the list with **Down**, toggle each row with **Space**, then press **Enter**. Use the **Back** button to change a target or **Escape** to cancel selection.

| To do this with the keyboard | Choose these steps after opening the palette |
|---|---|
| Start a parameterized build | **Trigger Build** → job → manual entry or a saved preset → supply values → **Trigger** |
| Find builds for a commit | **Find Build by Git Commit** → choose a local commit or enter a SHA → choose a job, multibranch pipeline, or environment → select a result and action |
| Open a historical run | **View Build Details** → job → **Enter Build Number…** → type the number and press **Enter** |
| Compare two runs | **Compare With Build** → select a job and target (or use Build Details) → choose a suggestion, enter `#425`, or paste a build URL |
| Stop a build | **Abort/Stop Build** → check running builds → review the environment, job and build numbers → confirm |
| Inspect an artifact | **Preview Artifact** → job → build → search by filename or relative path |

**Check the target before accepting.** An active panel, visible tree selection, linked Git branch, or pinned job can help you find it. A read-only command such as **Copy Workbench Link** can use the active build directly. Commands launched from a specific tree row or panel keep that target. For a job without parameters, accepting it in **Trigger Build** starts the build.

Search starts with up to 2,000 jobs per environment. Choose **Load More Jobs…** to extend it. **Load More Builds…** searches older history in pages up to 500 summaries. Enter a build number to go further. If the running-work list is incomplete, choose **Find running builds by job…**. For a suspended run outside that job’s latest 100 builds, choose **Enter Build Number…** and confirm the matching run. Use **Sign In to Environment** for a disconnected shared environment or **Test Connection / Environment Diagnostics** to investigate access failures. Other available environments remain searchable.

## Features

- **Find jobs** across Jenkins servers with **Go to Job...**. Browse folders and Jenkins views, pin jobs, or use Activity to find jobs awaiting input, failing, unstable, or running.
- **Run and monitor builds** with [parameter presets](#parameter-presets-and-secrets), [VS Code tasks](#tasks), [job watches](#watch-jobs), and notifications for individual runs.
- **Investigate failures** in [Build Details](#build-details-panel). Stream logs, compare runs, inspect [test history](#cross-build-failure-history), and jump from [diagnostics](#build-diagnostics) to local source. View Jenkins Coverage plugin results and highlight changed lines.
- **Inspect files** with text and image previews, [artifact downloads](#artifact-downloads), and [workspace browsing](#workspace-browsing) for classic jobs.
- **Work from Git** with [build search by commit](#find-build-by-git-commit), [current-branch status](#current-branch-workflow), exact-commit notifications, and [replay from a local Jenkinsfile](#replay-with-a-local-jenkinsfile).
- **Manage Jenkins** with [job configuration](#job-management-and-configuration), [multibranch scans](#multibranch-scans), and [agent controls](#node-administration). Node Capacity shows executor utilization, queue pressure, offline agents, and label bottlenecks.

![Node Capacity panel showing queued and stuck work, saturated label pools, and busy, idle, and offline executors across agents.](docs/images/capacity.png)

## Common Workflows

### Browse and Navigate

Each job shows its 20 most recent builds. Select **Load 20 more builds** to extend the list up to 500. Workbench remembers how many builds to show until the window reloads. For older runs, use [Open Build by Number...](#open-and-share-builds).

Use the view header to filter jobs by status. **Jobs** shows the active filter and the number of matching jobs at that level. Expand folders to see matches inside them. Choose **Show All Jobs** on the Jobs row to clear the status filter. Right-click a multibranch folder to filter its branches. A banner warns when Workbench cannot check watched jobs.

### Current Branch Workflow

Run **Jenkins: Link Current Repository to Multibranch Pipeline**. The link follows the checkout path across workspaces on this machine. When the GitHub Pull Requests extension identifies an active PR, Workbench prefers its job, such as `PR-123`.

Use **Jenkins: Current Branch Actions** to open the job, trigger a build, inspect the latest run, or relink. The status bar shows whether Jenkins tested the checked-out commit and flags local changes. **Notify When Current Commit Finishes** follows that commit across branch switches and restarts. See [commit-aware status](#commit-aware-status) for verification and search limits.

### Find Build by Git Commit

Run **Jenkins: Find Build by Git Commit** and enter a full or abbreviated SHA (7–64 hexadecimal characters, case-insensitive). In a trusted workspace with an active repository, you can pick HEAD or one of up to 20 recent local commits. Choose a job or branch, a multibranch pipeline, or a Jenkins environment. Workbench suggests the linked pipeline and the resolved current branch or pull request when available.

Matches appear as Jenkins returns pages of history. Each row identifies the environment, job, build number, result or running state, and available branch, timestamp and revision information. Select a build to **View Build Details**, **Preview Log**, **Open in Jenkins**, or **Copy Jenkins Link**. Choose **Stop Search and Keep Results** to inspect the matches so far, or press **Escape** to dismiss the search.

| Evidence | What it tells you |
|---|---|
| Verified checkout | Jenkins identifies the repository and the exact revision checked out. |
| Pull request source | The SHA belongs to the proposed change. A verified row also shows the tested SHA if it differs. |
| Tested merge | Jenkins checked out a merge incorporating the pull request. The checkout corroborates the merge revision. |
| Changelog only | Jenkins lists this commit among the changes. A later revision may have been tested. |
| Unverified or ambiguous | Jenkins supplied a matching hash but insufficient or conflicting evidence. Check the repository and full SHA before relying on the result. |

Workbench compares full revision IDs from Jenkins with the prefix you entered. If a prefix matches several SHAs or the same SHA appears in several repositories, compare the results or narrow the search. A local repository match affects ordering and does not exclude other repositories.

Search reads build summaries, checkout metadata and changelog IDs in pages of up to 100 builds. It skips full build details and console logs. It inspects up to 10 changelog sets with up to 100 entries each. **Incomplete** means a [search limit](#git-commit-search), missing evidence, an access problem, or an inconsistent history page may have hidden matches. A search covers only builds Jenkins retains and lets you read.

### Job Management and Configuration

Use **New Item** at the environment root or in a regular folder to create a Freestyle job, Pipeline, Folder, or Multibranch Pipeline. For a multibranch project, select a Git remote or enter its URL and optionally specify a credentials ID and Jenkinsfile path. Workbench starts the first scan and offers to link the repository.

Right-click a job and choose **Manage Job** to view or update its configuration, copy, rename, disable, enable, or delete it. Choose **Pin Job** from the main context menu to keep it in **Pinned**. **Update Job Config** opens a draft and diff of `config.xml` for review, XML diagnostics, and confirmation. See [Job Actions](#job-actions).

### Node Administration

Use a node's context menu or **Actions…** in Node Details to inspect agent logs, edit labels, manage availability, launch or disconnect agents, and copy or delete permanent agents. Choose **Create Node...** from the Nodes group or Command Palette to create a permanent inbound agent. See [Nodes](#nodes) for permissions and limitations.

### Build Management

Right-click a build for **Copy Link**, **Replay and Rebuild**, and **Manage Build**.

Choose **Trigger Build** on a job. Parameterized jobs support strings, booleans, choices, passwords, credentials, runs, files, text, and multiple selections. Save recurring values as [parameter presets](#parameter-presets-and-secrets).

After a trigger, rebuild, replay, or restart, the start notification offers **View Build Details**, **Preview Log**, and **Notify When Finished**. The preview updates until completion. To disable these prompts, set `jenkinsWorkbench.followTriggeredBuilds` to `false`.

For a pending Pipeline input, run **Approve Input** or **Reject Input**, choose the build, and review the input before proceeding. Multiline text and multiple selections are supported. Workbench opens the Jenkins input page for file, run, or plugin parameters when Jenkins provides too little information to render them locally.

#### Parameter Presets and Secrets

- Presets are stored per job and per environment scope (workspace/global).
- Secret-like parameters are **not** persisted by default.
- You can explicitly opt in to save individual secret values in VS Code `SecretStorage`.
- File parameter presets store local file path references, not file contents.

### Build Queue

Expand the queue to see pending items and automatic updates. Choose **Cancel Queue Item** to remove queued work, or **Follow Queue Item** to track its build when it starts. For an existing run, choose **Follow This Build** in the tree or Build Details. See [managing followed builds](#followed-builds).

### Watch Jobs

Choose **Watch Job** to monitor a job across runs. Expand **Watched** under an environment to see its watch count and jobs independently of **Pinned**. Rows show folder or branch context, build status, running and pending-input indicators, and **Muted** or **Custom notifications** when applicable. Hover for notification details. Expand an available job to inspect builds and use the usual build actions.

Right-click one or more watched jobs and choose **Configure Watch Notifications...** or **Unwatch Job**. Both commands also work from the Command Palette. See [watch notifications](#watch-notifications) for presets, mutes and result transitions. A job that returns HTTP 404 stays **Unavailable** with its preferences intact. Workbench retries at increasing intervals, up to every eighth [poll](#polling-and-refresh), until access returns or you unwatch it.

### Build Details Panel

Select a build in the Jenkins tree or run **Jenkins: View Build Details**. Start in **Overview** for progress, failure insights, tests, coverage, the trigger summary and [related builds](#related-builds). Use the previews to open **Changes** or **Artifacts** when available. Each tab remembers its scroll position.

#### Inspect a run

| Question | Where to look |
|----------|---------------|
| Which run am I viewing? | Check **Details** for the environment, full job path, build number, display name, description, retention status, queue ID and Jenkins URL. |
| Why did it start? | **Details** lists the causes Jenkins recorded, including who started a manual build. The *culprits* list identifies contributors associated with changes. Follow an upstream or original build link when Jenkins identifies the source of a trigger, rebuild, replay or restart. |
| Which inputs did it use? | Expand **Build Parameters** in **Details** to search the recorded names and visible values, expand multiline text or copy an individual value. An empty string and an unavailable value have different labels. See [parameter masking](#build-tooltips). |
| How long did it take? | **Details** separates time waiting in the queue from execution time. Check the timestamps, elapsed time and Jenkins estimates to see whether a running build is taking longer than expected. |
| Where did it run? | **Details** shows reported agents, executors, labels and workspace paths. Pipeline stages can run on different agents. Open **Node Details** or **Node Capacity** to inspect current conditions. [Workspace browsing](#workspace-browsing) shows the classic job's current files. |
| How do I find another run? | Use **Details** to open the previous, next, latest, last successful or last failed build of the same job. These links follow Jenkins references across gaps in build numbers. **Back** and **Forward** revisit runs and their selected tabs in this panel session. |

**Changes** separates the revisions Jenkins checked out from the commits in the changelog. A changelog entry alone cannot establish what Jenkins built. Review the repository, sanitized remote, ref and SHA for each reported checkout. For a pull request, Workbench distinguishes the source revision from a tested merge when Jenkins supplies enough evidence. Search the available changes by author, message or SHA, then expand a commit to inspect its full message and reported files. Use **Refresh changes** to check for later checkouts while a Pipeline runs.

Copy a SHA or open a commit on a supported repository host. Local Git actions show up to 50 commits starting at the selected revision, its changed files or its diff against the first parent. Compare the build revision with the workspace's `HEAD` to see committed changes only.

Local inspection requires a trusted workspace, VS Code's Git integration, a matching remote and Git with `--no-lazy-fetch` support. All required Git objects must already be available locally. Workbench limits output to 4 MB and never fetches objects or changes your checkout.

**Artifacts** lets you browse by folder or switch to a flat list. Search by name or relative path, copy a path or Jenkins URL, preview a file, or select several files to download together. Batch downloads skip conflicting paths, including names that differ only by case. Use **Download All Artifacts as ZIP** for the entire archive. [Downloads](#artifact-downloads) require a file-based workspace folder. Previews work without one.

Available fields vary by job type, Jenkins version, plugins and permissions. For example, Jenkins may discard queue records or omit historical executor numbers and file sizes. Counts reflect the entries Jenkins returned. Workbench flags known incomplete results. Optional data loads on demand, so you can keep inspecting the run if a section fails.

#### Actions for the displayed build

Open **Actions…** in the header to work with the displayed build, including one opened from a notification, shared link, Job History, or related build. The menu updates when a running build finishes. Opening it makes no Jenkins requests.

- **Abort/Stop Build** asks for confirmation. For a stuck Pipeline, **Terminate Build** and **Kill Build** check that the Pipeline is still running. Kill can skip cleanup and always requires confirmation.
- **Rebuild** uses the Jenkins Rebuild plugin. **Rebuild with Changes…** opens the job’s parameter editor with values from this build. Re-enter passwords and choose files again. This action uses `buildWithParameters` and works without the Rebuild plugin. For a job without parameters, you can switch to Rebuild.
- **Replay Build** opens an editable Pipeline draft. **Quick Replay Build** reuses the script unchanged. **Replay with Local Jenkinsfile** uses the displayed run and your current workspace file, including unsaved edits. Replay depends on Jenkins support and permissions.
- For a completed build, choose **Compare with Previous Build**, **Compare with Last Successful Build**, or **Compare With Build…** to [pick an earlier baseline](#compare-builds). The displayed run stays selected as the target.
- **Open Job History** opens the owning job. **Reveal Job in Jenkins Tree** and **Reveal Build in Jenkins Tree** keep your filters in place. If a build falls outside the latest 500 runs, Workbench selects its job and explains why. If a filter hides the job, adjust the filter and try again.
- Keep the build forever or release it, edit its display name or description, or delete a completed build.

Inspect Pipeline stages as they load, restart eligible stages of failed or unstable Declarative runs, and review test results after completion. The live console supports auto-scroll, search, export, and [links to source](#build-diagnostics).

#### Compare Builds

Build Compare shows what changed from the **baseline** to the **target**. Review parameters, commits, stage timings, and test results, then jump to the first difference in the console logs. For example, to investigate when a stage slowed down, keep the failed run as the target and try progressively older baselines in **Actions… → Change Baseline…**.

If either build has a [protected parameter](#build-tooltips), Build Compare masks both values and labels the pair **Not compared**. This applies even when both replacements look identical. The pair counts toward neither changes nor matches. A confirmed addition or removal still shows **Added** or **Removed** with the protected value masked. Comparisons across jobs or branches check each job’s own definitions.

- From the Command Palette, run **Jenkins: Compare With Build**. Choose a job and completed target or use the active Build Details run. In either build picker, choose a row, **Enter Build Number…** (`425` or `#425`), or **Paste Build URL…**.
- From Build Details or a completed tree row, choose **Compare With Build…** to go directly to baseline selection. Filter by number, display name, or result. Use **Load More Builds…** for older results, Back to revisit a choice, or Escape to cancel.
- In the Jenkins tree, Ctrl-click (Cmd-click on macOS) two completed runs of the same job and choose **Compare Selected Builds**. The lower build number becomes the baseline regardless of selection order.

**Previous completed** means the highest earlier completed build number, skipping gaps and running builds. **Last successful (stable)** requires `SUCCESS`. **Last failed** requires `FAILURE`. An `UNSTABLE` run can be the previous completed build or a manually selected baseline. When one build matches several suggestions, its row lists all the reasons.

Automatic history discovery searches up to the latest **500 summaries** in pages of 100. For older targets, Jenkins may also supply a direct reference to the previous run. Enter a number or paste a URL to reach any accessible older build without paging through intervening history. Classic URLs, build subpages, view links, Blue Ocean builds, supported Jenkins permalinks, and Workbench build links all resolve within the selected environment and job. A pasted permalink uses Jenkins' current interpretation of that alias, then pins the numbered run. A baseline must precede the target.

In **Actions…**, change either side, use the previous or last successful shortcut, open either run in Build Details, or [copy a comparison link](#comparison-links). Changing the target keeps an eligible baseline and prompts for another when needed. Cancelling or failing to load a replacement leaves the current comparison available. **Swap sides** explicitly reverses the displayed differences.

##### Git changes between builds

**Source Changes** compares the two revisions Jenkins checked out. For example, comparing builds #425 and #428 includes commits introduced through #426 and #427. **Jenkins Changelog** keeps the separate lists Jenkins recorded for #425 and #428. Those lists can omit intermediate commits.

Open the matching local repository in a trusted workspace. Workbench starts the comparison automatically for one matching checkout. Choose a repository when several match, then choose a local checkout if you have multiple clones. Each repository needs a full, unambiguous checkout SHA on both builds. For pull requests that tested a merge, Workbench uses the tested merge commit and identifies the source SHA separately when available.

- **Commits** shows commits reachable from the target and absent from the baseline (`baseline..target`), including merge commits. Search by author, message or SHA. Expand a commit to read its message, copy its SHA, or open it on GitHub.com, GitLab.com or Bitbucket.org.
- **Changed Files** compares the exact trees at the two revisions. Search either path of a rename, filter by status, switch between a list and folders, or copy a relative path. Select a file to open a read-only VS Code diff with the baseline on the left. An added or deleted file has a blank side. Binary files show sizes and blob IDs. Line totals exclude binary files.
- When the baseline is **not an ancestor** of the target, files can also reflect changes made only on the baseline branch. A file can differ even if the commit list is empty. **Swap sides** reverses the tree comparison and recalculates which commits are unique to the new target.

Workbench uses VS Code’s selected Git executable and local objects only. It disables lazy fetching, external diff programs and text conversion. It leaves the checkout, branches, index and working files untouched. File contents load only when you open a diff. The comparison displays up to 500 commits and 5,000 files. Search covers the displayed data. Git output is limited to 4 MiB per command, with 15 seconds per command and 45 seconds per comparison. Text diffs allow 2 MiB per side. Large comparisons can have incomplete rename detection or unavailable statistics.

![Build Compare panel contrasting two branch builds: one new test failure, one still failing, three added tests, commits, a regressed stage, and a diverging console.](docs/images/compare.png)

#### Related Builds

In the Overview tab, **Related Builds** shows upstream builds immediately. Expand **Downstream builds** to search for running or completed builds triggered by this build. **Refresh** repeats the search. Results do not poll automatically.

Downstream discovery checks configured downstream jobs first, then other accessible jobs, matching their structured upstream causes. By default it checks up to 50 jobs and 100 recent builds per job. All discovery and history requests share a 100-request budget, four concurrent requests, and a 30-second deadline. Search limits and access failures are shown alongside any matches; an empty result does not prove that no downstream builds exist. Queued work remains in the queue view. Collapsing the section, hiding the panel, or navigating away cancels discovery. Use Refresh to check for newly started builds.

### Cross-Build Failure History

![Job History panel for a branch: an automatically detected main baseline, build success rate, and per-test failure rates with new and still-failing labels.](docs/images/history.png)

Open **Jenkins: Open Job History** from the Command Palette or a job/branch context menu. A multibranch parent prompts for a branch. Choose 10, 20 (default), or 50 completed builds. In **Builds & Tests**, search tests or select a build to inspect its baseline evidence. Switch to [**Stages**](#pipeline-stage-history) to trace failures and slowdowns across runs.

Build and test outcome links open Build Details. Comparing two rows uses the lower build number as the baseline. **Compare with baseline** uses the selected build as the target.

For a verified sibling branch or a custom baseline job, use **Actions… → Open Job History** to change the selection. Refresh, Swap sides, and both Open Details actions remain available. Editing and sharing a pair directly in Build Compare requires two runs of the same job.

Build Details loads history separately when a visible, completed build has failing tests. Jenkins-reported failure age appears immediately in test rows. Expand **Failure history** for filters and baseline controls, or a test row's history for individual outcomes.

- **New** and **continuing** failures use valid Jenkins `age`/`failedSince` metadata first, then adjacent sampled observations. Without reliable onset evidence, the label is **First observed failure**.
- **Intermittent** requires at least two pass/fail transitions in one contiguous sequence. Missing reports, missing tests, skipped outcomes, and duplicate test identities break that sequence. It describes observed outcomes, not a proven cause.
- Baseline detection prefers a sibling `main`, then `master`, in a verified multibranch project. **Select baseline** saves an override for that project or standalone job in its environment's scope; **Reset baseline** restores detection. The baseline build must have completed before the inspected build started. A matching failing test does not prove an identical error or root cause.
- Job success rate is `SUCCESS / (SUCCESS + UNSTABLE + FAILURE)`. Duration values and the median use those same results. Aborted and not-built runs appear separately. Test failure rate is `failed / (passed + failed)`; skipped and unavailable observations do not count as passes.

History lookup stops after 500 build summaries per job. The panel shows sample sizes, unavailable reports, and lookup truncation. Build lists, test reports, and workflows share a limit of three concurrent history requests per environment. Workbench caches eligible reports and workflows in memory for up to five minutes. Hiding the panel stops collection. **Refresh history** reloads the selected window.

Large suites use a bounded active sample of 50,000 observations, divided across the chosen window, and at most 5,000 distinct displayed tests. Failing cases take priority within each report. The panel discloses truncation and treats omitted observations as unavailable.

#### Pipeline Stage History

In **Job History → Stages**, read down a column to trace one stage across builds, newest first. Search by stage name or combine **Failures** and **Slowdowns** to find stages with both problems. Use the arrow keys to move between cells. Hover or focus a cell for timing and status details.

Select a build number to open Build Details, or a linked cell to open that stage’s log in **Pipeline**. Log links require Jenkins to confirm the build’s queue ID or, when unavailable, its start timestamp. To compare two runs, check both rows and choose **Compare**. The older run becomes the baseline.

- **Failure rate** divides failures by all unambiguous completed successes, failures, and unstable outcomes for that stage. The median uses valid durations from those observations.
- **Intermittent** requires two or more changes between success and failure in an uninterrupted sequence, such as success → failure → success. Any other outcome breaks the sequence.
- **Slowdowns** use the median of at least three earlier eligible durations in the selected window. The current duration must exceed that median by at least 15 seconds and 10%. A zero median uses the 15-second threshold alone.

Stage paths distinguish nested stages and parallel branches. Reordering preserves a stage’s column. Renaming a stage or moving it under a different parent creates a separate column. Repeated names under the same parent can make matches ambiguous. Workbench excludes ambiguous or incomplete observations from statistics.

**Absent** means a complete workflow omitted the stage. **Skipped** means Jenkins explicitly reported it did not run. Missing workflow data leaves the status unavailable. Some Declarative pipelines report a previous failure on a skipped stage. Build Details can check the console for this case, but stage history uses only Jenkins’ workflow data.

The matrix requires a Pipeline job, the Pipeline REST API plugin, and permission to read the builds. Selecting or restoring **Stages** requests `wfapi/describe` for each uncached build. Results appear progressively. Collecting history never downloads logs.

### Replay with a Local Jenkinsfile

Run **Jenkins: Replay with Local Jenkinsfile** from the Command Palette. Workbench uses the active workspace Jenkinsfile or offers matching files. Choose a Pipeline and a source build. **Latest Completed Build** appears first, even when a Jenkinsfile is active. The job picker suggests the file’s linked current-branch job when available. Launching from the Jenkinsfile editor menu with a file URI still uses the selected Pipeline’s latest completed build.

To use a specific build, choose **Replay and Rebuild → Replay with Local Jenkinsfile** from its tree context menu or from **Actions…** in Build Details. The command uses the active workspace Jenkinsfile or offers matching files from your workspace. File detection follows `jenkinsWorkbench.jenkinsfileValidation.filePatterns`.

The command submits the current editor text, including unsaved changes, without saving, committing, opening a draft, or requiring a successful lint. Only the main script is replaced: Jenkins retains the source build’s parameters and loaded Groovy scripts, and other workspace files are not uploaded. A completed source build is required for editor invocation, and Jenkins must permit editable replay. After submission, the editor stays open and Jenkins state refreshes as the replay starts.

### Jenkinsfile Validation

Choose **Jenkins: Select Jenkinsfile Environment** to select the server for validation and language intelligence. Workbench uses the only configured environment automatically. Run **Jenkins: Validate Jenkinsfile** with `Cmd+Shift+J` on macOS or `Ctrl+Shift+J` on Windows and Linux. Validation provides inline diagnostics, quick fixes, and CodeLens status.

By default, opening, editing, or saving a matching file can send its full text, including unsaved changes, to the Jenkins Declarative linter. Set `jenkinsWorkbench.jenkinsfileValidation.runOnSave` to `false` to disable those three triggers. Choosing a validation environment or changing the file patterns can still revalidate open documents. Set `jenkinsWorkbench.jenkinsfileValidation.enabled` to `false` to disable the linter entirely. See [Jenkinsfile settings](#jenkinsfile-settings).

Use completions, hover documentation, and parameter hints for steps, Declarative directives, plugin entries, and `env`, `params`, and `currentBuild` members. Navigate stages, sections, and methods in Outline, breadcrumbs, and Go to Symbol. [Local shared libraries](#shared-libraries) add completions and Go to Definition for library globals.

### Multibranch Scans

Choose **Scan Repository Now** on a multibranch folder to request branch discovery. The folder shows **Requested**, **Queued**, **Running**, or **Completed**, including the final result when Jenkins provides it. A repeat request follows an already queued or running scan. When a tracked scan completes, its branches and the current-branch match refresh automatically, including when indexing fails after discovering some branches.

Choose **View Scan Log** from the folder context menu or a scan notification to open a searchable, read-only log editor. Logs open on demand and update while the scan runs. The editor includes the environment, status, observation time, and a link to Jenkins; large logs are bounded and clearly marked as truncated. Opening a log also follows a scan started outside VS Code. Browsing folders alone does not poll for scans.

Tracking also applies to **Scan Linked Multibranch Now** and the initial scan after creating a multibranch pipeline. Closing a log editor leaves completion tracking active. Tracking is limited to the current extension session; after reloading VS Code, choose **View Scan Log** to reconnect to Jenkins's current/latest scan.

### Bulk Tree Actions

Use **Ctrl-click** (Windows/Linux) or **Cmd-click** (macOS) to select individual rows, or **Shift-click** to select a range. Right-click the selection to stop running builds, cancel queued items, watch or unwatch jobs, configure watch notifications, or pin or unpin jobs. In the Command Palette, check the targets you want to include. Inline row icons always act on that row alone.

Selections can include several Jenkins environments and different kinds of rows. Each action processes eligible rows, skips incompatible rows, and leaves jobs already in the requested watched/pinned state unchanged. Selecting a folder does not select its descendants. Repeated appearances of the same job, build, or queue item are processed once.

Stopping builds and cancelling queued items each show one confirmation for the whole batch. Progress includes **Cancel**, which stops work that has not started; requests already sent finish normally. Individual failures do not prevent other selected items from being processed. The completion notification summarizes changes, skipped items, failures, and unattempted work; choose **Show Details** to open the **Jenkins Bulk Actions** output channel.

## Sharing Environments

Share server URLs and sign-in hints through settings, an export file, or Settings Sync. Credentials stay in each user's VS Code SecretStorage. Each user signs in on their own machine.

### Declaring environments in settings

Add `jenkinsWorkbench.environments` to the workspace's `.vscode/settings.json` to share with
everyone who opens the repository, or to your user settings to keep your own list:

```jsonc
{
  "jenkinsWorkbench.environments": [
    {
      "id": "ci",
      "name": "CI",
      "url": "https://ci.example.com/",
      "auth": { "type": "sso", "loginUrl": "https://ci.example.com/securityRealm/commenceLogin" }
    },
    {
      "id": "release",
      "url": "https://jenkins.example.com/release/",
      "auth": { "type": "basic" }
    }
  ]
}
```

- **`id` is required**: up to 64 letters, digits, `-`, `_`, or `.`, starting with a letter or
  digit. Keep it stable, because your credentials, pins, and watches for the environment are
  stored under it.
- **`url`** must be `http://` or `https://`, without credentials, query, or fragment.
- **`auth`** is an optional hint, never a credential: `none`, `basic`, `bearer`, or `sso` with a
  `loginUrl`. It preselects the sign-in method. Without it, you pick the method when you sign in.
- **Scope**: user settings entries are **Global** environments. Workspace and folder settings
  entries are **Workspace** environments. A workspace entry hides a user entry with the same `id`
  or server.
- **Workspace Trust**: in Restricted Mode, workspace and folder entries are ignored until you trust
  the workspace.
- **`allowInsecureTls`** is honored only in user settings. To skip certificate checks for a
  workspace entry, add an entry with the same `id` and server to your user settings with
  `"allowInsecureTls": true`.
- Invalid entries are skipped and listed in the **Jenkins Environments** output channel.

A new shared environment shows **Sign in required**. Expand it or run
**Jenkins: Sign In to Environment**, confirm **Connect to &lt;origin&gt;?**, then enter
credentials (Browser SSO opens the `loginUrl`; when it is on another origin, the confirmation names
that sign-in page too). With `"auth": { "type": "none" }`, confirming the server is enough. If the
settings entry later points at a different server or sign-in page origin, you confirm again, and
your pins and watches move to the new URL. Credentials for workspace-shared environments belong to
that workspace: another repository declaring the same `id` does not see them.

Shared environments are read-only and show **Shared** in the tree. **Edit Environment** offers only
**Update Credentials** and **Open in Settings** (also **Jenkins: Open Environment in Settings**).
**Hide Shared Environment** replaces Remove: like Remove, it deletes your credentials and every
record kept for it (pins, watches, parameter presets, diagnostic profile bindings, repository
links, history baselines, commit watches, followed builds and queue items in this workspace,
branch filters, Jenkinsfile environment selections) and
hides it for you only. Use
**Jenkins: Show Hidden Environments** to restore it.

**Linking an existing environment**: when a declaration has the same URL as an environment you
added by hand, you are asked once to **Link to Shared Definition**, **Keep Separate** (both are
listed), or decide **Later** (only your own entry is listed until then). Linking carries your
credentials, pins, watches, presets, bindings, repository links, history baselines, commit
watches, followed builds and queue items in this workspace, and branch filters over. In the same
scope the manual entry is then removed. Across scopes (for example a Global entry and a workspace
declaration) it is kept but hidden in this workspace. If any copy fails, nothing changes.

### Export, import, and Share in Settings

- **Jenkins: Export Environments...** writes the environments you pick to a
  `*.jenkins-environments.json` file of the form `{ "version": 1, "environments": [...] }`, using
  the same entries as the setting. Manually added environments get an `id` from their name or host,
  and the `auth` hint of their sign-in method. Nothing secret is written.
- **Jenkins: Import Environments...** reads an export file. **Workspace settings** and **User settings** skip existing IDs and URLs. **Local only** checks for duplicate URLs and assigns new IDs. These imports [can sync to other machines](#settings-sync). The summary lists added and skipped entries and offers **Sign In Now** when needed.
- **Share Environment in Settings...** (context menu of a manually added environment, or the
  command palette) writes it to workspace or user settings under an `id` you choose, then links it
  without asking.

### Settings Sync

**Local only** imports go into Global extension storage. If VS Code Settings Sync is active and `jenkinsWorkbench.syncEnvironments` is enabled (the default), these imports can sync to your other machines along with other Global environments, pinned jobs, and watched jobs. To keep these records on this machine, disable `jenkinsWorkbench.syncEnvironments` **before importing** and leave it off.

Global watched jobs carry their notification categories and mutes through Settings Sync. A temporary mute has one absolute expiry, so machines in different time zones resume at the same instant. Workspace watches and [followed builds](#followed-builds) stay local.

This switch controls extension storage. VS Code can also sync declarations in User settings through its own settings sync preferences. Workspace environments and credentials never sync through Workbench. Turning off the switch leaves previously synced data on other machines. Workbench checks for changes from other machines and windows when the window regains focus.

On another machine, environments with Basic, Bearer, or Browser SSO hints show **Sign in required** until you sign in. Cookie and Custom headers have no hint. These environments connect anonymously until you update them with **Edit Environment**.

## Open and Share Builds

**Jenkins: Open Build by URL or Number...** (command palette, or the Jenkins view's
**...** menu) opens Build Details from whatever was shared. If the clipboard
holds a URL for a configured environment, the input box is prefilled with it.
It accepts:

- build URLs and build sub-pages such as `/123/console`, `/123/testReport/...`,
  `/123/artifact/...`, or `/123/pipeline-graph/` (query strings and fragments are
  ignored), including view-scoped URLs such as `/view/All/job/app/123/`
- Blue Ocean run URLs (`/blue/organizations/jenkins/<pipeline>/detail/<branch>/123/...`)
- permalinks such as `/job/app/lastFailedBuild/`
- job URLs, which offer Last Build, Last Failed Build, Enter Build Number..., or
  Reveal Job in Tree
- copied Workbench links
- a bare build number (`123` or `#123`). The job comes from the job the command
  was run on (**Open Build by Number...** in a job's context menu), then the
  active Build Details panel, then the Jenkins job linked to the current Git
  branch. If none of these apply, search for the job in the picker.

**Copy Jenkins Link** and **Copy Workbench Link** are available on build, job,
and pipeline items in the tree. From the Command Palette they copy the active build or let you select a job or build. The **Copy link...** button in the Build Details header
offers Jenkins, Workbench, and Markdown links. When a pipeline stage or step log
is selected, Workbench and Markdown links reopen that stage or step. Workbench
links use the URI scheme of the editor that copied them (for example
`vscode-insiders://` or `cursor://`), so change the scheme if your recipients
use a different editor.

### Followed Builds

Choose **Follow This Build** in the Command Palette, tree, or Build Details to get a completion notification, including for a run opened from a shared link. **Follow Queue Item** tracks a specific queue ID and switches to its build number when it starts.

Click the followed-build count in the status bar or run **Jenkins: Show Followed Builds** to inspect subscriptions and see why a follow is paused. **Stop Following** removes local tracking without cancelling a queue item or stopping a build. Closing Build Details keeps the subscription active.

By default, **Follow This Build**, **Follow Queue Item**, and **Notify When Finished** survive reloads and restarts in the workspace where you chose them, even for Global environments. When you reopen that workspace, Workbench checks saved subscriptions, resumes queued and running work, and notifies you once for a verified run that finished while you were away. Workbench saves only subscription and environment identifiers, URLs, queue and build numbers, timestamps and verification state. Credentials, parameters and console output stay out of follow records.

A build needs a queue ID or start timestamp before it can be saved. After a controller URL change, Workbench requires a matching saved timestamp to resume. If a queue item expired, Workbench can look for its queue ID in up to 500 recent builds of the original job when known. See [follow troubleshooting](#missing-or-paused-follows).

Set `jenkinsWorkbench.persistFollowedBuilds` to `false` to clear saved subscriptions and keep tracking in this window only. The separate `jenkinsWorkbench.followTriggeredBuilds` setting controls the prompt after starting a build.

### Deep Links

Build and job links use `vscode://airizom.jenkins-workbench/build` and
`vscode://airizom.jenkins-workbench/job`. For URLs with query parameters, use a
`payload` query parameter containing base64url-encoded UTF-8 JSON. The JSON
requires `url` and may include `nodeId`, `nodeKind`, and `nodeName` for a build:

```js
const payload = Buffer.from(
  JSON.stringify({
    url: "https://ci.example/job/app/1/?x=1&nodeId=inner",
    nodeId: "outer",
    nodeKind: "stage"
  }),
  "utf8"
).toString("base64url");
const link = `vscode://airizom.jenkins-workbench/build?payload=${payload}`;
```

Legacy `?url=...` links remain supported. When the Jenkins URL itself has a
query string, place outer node parameters before `url` so the nested query
remains part of the URL.

#### Comparison Links

From Build Compare, choose **Actions… → Copy Comparison Link…** and select a Workbench or Markdown link. A Markdown link looks like `[Compare payments-api #425 → #428](vscode://airizom.jenkins-workbench/compare?payload=…)`. The generated scheme follows your editor. A recipient needs the same Jenkins controller configured, including its context path, and access to both runs.

The `/compare` payload is base64url-encoded UTF-8 JSON. Version 1 contains `version: 1`, `environmentUrl`, `baselineBuildUrl`, and `targetBuildUrl`. Both build URLs are numbered and ordered chronologically. An optional `swapped: true` restores a reversed display. Links omit credentials, query strings, fragments, and local environment IDs. Share them only with people who should see the controller and job names.

## Tasks

Choose **Tasks: Run Task** and select Jenkins Workbench to browse up to 2,000 jobs and pipelines per environment. By default, the task triggers a job, follows its queue item, streams the console, and returns the [build result](#task-exit-codes) as the exit code. You can use it as a `preLaunchTask` or a dependency of another task.

Tasks use only the parameters in `tasks.json` and run without local prompts. The interactive parameter editor and saved presets are available through **Trigger Build**.

To run a job from `.vscode/tasks.json`, replace the base URL, job path, and parameters in this example with your own. Keep secrets out of files committed to source control.

```json
{
  "version": "2.0.0",
  "tasks": [
    {
      "label": "Jenkins: Build API",
      "type": "jenkinsWorkbench",
      "environmentUrl": "https://jenkins.example.com/",
      "jobUrl": "job/api/job/build/",
      "parameters": {
        "BRANCH": "main",
        "DEPLOY": true
      },
      "waitForCompletion": true,
      "inputStepPolicy": "wait",
      "problemMatcher": []
    }
  ]
}
```

Usually, `environmentUrl` is enough. When a Workspace and a Global environment share a URL, the Workspace entry takes precedence. To select a particular entry, use **Tasks: Configure Task** on the detected Jenkins task and keep its generated `environmentId`. For a [settings declaration](#declaring-environments-in-settings) with `"id": "ci"`, use `"environmentId": "settings:ci"`. The ID and URL must match the same environment.

### Task Options

| Property | Default | Description |
|----------|---------|-------------|
| `waitForCompletion` | `true` | Follow the queue and build, stream console output, and return the Jenkins result. Set to `false` to return successfully as soon as Jenkins accepts the build. |
| `inputStepPolicy` | `"wait"` | Stay attached at Pipeline input steps. Set to `"abort"` to request a stop when the task detects an input step. |
| `inputTimeoutSeconds` | unset | Give each pending input its own positive timeout in seconds. When any timer expires, the task requests a stop. |

Approve or reject waiting inputs from the Jenkins tree. The task terminal does not collect input values.

**Stop requests require a verified single trigger.** If Jenkins merges triggers or Workbench cannot verify ownership, the task can exit with code `5` while the build remains active. Check Jenkins before retrying. An abort or timeout policy also requires Jenkins to expose pending input actions. These policies apply only when `waitForCompletion` is `true`.

### Task Exit Codes

| Jenkins/task outcome | Exit code |
|----------------------|----------:|
| `SUCCESS` | 0 |
| `UNSTABLE` | 1 |
| `FAILURE`, `FAILED`, or `ERROR` | 2 |
| `NOT_BUILT` | 3 |
| `ABORTED` or a queue item canceled outside VS Code | 4 |
| Invalid definition, queue attribution failure, input policy enforcement failure, Jenkins API or console error, or unknown result | 5 |
| User canceled the VS Code task | 130 |

Canceling a task closes the VS Code task immediately with exit code 130. Jenkins queue items are left queued because Jenkins may merge identical triggers. After a build starts, cleanup requests a stop only when Jenkins reports a single trigger cause; shared or unverifiable work remains active and Jenkins Workbench reports that cleanup was skipped.

### Problem Matchers

Workbench streams Jenkins console lines without prefixes and marks its own messages with `[Jenkins Workbench]`. Choose a VS Code problem matcher for the compiler output. The following example uses `$gcc`, which requires an extension that provides it, such as Microsoft C/C++.

```json
{
  "label": "Jenkins: Native Build",
  "type": "jenkinsWorkbench",
  "environmentUrl": "https://jenkins.example.com/",
  "jobUrl": "job/native-build/",
  "problemMatcher": "$gcc"
}
```

Alternatively, define a custom matcher in the task.

```json
{
  "label": "Jenkins: Custom Build",
  "type": "jenkinsWorkbench",
  "environmentUrl": "https://jenkins.example.com/",
  "jobUrl": "job/custom-build/",
  "problemMatcher": {
    "owner": "jenkins",
    "fileLocation": ["relative", "${workspaceFolder}"],
    "pattern": {
      "regexp": "^(.+):(\\d+):(\\d+):\\s+(error|warning):\\s+(.*)$",
      "file": 1,
      "line": 2,
      "column": 3,
      "severity": 4,
      "message": 5
    }
  }
}
```

The paths printed by the remote Jenkins agent must map to files in the local workspace. Adjust `fileLocation` or the build’s output format when remote and local paths differ.

If Jenkins does not support progressive console retrieval, task output falls back to a bounded full-console read. Logs larger than 32 MiB fail the task with infrastructure exit code 5 instead of repeatedly downloading an unbounded response.

## Requirements

| Requirement | Details |
|-------------|---------|
| VS Code | 1.85.0 or later |
| Network | Access to your Jenkins instance(s) |
| Jenkins API | JSON API must be accessible (`/api/json`) |
| Permissions | Read access for browsing; write access for build actions |
| Workspace | A file-based workspace folder is required to download artifacts; previews do not require a workspace folder |

## Extension Settings

### Environments

| Setting | Default | Description |
|---------|---------|-------------|
| `jenkinsWorkbench.environments` | `[]` | Environments shared through user or workspace settings; see [Sharing Environments](#sharing-environments). Ignored in workspace and folder settings of untrusted workspaces. |
| `jenkinsWorkbench.syncEnvironments` | true | Sync Global environments, pinned jobs, and watched jobs through Settings Sync. Credentials never sync. |

### Caching & Performance

| Setting | Default | Description |
|---------|---------|-------------|
| `jenkinsWorkbench.cacheTtlSeconds` | 300 | Cache TTL for Jenkins data. Use 0 to disable. |
| `jenkinsWorkbench.maxCacheEntries` | 1000 | Maximum cache entries before eviction. |
| `jenkinsWorkbench.requestTimeoutSeconds` | 30 | Timeout for Jenkins API requests. |

### Polling and Refresh

| Setting | Default | Description |
|---------|---------|-------------|
| `jenkinsWorkbench.pollIntervalSeconds` | 60 | Polling interval for shared Jenkins status refreshes, including watched jobs and current-branch status. |
| `jenkinsWorkbench.watchErrorThreshold` | 3 | Consecutive errors before warning. |
| `jenkinsWorkbench.queuePollIntervalSeconds` | 10 | Polling interval for the build queue. |
| `jenkinsWorkbench.persistFollowedBuilds` | true | Restore explicit build and queue subscriptions in the originating workspace. Turning this off clears saved follows and keeps current subscriptions active until the window closes. |
| `jenkinsWorkbench.followTriggeredBuilds` | true | After a trigger, rebuild (with or without changes), replay, or restart, wait up to 10 minutes for the new build and offer View Build Details, Preview Log (live), and Notify When Finished when it starts. Follow This Build and Follow Queue Item are available with either setting. |
| `jenkinsWorkbench.taskRunner.pollIntervalSeconds` | 2 | Polling interval while a task follows its queue item, build status, and console output. |
| `jenkinsWorkbench.taskRunner.maxConsecutiveErrors` | 5 | Consecutive Jenkins API errors allowed per task-runner operation before cleanup and failure. |
| `jenkinsWorkbench.buildDetailsRefreshIntervalSeconds` | 5 | Polling interval for build details and logs. |
| `jenkinsWorkbench.buildDetails.testReport.includeCaseLogs` | false | Include per-test stack traces and stdout/stderr when fetching test reports. |
| `jenkinsWorkbench.buildDetails.relatedBuilds.maxJobs` | 50 | Candidate jobs per downstream search (1–200), within the shared request/time budget. |
| `jenkinsWorkbench.buildDetails.relatedBuilds.maxBuildsPerJob` | 100 | Recent builds inspected per candidate job (1–1,000). |

### Watch Notifications

| Notification | Available actions |
|--------------|-------------------|
| Failure, unstable, recovery, or completion | **View Build Details** in VS Code, **Preview Log** for console output, or **Open in Jenkins** in your browser. |
| Pending input | **View Build Details** to review the prompt and respond in VS Code, or **Open in Jenkins**. Opening the build never approves or rejects an input. |
| Repeated polling errors | **Test Connection** opens [Environment Diagnostics](#environment-diagnostics) for the affected environment. |
| Missing job | Workbench warns once, retains the watch and retries with backoff. |

Actions stay with the original build. If #428 fails and #429 starts before you select **Preview Log**, you still get the log for #428. Workbench checks the build number and queue ID, using the build timestamp when Jenkins omits the queue ID. If Jenkins provides too little information to identify the run, the alert appears without build actions. If the environment changes controllers or Workbench can no longer verify the run, it stops without opening another build.

**Jenkins: Configure Watch Notifications...** applies a preset or custom categories to one or more watches. **Failures only** includes repeated failures. **Failures and recoveries** also alerts you when a failed or unstable job returns to success. **All completions** includes every result category. For independent control, choose **Custom notification categories...** and select failures, unstable builds, recoveries, successful completions, other completions, pending input requests and watch errors as needed. Select **Recoveries** for a return to success and **Successful completions** for other successful builds.

Choose **Mute temporarily...** for 30 minutes, 1 hour, 4 hours or until tomorrow (next local midnight), or **Mute indefinitely**. Changing categories preserves an active mute. **Resume notifications** clears only the mute. **Inherit global settings** clears both the mute and the override. Existing watches inherit global settings automatically.

Workbench checks these rules in order for each new event. Changes take effect without a reload.

1. The global `watchNotifications.enabled` switch must be on. An active per-job mute also silences all categories for that job.
2. A per-job preset or custom selection replaces the global category switches, including pending inputs and watch errors.
3. Otherwise, the global category settings below apply. Workspace settings take precedence over User settings.

Explicit follows and **Notify When Current Commit Finishes** have independent notifications.

| Setting | Default | Description |
|---------|---------|-------------|
| `jenkinsWorkbench.watchNotifications.enabled` | true | Master switch for all job-watch notifications; preserves individual category preferences. |
| `jenkinsWorkbench.watchNotifications.failure` | true | Notify when a watched job enters failure. |
| `jenkinsWorkbench.watchNotifications.unstable` | `null` | Notify when a watched job becomes unstable. By default this inherits `completion`, keeping unstable alerts quiet if you previously disabled completions. |
| `jenkinsWorkbench.watchNotifications.recovery` | true | Notify when a failed or unstable watched job returns to success. |
| `jenkinsWorkbench.watchNotifications.completion` | true | Notify about other completions, including repeated failures and repeated unstable results. |
| `jenkinsWorkbench.watchNotifications.pendingInput` | true | Notify when a watched build needs input. |
| `jenkinsWorkbench.watchNotifications.watchError` | true | Notify about polling errors and unavailable watched jobs. |

#### Watch result transitions

The first poll establishes the build status silently. For each new completed run, the table gives the **inherited global category**. A per-job selection counts every failed build under **Failures** and every unstable build under **Unstable builds**, including repeats.

| Previous status | SUCCESS | UNSTABLE | FAILURE | ABORTED, NOT_BUILT or other |
|---|---|---|---|---|
| Success | Completion | Unstable | Failure | Completion |
| Unstable | Recovery | Completion | Failure | Completion |
| Failure | Recovery | Unstable | Completion | Completion |
| Other, with no prior success, failure or unstable result | Completion | Unstable | Failure | Completion |

Running builds never replace completed history. An abort or other completion preserves the last success, failure or unstable result for the next transition. For example, **unstable → aborted → success** produces a completion and then a recovery. Workbench uses the latest observed completion even when a newer build is running, ignores repeated observations of the same run, and does not backfill every build that finished between polls.

#### Example configurations

- **Status changes:** set `jenkinsWorkbench.watchNotifications.completion` to `false` to keep failure-entry and recovery alerts without routine completion alerts. Set `jenkinsWorkbench.watchNotifications.unstable` to `true` for unstable transitions too.
- **Failure-only build alerts:** set `completion`, `unstable` and `recovery` to `false` under `jenkinsWorkbench.watchNotifications`. Repeated failed builds remain quiet while completion alerts are disabled. Pending-input and watch-error alerts have separate controls.
- **Do not disturb:** set `jenkinsWorkbench.watchNotifications.enabled` to `false` to mute all job-watch alerts.

Muting affects notification display only. Polling, saved watch status, pending-input tracking, and tree updates continue. Muted events are discarded: re-enabling notifications does not replay them or announce a pending input that has not changed. Disabling a failure or recovery alert does not replace it with a completion alert.

### Build Details & Comparison

| Setting | Default | Description |
|---------|---------|-------------|
| `jenkinsWorkbench.buildDetails.coverage.enabled` | true | Show Jenkins Coverage plugin summaries and modified-file coverage in completed Build Details views. |
| `jenkinsWorkbench.buildDetails.coverageDecorations.enabled` | true | Decorate linked workspace files with covered, missed, and partial modified lines from the active Build Details coverage context. |
| `jenkinsWorkbench.buildCompare.console.maxBytes` | 5242880 | Maximum console bytes to scan per build while locating the first Build Compare divergence. |
| `jenkinsWorkbench.buildCompare.console.maxLines` | 50000 | Maximum console lines to scan per build while locating the first Build Compare divergence. |
| `jenkinsWorkbench.buildDetails.testSourceMatching.fileExtensions` | `["java","kt","groovy","scala","js","jsx","ts","tsx","py","rb","php","cs","cc","cpp","cxx"]` | File extensions considered when resolving Jenkins test results to local source files. |
| `jenkinsWorkbench.buildDetails.testSourceMatching.excludeGlob` | `**/{node_modules,.git,out,dist,coverage}/**` | Workspace glob excluded while searching for test source files. |
| `jenkinsWorkbench.buildDetails.testSourceMatching.maxResultsPerPattern` | 10 | Maximum file matches collected per test-source search pattern. |
| `jenkinsWorkbench.buildDetails.testSourceMatching.preferredPathScores` | `[{"fragment":"/src/test/","score":10},{"fragment":"/test/","score":5}]` | Path fragments and scores used to rank candidate test source files. |

### Build Diagnostics

![A TypeScript error from the Jenkins build underlined in the local source file and listed in Problems, with coverage highlighting on the changed lines and the failed Typecheck stage open in Build Details.](docs/images/diagnostics.png)

Build diagnostics are enabled by default. An open Build Details panel owns the Problems collection until it closes, including while the panel is hidden. Otherwise, diagnostics follow the active repository's newest verified current-commit build when it is running, failed, or unstable. Changing HEAD or losing revision verification clears automatic current-branch findings; successful, aborted, and not-built results also clear the collection. PR merge checkouts and local modifications can shift source locations, so their diagnostics carry a warning.

| Setting | Default | Description |
|---------|---------|-------------|
| `jenkinsWorkbench.diagnostics.enabled` | true | Parse the active Jenkins build and publish uniquely resolved local Problems. |
| `jenkinsWorkbench.diagnostics.maxLogBytes` | 33554432 | Maximum console bytes scanned for one build. Reaching the cap is reported in Build Details. |
| `jenkinsWorkbench.diagnostics.maxProblems` | 500 | Maximum unique local diagnostics published to Problems. |
| `jenkinsWorkbench.diagnostics.profiles` | `{}` | Named parser, path-mapping, exclusion, and custom-matcher profiles. |

Automatic mode recognizes generic source locations, GCC/Clang, MSVC, TypeScript, ESLint stylish output, Rust, Go, JVM/JavaScript/Python/.NET stack traces, Jenkins timestamps and Pipeline prefixes, Maven/Gradle severity prefixes, ANSI output, and Windows or container paths. Use `Jenkins: Configure Build Diagnostics` on a job or pipeline to bind a repository and optionally select a named profile. A multibranch binding is stored at the parent project and applies to its branch and PR jobs.

Omitting `builtIns` from a profile keeps the automatic parser set. An explicit list selects parsers, while `[]` disables built-ins for that profile. Prefix and regex mappings are evaluated in order and must produce repository-relative files. If no mapping or direct path succeeds, Jenkins Workbench performs a bounded unique-suffix lookup; ambiguous and missing paths remain visible in Build Details but are not published as Problems.

```json
{
  "jenkinsWorkbench.diagnostics.profiles": {
    "container-typescript": {
      "description": "TypeScript from the CI container",
      "builtIns": ["typescript", "eslint", "javascript-stack", "generic"],
      "searchExcludeGlob": "**/{node_modules,dist,vendor}/**",
      "pathMappings": [
        {
          "type": "prefix",
          "remote": "/workspace/service/",
          "local": "."
        },
        {
          "type": "regex",
          "remote": "^/agent/[^/]+/(.*)$",
          "replace": "$1",
          "local": "packages/service"
        }
      ],
      "matchers": [
        {
          "name": "acme",
          "source": "Acme Compiler",
          "severity": "error",
          "pattern": {
            "regexp": "^ACME (.+):(\\d+):(\\d+) \\[(\\w+)\\] (.*)$",
            "file": 1,
            "line": 2,
            "column": 3,
            "code": 4,
            "message": 5
          }
        }
      ]
    }
  }
}
```

Custom matchers support one pattern or an ordered multiline pattern array with the documented file, location/range, severity, code, message, `kind`, and final-pattern `loop` captures. Expressions are prevalidated and executed in an isolated worker with bounded batches and a timeout. A timed-out custom matcher is disabled for that scan while trusted built-ins continue. Console contents and credentials are never written to the diagnostic output channel.

### Job Search

| Setting | Default | Description |
|---------|---------|-------------|
| `jenkinsWorkbench.jobSearchConcurrency` | 4 | Concurrent folder requests for Go to Job. |
| `jenkinsWorkbench.jobSearchBackoffBaseMs` | 200 | Base delay for transient error backoff. |
| `jenkinsWorkbench.jobSearchBackoffMaxMs` | 2000 | Maximum delay for adaptive backoff. |
| `jenkinsWorkbench.jobSearchMaxRetries` | 2 | Retries for transient errors (429/5xx). |

### Git Commit Search

| Setting | Default | Description |
|---------|---------|-------------|
| `jenkinsWorkbench.commitSearch.maxJobs` | 50 | Maximum number of jobs to search (1–500). |
| `jenkinsWorkbench.commitSearch.maxBuildsPerJob` | 500 | Maximum number of recent builds per job (1–5,000). |
| `jenkinsWorkbench.commitSearch.maxRequests` | 100 | Shared limit for manual target discovery, folder reads and history pages, including retries and redirects (1–500). |
| `jenkinsWorkbench.commitSearch.timeoutSeconds` | 60 | Time limit in seconds for target discovery and for the history search (1–300). Partial matches remain available. |

### Tree Views

| Setting | Default | Description |
|---------|---------|-------------|
| `jenkinsWorkbench.treeViews.excludedNames` | `["all"]` | Case-insensitive Jenkins view names to hide from the Views section. |
| `jenkinsWorkbench.activity.maxItemsPerGroup` | 50 | Maximum jobs to show in each Activity group (clamped to 100). |
| `jenkinsWorkbench.activity.maxScanResults` | 2000 | Maximum Jenkins jobs to scan while collecting Activity groups. |
| `jenkinsWorkbench.activity.maxFolderRequests` | 100 | Maximum folder requests per Activity scan, including retries (1–1000). Activity indicates when the job or folder limit leaves results incomplete. This does not limit Go to Job. |
| `jenkinsWorkbench.activity.jobSearchBatchSize` | 50 | Jenkins job search batch size used while collecting Activity groups. |
| `jenkinsWorkbench.activity.pendingInputCandidateLimit` | 100 | Maximum running jobs to enrich when checking Activity jobs for pending input. |
| `jenkinsWorkbench.activity.pendingInputLookupConcurrency` | 4 | Maximum concurrent build lookups used when checking Activity jobs for pending input. |
| `jenkinsWorkbench.activity.pendingInputBuildLookupLimit` | 5 | Maximum recent builds to inspect per running job when checking Activity jobs for pending input. |
| `jenkinsWorkbench.activity.refreshIntervalSeconds` | 60 | Minimum seconds between automatic refreshes for expanded Activity folders. |

### Current Branch

| Setting | Default | Description |
|---------|---------|-------------|
| `jenkinsWorkbench.currentBranch.pullRequestJobNamePatterns` | `["pr-{number}"]` | Job-name patterns used to resolve current-branch PR jobs. Use `{number}` as the PR number placeholder. |

### Build Tooltips

| Setting | Default | Description |
|---------|---------|-------------|
| `jenkinsWorkbench.buildTooltips.includeDetails` | false | Fetch causes and change sets for tooltips. |
| `jenkinsWorkbench.buildTooltips.parameters.enabled` | false | Include build parameters in tooltips. Workbench checks job definitions on hover when needed. |
| `jenkinsWorkbench.buildTooltips.parameters.allowList` | `[]` | Only show parameters whose names contain these substrings. |
| `jenkinsWorkbench.buildTooltips.parameters.denyList` | `[]` | Hide parameters whose names contain these substrings. |
| `jenkinsWorkbench.buildTooltips.parameters.maskPatterns` | `["password", "token", "secret", "apikey", "api_key", "credential", "passphrase"]` | Mask a value when its **parameter name** contains one of these substrings (case-insensitive). |
| `jenkinsWorkbench.buildTooltips.parameters.maskValue` | `[redacted]` | Replacement text for masked parameter values. |

Build Details, Build Compare and tree tooltips use the same protection rules. The extension host checks the recorded build parameter and the current job definition before displaying a value. Passwords, credentials and parameters marked sensitive are always masked, regardless of their names. Duplicate build parameter names, conflicting types and unrecognized plugin types also cause masking. A safe current definition cannot override an unsafe historical type.

Values stay masked if Jenkins denies access to definitions, omits a matching definition or provides too little metadata to classify the recorded value safely. **Unavailable** means the value itself is missing or unsupported. Hidden values cannot be searched, revealed or copied through parameter displays. Workbench does not persist parameter values in panel state.

The four filter and masking settings apply to both panels even when tooltip parameters are disabled. They match case-insensitive substrings of the **name**. The deny list takes precedence over the allow list, and no setting can disable mandatory protections. For example, `token` masks `API_TOKEN`. Workbench cannot detect a secret pasted into an ordinary string named `MESSAGE`. Add such names to `maskPatterns` or `denyList`.

### Artifacts

| Setting | Default | Description |
|---------|---------|-------------|
| `jenkinsWorkbench.artifactDownloadRoot` | `jenkins-artifacts` | Workspace-relative folder for downloaded artifacts. |
| `jenkinsWorkbench.artifactMaxDownloadMb` | 100 | Maximum artifact download size in megabytes; applies to the compressed size for ZIP downloads (0 disables limit). |

### Artifact Preview Cache

| Setting | Default | Description |
|---------|---------|-------------|
| `jenkinsWorkbench.artifactPreviewCacheMaxEntries` | 50 | Maximum number of in-memory artifact previews to keep before eviction. |
| `jenkinsWorkbench.artifactPreviewCacheMaxMb` | 200 | Maximum total size in megabytes for in-memory artifact previews. |
| `jenkinsWorkbench.artifactPreviewCacheTtlSeconds` | 900 | Time-to-live in seconds for unused in-memory artifact previews. |

### Jenkinsfile Settings

| Setting | Default | Description |
|---------|---------|-------------|
| `jenkinsWorkbench.jenkinsfileValidation.enabled` | true | Enable Jenkinsfile validation using the Jenkins declarative linter. |
| `jenkinsWorkbench.jenkinsfile.intelligence.enabled` | true | Enable Jenkinsfile language intelligence: completions, hover docs, parameter hints, the stage outline, and shared library go-to-definition. |
| `jenkinsWorkbench.jenkinsfile.sharedLibraries` | `[]` | Map shared library names to local checkouts (`{ "name", "path", "implicit" }`). Workspace folders with a top-level `vars/` are discovered automatically. |
| `jenkinsWorkbench.jenkinsfileValidation.runOnSave` | true | Send matching documents to Jenkins for validation on open, change, and save, including unsaved edits. Disable to skip these three triggers. |
| `jenkinsWorkbench.jenkinsfileValidation.changeDebounceMs` | 500 | Debounce delay in milliseconds before validating Jenkinsfiles on change (0 = immediate). |
| `jenkinsWorkbench.jenkinsfileValidation.filePatterns` | `["**/Jenkinsfile","**/*.jenkinsfile","**/Jenkinsfile.*"]` | Glob patterns used to detect Jenkinsfile documents for validation and language intelligence. |

#### Shared libraries

Jenkinsfile intelligence reads shared libraries from local folders only; it never fetches library sources from Jenkins or Git. A workspace folder with a top-level `vars/` directory is treated as a library named after the folder. To use another checkout, or a library whose name differs from its folder, map it explicitly:

```json
{
  "jenkinsWorkbench.jenkinsfile.sharedLibraries": [
    { "name": "pipeline-utils", "path": "${workspaceFolder}/../pipeline-utils" },
    { "name": "org-defaults", "path": "/src/org-defaults", "implicit": true }
  ]
}
```

A `path` is absolute, relative to the first workspace folder, or starts with `${workspaceFolder}`, `${workspaceFolder:<folder name>}`, or `~/`. When two workspace folders share a name, the first one is used.

A Jenkinsfile gets completions for the vars of the libraries it loads with `@Library(...)`, the `library` step, or `lib(...)` in a declarative `libraries` directive, plus libraries marked `implicit`. Hovering a library name that has no local mapping explains how to add one. Files under a library's `vars/` folder get completions, hover, and Go to Definition, but are never sent to the declarative linter.

## Commands

Use the [Command Palette](#using-the-command-palette) to select targets for the actions below. Draft submission and validation require the matching editor. Tree pagination, **Open Build by Number...**, and **Hide Shared Environment** are contextual shortcuts. For multiple items, see [Bulk Tree Actions](#bulk-tree-actions).

### Environment Management

| Command | Description |
|---------|-------------|
| `Jenkins: Add Environment` | Add a new Jenkins environment |
| `Jenkins: Edit Environment...` | Rename an environment, change its URL, update its credentials, or configure TLS certificate validation |
| `Jenkins: Test Connection / Environment Diagnostics` | Check connectivity, authentication, API access, and environment capabilities with recovery actions |
| `Jenkins: Sign in with Browser SSO` | Refresh a Browser SSO environment session |
| `Jenkins: Remove Environment` | Remove the selected environment |
| `Jenkins: Hide Shared Environment` | From a shared environment's context menu, remove its credentials and associated records and hide the entry locally |
| `Jenkins: Sign In to Environment` | Confirm the server and enter credentials for an environment that shows **Sign in required** |
| `Jenkins: Export Environments...` | Write environments to a `*.jenkins-environments.json` file, without credentials |
| `Jenkins: Import Environments...` | Import into workspace settings, user settings, or [Global extension storage](#settings-sync) |
| `Jenkins: Share Environment in Settings...` | Move a manually added environment into workspace or user settings |
| `Jenkins: Show Hidden Environments` | Restore shared environments you hid |
| `Jenkins: Open Environment in Settings` | Open the settings entry behind a shared environment |
| `Jenkins: Refresh` | Refresh the tree view and clear cache |

Editing an environment keeps it in place, so its pins, watches, parameter presets, diagnostic profile
bindings, and history baselines are kept. Changing the URL moves those saved records to the new URL
and closes its data panels. Environment Diagnostics stays open and retests with the saved connection
settings. If the scheme, host, or port changes, you are offered a credentials update for the new URL.
Workspace-only data in other workspaces is moved the next time the extension activates there.

### Build Actions

| Command | Description |
|---------|-------------|
| `Jenkins: Trigger Build` | Choose a buildable job or Pipeline, then supply parameters or use a preset |
| `Jenkins: Abort/Stop Build` | Select and confirm one or more running builds |
| `Jenkins: Terminate Build (Pipeline)` | Forcibly terminate the running steps of a Pipeline build that ignored Stop (`/term`) |
| `Jenkins: Kill Build (Pipeline)` | Hard-kill a Pipeline build that ignored Terminate (`/kill`); post and finally blocks do not run |
| `Jenkins: Replay Build` | Open an editable draft of the Pipeline script and replay with changes |
| `Jenkins: Quick Replay Build` | Replay a Pipeline build immediately using the original script |
| `Jenkins: Run Replay Draft` | Submit an edited replay draft from the editor |
| `Jenkins: Replay with Local Jenkinsfile` | Choose a Pipeline and completed source run, then replay the local file including unsaved changes |
| `Jenkins: Rebuild` | Rebuild with the same parameters |
| `Jenkins: Rebuild with Changes…` | Edit the selected build's parameter values, then trigger the job with them |
| `Jenkins: Delete Build` | Delete a completed build; kept builds offer Stop Keeping and Delete |
| `Jenkins: Keep Build Forever` | Protect a build from log rotation |
| `Jenkins: Stop Keeping Build Forever` | Let log rotation remove the build again |
| `Jenkins: Edit Build Display Name` | Set a custom build name; leave it empty to reset to `#N` |
| `Jenkins: Edit Build Description` | Edit the build description; multi-line descriptions open in a draft editor |
| `Jenkins: Submit Build Description` | Submit the active build description draft |
| `Jenkins: Preview Build Logs` | Choose a build and preview console output with live updates for running builds |
| `Jenkins: Follow This Build` | Choose a running build for completion notifications |
| `Jenkins: Follow Queue Item` | Choose a queue item and track its build when it starts |
| `Jenkins: Stop Following` | Select an existing subscription to end without stopping Jenkins work |
| `Jenkins: Show Followed Builds` | List followed queue items and builds in this window, open a started build, or stop following an item |
| `Jenkins: View Build Details` | Choose a job and build, use a latest-run shortcut, or open a build URL |
| `Jenkins: Compare With Build` | Choose a completed target and earlier baseline by suggestion, history, number, or URL |
| `Jenkins: Compare Selected Builds` | Compare two completed rows selected in the Jenkins tree, older first |
| `Jenkins: Open Last Failed Build` | Jump to the last failed build |
| `Jenkins: Cancel Queue Item` | Select and confirm queued items to cancel |
| `Jenkins: Approve Input` | Approve a pending input step for a running build |
| `Jenkins: Reject Input` | Reject a pending input step for a running build |
| `Jenkins: Configure Build Diagnostics` | Bind a local repository and choose automatic, named-profile, or disabled diagnostics for a job |
| `Jenkins: Refresh Build Diagnostics` | Clear and rescan the active diagnostic owner |
| `Jenkins: Show Build Diagnostic Output` | Open the bounded diagnostic pipeline's status and validation log |

### Job Actions

| Command | Description |
|---------|-------------|
| `Jenkins: Open Job History` | Inspect recent builds, test failures, stage timings, and baselines for a job or branch |
| `Jenkins: View Job Config` | Open the selected job or pipeline's `config.xml` in a read-only preview |
| `Jenkins: Update Job Config` | Open an editable draft of `config.xml`, show a diff, validate XML, and submit with confirmation |
| `Jenkins: Submit Job Config` | Submit the active job config draft after validation and confirmation |
| `Jenkins: New Item` | Create a Freestyle job, Pipeline, Folder, or Multibranch Pipeline (Git branch source, first scan, optional repository link) at an environment root or regular folder |
| `Jenkins: Enable Job` | Enable a disabled job or pipeline |
| `Jenkins: Disable Job` | Disable an enabled job or pipeline |
| `Jenkins: Rename Job` | Rename the selected job or pipeline |
| `Jenkins: Copy Job` | Copy the selected job or pipeline |
| `Jenkins: Delete Job` | Delete the selected job or pipeline |
| `Jenkins: Scan Repository Now` | Request or follow a multibranch scan and refresh branches on completion |
| `Jenkins: View Scan Log` | Open the current/latest indexing log for the selected multibranch folder |

### Artifact Commands

| Command | Description |
|---------|-------------|
| `Jenkins: Preview Artifact` | Choose a job, build, and artifact to preview without a workspace |
| `Jenkins: Download Artifact` | Choose a build and artifact to download into an open workspace folder |
| `Jenkins: Download All Artifacts as ZIP` | Download all artifacts from the selected build as a ZIP to the workspace |
| `Jenkins: Preview Workspace File` | Choose a classic job and browse its workspace directories to preview a file |

### Navigation & Search

| Command | Description |
|---------|-------------|
| `Jenkins: Find Build by Git Commit` | [Search build history](#find-build-by-git-commit) for a full or abbreviated Git SHA |
| `Jenkins: Go to Job...` | Search and navigate to any job |
| `Jenkins: Open Build by URL or Number...` | Open [Build Details](#open-and-share-builds) from a Jenkins URL, Workbench link, or build number |
| `Jenkins: Open Build by Number...` | Enter a build number from a job or pipeline's context menu |
| `Jenkins: Load More Builds` | Select the last row under a job to load 20 more runs, up to 500 |
| `Jenkins: Copy Jenkins Link` | Copy the active build URL or select a job or build |
| `Jenkins: Copy Workbench Link` | Copy an editor deep link for a job, pipeline, or build |
| `Jenkins: Open in Jenkins` | Open the active build or node, or choose an environment, folder, view, job, build, node, or queue task |

### Current Branch Commands

| Command | Description |
|---------|-------------|
| `Jenkins: Link Current Repository to Multibranch Pipeline` | Link the active Git repository to a Jenkins multibranch pipeline |
| `Jenkins: Link Repository Here` | Choose a multibranch folder and the Git repository to link |
| `Jenkins: Unlink Current Repository from Jenkins` | Remove the stored Jenkins link for a Git repository |
| `Jenkins: Current Branch Actions` | Open the action picker for the active repository's current branch |
| `Jenkins: Open Current Branch in Jenkins` | Open the resolved current-branch Jenkins job |
| `Jenkins: Trigger Current Branch Build` | Trigger a build for the resolved current-branch Jenkins job |
| `Jenkins: Open Build for Current Commit` | Open the newest repository-verified build of local HEAD |
| `Jenkins: Notify When Current Commit Finishes` | Persist a watch for this exact repository, Jenkins job, and commit |
| `Jenkins: Manage Commit Watches` | Inspect pending watches and blocked reasons, or cancel a watch |

Current-branch PR awareness is optional and uses the GitHub Pull Requests extension when it is installed and can identify an active pull request for the checked-out repository. Otherwise Jenkins Workbench falls back to branch-based resolution.

#### Commit-aware status

The status bar answers whether Jenkins tested your checked-out commit. Examples include `Jenkins: abc1234 passed · #428`, `Jenkins: abc1234 building · #429`, and `Jenkins: abc1234 passed · local changes untested`. The newest verified attempt takes precedence over an earlier passing attempt. Queue information is job-level only: `Job queued · commit not yet verified`.

Verification requires an exact full Git SHA and matching repository identity from build metadata. HTTPS, SSH, and SCP-style remote URLs are normalized without conflating forks or guessing SSH aliases. Multiple checkouts require unambiguous evidence for the local repository. Missing or conflicting metadata displays `revision unverified`, even when the Jenkins job is green.

The search covers the selected job's newest 50 builds. `No verified build` means no matching build was verified in that window, not that the commit was never tested. The tooltip includes the full SHA, evidence, repository, branch or PR, last passing build, and search limit. The last passing build is fetched separately when outside the window; its SHA is shown only when repository attribution is verified. The existing latest-build action still opens the job's latest build regardless of revision.

GitHub Branch Source PR merge results can display `passed via PR merge` only when the build response supplies source-repository identity, the PR head SHA, merge strategy, and a merge SHA matching the tested checkout. Plugin versions that omit the merge SHA or export only `pullHash` without source or strategy evidence cannot verify that association. They retain the unverified fallback for the PR head. Other providers can qualify through exact repository-aware Git checkout metadata. The extension never uses the PR's current head or a job name as proof of what an older build tested.

Local changes include staged, unstaged, untracked, and conflicted files, but not ignored files or unsaved editor buffers. Ahead/behind counts refer to the locally known upstream without fetching; missing counts mean push status unknown. A commit ahead of that upstream may already exist on another remote.

Commit watches are opt-in and workspace-scoped. They retain the original repository, environment URL, job, and SHA after branch switches, pushes, relinking, and extension restarts. Once a build is observed, the watch follows its concrete URL even if it leaves the history window. The newest verified attempt wins. Completion removes the persisted watch before notification; the notification opens that exact build. Missing environments, changed environment URLs, inaccessible jobs, and absent revision evidence remain visible in Manage Commit Watches. Cancel watches there when no longer needed. Watches require a resolved job and known HEAD; detached-HEAD job resolution is not supported.

### Nodes

| Command | Description |
|---------|-------------|
| `Jenkins: View Node Details` | Choose an environment and search nodes by name, status, or label |
| `Jenkins: View Node Capacity` | Open the environment-wide node capacity panel |
| `Jenkins: Take Node Offline...` | Mark the selected Jenkins node temporarily offline |
| `Jenkins: Bring Node Online` | Return a temporarily offline node to service |
| `Jenkins: Launch Node Agent` | Ask Jenkins to launch the selected node agent |
| `Jenkins: Edit Node Labels...` | Edit configured labels on a permanent agent |
| `Jenkins: Disconnect Node Agent...` | Disconnect an agent, with an optional reason |
| `Jenkins: View Agent Log` | Follow recent agent output in Node Details |
| `Jenkins: Create Node...` | Create a permanent inbound agent from the Nodes group or Command Palette |
| `Jenkins: Copy Node...` | Copy a permanent agent, then review its configuration in Jenkins |
| `Jenkins: Delete Node...` | Delete a permanent agent after checking that it has no running work |

Node context menus and the Node Details **Actions** menu provide management actions. Capacity links to Node Details. Label editing changes only the configured label list; Jenkins' automatic node-name label and plugin-provided labels remain unchanged. Use Jenkins label-list syntax, including quoted labels where needed. An empty value clears configured labels. If configured labels change remotely while the prompt is open, reload before saving; unrelated configuration changes are preserved. Jenkins does not offer an atomic compare-and-swap for this update, so a small final read/write race remains.

Creation asks for a name, remote root, executor count (default 1), labels, scheduling mode, and optional description, then shows a review before creating an inbound agent. Open the agent's Jenkins connection instructions to connect it. Copy preserves the source launcher and other plugin settings and opens the new agent's Jenkins configuration page; Jenkins holds the copy from launching until you save its configuration. A failed create or copy is checked for an existing target before another attempt is offered.

Configuration changes, copying, and deletion support permanent agents; use Jenkins to manage built-in, cloud-managed, or unrecognized node types. Disconnect warns that running builds may fail. Deletion requires typing the node name and confirming, and is blocked when running work is present or activity is unknown. Activity is checked again immediately before deletion, but Jenkins does not provide an atomic "delete only if idle" operation.

The **Agent Log** tab follows recent plain-text output every three seconds while it is selected and visible. **Pause**, **Refresh**, **Retry**, and **Copy** operate on the displayed output. Each update retains at most 64 KiB and the displayed buffer at most 256 KiB; indicators identify omitted older output and catch-up on paginated Jenkins logs. Jenkins can transform log text and its byte offsets refer to the source log, so each server batch must be read fully before its cursor can be reused. Network response size is therefore controlled by Jenkins, while retained memory stays bounded. Hiding the panel or leaving the tab stops fetching. Logs and configuration XML are not persisted.

Jenkins permissions still apply: label changes require **Agent/Configure**; creation and copying require **Agent/Create** (copy also requires access to the source configuration); disconnect requires **Agent/Disconnect**; deletion requires **Agent/Delete**. Logs require **Agent/Connect** or **Agent/Extended Read**, depending on Jenkins configuration. Permission failures are reported without retrying mutations automatically.

### Filtering

| Command | Description |
|---------|-------------|
| `Jenkins: Filter Jobs` | Open the job filter picker in the view header |
| `Jenkins: Show All Jobs` | Clear job status filters |
| `Jenkins: Show Failing Jobs` | Show only failing jobs |
| `Jenkins: Show Running Jobs` | Show only running jobs |
| `Jenkins: Filter Branches` | Filter branches in a multibranch folder |
| `Jenkins: Clear Branch Filter` | Select an existing folder filter to clear |

### Organization

| Command | Description |
|---------|-------------|
| `Jenkins: Pin Job` | Pin a job or pipeline into the pinned section at the top of an instance |
| `Jenkins: Unpin Job` | Choose stored pins to remove, including inaccessible jobs |
| `Jenkins: Remove Missing Pins` | Check pinned jobs and confirm removal of entries Jenkins reports as missing |

### Watch

| Command | Description |
|---------|-------------|
| `Jenkins: Watch Job` | Select one or more jobs to watch for status changes |
| `Jenkins: Configure Watch Notifications...` | Choose [notification categories or a mute](#watch-notifications) for one or more watched jobs |
| `Jenkins: Unwatch Job` | Choose stored watches to remove without loading the Jenkins job index |

### Jenkinsfile Commands

| Command | Description |
|---------|-------------|
| `Jenkins: Validate Jenkinsfile` | Validate the active Jenkinsfile |
| `Jenkins: Select Jenkinsfile Environment` | Choose which environment powers Jenkinsfile validation and language intelligence |
| `Jenkins: Clear Jenkinsfile Validation Diagnostics` | Clear Jenkinsfile validation diagnostics |
| `Jenkins: Show Jenkinsfile Validation Output` | Show the Jenkinsfile validation output channel |

## Security

- **Jenkinsfile validation** — The Jenkins Declarative linter receives the full document, including unsaved edits. Automatic validation is enabled by default for matching files on open, change, and save when an environment is available. Review the [validation settings](#jenkinsfile-validation) before opening sensitive files.
- **Parameter visibility** — The [parameter protection rules](#build-tooltips) apply to Build Details, Build Compare and tree tooltips. Avoid putting secrets in ordinary build parameters, logs, or `tasks.json`.
- **Credential storage** — API tokens, bearer tokens, cookie values, custom headers, and Browser SSO session headers are stored in VS Code SecretStorage
- **Shared environments** — `jenkinsWorkbench.environments`, export files, and Settings Sync carry server details and an optional sign-in hint, never credentials. You confirm a server (and a Browser SSO sign-in page on another origin) declared in settings before the extension contacts it
- **Auth headers** — Basic, Bearer, Cookie, and custom headers are sent on every request, including CSRF crumb acquisition
- **CSRF crumbs** — Supports the Jenkins crumb issuer when CSRF protection is enabled
- **Transport** — The extension does not enforce HTTPS; credentials will be sent in cleartext if an `http://` URL is configured. Always use `https://` for production instances
- **Browser SSO** — Browser SSO environments open your browser for sign-in and reuse the returned session headers. Cookie, Bearer, and Custom headers remain available when your gateway requires manually supplied credentials

### Recommended Setup

1. **Use HTTPS** — Always configure your Jenkins URL with `https://`
2. **Create an API Token** — Generate a dedicated API token in Jenkins (`User > Configure > API Token`)
3. **Use a Service Account** — Consider a dedicated Jenkins user with minimal required permissions

## Troubleshooting

### Masked Build Parameters

If an ordinary parameter is masked, check the [parameter filters](#build-tooltips), job read permissions and whether the current job still defines the parameter with a compatible type. Refresh after restoring access. If Jenkins supplies insufficient type information, the value stays masked.

### Incomplete Git Commit Search

Use a full SHA and select the narrowest job or branch available. On a large server, discovering jobs can consume the request limit before history loads. Try a linked branch or increase the relevant [search limit](#git-commit-search). If access expired, run **Jenkins: Sign In to Environment** and retry. Search skips browser sign-in prompts. Jenkins may have discarded the run or omitted Git metadata. A changelog entry alone cannot confirm which revision ran.

### Missing or Paused Follows

Reopen the original workspace and check **Jenkins: Show Followed Builds** and `jenkinsWorkbench.persistFollowedBuilds`. Sign in again if needed. If the controller changed or the run identity conflicts, verify the job and build in Jenkins before stopping the old follow and following the correct run. Workbench stops tracking deleted builds and expired queue items it cannot associate with a run.

### Watched Job Is Unavailable

Check the job URL and permissions. Jenkins can return HTTP 404 for a job you temporarily cannot read. Run **Jenkins: Test Connection / Environment Diagnostics** and sign in again if needed. Restoring access lets polling resume automatically. Use **Unwatch Job** for a permanently removed job. If the job updates silently, check the master switch and the row’s mute and category settings.

### Historical Build Selection

- **Search limit reached** means the picker reached the latest 500 summaries. **Incomplete build history** means Jenkins omitted or returned unverifiable data, or a history request failed. Neither rules out an older build. Use **Enter Build Number…** or **Paste Build URL…**. A completed search with no matching build means no eligible run was found in the accessible history.
- If a number is missing or inaccessible, check the job, permissions, and Jenkins retention policy. Correct the input or use Back to choose another build. A deleted run cannot be recovered from a comparison link.
- If a run changed, restarted, or was replaced, reopen it before comparing. If the environment changed, select the current controller again. For a shared link, check the configured base URL and run **Jenkins: Sign In to Environment** if required.

### Environment Diagnostics

Run **Jenkins: Test Connection / Environment Diagnostics**, or select it from an environment's context menu. **Test Connection** is also offered after adding an environment or changing its connection settings. The panel checks connectivity and TLS, current identity, root jobs/views API access, queue visibility, nodes, CSRF crumb availability, and Pipeline syntax support. It shows the test time and Jenkins version when available.

Each result explains which features it affects and offers relevant actions, including **Edit URL**, **Edit Credentials**, **Sign In with Browser SSO**, **TLS Settings**, and **Retry**. Successful connection changes retest in the same panel. **Cancel** stops local diagnostic requests. Diagnostics do not automatically open an SSO browser, change certificate verification, or submit builds.

Authentication and API permissions are checked separately: anonymous browsing does not prove that configured credentials were accepted, and a 403 does not by itself prove invalid credentials. An unavailable endpoint may reflect permissions, routing, or a missing capability. A successful crumb check does not prove permission to trigger builds; Pipeline syntax access does not verify Declarative validation or job-specific features. Empty job, queue, or node lists are valid results.

**Copy Report** copies the displayed findings for troubleshooting without credentials, cookies, crumb values, custom header values, or raw response bodies. Reports include environment identification and the server URL. Results stay in the panel for the current session; they do not change the tree's health indicators or create diagnostic history.

### Empty Tree View

- An environment marked **Sign-in failed** or **Unreachable** could not authenticate or connect; click any warning row beneath it to retry
- Verify the Jenkins URL is correct and reachable
- Test that `/api/json` returns JSON data in your browser
- Check that your network allows connections to Jenkins

### TLS Certificate Errors

Certificate verification is enabled by default. An internal CA trusted by the OS certificate store used by the VS Code extension host should work with normal verification. Prefer a trusted certificate whenever possible.

For a self-signed or untrusted Jenkins certificate, run **Jenkins: Edit Environment...**, select the HTTPS environment, choose **TLS Certificate Validation**, and select **Allow insecure TLS**. Confirm **Allow Insecure TLS** after reading the warning. This disables both certificate-chain and hostname verification, allowing an attacker to impersonate Jenkins and intercept credentials or build data. The environment tooltip and edit menu show **TLS verification disabled** while the exception is enabled.

The exception applies only to extension-managed requests for that environment, including API calls, build actions, console streams, and artifact previews/downloads. Cross-origin redirects use certificate verification. Browser SSO and links opened in an external browser retain the browser's certificate checks.

Select **Verify certificates (recommended)** to restore verification. Changing this setting closes the environment's data panels; reopen them to use the new policy. Environment Diagnostics stays open and retests with the new settings. Changing the environment URL's scheme, host, or port resets the exception to secure defaults. Path-only URL changes preserve it.

### 403 Forbidden Errors

- Confirm your account has read permissions for jobs
- Regenerate your API token if it may have expired
- Ensure the username matches the token owner

### CSRF / Login Redirect Errors

- Verify your Jenkins user can access `/crumbIssuer/api/json`
- Check that Jenkins security settings allow API access
- Confirm you're using an API token or another supported header-based auth method
- For Browser SSO environments, run `Jenkins: Sign in with Browser SSO` to refresh the session; use Cookie/Bearer/Custom headers only when your gateway cannot return session headers through the browser flow

### Missing Build Actions (404)

- Some actions require Jenkins plugins:
  - **Replay** requires the Workflow Plugin
  - **Rebuild** requires the Rebuild Plugin
  - **Restart from Stage** requires Declarative Pipeline support from Pipeline: Model Definition
- Check that the plugins are installed and the user has permissions

### Missing Branches After a Scan

- Check the multibranch folder's scan status. **Requested** or **Queued** does not mean indexing has started; **Running** means indexing is in progress
- Open **View Scan Log** to inspect credential, repository-access, and branch-discovery errors reported by Jenkins. A completed scan does not guarantee that a particular branch matches the project's discovery rules
- **Status unavailable** means tracking could not establish the current result, rather than that the scan failed. Jenkins overwrites its indexing log at a stable URL, so a very fast scan can be indistinguishable from the previous scan. An old successful log is not treated as proof that the new request succeeded
- Reopen **View Scan Log** to retry after a connection or authentication problem. **Open in Jenkins** is available when logs/status are unavailable, unsupported, or truncated
- Editing an environment's URL or TLS policy stops its existing scan sessions. Reopen the log to connect with the updated environment

### Build Keeps Running After Stop

- A Pipeline can ignore Stop, for example when a step traps interrupts. About 15 seconds after Stop, the extension checks the build again and offers **Terminate**. If the build still runs 15 seconds after Terminate, it offers **Kill…**. Both are also available as **Terminate Build (Pipeline)** and **Kill Build (Pipeline)** on running builds, including multi-selections
- Kill always asks for confirmation: it skips post and finally blocks and can leave agents, locks, or workspaces behind
- Only Pipeline runs support Terminate and Kill. Freestyle, Matrix, and other build types are reported as unsupported and never receive the request; open them in Jenkins to handle them there
- Task cancellation (**Terminate Task**) still only sends Stop and never escalates

### Build Management Refused

- **Delete Build** needs Run/Delete; keep forever, display name, and description edits need Run/Update
- Jenkins refuses to delete or release a build that another build or a retention rule keeps; the extension checks the result and reports it instead of assuming success

### Artifact Downloads

- Artifact downloads require a file-based workspace folder. Previews work without one
- In **Build Details → Artifacts**, select up to 500 files across pages to download into one workspace folder. Their relative paths distinguish files with the same name in different directories. The download size limit applies to each file. Cancelling leaves completed files in place
- Use **Download All Artifacts as ZIP** from a build's context menu or Build Details to save Jenkins' complete archive regardless of the current search or selection
- ZIPs are saved as `<artifactDownloadRoot>/<environment>/<job segment>/<build number>.zip`, beside the folder used for individual artifacts; multi-root workspaces prompt for the destination workspace folder
- Running builds download the artifacts Jenkins has archived so far
- ZIP downloads show progress with a **Cancel** button. Cancellation or failure removes the partial download and preserves any previously downloaded ZIP; successful downloads replace it
- If downloads fail, check the `jenkinsWorkbench.artifactMaxDownloadMb` limit, which applies to the compressed size of a ZIP; set it to `0` to disable the limit

### Workspace Browsing

- Workspace browsing reflects the current Jenkins classic job workspace, not a historical per-build snapshot
- Pipeline jobs do not expose the same job-level workspace browser, so they do not show a `Workspace` branch
- If a job has not created a workspace yet, the tree will show `Workspace unavailable` or an empty workspace state

### Slow Job Search

- Adjust `jobSearchConcurrency` based on your Jenkins server capacity
- Increase `jobSearchBackoffBaseMs` if you see rate limiting
- Large Jenkins instances may take longer to index

### Source Changes Is Unavailable

- Check workspace trust, the built-in Git extension and support for `git --no-lazy-fetch`. Open a local clone whose remote matches the repository Jenkins checked out.
- Check **Build Details → Changes** for both runs. Missing, conflicting or ambiguous checkout evidence cannot be resolved from branch names, changelog entries or the current workspace revision.
- Make both commits and their objects available locally, then retry Source Changes. A temporary PR merge may exist only on the Jenkins agent. Shallow clones can show exact file differences while commit history is unavailable.
- For time or output limits, try a closer pair of builds. Other comparison sections remain available independently.

### Build Diagnostics Do Not Open Source

- Run `Jenkins: Configure Build Diagnostics` and confirm the intended local Git repository is open
- Add a prefix or regex path mapping when Jenkins prints agent or container paths
- Ambiguous suffix matches are intentionally not published; exclude generated/vendor trees or add an explicit mapping
- Check the Diagnostics card for byte/problem caps, profile validation errors, unresolved paths, or a checkout-revision mismatch
- Run `Jenkins: Show Build Diagnostic Output` for owner changes, scan byte counts, fallback use, truncation, and safe failure details

## Contributing

See the [contributor guide](CONTRIBUTING.md) for development setup, local Jenkins fixtures, and automated checks.

### Manual Testing Checklist

Use the [manual testing checklist](CONTRIBUTING.md#manual-testing-checklist) to verify workflows in the Extension Development Host. Also check these monitoring workflows on a test controller.

- Watch two branches, expand **Watched**, configure both, mute one and verify status and pending inputs still update. Restore permissions after a 404 and check the watch recovers with its preferences.
- Check success → unstable → unstable → failure → success against the [transition table](#watch-result-transitions), including an overlapping run.
- Follow a queued item and a running build. Reload, then reopen after completion and check each notification appears once. Verify **Stop Following** leaves Jenkins work running.
- Search a known PR source and merge SHA, test an ambiguous prefix, stop a broad search and inspect a partial result.

## License

This project is licensed under the [MIT License](LICENSE).

---

[Review Jenkins Workbench](https://marketplace.visualstudio.com/items?itemName=airizom.jenkins-workbench&ssr=false#review-details) on the Visual Studio Marketplace.
