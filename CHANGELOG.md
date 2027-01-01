# Changelog

## Unreleased

- Contributors: commands of an sfdx-hardis installed with `sf plugins link` start several seconds faster
- Commands no longer repeat the upgrade message of sfdx-hardis, already shown in the Dependencies view

## [8.28.0] 2027-01-01

- **Pictures of the users** of GitHub, GitLab, Azure DevOps, Bitbucket and Jira replace their initials in the DevOps Pipeline, the Pull Request window, the DORA metrics and the scratch org pool
  - The initials stay when there is no picture
  - On GitHub Enterprise Cloud, the pictures are no longer downloaded again at each refresh
- DevOps Pipeline:
  - Opens much faster, above all on projects with many Apex classes
  - Shows its last known state at once, with its date, while it updates
  - The development orgs no longer look like the Pull Requests: they are in a blue list with a cloud per org, blue for a sandbox, teal for a scratch org, dashed when nobody used it for a while. The owner is in the tooltip
  - The window of a development org starts with the Pull Requests to bring since its last backpromote, date after date, with its owner, its users and its activity on the side
  - Registering a development org opens a form, where you also choose its tags and whether it is the default org of its target branch
- Pull Request window: the manual actions of the sfdx-hardis comments are shown in bold, without stars around their name
- Questions asked by the commands:
  - Yes/no questions: the focus starts on the answer the command proposes, so Enter no longer answers Yes when the command proposes No
  - Yes/no questions: Enter on another button or on Cancel uses that button
  - Cancel on a question with several possible answers stops the command, instead of answering that nothing is selected
- GitLab and Azure DevOps: connect with your GitLab CLI (glab) or Azure CLI (az) login, no token to create
  - The extension installs the tool and opens its login in a terminal when needed
  - The Microsoft sign-in and the pasted tokens are still there
- Copying a cell with a user name, like the username in the Orgs Manager, no longer copies the initials
- A panel whose script did not load completely loads it again instead of staying empty

## [8.27.0] 2026-12-31

- DevOps Pipeline:
  - The feature branches are listed per target branch, with the Pull Requests that need you first. A click on a row opens the Pull Request, a click on its status opens the job, and the status pulses while the job runs
  - The development orgs are listed per target branch, with their owner, tags and Pull Requests to backpromote, and a + to register one
  - The Feature branches view is now named Pull Requests, or Merge Requests on GitLab
  - The buttons are in a row above the diagram, with the number of branches, Pull Requests and orgs, Versions is a toggle, and the legend opens with its own button
  - Fix the backpromote of a development org that could open on another org: it asks to connect to the org first when needed
  - The branches with the most branches behind them are at the bottom of the diagram
- Command runner: a card at the end tells how the command ended, with a mascot, a button to go to the error, and confetti on success (they can be turned off in the extension settings). A command you stop is no longer shown as failed
- ServiceNow: a new ServiceNow URL setting in Pipeline Settings links the tickets of the DevOps Pipeline, even before you connect to ServiceNow. The login no longer asks for the URL when it is already known
- Security: bump ws and js-yaml to fix security advisories
- Security: upgrade the telemetry library, which removes an OpenTelemetry package that has a security advisory

## [8.26.1] 2026-12-30

- Pipeline Settings: a Git provider setting, Autodetect by default, declares the provider of a repository whose host does not name it
- GitHub:
  - Connect with your GitHub CLI (gh) login, no token to create: the extension installs the GitHub CLI and opens its login in a terminal when needed, then connects as soon as you confirm in the browser
  - Repositories on GitHub Enterprise Cloud with data residency (`*.ghe.com`) are detected and connect to their own API. The VS Code sign-in is no longer offered for enterprise hosts, as it only works for github.com
- Security: bump minimatch to fix a security advisory

## [8.26.0] 2026-12-29

- DevOps Pipeline, development orgs:
  - Choose the **default development org** of each target branch and give **tags** to the orgs, so coding agents find the org to work in. Both are in the Edit form of a development org, and the tags to choose from are in the Pipeline Settings
  - The Dev orgs view shows the tags, and a star on the default org
  - Save and Remove no longer open a command tab: the window closes once it is done and the diagram is updated at once, or it stays open with the reason when it failed
  - The development orgs show up as soon as they are read, and the Dev orgs view tells when they are still loading or why they could not be read
- No more endless loading:
  - DevOps Pipeline: the diagram shows even when the git provider or the ticketing provider (Jira, ServiceNow...) does not answer, and the Pull Requests are added once the git provider answers
  - Status and Dependencies views: they load even when the multithread mode can not start on your computer
- DevOps Pipeline: on GitLab, a major branch no longer shows the deployment check of another branch that is on the same commit
- Metadata Retriever: a long metadata name shows its beginning, instead of only `…`, and the full name in its tooltip
- Contributors: with F5, the Status and Dependencies views load again, network requests get their answers, and the debugger no longer slows down the Salesforce CLI commands run in the background

## [8.25.0] 2026-12-27

- DevOps Pipeline: the package files menu has a Deploy On Change Only entry, to view and edit the metadata that is deployed only when it differs from the target org (Profiles are not allowed in it)
- Pipeline Settings and DevOps Pipeline: the Agent tab and the AI Suggested Fixes card are removed, as sfdx-hardis no longer runs a coding agent to fix deployment errors
- Metadata Retriever: hide the changes made by a user, such as Automated Process, from the row menu
- Security: bump axios, es-toolkit, postcss-selector-parser and the packaging tools to fix security advisories
- Contributors: the numbered markers of the sfdx-hardis command screenshots are at the right height from the first capture of a run

## [8.24.0] 2026-12-18

- Orgs Manager: drag a group below another one, collapsed or not, with a single line showing where it will land
- Dependencies: the Salesforce CLI upgrade uses the right command when the CLI was installed with npm under Homebrew or a Node version manager, or with the macOS installer, and warns you when the upgrade did not change the version or when several Salesforce CLI installs are in your PATH
- Dependencies: the Salesforce CLI is no longer shown as to upgrade right after its upgrade, and a refresh no longer hides the plugins that have a newer version

## [8.23.0] 2026-12-13

- Replacement Rules panel: the Preview tab has a button to write the fixes that are the same for every org in your local files, and commit them if you want
- Pipeline Settings:
  - The Deployment tab has a switch, on by default, to skip the metadata deployment when a Pull Request changes no metadata: turn it off to always deploy
  - The Danger Zone tab links to a page that explains why and when to use each of its settings, and lets you set the Pull Request comments, deployment actions and split deployment jobs switches
- Orgs Manager:
  - Your orgs are grouped by project automatically (sandboxes with their production, scratch orgs with their Dev Hub), and you can rename, reorder or delete the groups, create your own, drag orgs between them or to another place in their group, and reset the order of a group or all your group changes
  - The Type column shows each org in the color of the window coloring, and the group of the opened project is tagged, listed first and ordered like the pipeline (production, then preprod, uat, integration...). Scratch orgs are now teal, and a sandbox outside the opened project is grey
- Metadata Retriever: Recent Changes shows as Deleted the components created and then deleted before source tracking synced, instead of Created
- New README and Marketplace description: the productivity workbenches and the CI/CD pipeline side by side, the free course and its badges, and Cloudity services
- Security: bump dompurify, ws, cross-spawn, glob and minimatch to fix security advisories

## [8.22.0] 2026-11-29

- Promotion branches, Backpromote, Replacement Rules, Org Initialization, delta deployment with dependencies, the Apex Tests tab of Pull Requests and Unused PS Licenses are no longer labelled Beta
- The **Import AI agent skills** command is removed from the menus: Cloudity Agentic Factory is now distributed as private plugins of your coding agent
- Documentation Workbench: the AI provider settings use the new LLM API names of sfdx-hardis, and replace the former LangChain ones when you save (requires sfdx-hardis 8.28.0)
- Commands launched by the extension use only the git provider and ticketing credentials of the extension: sfdx-hardis never reads a token from `gh`, `glab` or `az` for them, and makes no call to check the token
- Upgrade **i18next** to 26.7.2, which fixes a denial of service through recursive object merging (CVE-2026-63402)
- DevOps Pipeline:
  - The window of a development org shows **Open** when you are connected to the org, and **Connect** when you are not
  - The **Versions** button shows a spinner while the versions load
- Pipeline Settings: new **Versioning** tab that groups the release versioning settings
- Disabled colored buttons look inactive, in every panel
- Azure DevOps: commands run from the extension (Backpromote and the others that read the git provider) use the Microsoft session the DevOps Pipeline is connected with when no Personal Access Token is stored, instead of reporting a missing token (requires sfdx-hardis 8.28.0)

## [8.21.0] 2026-11-23

- DevOps Pipeline: new **Handle release versioning** branch setting (Pipeline Settings), for projects that version their releases (requires sfdx-hardis 8.27.0)
  - A **Versions** button, off by default and remembered, shows the version of each branch and org and the version each promotion will create
  - A new **Releases** tab lists the versions with their tag, Release and release notes
  - Versions load only when you ask for them, so the pipeline opens as fast as without them
- Pipeline Settings: new **Release versioning: tag format of release candidates** and **values of the tag format variables** settings, to name the release candidates of each branch your own way, with a new editor for settings that map names to values
- Contributors: the UI test harness can run sfdx-hardis commands against real orgs and capture them, for the screenshots of the sfdx-hardis command pages.
- Backpromote: fix the parent branch list when target branches are configured with a label, such as `preprod,HOTFIX tickets`
- DevOps Pipeline: upgrade MermaidJS to 12.3.0, which fixes six security advisories of MermaidJS and KaTeX, with the same diagram as before.

## [8.20.0] 2026-11-16

- Audit menu: new **What Will Break** command, to find what dated Salesforce changes will break in an org, when, and what to do. It replaces the Legacy API and Release Updates commands, which leave the menu (requires sfdx-hardis 8.25.0).
- Command runner: the main report of a command is the first report button, in a stronger color than its detail reports (requires sfdx-hardis 8.25.0).
- Deployment actions, **Browser** type: a **Documentation** button opens the page of the selected setting on the Browserforce documentation site (Browserforce 7.1.0 or later).
- Deployment actions, **Browser** type: the editor asks for Browserforce 7.2.0 or later, which can rename the API name of a picklist value.
- Renovate waits until a dependency release is 14 days old before opening an upgrade Pull Request. Security fixes are still proposed at once.
- Contributors: the documentation screenshot harness clicks the branch nodes and the contribution cards where the view switch of the DevOps Pipeline put them, and crops the cards pictures at their new place.
- Pull Request window: a long line of a job log or of a comment code block wraps instead of making the block scroll sideways.
- Pull Request window: search the description and the comments of the Validation, Code Quality and Deployment tabs, from the search icon of its header or Ctrl+F
  - Matches are highlighted and the collapsed sections holding one open
  - Each tab shows its number of matches, and Enter jumps to the next one across the tabs
  - A filter keeps only the runs whose comment matches
- Ctrl+F opens the VS Code find bar in the other panels

## [8.19.0] 2026-11-08

