# kimi-code-xtools

[简体中文](README.md) · English

**An open-source enhancement toolkit for Kimi Code Desktop.** Search past chats for a command from last week, bring a local CLI session into Desktop, or ask a second model to review code in the right sidebar. When you work across machines, you can continue remote chats and handle approvals in the same window.

**[Download the stable release](https://github.com/Arcueid77/kimi-code-xtools/releases/latest)** · [Beta release](https://github.com/Arcueid77/kimi-code-xtools/releases/tag/v1.7.0-beta.6) · [Canary release](https://github.com/Arcueid77/kimi-code-xtools/releases/tag/v1.6.1-canary.1) · [Screenshots](#xtools-in-use) · [Installation and removal](docs/installation.md) · [Install with an agent](#install-with-an-agent) · [Changelog](CHANGELOG.md)

| Windows x64 | Choose this file | How to start |
| --- | --- | --- |
| **Try it first** | `*-windows-x64-portable.zip` | Quit Kimi Code Desktop and extract the full archive. Start Desktop with `Launch.cmd` each time. No administrator access is required. The original files stay intact. |
| **Automatic updates, repair after upgrades, or native remote terminals** | `*-windows-x64.zip` | Extract the archive, run `Install.cmd`, and reopen Desktop. The installer updates the startup entry and starts a maintenance helper at sign-in. Run `Uninstall.cmd` to restore the original entry. |

Development launchers for x64 and arm64 are available on macOS and Linux. [Platform support](docs/support.md) · [Desktop compatibility](docs/compatibility.md) · [MIT license](LICENSE)

## Quick start

Open **XTools** below **Search** in the sidebar and choose a task under **Overview → Quick start**.

- **Find a piece of code.** Select **Enable and search** and enter a function name or error message. Open a match to jump back to the original message, code block, or terminal output.
- **Continue a CLI conversation.** In **Import sessions**, search local history from [24 tools](docs/feature-management.md#本机-cli-会话交接). Check the preview (recognized secrets are masked), pick a project, and create a draft. Nothing is sent by default.
- **Check pending approvals.** Sign in with the same account on both computers. Keep Desktop running with Remote Control enabled on the other computer. Select it under **Remote hosts**, then open **Attention** to see chats waiting for approval or a reply.

Local text search and handoff previews run on your computer. After sign-in, the **Recommended** preset checks your Kimi device list. Switch to **Local only** in **Features** to turn off Remote Control. Creating a draft in a remote project uploads a Markdown file to that host, so check the contents first.

## What's new in 1.6

XTools shows the **Orphaned local sessions** source and the **Continue after a quota reset** checkbox by default. Upgrades preserve saved **Off** settings. If either option is missing, set it to **Auto** under **XTools → Features**.

| Task | How to do it |
| --- | --- |
| Read a file before sending | Select a local or Remote Control project in a new chat and click **Browse files** beside the composer. Preview UTF-8 text and Markdown up to 128 KiB in read-only mode. Templates like `.env.example` stay visible, while live `.env` files are hidden and recognized secrets are masked in previews. |
| Reference a file from another chat | Click **Reference project files** and filter by name. Results come from recent chats that read or edited files in the same project on the same host. Use the arrow keys and press **Enter** to insert `@relative/path` at the cursor without replacing your draft. |
| Identify duplicate projects | **Overview** and **Diagnostics** list **Duplicate projects** when multiple project IDs point to the same path on one host. Compare IDs and available session counts. XTools leaves all projects untouched. |
| Hand off a chat from a removed project | Choose **Import sessions → Source → Hidden or orphaned local sessions** for a read-only scan. Review the redacted preview. You can only create a draft in the current local project or a local project at the original path. The source stays intact. |
| Continue after a quota reset | After a failed turn, select **Continue after a quota reset** above the composer. The box starts unchecked. Only one chat can wait at a time. Switching chats, typing, or sending manually cancels the reservation. |
| Refresh local models | When you edit and save `config.toml` outside Desktop, XTools waits for the file to settle before refreshing the local model list. If a remote model is active, the refresh waits until you switch back to the local host. |
| Center display equations | Enable **Center display math** in **Features**. Native alignment is the default, inline math stays unchanged, and wide equations still scroll horizontally. |

**When will XTools send a message?** This feature makes no requests or disk reads until you select the box. XTools will attempt to send “Continue” at most once, and only if the local window has focus, the turn failed because of a confirmed rate limit, the exhausted quota window has reset, and the queues are empty. Sending uses quota. Failed attempts are never retried. Remote chats and uncertain states get reminders only.

## XTools in use

These screenshots show the English interface of XTools in Kimi Code Desktop 1.7.0 with the light theme. They use isolated sessions and sample data. Select an image to open it at full size.

<table>
  <tr>
    <td width="50%" valign="top">
      <strong>Local CLI handoffs</strong><br>
      Preview a local CLI handoff and create a draft in a local project or on a connected host.<br>
      <a href="docs/images/cli-import-preview.png"><img src="docs/images/cli-import-preview.png" alt="An import preview with a notice that potential credentials were masked" width="520"></a>
    </td>
    <td width="50%" valign="top">
      <strong>Remote hosts and attention</strong><br>
      Use one account and keep Remote Control on at the destination. Open a pending item to return to the chat.<br>
      <a href="docs/images/remote-attention.png"><img src="docs/images/remote-attention.png" alt="Remote projects in the sidebar and attention items from two sample devices" width="520"></a>
    </td>
  </tr>
  <tr>
    <td width="50%" valign="top">
      <strong>Generation speed and prompt snippets</strong><br>
      Check generation speed and cache hits below the composer. Click the clock to pin details. Insert reusable prompts next to the + button.<br>
      <a href="docs/images/composer-tps-prompts.png"><img src="docs/images/composer-tps-prompts.png" alt="Four metrics below the composer and the prompt snippet button" width="520"></a>
    </td>
    <td width="50%" valign="top">
      <strong>Requests and errors</strong><br>
      Spot cache drops, cold cache writes, and compaction. When both model fields are present, XTools highlights a mismatch.<br>
      <a href="docs/images/request-anomalies.png"><img src="docs/images/request-anomalies.png" alt="Request rows marked for cache drops, compaction, cold cache writes, and model mismatch" width="520"></a>
    </td>
  </tr>
  <tr>
    <td width="50%" valign="top">
      <strong>Git diffs and local text search</strong><br>
      Search added, deleted, and context lines with Ctrl+F. Open a history match directly in its message or code block.<br>
      <a href="docs/images/diff-history-search.png"><img src="docs/images/diff-history-search.png" alt="Highlighted matches in a conversation code block and a Git diff" width="520"></a>
    </td>
    <td width="50%" valign="top">
      <strong>Quota, context, and activity</strong><br>
      See 5-hour and weekly consumption curves, Desktop's context breakdown, and an activity heatmap by model.<br>
      <a href="docs/images/usage-overview.png"><img src="docs/images/usage-overview.png" alt="Context breakdown, two quota curves, and model activity heatmap" width="520"></a>
    </td>
  </tr>
</table>

## Features

### Conversations and projects

| Feature | How to use it |
| --- | --- |
| Local text search | Search messages, code blocks, and saved terminal output in regular and archived chats. Results arrive in batches. Pause, resume, or cancel the scan at any time. Leaving the page pauses it. |
| Import sessions | In **XTools → Import sessions**, filter by source, title, or original folder. Choose how many recent turns to include. You can exclude file paths and tool summaries separately. The preview marks masked, shortened, and omitted content. |
| Copy a chat to another project | Right-click a sidebar chat and select **Copy Conversation to Another Project…**. Choose a host and project, then **Preview handoff** to review the user messages and Kimi replies. Select **Create draft**. Original attachments stay in the source chat. |
| No project | Start a new chat and select **No project** below the option to add a project. These chats appear under **No project** on the host that owns them. |
| Project and chat order | Project headers show counts for running chats and those waiting for input. Drag chats within a project or use **Alt+↑ / Alt+↓**. Reset to sort by recent activity. XTools remembers the manual project order for each remote host. |
| Bookmarks and export | Add notes and tags to turn bookmarks, filter by tag, and jump back to the original turn. Export the current chat as Markdown from **Overview** or batch-export a ZIP and retry individual failures. |

Imports and project handoffs create a new chat and leave the source intact. XTools triggers the native send action only if you explicitly choose to send immediately, after verifying the destination chat, full draft, and attachments. Long or remote handoffs upload a Markdown file to the destination host. [Handoff details](docs/feature-management.md#跨项目复制)

When you create a chat without a project, Kimi Code Desktop registers `.kimi-code-xtools-standalone` in the home folder on that host. You may be asked to trust the folder the first time you open it.

### Writing and code review

| Feature | How to use it |
| --- | --- |
| [Parallel](docs/feature-management.md#并行实现) | Off by default. Enable it in **XTools → Features**, enter a task and choose **Parallel ×2** next to the model. Confirm to compare 2–4 independent solutions in a blind review. Local runs copy files on demand and discover project checks, with static review available even without tests. Inspect the final diff before applying. Remote projects support patch downloads or draft handoffs without a remote XTools installation. Uses extra quota. Trusted projects only. |
| [Execution model and advisors](docs/feature-management.md#执行模型与顾问) | Open **Advisor** beside the model picker, choose a model, and confirm what context to share. Click **Ask now** to see the question, reply, usage, and feedback in the right sidebar. Closing the sidebar keeps the review running. |
| Prompt snippets | Search and insert reusable text from **Prompts**. You can omit snippets from settings exports. Imports keep local snippets unless you explicitly choose to replace them. |
| File and diff search | Open a file and line reference in a reply. Search with **Ctrl+F / Command+F** and navigate with **Enter / Shift+Enter**. Search added, deleted, and context lines in Git diffs and conversation changes. |
| Editors and folders | Choose an external editor from the local preview toolbar. Supported editors open at the selected line. On clients with native folder drop support, drag a folder onto the sidebar to add a project. |
| Undo and paste | The native **Undo message** action removes that message and all later messages, then restores the text to the composer. Handle file changes separately. Enable paste tools in **Features** to strip formatting or turn long text into a TXT attachment. |
| On-demand history images | Read the text first. Up to four project images load as they scroll into view. For five or more, select an image or **Load all**. Retry failed images or click a loaded image to see the original. |

The picker starts at **No advisor**. The first time you choose a model, **When the model asks** and **Auto-send** are preselected. They take effect only after you approve sharing and save. Reviews share chat context and use extra tokens. Sending advice back automatically may start another billable turn. You can turn it off in **Advanced settings** or choose **Manual only**. Existing settings stay unchanged.

### Speed, requests, and quota

| Feature | How to use it |
| --- | --- |
| Composer metrics | See time to first token (TTFT), speed (tok/s), context usage, and cache hit rate. Hover for details or click the clock to pin them. Click the context count to open the native inspector when available. |
| Requests & errors | Filter by host, project, model, time, or status. Find cache drops, cold cache writes, and compaction. Compare requested and returned models when both come from the same source. Open the original chat or export metadata. |
| Quota and activity | **Overview** shows remaining quota, reset times, 5-hour and weekly usage curves, activity by day and model, a context breakdown, and observed compactions. Per-device totals are optional. |
| Quota reminders | Enable the 10% reminder and allow notifications to keep checking once a minute during chats. Reminders alone never send a message. |

**How is speed measured?** During generation, `≈ tok/s` is an estimate from successive reasoning and answer chunks. While you wait for output, a carried-over speed is labeled **Previous request**. For batched output, `≈ 57.1 tok/s · Avg` includes the wait for the first token. Failed or interrupted requests and incomplete samples show `— tok/s`. Other available metrics remain visible.

Request history keeps up to 5,000 local records from the past 30 days. API-timed TPS on the requests page uses the streaming duration reported by the API, even for short replies. [Timing and usage details](docs/feature-management.md#诊断与用量边界)

### Remote hosts

| Feature | How to use it |
| --- | --- |
| Remote chats | Select a device under **Remote hosts → Manage** in the sidebar. The sidebar and project picker list local projects first, then group remote projects by host. Expand a project to continue a chat. Files and tasks stay on its host. |
| Remote projects | Hover over a host or focus it with **Tab**. Click **New project**, choose or create a folder, then click **Add project**. Existing folders open their registered project. The collapse button affects only that host. |
| Cross-device attention | Open **XTools → Attention** for running chats, requests for input, new completions, and recent failures. Disconnected devices show their last observed state. |
| Cross-device search | Use **Search** in the sidebar to find chats on this computer and connected devices. Each result shows its device and opens the original chat. |
| Remote attachments | Attach a file in a remote chat. The composer shows upload progress as the file transfers to that chat's host. |
| Remote terminal | First [enable terminal support](#status-updates-and-removal) with the Windows installer. Bind an SSH address under **Remote hosts → Manage → Terminal**. Open the terminal from the chat header or press Ctrl + backtick. |

Native SSH hosts can coexist with XTools remote hosts. To add an SSH project, select the host and folder in Kimi Code Desktop's native SSH dialog. The remote terminal accepts an SSH alias, `user@host`, or `ssh://user@host:port`. Clear the address and save to remove the binding. [Remote Control maintenance](docs/remote-control.md)

### Appearance and settings

- **Settings → Interface & editing** controls reading width, spacing, user message color, font, and weight. On Windows, both the installer and the portable launcher offer optional startup at sign-in for the current user.
- **Settings → Configuration transfer** lets you import or export settings, or manually sync portable settings, simple SSH aliases, and bookmark anchors via WebDAV. WebDAV uploads include the text of your prompt snippets.
- **Features** has separate switches for custom CSS, appearance scripts, and outbound notifications. Notifications send anonymous status summaries. Credentials use Windows DPAPI, macOS Keychain, or Linux Secret Service. [Feature controls and limits](docs/feature-management.md)

### Interface language

Open **XTools → Settings → Interface & editing → Interface language** and choose **Follow Kimi Code**, **简体中文**, or **English**. XTools follows Desktop by default. Changes take effect immediately and are saved on this computer.

## Installation

### Use the Windows portable launcher

Quit Kimi Code Desktop, extract the ZIP ending in `windows-x64-portable.zip`, and open `Launch.cmd`. If the installer patch is present, use `Uninstall.cmd` from that version before switching modes. See the [portable launcher guide](docs/installation.md#windows-x64-便携启动器) for custom paths, shortcuts, or running from source.

### Use the Windows installer

Download the Windows x64 ZIP from the [stable release page](https://github.com/Arcueid77/kimi-code-xtools/releases/latest), extract it, double-click `Install.cmd`, and reopen Kimi Code Desktop. Starting at v0.2.0, use `Repair.cmd` from the installed version to restore the entry, or use `Uninstall.cmd` to remove XTools. For a custom installation path, run `Install.cmd --app "installation path"` in a terminal.

### Use the macOS and Linux launchers

Choose a development launcher that matches your client's architecture from the same release page and follow the [installation and upgrade guide](docs/installation.md). Signing and notarization are pending for the macOS development launchers. See the [platform support matrix](docs/support.md) for the scope of desktop validation on macOS and Linux.

### Install with an agent

Copy this prompt into an agent that can run commands on your computer.

```text
Install kimi-code-xtools on my Windows computer.

1. Read docs/installation.md at https://github.com/Arcueid77/kimi-code-xtools. Keep the installer mode if it is already active.
2. Prefer the no-admin Windows portable launcher. Download the Windows portable ZIP and extract it, then open Launch.cmd. If the current release has no portable ZIP, follow the guide to build and start it from source.
3. Run Launch.cmd --status for portable mode. For an installer, check Install.cmd --help and use Install.cmd --status if listed. See the installation guide for older packages.
4. Report the selected mode and launch result. Open portable mode through Launch.cmd. Reopen Desktop after upgrading an existing installer setup.
```

### Install on Windows from source

Download the source or clone the repository, then run the following command from the project directory. If Kimi Code Desktop is installed under `Program Files`, use an administrator terminal.

```powershell
npm ci
npm run desktop:install
```

The installer backs up the original renderer entry point and starts the XTools maintenance helper. Reopen Kimi Code Desktop to access **XTools** from the sidebar.

Pass `--app` if the client is in a custom directory.

```powershell
npm run desktop:install -- --app "D:\Apps\Kimi Code"
```

## Status, updates, and removal

**Installer users** can run `.\Install.cmd --help` in PowerShell from the extracted folder. If listed, use `.\Install.cmd --status` to check, `.\Install.cmd --safe on` to pause and `.\Install.cmd --safe off` to resume. Native remote terminals start disabled. Enable remote features, run `.\Install.cmd --terminal on` and reopen Desktop. See [Installation and upgrades](docs/installation.md) for older packages, macOS and Linux.

**Source users** can run the following npm commands from the repository root.

| Command | What it does |
| --- | --- |
| `npm run desktop:status` | Checks whether XTools is registered in the client startup entry. |
| `npm run desktop:install` | Applies the current version. Run it again after a client update to reapply XTools. |
| `npm run desktop:uninstall` | Restores the original startup entry. Restart the client after removal. |

For a custom install directory, append `-- --app "installation path"` to the command.

### Feature management and safe mode

**Desktop compatibility** The Windows installer checks both the Desktop version and the renderer digest before an automatic update. Verified builds include specific releases of 1.6.1, 1.7.0, 1.7.1, 1.7.2, 1.8.0, 1.8.1, and 1.9.0. Canary builds are reviewed individually. Unverified builds require confirmation. Open **XTools → Features** for individual checks, and check **Settings → Version & maintenance** for eligible rollbacks. [Compatibility matrix](docs/compatibility.md)

Open **XTools → Features** to choose **Auto**, **On**, or **Off** for each feature. Auto and On both run compatibility checks. The page shows effective state, dependencies, and any restart requirement.

Re-enabling Remote Control starts the bridge and reconnects the selected devices. Remote chats and attachments can be toggled in the current window.

Choose **Recommended** for the defaults or **Local only** to turn off Remote Control. Individual changes and previous **Full** presets appear as **Custom** with their switches preserved. Device selections, SSH bindings, and existing terminal settings carry over.

Re-run compatibility checks after a Desktop upgrade. From source, apply terminal changes with `npm run desktop:configure -- --terminal on` or `off`, then reopen Desktop.

If Desktop cannot open, run the following commands from a terminal in the source tree. Windows requests administrator approval for protected installations.

```powershell
npm run desktop:safe -- on
npm run desktop:safe -- status
npm run desktop:safe -- off
npm run desktop:doctor
```

Safe mode restores the official startup entry. Disabling it reapplies the saved settings. Export a redacted report from **Diagnostics** or run doctor from the terminal. [Feature maintenance](docs/feature-management.md)

### GitHub Release updates on Windows

Using both Kimi Code and Kimi Code Canary? Keep your regular XTools installation and run `Install.cmd` from the [Canary package](https://github.com/Arcueid77/kimi-code-xtools/releases/tag/v1.6.1-canary.1) for the Canary client. Each installation has its own updates, repair tools and uninstaller.

Starting with v1.6.1-canary.1, Windows installer users can choose **Stable**, **Beta** or **Canary** under **XTools → Settings → Version & maintenance → Update channel**. If the maintenance service is disconnected, select **Recover service** before checking for updates. For the portable launcher, download and extract a new package.

In **XTools → Settings → Version & maintenance**, set **Check for updates automatically** and **Install updates when found** independently. The install option applies to updates found by either a manual or scheduled check. When it is off, select **Update now** to install an available release once.

Run the command below from the source directory to enable both options. For a custom Desktop installation, append `--app "installation directory"` after `enable`.

```powershell
npm run desktop:update -- enable
```

With scheduled checks enabled, the Windows helper reads the selected channel's static manifest on GitHub Pages every six hours. Stable tracks regular releases, Beta previews new features and Canary follows Kimi Code Canary. Manifest checks work without a GitHub login and remain unaffected by API rate limits. The installer still downloads the package from GitHub Releases and verifies its size, SHA-256, and tagged commit. Windows requests administrator approval when it needs to write to a protected Desktop installation.

Idle windows reload after installation. Windows that are generating or contain an unsent draft show **Update ready, awaiting reload**. Select **Reload now** to refresh immediately. Remote conversations reopen on their original hosts. If Desktop is closed, it loads the update the next time it opens.

| Command | Purpose |
| --- | --- |
| `npm run desktop:update -- check` | Check the selected channel now and follow the automatic installation preference. |
| `npm run desktop:update -- install` | Check and install a newer release once. |
| `npm run desktop:update -- status` | Show the installed Release, check status, or failure reason. |
| `npm run desktop:update -- disable` | Disable scheduled checks and automatic installation. |

### Configuration repair

Go to **Settings → Version & maintenance → Kimi Code config check** and click **Check config**. XTools also checks for deprecated `[loop_control]` keys in `config.toml` on startup. When you confirm a repair, XTools validates the TOML and backs up the original. If the file has changed, review the updated preview first.

### Repair after Kimi Code updates

**Windows installer** users get offline repair first. If the cached version does not support the new Desktop build, the helper checks your selected channel immediately and every 30 minutes when automatic checks are on. It installs a new release only if the Desktop version and main bundle SHA-256 have been reviewed and automatic installation is enabled.

If the entry disappears, search Windows Start for **Repair XTools**. Manual repair asks before installing a new release. If you have an older installation without this shortcut, download a compatible installer and run `Install.cmd`.

**Windows portable** leaves the Desktop files untouched. If Desktop restarts without XTools after an upgrade, quit it fully and reopen it through `Launch.cmd` or your portable shortcut. Changes to Desktop interfaces may require a newer portable package.

If the status says repair is waiting for a refresh, reopen Kimi Code or switch to **New Session** and press `Ctrl+R`. Run `npm run desktop:update -- status` to check the installed Release and repair state.

## License

[MIT](LICENSE)

## Community

- Community discussion: [LINUX DO](https://linux.do/)
- Issue tracker: [GitHub Issues](https://github.com/Arcueid77/kimi-code-xtools/issues)
