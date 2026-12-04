<!-- markdownlint-disable-next-line MD041 -->
[![SFDX Hardis for VS Code: the DevOps Pipeline, the Metadata Retriever and a Data Dictionary](https://github.com/hardisgroupcom/sfdx-hardis/raw/main/docs/assets/images/vscode-extension-collage.png)](https://sfdx-hardis.cloudity.com)

# SFDX Hardis for VS Code

**Salesforce DevOps and everyday org work, free, from VS Code.**

Find what changed in an org and retrieve it, document every object and Flow, move data between orgs, and publish your work through a complete CI/CD pipeline, with buttons. Open source by [Cloudity](https://cloudity.com/?ref=sfdxhardis): no license to buy, no sfdx-hardis server.

<!-- The VS Code installs badge is hardcoded: no live badge service exposes the Marketplace install count anymore, so its value is refreshed by the daily Pull Request of .github/workflows/update-badges.yml -->

[![Visual Studio Marketplace Version](https://img.shields.io/github/v/release/hardisgroupcom/vscode-sfdx-hardis?label=VS%20Marketplace&color=blue)](https://marketplace.visualstudio.com/items?itemName=NicolasVuillamy.vscode-sfdx-hardis)
[![Visual Studio Marketplace Installs](https://img.shields.io/badge/VS%20Code%20installs-15.8k-blue)](https://marketplace.visualstudio.com/items?itemName=NicolasVuillamy.vscode-sfdx-hardis)
[![Open VSX Downloads](https://img.shields.io/open-vsx/dt/NicolasVuillamy/vscode-sfdx-hardis?label=Open%20VSX%20installs)](https://open-vsx.org/extension/NicolasVuillamy/vscode-sfdx-hardis)
[![sfdx-hardis npm downloads a month](https://img.shields.io/npm/dm/sfdx-hardis?label=npm%20downloads%20a%20month&color=blue)](https://www.npmjs.com/package/sfdx-hardis)
[![sfdx-hardis GitHub stars](https://img.shields.io/github/stars/hardisgroupcom/sfdx-hardis?label=GitHub%20stars)](https://github.com/hardisgroupcom/sfdx-hardis/stargazers/)
[![sfdx-hardis contributors](https://img.shields.io/github/contributors/hardisgroupcom/sfdx-hardis?label=contributors&color=blue)](https://github.com/hardisgroupcom/sfdx-hardis/graphs/contributors)
[![License](https://img.shields.io/github/license/hardisgroupcom/vscode-sfdx-hardis)](https://github.com/hardisgroupcom/vscode-sfdx-hardis/blob/main/LICENSE)

[**Install**](#install) · [**Documentation**](https://sfdx-hardis.cloudity.com/vscode-extension/) · [**Free course**](#learn-by-doing) · [**Watch the walkthrough**](https://www.youtube.com/watch?v=t8jT6IPd9n4)

| Work faster in any org                                                                                                                                                    | Deliver with a CI/CD pipeline                                                                                                                                   |
|---------------------------------------------------------------------------------------------------------------------------------------------------------------------------|-----------------------------------------------------------------------------------------------------------------------------------------------------------------|
| ![Metadata Retriever](https://github.com/hardisgroupcom/sfdx-hardis/raw/main/docs/assets/images/vscode-guide/metadata-retriever.png)                                      | ![DevOps Pipeline](https://github.com/hardisgroupcom/sfdx-hardis/raw/main/docs/assets/images/vscode-guide/devops-pipeline.png)                                  |
| See what changed in an org and who changed it, retrieve it, document it, move its data. No CI/CD project needed.<br>[**Work faster in any org**](#work-faster-in-any-org) | Admins publish with clicks, the CI checks every Pull Request and deploys after the merge.<br>[**Deliver with a CI/CD pipeline**](#deliver-with-a-cicd-pipeline) |

---

## Work faster in any org

Not using sfdx-hardis for CI/CD? Install the extension anyway: its workbenches work with any pipeline, or none.

### Metadata Retriever

It replaces the Org Browser: see what changed in your org, who changed it and when, then retrieve only what you pick into your project. Filter by type, name, author, date or package, or search a whole group of types at once with a preset, yours or one of the defaults.

![Metadata Retriever](https://github.com/hardisgroupcom/sfdx-hardis/raw/main/docs/assets/images/metadata-retriever.gif)

[Metadata Retriever guide](https://sfdx-hardis.cloudity.com/vscode-extension-metadata-retriever/)

### Data Dictionary and project documentation

The **Data Dictionary** is an Excel workbook of your org: one index sheet with every object, then one sheet per object with each field, its type, its picklist values, its formula.
The **project documentation** is a site where every Flow, Object, Profile and Apex class is explained by AI, with the visual history of each Flow. Host it on your own servers, on GitHub or GitLab Pages, on Cloudflare or on Confluence.

| Data Dictionary                                                                                                                | Project documentation                                                                                                         |
|--------------------------------------------------------------------------------------------------------------------------------|-------------------------------------------------------------------------------------------------------------------------------|
| ![Data Dictionary](https://github.com/hardisgroupcom/vscode-sfdx-hardis/raw/main/docs/assets/images/data-dictionary-index.png) | ![Project documentation](https://github.com/hardisgroupcom/sfdx-hardis/raw/main/docs/assets/images/project-documentation.gif) |

[Data Dictionary](https://sfdx-hardis.cloudity.com/hardis/doc/data-dictionary/) · [Project documentation](https://sfdx-hardis.cloudity.com/salesforce-project-documentation/)

### Orgs Manager and org colors

Connect an org, reconnect an expired session, pick the default org, forget the orgs you no longer need.
VS Code takes the color of the default org, so you never mistake production for a sandbox: red for production, orange for the major orgs, green for a dev sandbox, cyan for a scratch org.

![Orgs Manager](https://github.com/hardisgroupcom/sfdx-hardis/raw/main/docs/assets/images/orgs-manager.gif)

[Orgs Manager guide](https://sfdx-hardis.cloudity.com/vscode-extension-orgs-manager/) · [Org colors](https://sfdx-hardis.cloudity.com/vscode-extension-customize/) · [Watch the colors video](https://www.youtube.com/watch?v=6WU4rezC2GM)

### Metadata Dependencies, Data and Files Workbenches

See what uses a field, or what a Flow uses, before you change it. Move records between orgs with [SFDMU](https://github.com/forcedotcom/SFDX-Data-Move-Utility), and files and attachments, without writing a script.

| Metadata Dependencies                                                                                                         | Data Workbench                                                                                                  | Files Workbench                                                                                                   |
|-------------------------------------------------------------------------------------------------------------------------------|-----------------------------------------------------------------------------------------------------------------|-------------------------------------------------------------------------------------------------------------------|
| ![Metadata Dependencies](https://github.com/hardisgroupcom/sfdx-hardis/raw/main/docs/assets/images/metadata-dependencies.gif) | ![Data Workbench](https://github.com/hardisgroupcom/sfdx-hardis/raw/main/docs/assets/images/data-workbench.gif) | ![Files Workbench](https://github.com/hardisgroupcom/sfdx-hardis/raw/main/docs/assets/images/files-workbench.gif) |
| [Guide](https://sfdx-hardis.cloudity.com/vscode-extension-metadata-dependencies/)                                             | [Guide](https://sfdx-hardis.cloudity.com/vscode-extension-data-workbench/)                                      | [Guide](https://sfdx-hardis.cloudity.com/vscode-extension-files-workbench/)                                       |

### And more

- **200+ commands** in themed menus, each with a link to its documentation: [freeze users during a deployment](https://sfdx-hardis.cloudity.com/hardis/org/user/freeze/), [purge old Flow versions](https://sfdx-hardis.cloudity.com/hardis/org/purge/flow/), [reactivate the `.invalid` emails of a sandbox](https://sfdx-hardis.cloudity.com/hardis/org/user/activateinvalid/), [detect legacy API usage](https://sfdx-hardis.cloudity.com/hardis/org/diagnose/legacyapi/)...
- **Anonymous Apex and the Apex debugger**: run anonymous Apex as in the Developer Console, replay debug, checkpoints, log tailing.
- **[Flow visual git diff](https://sfdx-hardis.cloudity.com/salesforce-deployment-agent-flow-visual-git-diff/)**: two versions of a Flow, side by side, as diagrams.
- **Installed Packages**: list, install and update packages, and add them to the CI/CD pipeline.
- **[Deployment errors explained](https://sfdx-hardis.cloudity.com/salesforce-deployment-agent-home/)**: a tip for each known error, and an AI answer for the others if you turn AI on.
- **AI, if you want it**: Agentforce, OpenAI, Anthropic, Gemini or Ollama, on your own account. See [AI setup](https://sfdx-hardis.cloudity.com/salesforce-ai-setup/).
- **Side bar**: the Commands, Status and Plugins views. Plugins checks that every CLI dependency is installed and up to date.
- **Nine languages**: English, French, Spanish, German, Italian, Dutch, Polish, Japanese and Brazilian Portuguese.

---

## Deliver with a CI/CD pipeline

Admins publish from VS Code with clicks. The CI checks every Pull Request, deploys after the merge, runs the deployment actions and updates the tickets.

| Role                 | What you get                                                                                                                                                                                                            |
|----------------------|-------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------|
| **Admins**           | Configure in Setup as usual, then publish from the VS Code extension. No Git command, no XML to edit. ([Contributor guide](https://sfdx-hardis.cloudity.com/salesforce-devops-use-home/))                               |
| **Developers**       | The same buttons, or the 200+ commands behind them, from the terminal. Apex tests, code quality and Flow diffs on every Pull Request.                                                                                   |
| **Release managers** | The DevOps Pipeline shows what is waiting at each step. Promotion branches, backpromote, release versions and DORA metrics. ([Release manager guide](https://sfdx-hardis.cloudity.com/salesforce-devops-release-home/)) |
| **Project managers** | Tickets are updated with each deployment, and the Pull Request comments say what reached which org.                                                                                                                     |

### DevOps Pipeline

Every branch, org and Pull Request of the project on one screen, with what is waiting at each step. The Pipeline Settings panel configures it, tab by tab.

![DevOps Pipeline](https://github.com/hardisgroupcom/sfdx-hardis/raw/main/docs/assets/images/sfdx-hardis-pipeline-view.gif)

[DevOps Pipeline guide](https://sfdx-hardis.cloudity.com/vscode-extension-devops-pipeline/) · [Pipeline Settings guide](https://sfdx-hardis.cloudity.com/vscode-extension-pipeline-settings/) · [Set up your pipeline](https://sfdx-hardis.cloudity.com/salesforce-devops-setup-home/)

### User Stories with clicks

Start a User Story, work in the org, then save and publish, without opening a terminal.

| New User Story                                                                                                       | Retrieve and commit                                                                                                            | Save and publish                                                                                                        |
|----------------------------------------------------------------------------------------------------------------------|--------------------------------------------------------------------------------------------------------------------------------|-------------------------------------------------------------------------------------------------------------------------|
| ![New User Story](https://github.com/hardisgroupcom/sfdx-hardis/raw/main/docs/assets/images/new-user-story-2026.gif) | ![Retrieve and commit](https://github.com/hardisgroupcom/sfdx-hardis/raw/main/docs/assets/images/retrieve-and-commit-2026.gif) | ![Save and publish](https://github.com/hardisgroupcom/sfdx-hardis/raw/main/docs/assets/images/save-publish-pr-2026.gif) |
| [Start a User Story](https://sfdx-hardis.cloudity.com/hardis/work/new/)                                              | [Retrieve what you changed](https://sfdx-hardis.cloudity.com/hardis/scratch/pull/)                                             | [Save and publish](https://sfdx-hardis.cloudity.com/hardis/work/save/)                                                  |

### Pull Requests and DORA metrics

Find any Pull Request of the project, then read its validation, deployments, deployment actions, tickets and files in one window. The DORA metrics panel measures each major org from what your git provider already knows: no org login, no data export.

| Pull Request window                                                                                                                            | DORA metrics                                                                                                      |
|------------------------------------------------------------------------------------------------------------------------------------------------|-------------------------------------------------------------------------------------------------------------------|
| ![Pull Request window](https://github.com/hardisgroupcom/sfdx-hardis/raw/main/docs/assets/images/vscode-guide/pipeline-pr-view-validation.png) | ![DORA metrics](https://github.com/hardisgroupcom/sfdx-hardis/raw/main/docs/assets/images/dora-metrics-panel.png) |
| [Find and open any Pull Request](https://sfdx-hardis.cloudity.com/vscode-extension-devops-pipeline/#find-and-open-any-pull-request)            | [DORA metrics](https://sfdx-hardis.cloudity.com/hardis/doc/salesforce-devops-dora-report/)                        |

### Deployment actions and replacement rules

**Deployment actions** are the steps around a deployment, declared once on the Pull Request: load records, run an Apex script, publish an Experience Cloud site, schedule a batch, or remind someone to activate a setting. They run in every org the work reaches, once per org.
**Replacement rules** change the metadata right before each deployment, for the org it goes to: the endpoint of a Named Credential, the sender of an email alert, the XML elements production does not know yet. Git keeps one version of each file.

| Deployment actions                                                                                                                         | Replacement rules                                                                                                           |
|--------------------------------------------------------------------------------------------------------------------------------------------|-----------------------------------------------------------------------------------------------------------------------------|
| ![Deployment actions](https://github.com/hardisgroupcom/sfdx-hardis/raw/main/docs/assets/images/vscode-guide/pipeline-pr-actions-list.png) | ![Replacement rules](https://github.com/hardisgroupcom/sfdx-hardis/raw/main/docs/assets/images/replacement-rules-panel.png) |
| [Deployment actions](https://sfdx-hardis.cloudity.com/salesforce-devops-work-on-user-story-deployment-actions/)                            | [Replacement rules](https://sfdx-hardis.cloudity.com/salesforce-devops-config-replacement-rules/)                           |

### Promotion branches and backpromote

**Promotion branches** ship the User Stories business signed off without waiting for the rest: tick them in a branch window of the DevOps Pipeline, click **Create promotion**, and the jobs deploy them with their deployment actions, Apex test classes and tickets.
**Backpromote** deploys into your developer sandbox what your teammates merged in the parent branch. For each item that differs, choose Overwrite, Keep org version or Merge.

| Promotion branches                                                                                                          | Backpromote                                                                                                     |
|-----------------------------------------------------------------------------------------------------------------------------|-----------------------------------------------------------------------------------------------------------------|
| ![Create a promotion](https://github.com/hardisgroupcom/sfdx-hardis/raw/main/docs/assets/images/promotion-branch-modal.png) | ![Backpromote panel](https://github.com/hardisgroupcom/sfdx-hardis/raw/main/docs/assets/images/backpromote.png) |
| [Promotion branches](https://sfdx-hardis.cloudity.com/salesforce-devops-promotion-branches/)                                | [Backpromote](https://sfdx-hardis.cloudity.com/salesforce-devops-backpromote/)                                  |

### Development orgs, scratch org pool and org initialization

- **[Dev orgs](https://sfdx-hardis.cloudity.com/salesforce-devops-dev-orgs/)**: the DevOps Pipeline shows the sandboxes and scratch orgs of the team, and how many merged Pull Requests each one misses.
- **[Scratch org pool](https://sfdx-hardis.cloudity.com/salesforce-devops-setup-scratch-org-pool/)**: scratch orgs created during the night, taken in seconds by a job or a developer.
- **[Org initialization](https://sfdx-hardis.cloudity.com/salesforce-devops-org-initialization/)**: packages, sources, permission sets, Apex scripts and test data in a new org, in the order your project defines.

| Dev orgs                                                                                                     | Scratch org pool                                                                                                          |
|--------------------------------------------------------------------------------------------------------------|---------------------------------------------------------------------------------------------------------------------------|
| ![Dev orgs](https://github.com/hardisgroupcom/sfdx-hardis/raw/main/docs/assets/images/dev-orgs-pipeline.png) | ![Scratch org pool](https://github.com/hardisgroupcom/sfdx-hardis/raw/main/docs/assets/images/scratch-org-pool-panel.png) |

### Your coding agent drives the pipeline too

Everything an admin does with a click, a coding agent can do with a command. Same pipeline, same checks, same Pull Request review.

- **170+ commands with `--agent`**: no prompt, a clear error naming the missing flag, short outputs that save tokens.
- **Base skills** for Claude Code, GitHub Copilot, Codex, Gemini and Cursor: start a User Story, then publish it.
- **Ask your org history**: the monitoring repository explains itself to agents, so they answer what changed, when, and through which Pull Request.

[Agentic engineering with sfdx-hardis](https://sfdx-hardis.cloudity.com/salesforce-agentic-automation/)

### Org monitoring

Know what changed in production, and what will break next. A daily metadata backup in Git shows every change and who made it. 30+ checks warn you before a release update, a retired API version or an expiring login method breaks an integration. Grafana dashboards, alerts in Slack or Teams, and no CI/CD project needed.

![Org Monitoring](https://github.com/hardisgroupcom/sfdx-hardis/raw/main/docs/assets/images/org-monitoring.gif)

[Monitor your orgs](https://sfdx-hardis.cloudity.com/salesforce-monitoring-home/) · [What will break](https://sfdx-hardis.cloudity.com/salesforce-monitoring-what-will-break/)

### It runs on the tools you already have

sfdx-hardis has no server of its own. Your Git platform keeps the code, your CI runners deploy it, your ticketing and chat tools get the news.

- **Git platforms and CI**: GitHub, GitLab, Azure DevOps, Bitbucket, Gitea, Jenkins
- **Tickets**: Jira, Azure Boards, ServiceNow, Aha!, any other tool
- **Notifications**: Slack, Microsoft Teams, Google Chat, Email, Grafana
- **AI, if you want it**: Agentforce, OpenAI, Anthropic, Gemini, Ollama
- **Documentation hosting**: your own servers, GitHub or GitLab Pages, Cloudflare, Confluence

![Native integrations](https://github.com/hardisgroupcom/sfdx-hardis/raw/main/docs/assets/images/integrations.png)

### The same workflow as a SaaS DevOps platform, without the platform

|                                    | Typical SaaS DevOps platform                         | sfdx-hardis                                 |
|------------------------------------|------------------------------------------------------|---------------------------------------------|
| **Price**                          | 250+ EUR per contributor per month                   | Free and open source                        |
| **Where your metadata goes**       | The vendor's cloud                                   | Your Git platform only                      |
| **Security and compliance review** | A new vendor, contract and data processing agreement | Nothing new: it runs in your CI             |
| **If you stop using it**           | The pipeline goes with the subscription              | Plain Git branches and YAML, still yours    |
| **Admins without command line**    | Yes                                                  | Yes, from the VS Code extension             |
| **Coding agents**                  | Depends on the vendor                                | 170+ commands with --agent, and base skills |
| **Someone to call**                | The vendor's support                                 | Cloudity, the maintainers                   |

---

## Install

1. Install [Visual Studio Code](https://code.visualstudio.com/), or any VS Code-compatible IDE (see below).
2. Install the [**SFDX Hardis** extension](https://marketplace.visualstudio.com/items?itemName=NicolasVuillamy.vscode-sfdx-hardis), or get it from [Open VSX](https://open-vsx.org/extension/NicolasVuillamy/vscode-sfdx-hardis).
3. Click the **Hardis** icon in the Activity Bar, then **Install dependencies**: the extension installs and updates everything for you (`@salesforce/cli`, `sfdx-hardis`, SFDMU, sfdx-git-delta, Browserforce...).

![Install dependencies](https://github.com/hardisgroupcom/sfdx-hardis/raw/main/docs/assets/images/install-dependencies-highlight.png)

[![Installation tutorial](https://github.com/hardisgroupcom/sfdx-hardis/raw/main/docs/assets/images/play-install-tuto.png)](https://www.youtube.com/watch?v=LA8m-t7CjHA)

### Works in every VS Code-compatible IDE

SFDX Hardis is published on the Visual Studio Marketplace and on the [Open VSX Registry](https://open-vsx.org/extension/NicolasVuillamy/vscode-sfdx-hardis), so it runs in every VS Code-based IDE, on desktop or in the browser:

|                                                                                                                                                        | IDE                                                                                                              | Install from                                                                                                        |
|:-------------------------------------------------------------------------------------------------------------------------------------------------------|------------------------------------------------------------------------------------------------------------------|---------------------------------------------------------------------------------------------------------------------|
| <img src="https://github.com/hardisgroupcom/sfdx-hardis/raw/main/docs/assets/images/ide-vscode.png" alt="Visual Studio Code" height="48"/>             | [Visual Studio Code](https://code.visualstudio.com/)                                                             | [Visual Studio Marketplace](https://marketplace.visualstudio.com/items?itemName=NicolasVuillamy.vscode-sfdx-hardis) |
| <img src="https://github.com/hardisgroupcom/sfdx-hardis/raw/main/docs/assets/images/ide-agentforce-vibes.png" alt="Agentforce Vibes IDE" height="48"/> | [Agentforce Vibes IDE](https://www.salesforce.com/agentforce/developers/vibe-coding/ide/) and other browser IDEs | [Open VSX](https://open-vsx.org/extension/NicolasVuillamy/vscode-sfdx-hardis)                                       |
| <img src="https://github.com/hardisgroupcom/sfdx-hardis/raw/main/docs/assets/images/ide-cursor.png" alt="Cursor" height="48"/>                         | [Cursor](https://cursor.com/)                                                                                    | [Open VSX](https://open-vsx.org/extension/NicolasVuillamy/vscode-sfdx-hardis)                                       |
| <img src="https://github.com/hardisgroupcom/sfdx-hardis/raw/main/docs/assets/images/ide-windsurf.png" alt="Windsurf" height="48"/>                     | [Windsurf](https://windsurf.com/)                                                                                | [Open VSX](https://open-vsx.org/extension/NicolasVuillamy/vscode-sfdx-hardis)                                       |
| <img src="https://github.com/hardisgroupcom/sfdx-hardis/raw/main/docs/assets/images/ide-vscodium.png" alt="VSCodium" height="48"/>                     | [VSCodium](https://vscodium.com/) and other VS Code forks                                                        | [Open VSX](https://open-vsx.org/extension/NicolasVuillamy/vscode-sfdx-hardis)                                       |

The only requirement is the same as for VS Code: the IDE must be able to run the Salesforce CLI (Agentforce Vibes IDE ships it preinstalled).

---

<!-- training-links:start -->

## Learn by doing

[Salesforce DevOps with sfdx-hardis](https://sfdx-hardis-training.cloudity.com) is a free hands-on course that builds a complete CI/CD pipeline on free orgs, one click at a time.

- [Level 1 - Contributor basics](https://sfdx-hardis-training.cloudity.com/en/level-1-contributor-basics/): 7 labs, from your first User Story to a merged Pull Request
- [Level 2 - Contributor advanced](https://sfdx-hardis-training.cloudity.com/en/level-2-contributor-advanced/): 9 labs, deployment errors, deployment actions, code quality, conflicts
- [Level 3 - Release Manager](https://sfdx-hardis-training.cloudity.com/en/level-3-release-manager/): 11 labs, the pipeline up to production, releases, hotfixes, monitoring

<!-- training-links:end -->

Your first badge on a real pipeline in about 2 hours, and a badge per level to share on LinkedIn:

|                                                                                                  Level 1                                                                                                   |                                                                                                   Level 2                                                                                                    |                                                                                                 Level 3                                                                                                 |
|:----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------:|:------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------:|:-------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------:|
| [<img src="https://github.com/hardisgroupcom/sfdx-hardis/raw/main/docs/assets/images/training/badge-level-1.png" alt="Contributor Basics badge" width="140"/>](https://sfdx-hardis-training.cloudity.com/) | [<img src="https://github.com/hardisgroupcom/sfdx-hardis/raw/main/docs/assets/images/training/badge-level-2.png" alt="Contributor Advanced badge" width="140"/>](https://sfdx-hardis-training.cloudity.com/) | [<img src="https://github.com/hardisgroupcom/sfdx-hardis/raw/main/docs/assets/images/training/badge-level-3.png" alt="Release Manager badge" width="140"/>](https://sfdx-hardis-training.cloudity.com/) |
|                                                                                             Contributor Basics                                                                                             |                                                                                             Contributor Advanced                                                                                             |                                                                                             Release Manager                                                                                             |

---

## Professional services by Cloudity

sfdx-hardis is free, for any company size. When a release is blocked, you want someone who knows the tool inside out: [**Cloudity**](https://cloudity.com/?ref=sfdxhardis) builds sfdx-hardis, and the people who write the code set up your pipeline, train your team and answer when it matters.

Four service tiers: **Assisted Setup** (your team drives, a Cloudity expert rides along), **Full Setup Service** (end to end, done for you), **Support Subscription** and **Release Manager as a Service**.

[**Talk to a Cloudity expert**](https://cloudity.com/contact-us/) · [See the four service tiers](https://sfdx-hardis.cloudity.com/salesforce-professional-services/)

[![Cloudity](https://sfdx-hardis.cloudity.com/assets/images/cloudity-banner.png)](https://cloudity.com/contact-us/)

---

## Customize the extension

All the settings are described in [Customize the extension](https://sfdx-hardis.cloudity.com/vscode-extension-customize/).

### Custom commands

Add your own menus and buttons to the Commands panel and Welcome dashboard via `.sfdx-hardis.yml`:

```yaml
customCommandsPosition: first   # or "last" (default)
customCommands:
  - id: custom-menu
    label: My custom commands
    description: Shortcuts used by my team
    vscodeIcon: symbol-misc     # any VS Code ThemeIcon id
    sldsIcon: utility:apps      # any SLDS icon "category:name"
    commands:
      - id: generate-manifest-xml
        label: Generate manifest
        icon: file.svg          # any SVG in /resources
        vscodeIcon: file
        sldsIcon: utility:file
        tooltip: Generates a manifest package.xml from local sources
        command: sf project generate manifest --source-dir force-app --name myNewManifest
        helpUrl: https://sfdx-hardis.cloudity.com/
      - id: list-all-orgs
        label: List all orgs
        icon: salesforce.svg
        tooltip: List all authenticated orgs
        command: sf org list --all
```

Configurations can live in `config/.sfdx-hardis.yml`, in an absolute local path, or behind an HTTPS URL, to share a common toolkit across your team.

### Custom plugins

Make the Plugins panel monitor extra Salesforce CLI plugins:

```yaml
plugins:
  - name: mo-dx-plugin
    helpUrl: https://github.com/msrivastav13/mo-dx-plugin
  - name: shane-sfdx-plugins
    helpUrl: https://github.com/mshanemc/shane-sfdx-plugins
```

---

## Articles & talks

- [▶ sfdx-hardis v7 walkthrough](https://www.youtube.com/watch?v=t8jT6IPd9n4)
- [▶ Dreamforce session](https://www.youtube.com/watch?v=o0Mm9F07UFs)
- [sfdx-hardis: A release management tool for open-source](https://salesforcedevops.net/index.php/2023/03/01/sfdx-hardis-open-source-salesforce-release-management/)
- [What DevOps experts want to know about Salesforce CI/CD](https://nicolas.vuillamy.fr/what-devops-experts-want-to-know-about-salesforce-devops-with-sfdx-hardis-q-a-1f412db34476)
- [Handle Salesforce API versions deprecation like a pro](https://nicolas.vuillamy.fr/handle-salesforce-api-versions-deprecation-like-a-pro-335065f52238)
- [Mass-download notes & attachments from a Salesforce org](https://nicolas.vuillamy.fr/how-to-mass-download-notes-and-attachments-files-from-a-salesforce-org-83a028824afd)
- [Freeze / unfreeze users during a deployment](https://medium.com/@dimitrimonge/freeze-unfreeze-users-during-salesforce-deployment-8a1488bf8dd3)
- [Detect bad words in Salesforce records](https://nicolas.vuillamy.fr/how-to-detect-bad-words-in-salesforce-records-using-sfdx-data-loader-and-sfdx-hardis-171db40a9bac)
- [Reactivate sandbox users with `.invalid` emails in 3 clicks](https://nicolas.vuillamy.fr/reactivate-all-the-sandbox-users-with-invalid-emails-in-3-clicks-2265af4e3a3d)

**Français**

- [Versions d'API Salesforce décommissionnées : que faire ?](https://leblog.hardis-group.com/portfolio/versions-dapi-salesforce-decommissionnees-que-faire/)
- [Exporter en masse les fichiers d'une org Salesforce](https://leblog.hardis-group.com/portfolio/exporter-en-masse-les-fichiers-dune-org-salesforce/)
- [Suspendre l'accès aux utilisateurs lors d'une mise en production](https://leblog.hardis-group.com/portfolio/suspendre-lacces-aux-utilisateurs-lors-dune-mise-en-production-salesforce/)

---

## Open Source dependencies

[**sfdx-hardis**](https://github.com/hardisgroupcom/sfdx-hardis) builds on top of these Open Source projects:

- [Salesforce Data Move Utility (SFDMU)](https://github.com/forcedotcom/SFDX-Data-Move-Utility)
- [sfdx-git-delta](https://github.com/scolladon/sfdx-git-delta)
- [Browserforce](https://github.com/amtrack/sfdx-browserforce-plugin)
- [Texei SFDX Plugin](https://github.com/texei/texei-sfdx-plugin)

---

## Telemetry & privacy

To help prioritize features, anonymous usage statistics are sent to Azure Application Insights via [`@vscode/extension-telemetry`](https://www.npmjs.com/package/@vscode/extension-telemetry), strictly following the [VS Code Telemetry Guidelines](https://code.visualstudio.com/api/extension-guides/telemetry).

We collect only:

- Extension startup time
- Command names invoked, **limited to the first two segments** (e.g. `sf hardis:work:new`, `sf plugins:install`)

We **never** collect command arguments, output, org URLs, tokens, usernames, or any business data. You can [opt out at any time in VS Code settings](https://code.visualstudio.com/docs/getstarted/telemetry#_disable-telemetry-reporting).

---

## Contributing

[![Tests](https://img.shields.io/github/actions/workflow/status/hardisgroupcom/vscode-sfdx-hardis/test.yml?branch=main&label=Tests)](https://github.com/hardisgroupcom/vscode-sfdx-hardis/actions/workflows/test.yml)
[![Mega-Linter](https://img.shields.io/github/actions/workflow/status/hardisgroupcom/vscode-sfdx-hardis/mega-linter.yml?branch=main&label=Mega-Linter)](https://megalinter.io)
[![GitHub stars](https://img.shields.io/github/stars/hardisgroupcom/vscode-sfdx-hardis?label=Star)](https://github.com/hardisgroupcom/vscode-sfdx-hardis/stargazers/)
[![PRs Welcome](https://img.shields.io/badge/PRs-welcome-brightgreen?style=flat)](https://makeapullrequest.com)

Open an issue, suggest a feature, or send a pull request: see the [contributors guide](https://github.com/hardisgroupcom/sfdx-hardis/blob/main/docs/contributing.md). VS Code SFDX Hardis is built by [Cloudity](https://cloudity.com/?ref=sfdxhardis) with the help of the Trailblazer Community.