- **Browserforce** ([doc](https://sfdx-hardis.cloudity.com/salesforce-devops-work-on-user-story-deployment-actions-browser/)): apply with your Pull Request the Setup settings the Metadata API cannot deploy.
  - Deployment actions: new **Browser** type, with a form for the Browserforce setting (requires sfdx-hardis 8.24.0).
  - Org Initialization: new **Browser** and **User Access Policies** steps, with the same setting form and the policy picker of the deployment action editor (requires sfdx-hardis 8.24.0).
- **Scratch org snapshots** ([doc](https://sfdx-hardis.cloudity.com/salesforce-devops-setup-scratch-org-pool/#use-scratch-org-snapshots-for-pull-requests)): the scratch org of a Pull Request starts from a snapshot of its target branch.
  - Pipeline Settings: a major branch turns it on (`useScratchOrgSnapshot`) and sets how many snapshots to keep (`scratchOrgSnapshotKeep`), in the Dev Hub section of its branch settings.
- **Development orgs list** ([doc](https://sfdx-hardis.cloudity.com/salesforce-devops-dev-orgs/)): see the developer sandboxes and scratch orgs of the team and the Pull Requests each one misses since its last backpromote (requires sfdx-hardis 8.24.0).
  - DevOps Pipeline: a switch on the diagram shows the **Major branches**, the **Feature branches** (default) or the new **Dev orgs** view.
  - Click the count of missed Pull Requests to start a backpromote, and use **+** to register an org.
- **Agentforce agents in CI/CD** ([doc](https://sfdx-hardis.cloudity.com/salesforce-ci-cd-agentforce-agents/)): retrieve an agent, then publish and activate it in each org with your Pull Request (requires sfdx-hardis 8.24.0).
  - New menu entry **Retrieve an Agentforce agent**, to get an agent version with the components it uses from an org.
  - Deployment actions: new **Publish Agentforce Agent**, **Activate Agentforce Agent** and **Create Agentforce Agent Running User** types, the agent picked from the agents of the project sources.
  - The **Agentforce agents deployment actions** source cleaning adds the publication and the running user to the Pull Request at each User Story save.
- DevOps Pipeline: the Pull Request count bubbles of the branches no longer become giant when the diagram was drawn while the panel was in the background.
- Dependencies: when several sf CLI plugins are upgraded at once, one that fails to install no longer stops the others.

## [8.18.0] 2026-11-06

- DevOps Pipeline: when ticking User Stories for a promotion, **Selected only** shows the ticked ones, and **Select from a list** ticks the Pull Requests named in pasted text (release notes, an email, a spreadsheet column), directly or through their tickets, saying where each one was found
  - A Pull Request whose description only mentions a pasted ticket is listed apart with the text around it, and ticked only when asked
- DevOps Pipeline: hovering a ticket id shows where the Pull Request mentions it (title, description, branch, or the story a promotion carries), with the text around it
  - The Tickets tab marks each ticket as a strong match (named in a title, a branch or a carried story) or a weak one (only mentioned in descriptions)
- A file sfdx-hardis asks to open (a report, a conflicting file of a promotion) opens even when its name holds URL-encoded characters, like `Account %28Sales%29 Layout.layout-meta.xml`
- Documentation screenshots: the promotion conflict question shows the new "solve now" and "keep the source version" answers of sfdx-hardis
- DevOps Pipeline: the deployment arrow of a major branch shows its last real deployment again, no longer replaced by a scheduled run or by a run of the major branch deployment check
- DevOps Pipeline: with the new **Enable major branch deployment check** setting (Pipeline Settings), each major branch node shows whether the branch still deploys to its own org, from the last scheduled check job
  - Green when deployable, red when not, pulsing while a check runs, lighter and dashed when the result is older than the validity you set or a deployment ran since
  - The last tab of the branch window shows the result, its date and duration, and a link to the job

## [8.17.1] 2026-11-02

- Welcome page: a new band opens the free [sfdx-hardis training course](https://sfdx-hardis-training.cloudity.com/), its hands-on labs and badges, until you close it
- Command panel: a progress bar that ends with nothing to process shows as completed instead of staying on "Starting..."

## [8.17.0] 2026-10-30

- DevOps Pipeline: with the new **Detect manual cherry-picks** setting (Beta, Pipeline Settings), User Stories cherry-picked by hand into the next branch are shown in the branch they reached, and the ones only partly or probably cherry-picked are flagged (requires sfdx-hardis 8.21.0)
- Contributors: the Replacement Rules documentation screenshots are zoomed out so every column of the Rules and Values per org tables can be read, and the rule editor is captured for each rule type (Set XML value, Remove XML element, Find and replace), with the whole form visible
- Welcome page at startup: opens once VS Code has settled, and opens again by itself if it stayed blank after the "Could not register service worker" error

## [8.16.1] 2026-10-27

- Guinea Run
  - Once loaded online, the game also plays offline, and its offline message says so
  - Your progress follows you in every project you open in VS Code
- Security: bump dompurify, undici, fast-uri, serialize-javascript and jira.js (which moves zod to 4.x)
- Data Workbench: `export.json` ends with a newline, so MegaLinter no longer pushes a fix commit on the Pull Request that adds a data workspace
- Training screenshots: the merge editor capture uses a permission set where each side adds a whole block, as in the real Lab 2.7 file

## [8.16.0] 2026-10-19

- Links opened from a panel keep their `#`: a Pull Request created from the creation link of a promotion no longer shows `%23` instead of the headings and the Pull Request numbers of its description
- Deployment actions: new **User Access Policy** type, to activate User Access Policies after a deployment, which leaves them in Design, and optionally apply them to all users, picked from the policies of the org and the project (requires sfdx-hardis 8.20.0)
- Pipeline Settings: new ServiceNow setting to turn off the work notes written on the records when they are deployed
- Dark theme: the separator lines between the sections of a panel (DORA Metrics, Pipeline Settings, Welcome...) are visible again
- Pull Request window: when the deployment actions are read from another branch, the note says that checking it out is what shows Retry and the editing buttons
- Welcome page: a guinea pig now lives next to "friends", and it hides a small game (needs an internet connection)
- Contributors: the screenshot mock takes the Org Initialization, Scratch Org Pool and Replacement Rules data from the universe overlay, so the training screenshots show its own project

## [8.15.0] 2026-10-19

- New **Replacement Rules panel** (Beta) to edit the values, secrets and XML removals applied to metadata before each deployment, with sortable tables, opened from the settings menu of the DevOps Pipeline (requires sfdx-hardis 8.19.0)
- New **Org Initialization panel** (Beta) to order, enable and edit the steps that set up new scratch orgs and sandboxes, opened from the settings menu of the DevOps Pipeline (requires sfdx-hardis 8.19.0)
- Find where a SOQL field is used: right-click a field in a SOQL query (Apex, query string or `.soql` file) and choose **SFDX Hardis: Find where this SOQL field is used** to open the Metadata Dependencies panel on that field. Relationship paths, aliases and subqueries are followed to the right object
- Contributors: the MegaLinter skills and agents for Claude Code come from the MegaLinter plugin, enabled in `.claude/settings.json`, instead of copies in `.claude/`
- Backpromote panel: Back no longer offers to merge the parent branch into a branch whose Pull Request was merged and deleted, a merge that could only end in conflicts
- A Cloudity icon in the status bar opens the Welcome page. Hide it with the "Show Welcome Status Bar Item" setting, in the extension Settings panel
- With several VS Code windows open, an sf hardis command typed in the integrated terminal shows its UI in the window of that terminal, instead of in the first window opened. Terminals opened before the extension started need to be reopened once.
- Command panel: the duration in the header counts up every second while the command runs, instead of staying at 0s until the next log line, and no longer restarts at 0s when the CLI connects.
- SF Merge Driver status bar item: in a git worktree, it shows the merge driver as enabled once enabled, and a click disables it, instead of always showing it disabled.
- DevOps Pipeline with Azure DevOps connected through the Microsoft account: the Pull Requests and builds keep showing after the session token expires (about an hour), instead of disappearing while still showing as connected. With several VS Code windows open, every window shows them, not only the one opened last. A window opened before the Microsoft session was available connects once it is.
- Pipeline Settings opens right away: the custom functions list loads in the background instead of delaying the panel
- DevOps Pipeline: the buttons at the top right all have the same size and icon color, line up with the Show feature branches toggle, and the two menus show a tooltip

## [8.14.1] 2026-10-15

- Orgs Manager, Status section and DevOps Pipeline: the Open button opens the org in a browser tab when the Salesforce CLI runs in container mode (Agentforce Vibes, a dev container), instead of doing nothing. VS Code opens the link itself, in terminal mode too, and says so when the link could not be opened
- Backpromote panel and Pull Request window: a developer org is named by the sandbox part of its instance URL or by its alias, like the Backpromotes comment of sfdx-hardis, never by an org id

## [8.14.0] 2026-10-13

- Scratch Org Pool: a new panel, opened from the DevOps Pipeline menu and the commands menu, shows the scratch orgs available in the pool, who took the last ones and the failed creations, and lets you get a scratch org, refill or reset the pool
- The links to the [Salesforce DevOps with sfdx-hardis](https://sfdx-hardis-training.cloudity.com/) course point at its final address
- DevOps Pipeline: the My Pull Request card finds a Pull Request you have just created in the browser as soon as you come back to VS Code, instead of saying it does not exist for up to a minute

## [8.13.0] 2026-10-11

- DORA metrics: a new panel, opened from the DevOps Pipeline menu, shows how often, how fast and how safely each major org is deployed, with the time a change takes to reach production, what needs attention, the failed deployments and the contributors
- DevOps Pipeline: the Validation, Code Quality and Deployment tabs of a Pull Request have a Files button on each job, listing the report files the job published (by folder when there are many) and opening them in VS Code, on GitHub, GitLab and Azure DevOps
- DevOps Pipeline: the Pull Request window opens as soon as it is clicked, with its title and header, while the rest loads.
- DevOps Pipeline: a job that is still running shows in the Validation, Code Quality and Deployment tabs of its Pull Request, with a link to the job, and the step of the journey moves while it runs
- DevOps Pipeline: the jobs of a Pull Request say how long they have been running, and how long they took once finished
- DevOps Pipeline: each branch in the journey of a Pull Request names the Pull Request that carried it there, or the open one it is waiting for
- Fix the grey text of the panels (authors, dates, descriptions), unreadable on a light panel when VS Code uses a dark theme
- Deployment actions: a manual step to do before the deployment is always checked by the validation job, and its dialog no longer offers another context
- DevOps Pipeline: a Pull Request into a branch the pipeline does not declare points at a box named after that branch
- Fix a Pull Request opened from a link on a given tab, which could show its first tab instead
- Fix the window of a merged Azure DevOps Pull Request, which showed it as closed, without its journey

## [8.12.1] 2026-10-09

- DevOps Pipeline
  - Git and ticketing providers connect on their own from the credentials of the `.env` file at the root of the repository (GitHub, GitLab, Azure DevOps, Bitbucket, Jira, ServiceNow, Aha!), named as the sfdx-hardis CI/CD variables, and the commands launched by the extension receive them too
  - Credentials you enter in the extension always win over the `.env` file, a `.env` credential that does not work leaves the provider disconnected without any message, and a provider you disconnect stays disconnected until you connect again or restart VS Code
  - Fix ServiceNow ticket links, which opened a "Page not found" page on the Next Experience UI
- Showcase screenshots: the Validation and Deployment tabs of the Pull Request window show the new layout of the sfdx-hardis comments
- Training screenshots: the project fixture turns on the stop of a validation on a pending manual step, like the course does

## [8.12.0] 2026-10-07

- Metadata Retriever: pick a retrieve mode. **Auto**, the default, brings Profiles back complete with only the permissions they grant
- Metadata Retriever no longer keeps the empty CustomObject file written when a field is retrieved without its object
- Metadata Retriever: retrieving the same items again right after a retrieve writes the files again, instead of reusing the previous result

## [8.11.0] 2026-10-06

- DevOps Pipeline
  - Connect to **Aha!** as ticketing provider, to see the name and the status of the features of each Pull Request
  - Pipeline Settings opens on its first tab, Deployment, instead of Custom Functions
- Backpromote: **Back to my branch** no longer offers to merge the parent branch into itself, or when it is already merged
- Orgs Manager: **Open** opens the org at every click, and says why when it can not
- A token or a password asked by a command is hidden while you type it
- Git
  - Upgrade simple-git to v4 to fix security advisories, keeping the git environment variables set by VS Code, CI runners and proxies
  - Git hooks, aliases and merge drivers run by the extension's git commands must spell git options in full: an abbreviation such as `--dry` for `--dry-run` is now refused
- Documentation
  - The DevOps Pipeline animation follows one Pull Request and its deployment actions, from review to deployed
  - The overwrite management page shows package-no-overwrite.xml in the package viewer

## [8.10.0] 2026-10-04

- DevOps Pipeline
  - A **Pull Requests explorer** finds any Pull Request: the search button of the toolbar looks it up by number, title, branch, author or ticket, among the ones of the pipeline and on your git provider
  - A Pull Request opens in the panel from the explorer, the diagram, the Open Pull Requests tab, the Backpromote panel and command results, and **Previous** and **Close** bring back the window you came from
  - Its window shows its way through the pipeline as a path, its description in a **General** tab, and the comments posted on it in **Validation**, **Code Quality** and **Deployment** tabs, with the banners of sfdx-hardis and MegaLinter
  - A promotion, or a merge between two major branches, lists the Pull Requests it carries in a **Pull Requests** tab
  - The Pull Requests tab of a branch is a list you can filter by number, title, author, branch or ticket, where each story names the promotion that carried it
  - The Tickets tab shows statuses as pills that filter the list
  - A warning says so when you edit the deployment actions or test classes of a Pull Request that is not the one of your branch
  - The window of a Pull Request shows its deployment actions and test classes when its branch is not the one checked out: they are read from its branch, and changed once that branch is checked out
  - The diagram loads faster on projects with many Pull Requests and tickets
  - On GitHub, a failed or cancelled run is no longer shown green, and the deployment status of a branch no longer counts MegaLinter or the checks of its Pull Requests ([#529](https://github.com/hardisgroupcom/vscode-sfdx-hardis/issues/529))
  - An error message says when the project configuration cannot be read, for instance when a merge left git conflict markers in `config/.sfdx-hardis.yml`
- Deployment actions
  - Recover an action that failed after a merge, without running the deployment again: the Deployment Actions tab groups the actions by Pull Request, in the order they run, with the status of each one in the org of the branch, and a failed or stopped action can be retried, marked as done, or moved to your Pull Request to fix it
  - The action editor shows the Pull Request an action was moved from
  - In the window of your Pull Request, each action has a **Run in my org** button (**Rerun** after a failed try) to test it in your developer org before the merge
  - **Mark as done** records the action in the background, and shows its result about twice as fast
  - A new **Run Batch** action runs an Apex batch class once, before or after the deployment, and can wait for it to succeed
  - When several Pull Requests carry the same action, it runs once per deployment, and the Next promotion view and the Backpromote panel show which actions run with another one ([sfdx-hardis#2271](https://github.com/hardisgroupcom/sfdx-hardis/issues/2271))
  - When the tab lists several Pull Requests, **Total** pills add up their actions for the status in the branch or the next promotion, and a click on one hides or shows those actions ([sfdx-hardis#2274](https://github.com/hardisgroupcom/sfdx-hardis/issues/2274))
- Command execution tab
  - **Run again** replays the command in the same tab, instead of opening a new one ([sfdx-hardis#2272](https://github.com/hardisgroupcom/sfdx-hardis/issues/2272))
  - A command tab no longer jumps to another editor group, or takes the focus, when its command starts running
- Metadata Retriever: recent changes no longer list one row per file of a Lightning Web Component, which made a retrieve of every row fail. When the Salesforce CLI does not know a metadata type (ex: GenOpAgentConfig), the error names the type and the rows to untick.
- The README links the [Salesforce DevOps with sfdx-hardis](https://sfdx-hardis-training.github.io/) course at its new address.

## [8.9.2] 2026-10-02

- Deployment actions: a **Schedule Batch** action can now pick an Apex class that is in the project and not in your default org yet, and the list says so. It also lists the global schedulable classes of the installed packages.

## [8.9.1] 2026-10-02

- DevOps Pipeline with [promotion branches](https://sfdx-hardis.cloudity.com/salesforce-devops-promotion-branches/) (Beta): a User Story carried by a merged promotion is no longer counted in the branch it left once the branch it reached has gone live, as merged promotions are now read from the git provider ([sfdx-hardis#2260](https://github.com/hardisgroupcom/sfdx-hardis/issues/2260)).
- Metadata Retriever: the filter buttons stay aligned when the panel is narrow. They used to stack one per line, touching each other, while the **Full metadata** and **Check local files** toggles stayed pinned to the right of that stack. The toggles now move onto their own line under the buttons, and a button label is never squeezed.

## [8.9.0] 2026-09-29

- Add the **Metadata Dependencies** panel: find which components of an org use an Apex class, a Flow, a field or any other metadata
  - Open it from the Metadata Retriever row menu, the right-click menu of metadata files, the Commands menu or the Org Monitoring page
  - Open each dependent's local file or its Setup page, drill down to what uses it, and retrieve the selected ones into the project
  - Generate a CSV/Excel report on request
  - Pick the type among every metadata type, and get API name suggestions from the org as you type
  - See what a component uses too, from the panel, the Metadata Retriever and the right-click menu of metadata files
  - The Used by / Uses switch answers at once, and a search already run shows its last result while the org is read again
- The DevOps Pipeline shows feature branches by default. Turn off **Show feature branches** to hide them.
- Each workbench has a **?** button in its header that opens its new [user guide](https://sfdx-hardis.cloudity.com/vscode-extension/) on the documentation site.
- Deployment actions: the SFDMU workspace list shows the label of every workspace, including one labelled like its folder, which read "Label not defined in export.json".

## [8.8.1] 2026-09-26

- Org Monitoring: in a monitoring repository, the panel shows the CI/CD repository that deploys to the org (`deploymentRepository`) and opens it in a new VS Code window, or invites you to set it so that [coding agents](https://sfdx-hardis.cloudity.com/salesforce-monitoring-metadata-backup/#ask-questions-with-a-coding-agent) can search it too.
- Saving documentation settings or an org color no longer overwrites a `.sfdx-hardis.yml` that has a YAML syntax error: the save fails and names the file to fix.
- Deployment actions, pipeline settings and monitoring settings are written in YAML that MegaLinter leaves alone, so saving an action no longer brings a "chore(megalinter): apply linters fixes" commit onto the branch of its Pull Request.
- Backpromote (Beta): a scratch org is named by its alias in the panel, not by its org id.
- Pipeline Settings: [promotion branches](https://sfdx-hardis.cloudity.com/salesforce-devops-promotion-branches/) (Beta) gain `promotionConflictMarkersIgnoredFiles`, the files allowed to hold git conflict markers.
- Command execution panel: a sub-command that fails no longer marks a run that completed successfully as Failed. A promotion assembled with a cherry-pick conflict committed on purpose read Failed next to its own "Command success" line.
- README: Level 3 of the [sfdx-hardis training](https://hardisgroupcom.github.io/sfdx-hardis-training/) now has 11 labs, with the new lab on promotion branches.
- Documentation screenshots: the promotion conflict shown in the editor is the block git really writes, not a simplified one.

## [8.8.0] 2026-09-23

- Org Manager: a scratch org no longer reads as disconnected. `sf org list` never probes one, it asks its Dev Hub, and the panel only looked at the probe, so every scratch org lost its **Open** action and was offered **Reconnect** instead.
- [Promotion branches](https://sfdx-hardis.cloudity.com/salesforce-devops-promotion-branches/) are no longer experimental: the DevOps Pipeline buttons, the Pipeline Settings and the README now read Beta.

## [8.7.2] 2026-09-22

- A panel or a tree reading data in the background no longer opens a command execution tab. The DevOps Pipeline opened one for `hardis:project:function:list` on every click and every refresh.

## [8.7.1] 2026-09-22

- Command execution panel: a command can name itself through the new `commandLabel` WebSocket event. The label takes the place of the command line in the header and the command line becomes its tooltip, so a training command reads as "Set up my training environment" instead of `training.mjs init`. Commands that do not send it are unchanged.
- The first training command a person runs switches Advanced details on, so a learner sees the steps rather than a folded summary. It happens once: from then on the setting is theirs and the panel reads it as usual.
- Dependencies panel and Setup panel: check that the SFDX Hardis extension itself runs its latest published version, and offer to update it. A preview build more recent than the latest release is not reported.

## [8.7.0] 2026-09-20

- Commands menu and Welcome page
  - **Welcome page** is always the first entry, above the custom menus a project declares
  - The custom menus of the project show as soon as its configuration is read, without waiting for the menus that installed plugins provide
  - The lessons of the sfdx-hardis training course run in the Command Runner panel instead of a terminal, with their questions and the files they write, and only in a clone of the course
- Custom functions: declare your own Node.js, Python or Bash scripts as deployment action types, from a new **Custom Functions** tab in Pipeline Settings
  - The deployment action editor offers them next to the built-in types, and builds its form from the inputs each function declares (text, number, checkbox, picklist, long text, secret)
  - A secret input asks for the name of a CI/CD variable, never for its value
  - Requires sfdx-hardis 8.9.0
- DevOps Pipeline
  - With the generic ticketing provider, the tickets of Pull Requests show their title and status when the project sets `genericTicketingProviderDetailsUrlBuilder`
  - The No Overwrite and Destructive Changes packages open even when the file does not exist yet, and the first item added creates it
- Pipeline Settings: the **Monitoring repository** of a CI/CD project can be set on the Salesforce Project tab, and the Org Monitoring Workbench then offers to open it
- A choice the extension saves (a decision taken in the Backpromote panel, a panel preference, a cached org list) is no longer lost when VS Code silently drops the write that carried it
- Icons that showed as an empty square are fixed: the Publish Community action type, the custom function cards, and the Node.js, Git, Salesforce CLI, SFDMU, sfdx-git-delta and sf-git-merge-driver rows of the Setup panel

## [8.6.1] 2026-09-14

- Questions asked in the command panel
  - Fix the panel going blank when typing in the search box of a question that listed the same option twice
  - When a question cannot be displayed, show a message with a Cancel button instead of leaving the command waiting for an answer
- Deprecate the user input modes other than the LWC User Interface, which the DevOps Pipeline, Backpromote and Setup panels are not built for: a warning now offers to switch, and they will be removed in a future version
- Dependencies and Setup panel: warn when the installed preview version of sfdx-hardis is older than the published one, and offer to upgrade

## [8.6.0] 2026-09-13

- sfdx-hardis 8.8.0 is now the minimum version, needed by the Backpromote panel
- **Backpromote (Beta) panel**: deploy into your developer sandbox what your teammates merged in the parent branch, from the DevOps Pipeline or the commands menu ([guide](https://sfdx-hardis.cloudity.com/salesforce-devops-backpromote/))
  - Review the metadata, deletions and deployment actions, and choose for each item that differs: overwrite, keep your version or merge
  - Hand the merges and the deployment errors to a coding agent with one copied prompt
  - Pick up where you left off when you open the panel again, or start again
- DevOps Pipeline: a User Story promoted further is shown only in the branch it reached (the "Show already promoted Pull Requests" toggle is gone), and the Promotions column comes last in the Pull Requests tab
- DevOps Pipeline: Pull Request and ticket details load faster on large projects
- Pipeline Settings: a table of a list setting (`allowedPromotionSteps`, `monitoringCommands`, installed packages...) now takes the whole width of the panel instead of shrinking to its content, which printed branch names one character per line
- DevOps Pipeline: promotion branches named `promotion/<source>/<target>/<YYYY-MM-DD>-<HHMM>` by sfdx-hardis (with `-2`, `-3`... when the name was taken) are recognized, next to the `<YYYY-MM-DD>-<counter>` names of earlier promotions

## [8.5.2] 2026-09-10

- **Salesforce CLI 2.151.6 is now the version the extension installs and checks against**: the published `latest` (2.150.6) ships a broken `sf plugins` command, which prevents the extension from listing the installed plugins
  - The recommended version is a floor, not a fixed target: as soon as npm publishes 2.151.6 or a later version as `latest`, that version is used again and no downgrade is ever proposed
  - The version is also pinned for a Salesforce CLI installed with the Windows, macOS or Linux installer, which used to be upgraded to whatever `sf update` picked
- Automatic dependency updates no longer run again and again when an upgrade does not take effect: they are attempted once per session, so a broken Salesforce CLI release cannot put the extension in an endless install loop

## [8.5.1] 2026-09-09

- A configuration file left unreadable by git conflict markers no longer breaks the DevOps Pipeline, Pipeline Settings and the status bar: the configuration read earlier in the session is used, with a warning in the output channel naming the file to fix
  - Concerns `config/.sfdx-hardis.yml` left with conflict markers after a merge or a promotion cherry-pick, or committed on purpose by `sf hardis:project:promotion:create --on-conflict commit-with-markers`
  - Only a configuration that was actually read is reused: a project whose configuration is broken from the start still fails as before
- **DevOps Pipeline on GitLab**: the CI status of a merge request is the one its own page shows, the pipeline of its head commit, instead of the worst of every pipeline that ever ran on it
  - A merge request commonly has two pipelines on the same commit, the detached merge request pipeline that validates it and the branch pipeline of the push that created the branch: a failed branch pipeline drew the merge request red on the diagram while GitLab showed it green
  - The newest merge request pipeline wins, the newest of all pipelines when the project runs no merge request pipelines, and nothing when none ran, so the chip stays unknown instead of green
  - The deployment status of a major branch keeps reading the branch pipelines only, and the newest pipeline is now chosen by its date instead of the order the API answered in, so a retried or canceled older run is never reported as the current one
- **DevOps Pipeline with promotion branches**: a User Story a promotion has just carried into a branch is listed in that branch, in the table of its window as well as in the node counter
  - It was marked as already promoted in both the branch it left and the branch it reached, so it vanished from both windows and both counters
- `js-yaml` upgraded to 4.3.2 to fix [GHSA-2883-xcg3-v3hh](https://github.com/advisories/GHSA-2883-xcg3-v3hh)

## [8.5.0] 2026-09-08

- **DevOps Pipeline: [promotion branches](https://sfdx-hardis.cloudity.com/salesforce-devops-promotion-branches/) (experimental)** (sfdx-hardis `enablePromotionBranches`, off by default)
  - A promotion Pull Request (`promotion/<source>/<target>/<date>-<counter>` branch declaring the User Stories it carries with `promotionPullRequests` in its description) opens in read-only mode, listing the deployment actions, tickets and Apex test classes of the declared Pull Requests
  - A major branch window expands the promotion Pull Requests it contains with the stories they declare, marked "Carried by", so the `preprod` and `main` lists show what is really promoted
  - Stories already shipped through a merged promotion branch are marked "Already deployed via" in the window of the branch they are still waiting in
  - `enablePromotionBranches` is a setting of the **Danger Zone** in Pipeline Settings, read from the project config (the level sfdx-hardis applies to every branch). The settings panel now completes the schema published by sfdx-hardis with the properties bundled in the extension, so a setting this version knows is shown even before sfdx-hardis publishes it
  - The lists and counters of the pipeline leave out the Pull Requests that **move** other Pull Requests: a merge between two major branches, and a promotion Pull Request. Everything that carries its own change stays listed, whatever the branch is named (`feature/`, `fix/`, `retrofit/`, `hotfix/`...)
  - The **Show merge and promotion Pull Requests** toggle at the top of the branch window brings the others back
  - Major-to-major merges are filtered for **every** project, promotion branches or not: such a merge is plumbing in any pipeline. A `promotion/` branch is only treated as a vehicle when the feature is enabled
  - In the window of a branch, tick the User Stories to carry and use **Create promotion**: `sf hardis:project:promotion:create` opens with them preselected
  - `allowedPromotionSteps` (Danger Zone) declares the source and target branches a release manager can promote between, and is required to use the feature: **Create promotion** then shows up on those source branches only, and a step with a single allowed target passes it to the command instead of asking
  - A Pull Request number appears in a single branch of the diagram, enforced on the windows themselves so it still holds once a promotion has left the window it was merged into: a story a promotion carried away is listed in the branch it reached, in the node counter as well as in the list. The **Show already promoted Pull Requests** toggle brings the other places back
  - The promotion open between two major branches is drawn **on the arrow between the two branch nodes**, where the merge it replaces would be, instead of getting a branch node of its own. sfdx-hardis keeps a single promotion open per pipeline step, so that arrow always answers "what is being promoted right now"
- **DevOps Pipeline: the diagram appears as soon as the branches are known** - the first pass draws the major branches from the local config, and the Pull Requests, feature branches and counters land on top of it. The veil that marks the second pass as running is translucent, where it used to hide the diagram behind an opaque grey box until everything had loaded
- **DevOps Pipeline: faster to display, on every git provider** - the branch windows only read the Pull Requests touched since their oldest commit instead of the whole merged history of each branch, the go live of a merged branch is answered from a cache on disk, and the per Pull Request calls are queued instead of fired all at once
- **DevOps Pipeline: merge conflicts in the branch window** - a Pull Request the git platform cannot merge into its target branch is marked in the table of the branch window, with a warning pill linking to it. The column only appears when a listed Pull Request conflicts
- **DevOps Pipeline: branch window layout**
  - The author column no longer collapses to an unreadable sliver when the promotion checkboxes are shown
  - The footer actions wrap as a row instead of dropping a button under the others and pushing Close out of its corner
- **DevOps Pipeline: merge conflicts on the diagram** - an open Pull Request that no longer merges into its target branch gets a red outline and a warning sign on its merge arrow, and the folded "+N more" group is marked when one of the Pull Requests it hides conflicts
  - Only reads the verdict the git platform already computed: nothing extra to fetch on GitLab, Azure DevOps and Gitea, a single query for the whole list on GitHub. Bitbucket does not publish it, so its diagram is unchanged
  - A Pull Request the platform has not finished testing shows nothing rather than a guess

## [8.4.0] 2026-09-04

- **Global Pipeline Settings** and **Branch Settings** now show the value of every setting, not only the toggles
  - Text, number and list values are displayed in full contrast instead of the pale grey that made them look like the "Not defined" placeholder, and a long value (a regular expression, a path, a URL) wraps instead of being cut off, with the complete value in its tooltip
  - Values that select an option (test level, ticketing provider, manual actions mode, authentication mode...) are displayed as a labelled chip, like the list values
  - The development branch is displayed as a branch chip, like the target branches
  - Technical values (regular expressions, paths, API names) use a monospace font so every character stays readable
  - A value that is not written in your configuration files is marked **Default**, so the value sfdx-hardis applies by default is no longer indistinguishable from a value you chose
- **Extension Settings**: a text or number setting left empty now shows its default value in the field, instead of an empty box
- **ServiceNow** joins Jira and Azure Boards as a ticketing provider of the **DevOps Pipeline**
  - Select **ServiceNow** as the ticketing provider in **Pipeline Settings**, then connect from the pipeline header with the URL of your instance and the credentials of your integration user
  - Record numbers found in commits, branch names and Pull Requests (`INC0012345`, `CHG0042000`, `RITM0001234`...) are shown with their short description, their state and a link to the record
  - `TASK`, `REQ`, `STORY` and `KB` are ordinary words followed by digits, so they are only collected once the project declares them: a coincidence in a commit message must not put a work note on an unrelated record
  - Records of a scoped application are reached by declaring their prefixes in the new **ServiceNow Table Prefixes** setting, next to **ServiceNow Ticket Regex**, **ServiceNow Comment Field** and **ServiceNow Add Deployment Tag**
  - The connection is passed to the sfdx-hardis commands started from the extension, so they enrich Pull Request comments and post their deployment work notes without any local environment variable
  - `SERVICENOW_TICKET_REGEX` and `SERVICENOW_TABLE_PREFIXES` exported in your shell take precedence over `.sfdx-hardis.yml`, as they do for the sfdx-hardis commands, so both find the same records
- **Global Pipeline Settings** now only shows the ticketing settings of the provider you selected: the Jira, ServiceNow and Generic settings were all listed at once, whatever the **Ticketing Provider** value, and they now appear and disappear as soon as you change it
- The ticketing provider is now named after its brand in the DevOps Pipeline ("Jira", "Azure Boards", "ServiceNow" instead of "JIRA", "AZURE"), and Azure Boards shows its own icon instead of the Azure DevOps one

## [8.3.3] 2026-09-03

- The extension no longer asks you to sign in again to your git provider (Azure DevOps, GitHub, GitLab, Bitbucket, Gitea) when the project does not define an sfdx-hardis pipeline: without branch configuration files in `config/branches/`, there is nothing the git provider connection would be used for, so the authentication failure is only written to the logs

## [8.3.2] 2026-09-02

- **Run Local HTML Doc Pages** now previews the documentation with Zensical, the successor of mkdocs-material used by sfdx-hardis since v8.4.0
  - The command installs `zensical` instead of `mkdocs-material` and serves the site with it, on `http://127.0.0.1:8000/` as before
- Clicking an up-to-date row of the **Dependencies** panel (Node.js, Git, Salesforce CLI, a plugin, an extension) no longer shows "This command is not allowed": these rows have nothing to run, so they are no longer clickable
- **Run Local HTML Doc Pages** now tells you what is wrong instead of showing "Starting local documentation server..." for ever
  - Documentation menus generated by an earlier version cannot be read by Zensical: the affected menus are now named, and a **Regenerate documentation** button repairs them (needs the matching sfdx-hardis version)
  - A missing or unreadable `mkdocs.yml` is reported before the server is started, with a button to generate the documentation
  - A **Preparing the local documentation server...** notification says which check is running, and the configuration is checked first, so the answer comes back without waiting for the Python check
- **Documentation Settings** now offers **Doc: Deploy to Confluence**, next to Cloudflare and Salesforce Org
  - When the server still does not answer, you are asked whether to keep waiting instead of being told it failed: a documentation site of several thousand pages can build for a long time, and Zensical shows no progress while it works
  - Fixes **Run Local HTML Doc Pages** failing with "This command is not allowed. Only SFDX-Hardis and configured custom/plugin commands can be executed.": the documentation server now starts in the terminal, like the other commands the extension runs for you

## [8.3.1] 2026-08-31

- New setting **Expert user mode**: sfdx-hardis commands skip their confirmation questions. **Save / Publish my User Story** no longer asks if your metadata is committed, which cleanings to apply or if you want to push, and it opens the Pull Request page at the end. Requires sfdx-hardis v8.4.0 or later.

## [8.3.0] 2026-08-26

- For sfdx-hardis contributors using `sf plugins link`: commands started by the extension now run the linked plugin from its compiled `lib` folder instead of re-transpiling its TypeScript sources at every launch, saving about 3 seconds per command (measured on **New User Story**: first prompt after 8 seconds instead of 11)
  - The contribution flow keeps `lib` fresh with `tsc --watch`; the new setting **Run a linked sfdx-hardis from its TypeScript sources** restores the previous behavior when `tsc --watch` is not running
  - Regular installations are not affected
- Commands launched from the menus or the **DevOps Pipeline** ask their first question about 10 seconds earlier (measured on **Save / Publish my User Story**: first prompt after 5 seconds instead of 16)
  - The command process silently waited up to 10 seconds for a go-ahead of the extension before doing any work: the extension only sent it when the command panel finished loading after the CLI connection, and a panel that was already open (the usual case, since panels open at click time) was never answered
  - The extension now answers immediately when the panel is already ready
- The **sf commands** run by the extension start faster
  - A command clicked in the menus or in the DevOps Pipeline (for example **New task** / `sf hardis:work:new`) reaches its first prompt about a third faster
    - The Salesforce CLI is started directly, without going through Git Bash and the npm `sf` launcher script
    - The compiled code of the CLI is kept in a cache from one command to the next (Node compile cache), so each command spends less time loading
    - The git and ticketing credentials passed to the command are ready before the first click instead of being collected at click time
  - Every `sf` command launched by the extension skips its log file, its "new version available" check and its autoupdate probe, which saves 400 to 750 ms per call (telemetry is untouched)
  - **Org info** in the status panel, the org color, and the Dev Hub lookup no longer start a Salesforce CLI process: `sf org display` and `sf config get` are answered in a few milliseconds by the libraries of the Salesforce CLI installed on your machine, and produce the same result
  - The **Orgs Manager** list, the **Metadata Retriever** metadata listings and SOQL queries, and the org type detection work the same way (`sf org list`, `sf org list metadata`, `sf data query`), so each of these operations saves the 2 to 4 seconds of startup of a CLI process
  - Anything the fast path does not handle (scratch orgs, unusual flags, a CLI install it can not read) silently runs the plain `sf` command as before
- The **Command Runner** switches from **Starting** to **Running** as soon as the command process reaches the extension, instead of several seconds later
  - Current sfdx-hardis versions load extra code before announcing themselves; the panel now reacts to their connection itself, which arrives seconds earlier
  - Combined with the next sfdx-hardis release, a command like **New User Story** shows **Running** about one second after the click instead of five
- The **Orgs Manager** shows the orgs without waiting for their connection to be checked
  - The **Connected** column shows a pulsing **Checking...** badge until the connection status of the orgs is known, then the rows are refreshed in place
  - Refreshing the list, forgetting orgs or saving aliases reuse the same two-step display
  - New setting **Disable performance enhancements when calling sf commands**, also available in the Extension Settings panel, to restore the plain `sf` commands everywhere (sfdx-hardis commands then receive `SFDX_HARDIS_ENHANCE_PERFORMANCE=false`)
- The **Data Import/Export Workbench** and the **Files Import/Export Workbench** no longer freeze VS Code while they open
  - The line count of an exported CSV or a log file is now read without loading the file in memory, so a workspace holding large exports opens as fast as an empty one
  - Files above 50 MB show **Not counted** in the Lines column instead of being read from end to end just to display a number
  - The exported files of a Files workspace are counted without blocking the interface, so a workspace holding tens of thousands of attachments no longer makes the panel unresponsive
  - All the workspaces of a project are now scanned at the same time instead of one after the other
- The **Metadata Retriever** is much faster to tell which items already exist locally, on projects holding many metadata types
  - Checking the local files now reads the sources once per package directory instead of once per metadata type
  - Deleting local files of removed metadata, and including the missing Report or Dashboard folders of a retrieve, also read the sources once instead of once per item
- Searching the sources no longer walks folders that hold no Salesforce metadata (`node_modules`, `.git`, `out`, `dist`...)
  - `.claude` and `.cursor` are skipped too: the example metadata their instructions and skills can hold was picked up as source of the project, for example when listing the Apex test classes to offer in a deployment action
- Coloring VS Code with the color of the org no longer scans the whole project to find the sfdx-hardis configuration files, which was slow to react on large repositories

## [8.2.0] 2026-08-25

- You can now configure the **anonymization of personal data** of sfdx-hardis without editing YAML
  - The Pipeline Settings panel has a new **Security & Privacy** tab, and the Monitoring Config Workbench a new **Data anonymization** card, both opening the same editor
  - Pick the anonymization level (**Off**, **Standard** or **Strict**), each one explaining exactly what it masks in the reports and notifications your CI jobs produce
  - Choose whether local runs follow the configured level too, and raise the level of a single channel (**Report files**, **API endpoint**, **Email**, **Messaging**) when one destination must be stricter than the others

## [8.1.0] 2026-08-23

- The Command Runner now shows **how many records each query returned**
  - SOQL, Tooling API, Bulk API and Data Cloud queries get a chip next to the query text: a running indicator while the query runs, then the **number of records**, or **Query failed**
  - With sfdx-hardis versions that do not send query states yet, the result line of a query is now correctly displayed below the query text (it was never shown before)
- Hovering a cell in any table now shows its **full value** in a tooltip, so long texts cut off by a narrow column can still be read
- The release notes buttons of the DevOps Pipeline now say exactly what they will generate
  - On the last branch of the pipeline (like main), the button names the go-live selected in the selector, for example "Generate Release Notes for 2026-08-20 - #42 - Summer release"
  - On other major branches, the buttons talk about **promotion notes**, matching the document sfdx-hardis generates there, since only reaching the last branch of the pipeline is a release: **Generate Promotion Notes for \<branch\>** and **Preview Upcoming Promotion Notes from \<branch\>**, with tooltips explaining what is included
- The **Target orgs** field of a deployment action now makes it obvious whether the selected branches are the ones the action runs on, or the ones it skips
  - Both columns of the branch selector are labelled with what happens there, **Runs here** and **Does not run here**, and they swap when you switch between **Only these branches** and **All except these branches**
  - A sentence below the selector spells out the result with the branch names, for example "This action runs on uat and main only"
- The **Instructions** field of a manual deployment action now shows a click by click template and explains how to write a step that anyone can replay in every org (exact Setup path, exact item name, value to set, how to check it worked)

## [8.0.2] 2026-08-22

- Fixed the Install Dependencies panel showing a useless **Fix Instructions** button (leading to the sfdx-hardis repository) when the installed sfdx-hardis plugin is older than the required version
  - The panel now shows an **Upgrade** button that directly installs the required version
  - The card now shows the same warning icon as other upgrades (on the red "required" accent), instead of the same icon as a broken dependency
  - When **Auto-update dependencies** is enabled, the upgrade now runs automatically too
  - Upgrading from the deprecated sfdx-cli package now runs the correct replacement command
- Fixed VS Code freezing for several seconds at startup while checking the installed Salesforce CLI plugins
  - The SFDX Hardis output channel is no longer flooded with huge command outputs

## [8.0.1] 2026-08-21

- Set default theme as light

## [8.0.0] 2026-08-21

- **What's new in v8**
  - The extension now requires the **sfdx-hardis plugin v8.0.0** or later: when an older version is installed, the Setup panel offers to upgrade it
  - The **See what's new** button of the Welcome page now opens the [What's new in sfdx-hardis v8](https://sfdx-hardis.cloudity.com/sfdx-hardis-v8/) page, which presents the release to end users, instead of the raw changelog file

- **The extension was fully redesigned**
  - Every panel now shares the same design: the same header, the same cards and buttons, the **official Salesforce color palette**, and **colors that stay readable in both light and dark themes**
  - The **Welcome page**, the **command execution tab**, the **DevOps Pipeline diagram**, the settings pages and all the workbenches were rebuilt on it, so no panel looks like a different product anymore
  - **Tables are easier to scan in every panel**: alternate row colors, status as colored pills, authors with an initials avatar, branch names as compact chips and short dates
    - **Right-click any table cell** to copy its value (or the text you selected) to the clipboard
  - The **command execution tab** now shows a whole run as a **compact timeline that fits on one screen**
    - Its header shows the command name, its status, the **org it actually runs on**, the elapsed time and a link to the log file
    - Questions asked by a command are highlighted, long choice lists are **searchable in place** (no more dropdown covering the validation buttons), and answered questions collapse to a single line showing your answer
    - Log lines carrying a **big JSON** (deployment results, API responses) or a **very long text** now show only their beginning: click them to see the complete content, **copy it** or **open it in a VS Code tab**
    - Once a command is over, a **Run again** button replays it with the same parameters, whether it succeeded or failed
    - Fixed the **Log file** button failing with "File seems to be binary and cannot be opened as text" on logs containing raw git output: a cleaned copy of the log now opens instead
  - In the **DevOps Pipeline diagram**, CI job status is now **color-coded consistently**: **blue animated = running**, **orange = pending**, **red = failed**, **green = success** (previously running and pending showed as red, and failed jobs were not highlighted at all)
  - **Extension Settings** are now readable: real setting names (e.g. "User input command line if LWC" instead of "User Input Command Line If L W C") and each setting's **description always visible** under its name instead of hidden behind a hover icon
  - Fix panels wrongly opening in **light mode inside a dark VS Code**: the extension theme now follows the VS Code theme by default (users who explicitly selected Light or Dark keep their choice)
  - Fixed help tooltips that displayed black text on their dark blue background in **dark mode**, making them **nearly impossible to read** ([#2051](https://github.com/hardisgroupcom/sfdx-hardis/issues/2051))
  - Fixed the **Language** tab of the Extension Settings, which showed the raw key `languageSection` instead of its name

- **VS Code colors per org**
  - A badge in the status bar now spells out the type of your default org - **PROD**, **MAJOR**, **SANDBOX**, **SCRATCH** or **DEV ORG** - and opens the Orgs Manager when clicked
  - Colors now use the same **Salesforce palette as the extension panels** and adapt to your **light or dark theme**; dev sandboxes are green and scratch orgs cyan, instead of being left uncolored
  - Text and icons stay readable on every colored bar in both themes (activity bar icons could previously become invisible in light themes)
  - New **Org color mode** setting to choose how much of the window is colored: status bar only (new default), title bar too, or the whole activity bar as before - high contrast themes are never recolored
  - **Select color for current org** now offers a palette with a live preview instead of asking you to type a color code, and can restore the automatic color
  - Turning the colors off now restores your original VS Code colors, and the extension no longer leaves invalid entries in your settings file

- **Performance**
  - Commands launched from the menu now open their execution tab **immediately** when clicked, instead of after the Salesforce CLI finished booting (which could take **more than 10 seconds**)
  - Commands run in a terminal now **start immediately**
    - On **Windows**, commands now run in a **Git Bash** terminal automatically when Git Bash is installed, without requiring to change the default VS Code terminal
  - **VS Code starts faster**, and no longer freezes several times a day (sometimes even reloading the whole window) after a file was created or renamed in your project
  - New warning at startup when the Salesforce Extensions setting **Source Tracking: Enable Conflict Detection** is enabled: it constantly checks conflicts in the background and **slows down the whole VS Code**
    - Click **Disable it** to turn it off right away, **Not now** to be asked again at the next startup, or **Never ask again** to never see the warning again
  - Commands clicked right after VS Code startup are **no longer rejected** with "not initialized yet"
  - Panels **no longer stay stuck on their loading spinner** (or open empty) when VS Code is slow to start them, and an unexpected display error now shows a message with a **Try again** button instead of an endless spinner
  - **Pipeline Settings now load without an internet connection**
  - Fixed a wrong **"duplicate command"** error when running a command again right after closing its execution tab, or when a language other than "auto" is selected
  - Command tabs of completed commands are now cleaned up in **all languages** (previously only when VS Code was in English)
  - The "Initializing command" notification is no longer shown when the execution tab is already open, since it was redundant with it

- **DevOps Pipeline**
  - **Deployment Actions are no longer in beta**: pre-deployment and post-deployment actions are now a **fully supported feature** of the DevOps Pipeline, and the beta label was removed from their tab
  - The **My Pull Request** window of a Pull Request **between two major branches** (for example a promotion from integration to uat) now lists the deployment actions declared on the **feature Pull Requests it carries**, with their author and Pull Request, instead of proposing to create actions on the promotion Pull Request itself (sfdx-hardis never reads them there)
  - Fixed the **Update the Deployment Actions of your Pull Request** button (end of Save / Publish) sometimes opening the DevOps Pipeline on its home view instead of the deployment actions of your Pull Request, when the pipeline data loaded faster than the panel
  - Deployment action execution contexts were **renamed for clarity**: **"Validation and Deployment jobs"**, **"Validation job only"** and **"Deployment job only"** (previously "Check job" and "Process Deployment job"), in all languages
  - New **Update the Deployment Actions of your Pull Request** button at the end of **Save / Publish Task**, opening the DevOps Pipeline straight on the deployment actions of your pull request, instead of leaving you to find them yourself
    - When the pull request is not created yet, the **draft deployment actions** of your current branch are displayed, so you can declare them right after saving your task
    - When no pull request can be found, the DevOps Pipeline simply opens on its home view
  - Deployment actions can now be **restricted to some target orgs**: choose to run an action **everywhere**, **only on some major branches**, or **everywhere except a few**
    - Select **Developer sandboxes** to target the orgs that have no branch configuration file
  - New actions are now created with **Run only once by org** enabled, matching sfdx-hardis. Until now an action created here **re-ran at every deployment** to the same org
  - Removed the **Skip if deployment error** option, which sfdx-hardis now ignores: post-deployment actions are **never run** when the metadata deployment failed
  - Fixed editing a deployment action **creating a copy** of it instead of updating it
    - Also fixed for actions **written by hand** in the configuration file: renaming one, or changing its command, no longer leaves the original entry behind as a duplicate
    - Moving an action from **pre-deployment to post-deployment** (or the other way round) no longer leaves a copy of it in both lists
  - Fixed the pull request modal occasionally **opening on the wrong tab** after a previous attempt to load its details had failed
  - The pipeline **no longer warns** when no manual actions tracking file is configured, since manual actions are now declared in pull requests and ticked off in their comments

- **Org Monitoring**
  - The **Open monitoring repository** button now also appears when `monitoringRepository` is defined in the root `.sfdx-hardis.yml` file (previously only `config/.sfdx-hardis.yml` was read)

- **Commands**
  - Added **7 commands** to the Commands panel: **MFA Readiness**, **Unsecure Permissions**, **Usage-Based Entitlements**, **Consumption Alerts**, **AI Credit Usage**, **Run Agentforce Tests** and **Data Dictionary**
  - New **Search** button in the Commands panel header, opening a picker that lists commands from **every category** and filters on their label, category and tooltip **as you type**
  - The Search picker also proposes **17 additional sfdx-hardis commands** that are not displayed in the Commands panel, like **Deployments history analysis**, **Org licenses**, **Create sandbox org**, **Data Cloud SQL query**, **Purge references from metadata** or **Clear sfdx-hardis cache**

- **Pipeline Settings**
  - Global and branch deployment actions are now edited with the **same editor as the one of the DevOps Pipeline**, instead of a reduced form that offered only the text and toggle fields of an action
    - Gives access to the **action types and their parameters** (Apex script, SFDMU workspace, Apex class to schedule, community to publish, package.xml items to remove) and to the **Target orgs** restriction, none of which could be set from the settings
    - Changing **When** moves the action between the pre-deployment and the post-deployment list, including when the action type imposes it (ex: a scheduled batch always runs after the deployment)
  - New settings for **Flow deletion in destructive changes**: **Flow Delete Interviews** (in the Danger Zone), **Flow Delete Max Attempts** and **Flow Delete Retry Delay**
  - New **Translate deployment notification messages** setting
  - Fixed **Branch-scoped custom Package-No-Overwrite path**, which never appeared in the settings
  - Deployment actions edited from the settings no longer offer the obsolete **Skip if deploy error** option

- **Setup & Dependencies**
  - The Welcome page now shows your setup status at a glance: the **Install Dependencies** button turns into a live status (checking, the number of updates needed, or a confirmation that everything is up to date) and is only highlighted when something actually needs your attention
  - When Git, the Salesforce CLI, Node.js, the sfdx-hardis plugin or the Salesforce Extension Pack is completely missing, a **welcome popup** explains that these tools are required, lists what is missing, and opens the Setup panel in one click
  - The **Install Dependencies** panel now displays a **loading spinner** while the dependency checks are running, instead of an empty page
  - Fixed the extension asking to **reinstall the sfdx-hardis plugin** you already had: an alpha, a beta or a **locally developed** plugin is now recognized as valid, and is no longer displayed as outdated nor proposed for upgrade (upgrading a locally developed plugin used to break the local setup)
    - The **Setup** panel now indicates when a plugin is a **locally developed** or a **preview (alpha/beta)** version

- **Translations**
  - Add missing translations in Italian, Polish, Portuguese (Brazil) and Spanish: some menu entries, tooltips and messages were displayed in English or as raw labels

- **Security**
  - The extension now depends on **half as many third-party packages**: its direct runtime dependencies went from **28 down to 14**, and the complete set of packages installed with them from **327 down to 287**, reducing the **supply chain attack surface** and the risk of being impacted by a compromised or vulnerable package
    - Widely used but replaceable packages (axios, moment, lodash, fs-extra, uuid, chalk, which…) were replaced by capabilities **already built into Node.js and VS Code**, with no change in behavior

- **Under the hood**
  - New **automated UI tests** launch a real VS Code with a sample SFDX project and a simulated Salesforce CLI, and verify startup and command-launch responsiveness on **Windows, macOS and Linux** at every change
  - The extension code loaded at startup was reduced to **a fraction of its previous size**, the rest is now loaded only when actually used
  - Installed plugins are now identified with `sf plugins --json`, which tells exactly how each plugin was installed, instead of reading the displayed text (that could be colorized, hiding the version and the alpha/beta/link markers)
  - All the **screenshots of the documentation** are regenerated with the new design (and are now regenerated automatically, so they will no longer drift from the real product)
    - The sample data behind them is now modeled on real sfdx-hardis projects: the DevOps Pipeline shows open pull requests, feature branches and running CI jobs, the monitoring panels a real monitoring configuration, and the org list real-life connection states
    - Most **animated GIFs** of the documentation are now assembled automatically from scripted recordings of the same harness
    - New documentation images for the v8 guides: the Installed Packages panel, the Pipeline Settings panel, the contribution cards of the DevOps Pipeline, the Pull Requests merged in a major branch and the deployment actions of a Pull Request
  - The extension package no longer ships **15 MB of obsolete images** (old menu screenshots and demo animation) that nothing displayed anymore

## [7.18.0] 2026-07-26

- Org Monitoring
  - Added **Install Grafana Dashboards**, which installs the **Org Monitoring by sfdx-hardis** dashboards on your Grafana instance (Grafana Cloud or self-hosted)
    - Available from the **Setup Configuration** menu, and from a new **Grafana Dashboards** menu in the Org Monitoring workbench
    - A second option also installs the sfdx-hardis alert rules pack; all alert rules are installed paused, so you enable them from Grafana when you are ready

- Metadata Retriever
  - Fixed the retrieval of page layouts when the layout and its object come from two different managed packages: the layout name is no longer rewritten with the object's namespace, so the retrieve does not fail anymore with "Entity of type 'Layout' ... cannot be found"
  - Page layouts installed on a standard object are now also retrieved with their package namespace

- DevOps Pipeline
  - You can now force the Git provider when it can't be recognized from the repository's remote URL, by setting the **gitProvider** property (`gitlab`, `github`, `azure`, `bitbucket` or `gitea`) in `config/.sfdx-hardis.yml`
    - A forced value always takes priority over the provider guessed from the remote URL
    - When no provider is detected, the guidance now tells you how to force it

## [7.17.0] 2026-07-19

- Org Monitoring
  - Added a **filter field** next to the **Refresh** button that instantly narrows the list of monitoring commands as you type, matching against each command's title and description
    - Categories with no matching command are hidden, and a short message is shown when nothing matches the filter

- Metadata Retriever
  - Added **presets**: reusable groups of metadata types that you can select to search and retrieve several metadata types at once
    - Presets appear at the top of the **Metadata Type** list, marked with a ⭐, right after the **All** entry
    - Use the **Manage presets** button to open `.sfdx-hardis.yml` and create or edit your own presets

- Deployment Actions
  - Added support for the new **Remove package.xml Items** action type, which removes selected metadata items from the deployment's package.xml before the metadata is deployed
    - Enter one entry per line using the `TypeName:Member1,Member2` format, or use `*` as the member to remove a whole metadata type
    - Available as a pre-deployment action only, since it filters the deployment package before it is sent to the org

## [7.16.0] 2026-07-13

- DevOps Pipeline visual enhancements
  - When feature branches and major branches sit at the same level, feature branches are now displayed before the major branches
  - Feature branches at the same level are now ordered by their pull request creation date, from oldest to newest
  - When more than 3 feature branches target the same major branch, the older ones are now folded into a single **+N more** node, shown below the individual feature branches, to keep the diagram readable
    - Clicking the **+N more** node, or the link joining it to the major branch, opens a modal listing all the pull requests targeting that branch, with a column showing each pull request's job status
    - The folded link turns red with animated dashes when any of the folded pull requests has a running or pending job
    - The number of feature branches kept visible is configurable with the new **Pipeline Feature Branch Group Threshold** setting (default 3), available in the extension settings under a new **Pipeline** section
  - Clicking an individual feature branch now opens its pull request in the Pull Requests tab (with its job status), instead of an empty modal
  - The single pull request and **+N more** group modals now show a clickable job status column (same emoji as the diagram) that opens the related job or pull request, and no longer display the Tickets and Deployment Actions tabs since they are always empty in that context
  - Fixed the pipeline sometimes showing "No pipeline configured" even though branch configuration files exist, when the workspace was not opened from its own directory

## [7.15.0] 2026-07-12

- Help menu
  - The **Post an issue on GitHub** entry now runs `sf hardis:doctor`, which collects diagnostics to help you open a well-formed issue, and falls back to opening the GitHub issues page in your browser when sfdx-hardis is not installed
  - Renamed the **Contact us to get help** entry to **Get assistance from Cloudity**

## [7.14.0] 2026-07-06

- Metadata Retriever
  - New **Full metadata** toggle to retrieve complete components such as Profiles and Workflows without anything being truncated
    - Slower than the standard retrieval, so it stays off by default
    - A notice reminds you that most components retrieved this way can still be deployed with the standard Metadata API, though a few are not supported by Salesforce
- Command results
  - Refreshed the report and action buttons at the bottom of the panel for a cleaner, more consistent look
    - Buttons are now color-coded by what they do: run a command, open a link, open the documentation, or open a generated report file
    - File format choices (Excel, CSV, package.xml) now show their matching file icon in the button menu
    - The buttons now follow the VS Code theme correctly in both dark and light modes
  - File buttons now let you open the file's containing folder, opening your system file explorer with the file already selected
    - When a result offers both CSV and Excel versions, the Excel file's folder is opened
    - Each option in the file button menu now shows an icon, and the menu stays fully visible instead of being cut off at the bottom of the panel
  - The button that opens the command log file now shows its icon, which was previously invisible
  - Sections that show two tables (for example a success table followed by a failure table) now display both tables correctly, instead of repeating the last one twice

## [7.13.0] 2026-06-28

- Add `hardis:doc:data-dictionary` command in Monitoring

## [7.12.1] 2026-06-23

- Metadata Retriever: the Metadata Type filter is now a searchable combobox — start typing to filter the list instead of scrolling through every type
- Org selector: when several users are connected to the same org, each one is now listed separately instead of being collapsed into a single entry
  - Orgs are now shown by their alias when available, making them easier to recognize at a glance

## [7.12.0] 2026-06-21

- Add **Rotate External Client App credentials** action in Org Manager
- Production branches (main/prod) in the pipeline diagram now show the pull requests included in the latest go-live
  - Open the branch popup to browse previous go-lives and see which tickets and PRs were part of each release
  - Generate release notes directly from the popup for any selected go-live
  - Works across GitHub, GitLab, Azure DevOps and Bitbucket
- Bitbucket: PR counts on preprod-type branches are now always complete
- Bitbucket: fixed "Unauthorized" error when using an Atlassian account API token to generate release notes

## [7.11.0] 2026-06-15

- Faster, smoother Status and Dependencies panels
  - Panels now appear right away with your installed versions, then fill in upgrade and branch warnings as they become available
  - Loading the panels no longer slows down other features
- Features opened from the Welcome page now open instantly and load their content inside the panel, instead of leaving you waiting on the Welcome page
  - Applies to Pipeline, Metadata Retriever, Documentation Workbench, Data Workbench, Files Workbench and Extension Configuration
  - If loading fails, the panel shows an error with a Try Again button
- Easier sign-in to Git providers (GitHub, GitLab, Gitea, Azure DevOps, Bitbucket)
  - A guided prompt helps you create an access token with the right permissions, then paste it
  - GitHub offers built-in VS Code sign-in or a fine-grained token (also for GitHub Enterprise)
  - The provider icon now reliably shows connected or disconnected, and disconnecting no longer reconnects on its own
- Easier sign-in to ticketing tools (Jira, Azure Boards, generic), with the same guided experience
  - Jira walks you through creating an API token or Personal Access Token
  - Disconnecting a ticketing provider now stays disconnected
  - Fixed generic ticketing links not opening the right page
- Added Gitea as a supported Git provider

## [7.10.5] 2026-06-13

- Fixes
  - Dependencies panel: upgrading the Salesforce CLI or installing/upgrading sf CLI plugins no longer fails with an "unauthorized command" error
  - Dependencies panel & Setup page: after upgrading the Salesforce CLI, it is no longer incorrectly flagged as still outdated, and the new version is now shown right away

## [7.10.4] 2026-05-25

- **Metadata Retriever**: support folder-based types (Report, Dashboard, EmailTemplate, Document)
  - In **All Metadata** mode, a Folder selector now appears when a folder-based type is selected, and a folder must be picked before searching
  - When retrieving items of these types, every ancestor folder (including nested sub-folders) is pulled in automatically when it is missing locally, so deploys to other orgs do not fail because the folder hierarchy does not exist there

## [7.10.3] 2026-05-25

- Fixes
  - DevOps Pipeline: clicking a major branch node again opens the modal with its pull requests, tickets and deployment actions (was empty since the bump to mermaid 11.15, which prefixes node DOM IDs with the graph id and broke branch-name extraction)

## [7.10.2] 2026-05-18

- Setup / Dependencies panel
  - Show an actionable dialog (Run / sudo / paste / view log) when an install fails silently (helps for Mac users with permission issues)
  - Support Salesforce CLI installed via the Windows / macOS native installer (upgrades use `sf update`)
  - Add a Salesforce Extension Pack card
  - Add an Uninstall button on non-recommended plugin cards

## [7.10.1] 2026-05-17

- Rewrite README who was outdated and not reflecting the current state of the extension, with new screenshots and gifs, and a more comprehensive description of features and commands

## [7.10.0] 2026-05-17

- Features
  - Add **Monitoring Config Workbench**: a new editor (launchable from the Org Monitoring home or from the sidebar) to configure scheduled monitoring commands and the notification types they emit.
    Each command row shows its frequency and expands into sub-rows where you set per-channel thresholds (messaging, email, API) for every notification it can send; a final **Standalone notifications** section covers notification types that are not bound to any command.
    Supports custom commands, day-of-week / day-of-month, email recipients, and copying the configuration from another branch. Configuration is saved automatically whenever a value changes
  - The **Org Monitoring** home page now picks up monitoring commands and categories directly from the sfdx-hardis CLI, so new commands appear without an extension update; click **Refresh** in the header to pull the latest list immediately
  - Add two new Pipeline Settings (Deployment tab): **Manual Actions Mode** (suppress the warning when not using an external manual actions file) and **Org Authentication Mode** (suppress the certificate warning when using CI/CD environment secrets instead of committed key files)
  - Add **Labels for available PR/MR target branches** field in Pipeline Settings (User Stories tab), shown below the target branches list
  - **Org Manager** now opens instantly and lazy-loads the org list, showing an in-panel spinner during the initial load and as an overlay during refresh/forget/alias-save reloads (replaces the previous VS Code progress toast)
  - The Org Monitoring home and the Monitoring Config Workbench now use the icons returned by `sf hardis:config:monitoring-defaults` for each monitoring command and notification type, instead of a hardcoded per-key icon map; new commands picked up from the CLI now show the right icon automatically

- Fixes
  - Fix "Install Salesforce Extension Pack" button in the Dependencies panel triggering an unauthorized command error instead of opening the extension installer

## [7.9.0] 2026-05-10

- Add new menu entry to configure the Generic AI Prompt template in your Salesforce org
- Display a list of files differing between the org and the local project in the command panel, grouped by metadata type, with one click to open VS Code's side-by-side diff editor
- Improve command execution UI by adding vertical scrollbars in case of long multi-select lists

## [7.8.2] 2026-05-08

- Upgrade dependencies

## [7.8.1] 2026-05-05

- Improve assistance to users in case of Git or ticketing provider authentication error.
- Update Git Providers to also be able to read PR Statuses (ex: Jenkins, CircleCI)
- Restore compatibility with JIRA Data Center / Server

## [7.8.0] 2026-05-04

- DevOps Pipeline
  - Menu option to generate DORA metrics report
  - Buttons to generate release-notes (before or after PR merge)
- Send Git Provider & Ticketing provider auth info when running sf hardis commands (ex: Generate release notes)
- Optimize user login and reconnect experiences
- Add backpromote command (beta)

## [7.7.1] 2026-04-30

- Config editor
  - if both `.sfdx-hardis.yml` (root) and `config/.sfdx-hardis.yml` exist, show a modal warning offering to merge `config/.sfdx-hardis.yml` into the root file and delete it
  - root `.sfdx-hardis.yml` now takes priority over `config/.sfdx-hardis.yml` when reading and saving configuration (except `config/user`)
- fix: enhance command execution flow by ensuring custom commands are loaded before execution
- Security: Harden WebSocket command validation
  - Only `sf hardis:*` commands are accepted (legacy `sfdx hardis` prefix is rejected)
  - Block shell metacharacters (`;`, `&`, `|`, `` ` ``, `$(`, newlines, `<`, `>`) to prevent shell injection
- fix: `isAllCustomCommandsLoaded()` now waits for the command registry to be fully populated before returning `true`, preventing race conditions during startup

## [7.7.0] 2026-04-19

- Pipeline View: Enhanced AI integration features
  - Detect upstream branch commits and prompt to pull latest changes
  - Display autofix PR quick-action card when agent-generated fix PRs are detected
  - Show VS Code notification when new autofix PRs are created (with session-level deduping to avoid repeated notifications)
- Pipeline settings: Add parameters to configure Deployment Agent

## [7.6.1] 2026-04-10

- Fix: allow SF standard commands to be run by the extension

## [7.6.0] 2026-04-09

- Pipeline View: add Zoom In / Zoom Out buttons and mouse wheel zoom support
- Plugins architecture enhancements
  - Assign specific style to custom commands and plugins commands
  - Improve loading performances
- Security: Support authorization and background execution for custom/plugin commands
- New command **Reset sfdx-hardis cache** (available in help menu) to clear all cache and reload everything (after a plugin installation for example)
- Handle case where CLI commands worker crashes
- Improve performances while listing plugins & checking versions dependencies


## [7.5.0] 2026-04-05

- Support custom menus and commands from sfdx-hardis plugins
- Custom commands from `.sfdx-hardis.yml` and remote config are now displayed in the **Welcome page** as navigable menu cards
  - First render is fast: custom menus load in the background and are pushed to the panel once config is ready
  - Commands tree also refreshes automatically once config is loaded, so the first display is never blocked
- Fix issue that did not displayed custom commands in menu without refreshing it
- Improve performances by caching workspace root and sfdx-hardis config file content

## [7.4.2] 2026-03-31

- Pin axios version to stay safe regarding its hack (we already were, it's a preventive action !)

## [7.4.1] 2026-03-30

- Add commands in menu **Org Operations**
  - `hardis:project:clean:profiles-extract`: Exports profiles and personas to structured CSV/XLSX files.
  - `hardis:org:purge:profile`: Removes permission set attributes from profile metadata to facilitate the transition to Permission Set-based security.

## [7.4.0] 2026-03-29

- Reorganize Org Monitoring view & add missing commands
- Sync metadata types list from sfdx-hardis cli plugin repo, to be always up to date

## [7.3.0] 2026-03-23

- Add italian translation
- Add dutch translation

## [7.2.0] 2026-03-18

- Handle cases when the open folder is not a git repo
- Files Workbench and Data Workbench: Allow to select a template when creating a new file export or sfdmu project.
- Org Monitoring
  - Add command `hardis:org:diagnose:apex-api-version` to identify custom Apex classes and triggers running on older API versions
  - Add command `hardis:org:diagnose:minimalpermsets` to identify custom permission sets with very few or no permissions
- Documentation Workbench
  - Add command `hardis:doc:mkdocs-to-confluence` to publish documentation to a Confluence space

## [7.1.0] 2026-03-16

- Add brazilian portuguese translation
- Improve translations loading performances

## [7.0.1] 2026-03-15

- Command Executor
  - Button & dropdown to open a package.xml file with Package XML Viewer or as raw xml
- Package XML Viewer
  - Add a button "Expand all" to expand all nodes in the package.xml tree view
- Improve icons of Orgs Manager & DevOps Pipeline views

## [7.0.0] 2026-03-14

- UI refactoring
  - Themes: Light mode & Dark mode
  - Many UI/UX improvements
  - Unify the way to load images in WebView panels
  - Add SLDS icons to all lightning tabs
- Translation of UI & messages
  - English
  - French
  - Spanish
  - German
  - Japanese
  - Doc Workbench: Add language selector
- Enhancements
  - Data Workbench: Make more explicit the use of filtering using master queries results (new badge)
  - Org Manager
    - Add more contextual actions: Freeze / Unfreeze users, Before / After refresh sandbox...
  - Pipeline:
    - Allow to configure new action type "Schedule batch", which allows to schedule an Apex class implementing Schedulable in the target org, with a specified cron expression.
    - Improve performances of Pipeline view loading
  - Org Monitoring
    - Add command to detect underused permission sets (with few or no active assignments)
    - Add command to extract Apex & Flow errors
- Fixes
  - Orgs Manager: Invite to disconnect from production orgs
  - Fix helptext position

## [6.29.1] 2026-02-24

- Custom colors: Fixed a bug where the incorrect color logic for set for Sandbox- and Scratch orgs. Also moved back the dev color to where it was in 6.28.0.

## [6.29.0] 2026-02-24

- Custom Color Improvements
  - Support for selecting which settings.json file to update the colors to (Workspace or User).
  - Added org URL Wildcard Support for colors. Example '<https://yourcompany--*.sandbox.my.salesforce.com>'
  - URL validation added, witch warns the user if a URL in .hardis-config.yml is invalid.
  - Simplified Sandbox and Scratch org colors by checking if URL includes .sandbox. or .scratch.
  - Colors will no longer fail when the org alias include a whitespace.
  - Faster color changes, since instance URL is now cached correctly.
  - Colors are now correctly loaded upon start-up

- Data Workbench enhancements:
  - Adds log file display
  - Add column "Created date" in Exported files and logs tables
  - Handle refresh event after import, export or delete operations

## [6.28.0] 2026-02-22

- Data Workbench: Allow to configure all settings related to SFDMU export.json file

## [6.27.2] 202--02-20

- Improve Data Workbench to individually edit objects in modal, not all objects at once
- Improve tooltips

## [6.27.1] 2026-02-19

- Improves duplicate command prevention
- Add support of Mock data in Data Workbench

## [6.27.0] 2026-02-10

- New Documentation Workbench LWC to gather in one place all documentation related commands, and allow to easily run them and configure related settings. Commands include:
  - Generate documentation, with options
    - Generate Markdown (always selected)
    - Generate PDF (default : false)
    - With flow history (default: true)
  - Deploy to Cloudflare Pages
  - Deploy to Salesforce as static resource
  - Run locally
  - Override prompt templates
- Command runner: Display total elapsed time on progress components when completed.

## [6.26.2] 2026-02-04

- Improve release workflows

## [6.26.1] 2026-02-04

- Upgrade npm dependencies

## [6.26.0] 2026-02-01

- Add new monitoring command **Health Check** to audit security policies of an org

## [6.25.5] 2026-01-29

- January egg

## [6.25.3] 2026-01-27

- Suggest to clone a repository if not in a git repo (status panel)

## [6.25.2] 2026-01-26

- Deactivate and re-active sf-git-merge-driver during plugin upgrade.
- Pipeline view: Use `sf org open` command to open orgs when clicking in the diagram, to benefit from existing user authentication.

## [6.25.1] 2026-01-21

- Refactor command groups for improved navigation in context menus
- Add focus management for modal input fields in package XML component
- Extension settings: Move debug settings to a dedicated "Debug" section
- Org Manager: Display API version of the orgs
- Org Monitoring enhancements:
  - Display monitored org url
  - Rearrange buttons for better UX

## [6.25.0] 2026-01-18

- Allow Package XML Viewer to also edit package
- Add synchronization of JSON Schema in build script
- Display package and flow contextual menu commands only on relevant files

## [6.24.1] 2026-01-16

- Add **skipCodeCoverage** in pipeline configuration (branch scoped)

## [6.24.0] 2026-01-13

- Adds copy-to-clipboard functionality to logs to enhance UX when configuring new org authentication
- Update messages to replace text emojis by real emojis 😁

## [6.23.0] 2025-12-31

- Integrate Salesforce Git Merge Driver management
  - Add in sf plugins dependencies
  - Toggle merge driver from status bar
- Fix startup error message
- Add capability to debug internal sfdx-hardis commands by setting `vsCodeSfdxHardis.debugSfdxHardisCommands` to true
- Implement Data Workbench
- Add monitoring command: [Object Field Usage](https://sfdx-hardis.cloudity.com/hardis/doc/object-field-usage/)

## [6.22.1] 2025-12-27

- Metadata Retriever & Package XML viewer enhancements:
  - Add clickable metadata-type links based on <https://sf-explorer.github.io/sf-doc-to-json>
  - Add clickable icon to display standard objects documentation

## [6.22.0] 2025-12-26

- Handle display of data cloud queries in command execution LWC
- DevOps Pipeline enhancements
  - Add danger zone Settings in pipeline configuration
    - enableDeltaDeploymentBetweenMajorBranches
    - enableDeploymentApexTestClasses
    - deploymentApexTestClasses
    - enableDeprecatedDeploymentPlan

## [6.21.0] 2025-12-21

- Metadata Retriever: Add option to retrieve metadatas in a specific local sfdx package folder

## [6.20.1] 2025-12-12

- Metadata Retriever: Filter metadatas types that are not retrievable (ex: `PicklistValue`)

## [6.20.0] 2025-11-25

- Prompts to disable TLS for certificate issues
- Live DevOps Pipeline:
  - Disables PR button when no PR exists or Git not connected
  - Improve labels when the PR is not created yet
  - Fix missing initial display for Git provider images
- Git integration: look specifically for remote "origin"
- Improve LWC loading performances

## [6.19.0] 2025-11-25

- Upgrade minimal NodeJS version to 24.0 (except on CodeBuilder / Agentforce Vibes as it can't be changed there)

## [6.18.3] 2025-11-18

- Live DevOps Pipeline:
  - When connected, open Git Provider or Ticketing provider in browser
  - Add disconnect functionality for Git & Ticketing providers

## [6.18.2] 2025-11-17

- Update README badges labels
- Upgrade dependencies

## [6.18.1] 2025-11-16

- Metadata Retriever enhancements
  - Add "View logs" option on retrieve failures to see detailed error in output channel
  - Fix managed layout name resolution
- Upgrade js-yaml

## [6.18.0] 2025-11-13

- Live DevOps Pipeline: Update "in progress" emoji
- Adds Run Anonymous Apex to Welcome page + Log Analyzer button and install link if not present.
- Allow to display filtered logs with only DEBUG statements

## [6.17.2] 2025-11-10

- Live DevOps Pipeline enhancements & fixes
  - Sort pending PRs by merge date descending in branch configuration
  - Optimize loading performances
  - Improves PR detection in Azure DevOps
  - Fix listing of Pull Requests with Azure DevOps
  - Adds debug mode for VS Code extension with API call logging to investigate issues
  - Change the default refresh interval to 10 minutes instead of 5 minutes to reduce API calls

## [6.17.1] 2025-11-10

- Refactors PR fetching to optimize job collection
- GitHub integration: Fix ways to collect GitHub workflows
- Azure DevOps: Fix way to collect latest build from a branch
- Fix mermaid node name sanitization to avoid multiple consecutive hyphens (mermaid crashes in that case)
- Create actions folder if not existing when saving PR config file

## [6.17.0] 2025-11-09

- Live DevOps Pipeline: UI part for deployment actions
- Orgs Manager: Fix issue when renaming or removing an existing org alias
- Fix Git / Jira icons display issue
- Upgrade dependencies

## [6.16.5] 2025-11-06

- Pipeline view: Fix available target branches check

## [6.16.4] 2025-11-03

- Displays selected item count in multiselect
- DevOps Pipeline: fix click on Commit changes

## [6.16.3] 2025-11-02

- Handle command line too long in french
- Display error message in case of unknown error

## [6.16.2] 2025-11-02

- Contextual menu for PackageXML viewer
- Metadata Retriever: Keep history of retrieved metadata in `hardis-report/retrieve`
  - Individual retrievals
  - Global package with all retrievals
  - fix: Include scratch orgs in Metadata Retriever org selection

## [6.16.0] 2025-10-31

- New command: [Data Storage Statistics](https://sfdx-hardis.cloudity.com/hardis/org/diagnose/storage-stats/)
- Fix: When switching org, remove current custom color if it is a custom one

## [6.15.3] 2025-10-30

- DevOps Pipeline
  - Fallback when jiraHost is not defined
  - Initialize title when clicking on "Create pull request"

## [6.15.2] 2025-10-29

- Metadata Retriever: Handle case when line is too long, generate and use a temporary package.xml

## [6.15.1] 2025-10-28

- Refactor JIRA authentication: centralize active-user check and simplify credential handling.
- DevOps Pipeline: Replace Pull command shortcut by Metadata Retriever
- Reorganize DevOps menu

## [6.15.0] 2025-10-23

- Live DevOps Pipelines enhancements
  - Display Git & ticketing providers icons
  - Add button to view pipeline configuration from pipeline view
  - Allow more formats of jiraHost
  - Fix issue when both Jira PAT and Email + Token are set
- Package XML viewer: Direct link to the Metadata file

## [6.14.5] 2025-10-22

- Fix WebPack compile in production

## [6.14.4] 2025-10-22

- Fix images display within WebView panels

## [6.14.3] 2025-10-22

- Metadata Retriever fixes
  - Always display "Search in results" filters once there are loaded results.
  - Unselect deleted files

## [6.14.2] 2025-10-22

- Add button to view logs when it is relevant

## [6.14.1] 2025-10-21

- Improve Metadata retriever
  - Display operation in the org: created, modified, deleted
  - New option to check if there is a matching local file in the repo
  - Overwrite management
  - When operation is deleted, delete locally the file in the repo if existing
  - Unselect retrieved files from results after retrieval
  - List the metadatas available in the selected org (lazy loading)
  - Display floating button to retrieve metadata when we scrolled down

## [6.14.0] 2025-10-21

- New UI: Metadata Retriever allowing to search in recent changes or all metadatas, with filters
  - Metadata type
  - Metadata name
  - Last Updated By
  - Last Updated Date
  - Package

## [6.13.0] 2025-10-19

- Live DevOps Pipelines
  - Display the number of PR that are currently in a major branch
  - When clicking on a major branch node, display related Pull Requests and Related Tickets in a modal
  - JIRA and Azure Boards integration and connect button

## [6.12.0] 2025-10-16

- New feature: Contextual menu on apex files to run as anonymous Apex (like in Developer Console)

## [6.11.2] 2025-10-13

- Improves datatable column width handling
- Add AutoClose command toggle and setting

## [6.11.1] 2025-10-13

- Fix issue related to VsCode theme colorization sometimes keeping custom colors when not necessary
- Fix mermaid diagram display issue by sanitizing node names

## [6.11.0] 2025-10-12

- Pipeline Settings: Allow to configure commands to run before deployment in pipeline configuration
- Add new menu: CI/CD (Misc) -> [Activate decomposed format for metadata (beta)](https://sfdx-hardis.cloudity.com/hardis/project/metadata/activate-decomposed/)
- Display [**useDeltaDeploymentWithDependencies**](https://sfdx-hardis.cloudity.com/salesforce-devops-config-delta-deployment/#delta-with-dependencies-beta) in pipeline configuration

## [6.10.2] 2025-10-11

- Adds create PR URL to branch strategy diagram
- Allow to connect to Azure with Personal Access Token (only way when your are guest user on another tenant)
- Fix issue when fetching PRs and builds for PRs in Azure DevOps
- Fix pull requests table auto-sizing

## [6.10.1] 2025-10-08

- Adds pipeline configuration validations (developmentBranch and availableTargetBranches)

## [6.10.0] 2025-10-05

- Pipeline view
  - Display Pull Requests within the mermaid diagram, with status and hyperlinks
  - Animate Pull Requests and deployment jobs links when they are in progress
  - Refactor buttons organization for optimized distribution
- Package XML view: Add filter

## [6.9.1] 2025-09-30

- Pipeline view: Display jobs status of each Pull Request
- Fix bug when opening Files Workbench panel
- Prompt select: autofocus filtering field when displayed

## [6.9.0] 2025-09-25

- Connect to Git provider to display the list of open Pull Requests

## [6.8.1] 2025-09-23

- Display spinner when checking or installing dependencies

## [6.8.0] 2025-09-23

- New feature: **Install dependencies** , available from Welcome LWC & plugins status panel.
- New setting: **autoUpdateDependencies**

## [6.7.0] 2025-09-21

- Welcome view
- Org Monitoring Workbench + Package XML Viewer
- Org Manager: Allow to edit Org aliases in the table
- DevOps Pipeline: new features
  - Quick actions for contributors
  - Links to package.xml files
- Improve custom help text component so user can copy text and click on links
- Many UI/UX improvements
- Enable MegaLinter LLM Advisor with Google Gemini free tier

## [6.6.1] 2025-09-20

- Auto-collapse progress sections when they are completed.

## [6.6.0] 2025-09-19

- New command to start Salesforce CLI MCP server from VsCode SFDX Hardis
- New configuration item to auto-start Salesforce CLI MCP server when starting VsCode SFDX Hardis
- Display extension settings with tabs for better UX

## [6.5.1] 2025-09-14

- Open report folder in explorer instead of VSCode window
- Add configuration item to set minimum file size to export in Files Workbench

## [6.5.0] 2025-09-14

- Add progress action when executing a command in background mode
- New command: Files Workbench to manage multiple files export/import configurations
- Display only one button per report if it is available in CSV and XLSX
- Fix position of helper texts

## [6.4.1] 2025-09-07

- Enhance pipeline configuration
  - Allow to update branch-scoped configuration
  - Display sections in tabs for better UI
- Orgs Manager: Fix refresh issue after setting default org
- Optimize LWC performances by removing unnecessary method existence check

## [6.4.0] 2025-09-06

- Add command **Org Monitoring -> Unsecured Connected Apps**
- Detect when there is a crash at the beginning of a sf hardis command, and display error on running LWC panel

## [6.3.5] 2025-09-04

- Installed packages manager: allow to pre-input packages using org installed packages
- Use white background for branches in DevOps Pipeline UI

## [6.3.4] 2025-09-04

- Optimize org-related refreshes

## [6.3.3] 2025-09-03

- Allow user to override the check of duplicate running commands
- Orgs Manager enhancements
  - Allow to set default org or default dev hub
  - Display default org & default dev hub
- Improve refresh org handling by watching config files

## [6.3.2] 2025-09-01

- Open org using SF Cli + Adds internal command execution with progress
- Fix issue when reusing an already open panel

## [6.3.1] 2025-09-01

- Change icon of Orgs Manager

## [6.3.0] 2025-09-01

- Show combobox filter to simplify selection when there are many values
- New feature: Orgs Manager to list, manage and clean all orgs known by Salesforce CLI

## [6.2.2] 2025-08-29

- Analyze local environment to find Python executable to use to call command **Run Local HTML Doc Pages**. Display a link to install python if not found.

## [6.2.1] 2025-08-26

- Display toggles instead of checkboxes for boolean values in Pipeline Settings and Extension Settings UIs

## [6.2.0] 2025-08-25

- DevOps Pipeline
  - Installed packages Manager
  - Warning when missing encrypted certificate keys in branch configuration
  - Warning when manual actions file has not been set
- Remove declaration of welcome command that is not existing anymore
- Update Copilot instructions

## [6.1.3] 2025-08-24

- Allow hardis:project:configure:auth to call itself when necessary
- Run background commands in Git bash for Windows if available (required for openssl)

## [6.1.2] 2025-08-24

- Improves sfdx plugins version matching

## [6.1.1] 2025-08-24

- Fixes related to Code Builder integration
- Fix cache manager issue
- Handle binary file download in web context
- Wait for LWC to be ready before continuing the sfdx-hardis command

## [6.1.0] 2025-08-23

- Add Monitoring command [Unused Connected Apps](https://sfdx-hardis.cloudity.com/hardis/org/diagnose/unused-connected-apps/)
- Add filtering capability to multiselect prompt
- Enhance design & forms

## [6.0.10 (pre-release)] 2025-08-17

- Add debug options for sfdx-hardis commands
- Add new sandbox refresh commands
- New UI to update VsCode SFDX-Hardis configuration
- Fix issue on MacOS with background commands
- Use VsCode Cache manager to improve performances
- Add Pipeline Settings command & LWC
- Build custom LWC helptext component to handle multiline display

## [6.0.9 (pre-release)] 2025-08-14

- Add a new mode (by default) to execute sfdx-hardis commands in background, not in terminal

## [6.0.8 (pre-release)] 2025-08-12

- Command execution: Add simple/advanced mode
- DevOps pipeline: Add warnings if `mergeTargets` is not defined in branch config.

## [6.0.6 (pre-release)] 2025-08-11

- Improve UI & Buttons
- Rename Task into User Story

## [6.0.5 (pre-release)] 2025-08-11

- Display more kind of buttons (action link, action command, url, doc)
- Display tables in command execution LWC

## [6.0.1 (pre-release)] 2025-08-10

- Improve sfdx-hardis dependency detection for pre-release mode
- Improve performance at initialization by using a single multi-threaded worker

## [6.0.0 (pre-release)] 2025-08-09

- New UI with LWC
  - Command execution
  - DevOps Pipeline view and configuration

## [5.10.1] 2025-06-27

- Add newest api version labels

## [5.10.0] 2025-06-21

- Do not display error message if sf is installed via CodeBuilder
- Debugger: perform SF related actions only if the breakpoint detected is on an Apex Class
- Improve performances when running debugger
- Add a test CI/CD workflow
- Add a copilot instructions file
- Replace deprecated vscode-test with @vscode/test-electron
- Fix issue that messed with user VsCode theme / colors customizations

## [5.9.0] 2025-06-18

- New command Doc -> [Override prompt templates](https://sfdx-hardis.cloudity.com/hardis/doc/override-prompts/)

## [5.8.0] 2025-02-27

- Add PDF generation commands
- Add another python commands combination to locally run documentation

## [5.7.0] 2025-02-14

- New command [hardis:project:generate:bypass](https://sfdx-hardis.cloudity.com/hardis/project/generate/bypass/) : Generates bypass custom permissions and permission sets for specified sObjects and automations

## [5.6.3] 2025-02-03

- Add mkdocs-exclude-search to mkdocs plugins

## [5.6.2] 2025-01-21

- Fix wrong message for Mac users when sf is installed in /usr/local/bin , which is ok :)
- Arrange documentation menu

## [5.6.1] 2025-01-10

- Update python commands so they work on any type of python installation, including Windows

## [5.6.0] 2025-01-04

- New command [hardis:doc:mkdocs-to-salesforce](https://sfdx-hardis.cloudity.com/hardis/doc/mkdocs-to-salesforce/) to upload HTML doc as static resource to your Salesforce org

## [5.5.1] 2025-01-03

- Reorder menu

## [5.5.0] 2025-01-03

- New Documentation menu section
  - [Generate SF project documentation](https://sfdx-hardis.cloudity.com/hardis/doc/project2markdown/) (including Visual Flows)
  - New command to [**Generate Flow Markdown Documentation**](https://sfdx-hardis.cloudity.com/hardis/doc/flow2markdown/)
  - New command to [**Generate Flow Visual Git Diff**](https://sfdx-hardis.cloudity.com/hardis/project/generate/flow-git-diff/)
  - New command to run local Web Server with Documentation HTML pages

## [5.4.0] 2024-12-16

- Add context menu to Generate Package.xml documentation
- Display command in tooltip

## [5.3.0] 2024-11-22

- New command [Extract Pull Requests](https://sfdx-hardis.cloudity.com/hardis/git/pull-requests/extract/) in CI/CD (Misc) menu
- New shortcut to open reports folder

## [5.2.0] 2024-11-09

- New monitoring commands
  - [Generate Project Documentation](https://sfdx-hardis.cloudity.com/hardis/doc/project2markdown/)
  - [Detected Unused Apex Classes](https://sfdx-hardis.cloudity.com/salesforce-monitoring-unused-apex-classes/)

## [5.1.1] 2024-11-02

- Fix: import chalk as ES Module

## [5.1.0] 2024-11-02

- Add command **Data -> Multi-org SOQL Query & Report**
- Fix typos
- Upgrade dependencies

## [5.0.0] 2024-09-23

- Migrate all sfdx calls into SF CLI calls to match SFDX Hardis v5
- Improve panel menus loading time x10
- New configuration variables to customize appearance of SFDX Hardis panels:
  - Select icons theme: Hardis (legacy) or Visual Studio Code (new)
  - Display / Hide emojis in menu sections titles
- New contextual menu command **SFDX Hardis: Simulate Metadata deployment**, to safely check deployment errors to any target SF Org.
- Reorganize sections and menus
- Add `destructiveChanges.xml` and `package-no-overwrite.xml` in Quick Open config files menu-
- New command **Org Monitoring -> Release Updates**
- Default color is "no color", not green
- Fix: Do not update VsCode local config file with blank color if there wasn't a previous config value
- Fix: Refresh Status panel after upgrading plugins
- Fix: Do not display dependency warning if Salesforce Extension Pack (Expanded) is installed
- Remove sfdx-essentials plugin dependency
- NPM dependencies updates
  - Upgrade all package dependencies
  - Remove sort-array dependency
  - Replace portastic by get-port (better speed & maintenance)

## [2.12.1] 2024-08-22

- Accept SF folder name containing `node` in case of custom NodeJs installation folder

## [2.12.0] 2024-08-06

- Refactor menus to group Monitoring commands
- Fix warning message about Node version
- Upgrade GitHub Actions versions

## [2.11.0] 2024-08-02

- Upgrade minimum NodeJS version to v20

## [2.10.0] 2024-07-14

- Add new menu for command sfdx hardis:org:files:import

## [2.9.0] 2024-05-14

- New command to detect active users that do not use their Salesforce account :)

## [2.8.0] 2024-04-23

- Fix calls to core SF extensions pack that switched from sfdx to sf commands

## [2.7.1] 2024-04-10

- Do not add --skipauth or --websocket if a launched command contains **&&**
- Add default icon for custom commands if not defined in .sfdx-hardis.yml

## [2.7.0] 2023-12-05

- Warning icon if mismatch detected between org and sfdx project api versions

## [2.6.0] 2023-12-04

- Add new audit command [**Detect unused licenses**](https://sfdx-hardis.cloudity.com/hardis/org/diagnose/unusedlicenses/): Detects if there are unused licenses in the org, and offers to delete them

## [2.5.0] 2023-11-26

- Check if it might be required to merge origin parent branch into current work branch.

## [2.4.0] 2023-11-15

- Add command **Audit -> Suspicious Audit Trail Activities**
- Update URLs to doc with <https://sfdx-hardis.cloudity.com/>

## [2.3.1] 2023-10-25

- Publish extension on Open VSX
- Add menu to sfdx-hardis CI/CD Home

## [2.3.0] 2023-10-12

- Allow to send a command to run again from sfdx-hardis plugin
- Add installation tutorial in README
- Add Dreamforce presentation in README

## [2.2.0] 2023-10-09

- Update VsCode commands to call Replay Debugger, as they changed in Core VsCode extension
- Add more details in case there is an issue while calling a SF Extension pack core extension

## [2.1.0] 2023-09-06

- Display the branch name when default org is associated to a major branch

## [2.0.1] 2023-08-21

- Fix false positive warning display with @salesforce/plugin-packaging

## [2.0.0] 2023-08-18

**BREAKING CHANGE**: Only for some CI scripts, please read [sfdx-hardis v4.0.1 release notes](https://github.com/hardisgroupcom/sfdx-hardis/releases/tag/v4.0.1)

- Automatically **uninstall sfdx-cli** then **install @salesforce/cli** to follow [Salesforce recommendations](https://developer.salesforce.com/docs/atlas.en-us.sfdx_setup.meta/sfdx_setup/sfdx_setup_move_to_sf_v2.htm)
- Add @salesforce/plugin-packaging in default plugins
- Fix false positive error when nvm has been used to install @salesforce/cli (thanks @anthonygiuliano :))
- Upgrade npm dependencies
- Upgrade MegaLinter

## [1.33.1] 2023-07-10

- Fix issue when sfdx is installed in nodejs folder

## [1.33.0] 2023-06-28

- Detect when sfdx has been wrongly installed using Windows Installer instead of Node.js / NPM

## [1.32.2] 2023-04-06

- Manage bundle of worker.js with esbuild

## [1.32.1] 2023-04-06

- Revert Bundle because of worker.js crash

## [1.32.0] 2023-04-06

- Bundle extension with esbuild to improve performances
- Add [anonymous telemetry](https://github.com/hardisgroupcom/vscode-sfdx-hardis/tree/main#telemetry) respecting VsCode Extensions Guidelines
- Add colors video demo in README

## [1.31.1] 2023-05-31

- Fix git repository display in Status panel

## [1.31.0] 2023-05-30

- New command **Nerdy Stuff -> Generate org full package.xml**
- Upgrade MegaLinter to v7
- Manage CI permissions for release

## [1.30.0] 2023-05-24

- Accelerate startup of the extension by using low-level git commands instead of waiting for VsCode Git Extension

## [1.29.0] 2023-05-14

- Org API version & status in the same item than expiration date
- Direct link to open User Settings Home
- Direct link to open Setup Home
- Update icons: User, Apex tests, Simulate Deployment
- Remove `https://` from the displayed org URL, are they all are HTTPS

## [1.28.0] 2023-05-08

- Display apiVersion and release name in Status panel

## [1.27.2] 2023-04-25

- Refresh status panel when default org is changed with another way than sfdx-hardis command
- Performance optimizations by avoiding doubling WebSocket servers

## [1.27.1] 2023-04-25

- Optimization of extension startup using multithread does not work on all computers
  - Disable it by default
  - Enable it by activating setting **vsCodeSfdxHardis.enableMultithread**

## [1.27.0] 2023-04-24

- Activate extension everytime VsCode opens in a Salesforce project
- Optimize extension startup time by calling CLI commands with worker_threads
- Remove duplicate console.time and console.timeEnd
- Remove pool info from preloaded commands

## [1.26.0] 2023-04-18

- Manage VsCode Theme colors depending on selected org
  - Automated
    - Production: red
    - Sandbox of major org (where you are not supposed to deploy ^^): orange
    - Sandbox or scratch org for dev/config: green
    - Other (Dev Org, Trial org...): blue
  - Notes
    - If you don't want this feature, use `vsCodeSfdxHardis.disableVsCodeColors` VsCode setting
    - You can force the association between an org and a color using shortcut button in status panel
- Rename master branch into main

## [1.25.1] 2023-03-13

- Display hammer-wrench icon in dependencies section when a plugin is locally developed

## [1.25.0] 2023-03-12

- Remove duplicate command vscode-sfdx-hardis.debug.launch
- Refactor icons for dependencies tab (up to date, to upgrade, missing)
- Add [salesforcedevops.net](https://salesforcedevops.net/index.php/2023/03/01/sfdx-hardis-open-source-salesforce-release-management/) article in README

## [1.24.3] 2023-02-27

- New logo

## [1.24.2] 2023-02-23

- Fix issue about sfdx project detection on Linux

## [1.24.1] 2023-02-17

- [Cloudity](https://www.cloudity.com) rebranding

## [1.24.0] 2023-02-17

- Update documentation
- Fix issue when configure monitoring ([#80](https://github.com/hardisgroupcom/vscode-sfdx-hardis/issues/80))

## [1.23.0] 2022-11-30

- New command Detect missing permissions (`sfdx hardis:lint:access`)

## [1.22.0] 2022-10-21

- Remove dependency to sfpowerkit

## [1.21.2] 2022-10-19

- Add find duplicates command
- Change icons for audit commands

## [1.21.1] 2022-09-29

- Update node.js version check to 16.0 minimum

## [1.21.0] 2022-08-02

- New audit commands
  - Detect duplicate sfdx files
  - Extract API versions of sources
  - List call'in and call'outs
  - List remote sites
- New other commands
  - Retrieve analytics sources
  - Delete data using SFDMU command

## [1.20.1] 2022-06-21

- Fix multiple clicks on the Apex debugger button that caused multiple debug sessions to be started

## [1.20.0] 2022-06-12

- New command **Merge package.xml files**

## [1.19.0] 2022-05-03

- New command **Select and retrieve sfdx sources**

## [1.18.2] 2022-05-02

- Fix upgrade dependency command bug

## [1.18.1] 2022-05-01

- Reset cache when refreshing status panel

## [1.18.0] 2022-05-01

- Improve startup performances
- Do not refresh status & dependencies panels every 60mn… but every 6h :)

## [1.17.0] 2022-04-22

- New command: Display live logs in terminal

## [1.16.0] 2022-04-10

- Allow custom plugins

## [1.15.0] 2022-04-10

- Allow custom commands to be remotely defined using Vs code setting `customCommandsConfiguration`
- Fix bug when there is no help URL defined on a command

## [1.14.0] 2022-04-09

- New contextual menus
  - Commands: View command details
  - Dependencies: View dependency documentation

## [1.13.0] 2022-04-09

- Update documentation
- Contextual menus on commands to open documentation

## [1.12.0] 2022-04-08

- New configuration item **vsCodeSfdxHardis.disableDefaultOrgAuthenticationCheck**: Disable default org authentication checks by adding `--skipauth` argument to sfdx-hardis commands (improves performances for expert users)
- Improve status panel tooltips to display full org instanceUrl and username

## [1.11.1] 2022-04-04

- Status panel: Display Node.js & git versions

## [1.11.0] 2022-04-03

- Reorder menus and commands

## [1.10.0] 2022-03-15

- Allow to add custom commands in VsCode SFDX Hardis menu

## [1.9.4] 2022-01-07

- Fix: Configure org for CI does not require a sfdx project

## [1.9.3] 2022-01-03

- Check for Salesforce Extensions pack installation. If not propose to install it.

## [1.9.2] 2022-01-02

- Automatically activate debug logs when adding or updating a breakpoint

## [1.9.1] 2022-01-02

- Update labels and articles links

## [1.9.0] 2021-12-21

- Split status and plugins panel to improve UI performances
- Easy user handling for debugger commands (propose to download Apex sources if not present)
- Context menu to toggle Apex checkpoints, and automatically upload them to org when added

## [1.8.3] 2021-11-10

- sfdx-cli bugs has been solved: Remove recommended sfdx version

## [1.8.2] 2021-11-03

- Manage compatibility with repositories cloned with SSH
- Upgrade MegaLinter to v5

## [1.8.1] 2021-10-12

- Remove check for SFDX project existence for some commands that do not require it.

## [1.8.0] 2021-09-17

- Manage recommended version for sfdx-cli (can be overridden with VsCode setting `vsCodeSfdxHardis.ignoreSfdxCliRecommendedVersion`)

## [1.7.2] 2021-09-13

- Add logger Output panel
- Do not get pool info when there is none configured

## [1.7.1] 2021-08-31

- Fix crash when Node.js is installed but not sfdx-cli

## [1.7.0] 2021-08-30

- New commands to export Files from an org, and to configure such export
- Freeze / Unfreeze users management (to safely deploy in production)
- Scratch Orgs Pools management

## [1.6.1] 2021-08-22

- Fix error when checking version of Node.js on systems using nvm

## [1.6.0] 2021-08-16

- Check that minimum versions of Node.js and Git are installed at extension startup
- Refresh status section after installing updates

## [1.5.1] 2021-08-14

- Add Audit menu and command **Detect legacy API use**

## [1.5.0] 2021-07-30

- Welcome page v0
- Define outdated plugins message as warning
- Add sfdx-cli update command in the outdated plugins update command

## [1.4.0] 2021-07-05

- Update url to Hardis Customer Platform Web Site
- Update documentation
- Shortcut to config files + more config files available
- Data menu
- Handle new WebSocket event `openFile`

## [1.3.3] 2021-07-02

- Command Delete scratch org(s)

## [1.3.2] 2021-07-01

- Command "Login again to git"

## [1.3.1] 2021-06-30

- Display warning to user when a scratch org will expire soon

## [1.3.0] 2021-06-30

- Reorder menus, using new section Operations
- Fix bug: Git delta does not require a SFDX project

## [1.2.1] 2021-06-20

- Try to improve startup performances

## [1.2.0] 2021-06-17

- Workaround to decode Outlook365 SafeLink encrypted Urls

## [1.1.0] 2021-06-16

- New commands
  - Generate package.xml from git diff
  - Connect to an org (without set default username)

## [1.0.0] 2021-06-14

- Fix Git Bash terminal check
- Split extension.ts file for better code organization
- Disable commands requiring a SFDX Project
- Refresh VsCode Window when a SFDX Project is created to activate Salesforce Extensions

## [0.9.1] 2021-06-13

- Allow "Don't ask again" option for Git Bash prompt

## [0.9.0] 2021-06-12

- New command for debugger
  - Retrieve Apex sources from org
  - Purge apex logs
- Trace performances
- Shortcuts to select org & dev hub

## [0.8.0] 2021-06-03

- Add command: **Clean SFDX project from references not in org**

## [0.7.0] 2021-06-02

- Add Debugger commands

## [0.6.0] 2021-05-28

- Shortcut command to open configuration files

## [0.5.0] 2021-05-25

- Button to open new terminal, to run sfdx commands in parallel

## [0.4.2] 2021-05-23

- Do not force to use git bash as terminal
- Do not display Unknown branch menu item

## [0.4.1] 2021-05-09

- Fix Merge Request display

## [0.4.0] 2021-05-08

- Get random port for sfdx-hardis WebSocket server and send it to CLI commands

## [0.3.1] 2021-04-26

- Quickfix display PR in status

## [0.3.0] 2021-04-21

- Reorganize commands: assisted mode and expert mode

## [0.2.6] 2021-04-20

- Display devHub org info in status TreeView
- Add command hardis:project:create in menu
- Display merge request info in status (beta)

## [0.2.5] 2021-04-06

- Hyperlink to git repository in Status TreeView
- Async start of WebSocket server
- Add command to Simulate SFDX Deployment

## [0.2.4] 2021-04-01

- Add packaging commands

## [0.2.3] 2021-03-31

- Automatically refresh Status TreeView every 30 minutes
- Shorten long messages in UI prompts
- Display plugins versions
- Add refresh button for Commands TreeView

## [0.2.2] 2021-03-29

- Fix WebSocket on Windows

## [0.2.0] 2021-03-29

- WebSocket Server to communicate with sfdx-hardis CLI with VsCode UI
- VsCode Setting **vsCodeSfdxHardis.userInput**: select if user input is with VsCode ui (default) or console input
- Send statusRefresh event to VsCode SFDX Hardis when context is changing (select, new scratch org…)

## [0.1.3] 2021-03-28

- Clean sfdx project from unwanted references

## [0.1.2] 2021-03-27

- More commands in menu
  - Export scratch org data
  - import scratch org data
- Add sfdmu dependency

## [0.1.0] 2021-03-26

- More commands in menu
- Add texei-sfdx-plugin dependency

## [0.0.8] 2021-03-21

- Display a message to upgrade sfdx plugins when necessary
- Fix tooltips

## [0.0.6] 2021-03-17

- Reorganize commands menu + icons
  - New command **Generate new password**
- New view **Status**, with refresh button
  - Scratch org info
  - Git info
  - Plugins info (allows to upgrade if updated)
- Remove install prompt at launch (replaced by Status -> Plugins)

## [0.0.5] 2021-03-17

- Better terminal management

## [0.0.4] 2021-03-16

- Add Open command in Work menu
- Scrolldown terminal when running a command

## [0.0.3] 2021-03-14

- Reorganize commands tree and add icons & descriptions
- Add Mega-Linter on project

## [0.0.2] 2021-03-13

- Add commands to configure org monitoring
- Add descriptions on commands
- Use git bash terminal shell, and propose to install if necessary
- Propose user to upgrade SFDX Hardis dependent tools

## [0.0.1] 2021-03-09

- Initial release
