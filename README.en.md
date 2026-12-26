# kimi-code-xtools

[简体中文](README.md) · English

**Find a code snippet, pick up where your CLI left off, or see which computer needs your approval.** XTools is an MIT-licensed extension for Kimi Code Desktop.

**[Download for Windows or try a development build](https://github.com/Arcueid77/kimi-code-xtools/releases/latest)** · [Installation and removal](docs/installation.md) · [Platform support](docs/support.md) · [Changelog](CHANGELOG.md)

| Windows x64 | Choose this file | How to start |
| --- | --- | --- |
| **Try it first** | `*-windows-x64-portable.zip` | Quit Desktop, extract the entire archive and open `Launch.cmd`. No administrator access needed. Desktop files stay intact. |
| **Automatic repair or native remote terminals** | `*-windows-x64.zip` | Extract the archive, run `Install.cmd` and reopen Desktop. This changes the startup entry and starts a helper at sign-in. Run `Uninstall.cmd` to restore the original entry. |

**Desktop compatibility**　The Windows installer checks both the Desktop version and the renderer digest before an automatic update. Verified builds include specific releases of 1.6.1, 1.7.0, 1.7.1, 1.7.2, and 1.8.0. Unverified builds require confirmation. See **XTools → Features** for individual checks and **Settings → Version & maintenance** for eligible rollbacks. [Compatibility matrix](docs/compatibility.md)

Open **XTools** below **Search** in the sidebar. **Quick start** in Overview takes you to a tool or its feature switch.

- **Find code or terminal output.** In **Overview → Quick start**, select **Enable and search** and look up a function name. Open a result to jump to its turn. Below the composer, check time to first token, speed, context usage and cache hit rate at a glance.
- **Continue a chat from another tool.** In **Import sessions**, search local history from [24 tools](docs/feature-management.md#本机-cli-会话交接), including Claude Code, Codex CLI, MiniMax Code, ZCode, WorkBuddy and CodeBuddy. Review the redacted handoff before creating a local or remote draft. Nothing is sent by default. The original session stays intact.
- **Check pending approvals.** Sign in with the same account on both computers. Leave Desktop running with Remote Control on at the destination. Select the device in **Remote hosts**, then open **Attention** to find chats awaiting approval or a reply.

Diagnostics, search and handoff previews run locally. The **Recommended** preset checks your Kimi device list after sign-in and connects to selected hosts. Choose **Local only** to turn off Remote Control. Remote handoffs upload Markdown to the destination host. Check the preview before transferring it.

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

| Feature | How to use it |
| --- | --- |
| XTools workspace | Open **XTools** below **Search** to view metrics, adjust settings, manage features, and export diagnostics. |
| Remote chats | Open **Remote hosts → Manage** below the sidebar project list. Select a device with Remote Control enabled, expand its projects, and continue a chat in the main conversation pane. |
| Remote projects | Hover over a host or use Tab. The button to the left of **New project** expands or collapses projects on that host only. Click **New project**, open or create a folder, then click **Add project**. If the folder already belongs to a project, XTools takes you to it. |
| Cross-device attention | Open **XTools → Attention** for running chats, requests for input, new completions, and recent failures. Disconnected devices show their last observed state. |
| Remote attachments | Attach a file in the composer of a remote chat. The file uploads to that chat's host, with progress shown in the composer. |
| Cross-device search | Use **Search** in the sidebar to find chats on this computer and connected devices. Each result shows its device and opens the original chat. |
| Remote terminal | With the Windows installer, bind an SSH address under **Remote hosts → Manage → Terminal** and open the native terminal in a remote chat. |
| Generation metrics | See TTFT, speed (tok/s), context usage and cache hit rate below the composer. Hover for details or click the clock to pin them. Click the context count to open the native inspector when available. |
| Start at sign-in | On Windows, open **XTools → Settings → Interface & editing** to start Kimi Code through the installed app or portable launcher when you sign in. This setting is off by default and applies only to your Windows account. |
| Chat history | View recent generation measurements for the active chat or export a local or remote conversation as Markdown in **XTools → Overview**. |
| Requests & errors | Filter observed model steps and delivery states by device, project, model, time, and status. Inspect details and trends, open the conversation, or export metadata. |
| Conversation tools | Export chats as a Markdown ZIP and retry failed items. Add notes and tags to turn bookmarks, filter them, and reopen the original turn. |
| Copy conversations to another project | Right-click a sidebar chat and select **Preview handoff** to review user messages and Kimi replies. Choose a host and project, then **Create draft**. **Create and send** checks the full text and attachment IDs again before sending. If the check fails, review the draft manually. |
| Import sessions | Open **XTools → Import sessions** to search local CLI sessions and review a redacted handoff. File paths and tool summaries follow the selected turns and can be excluded separately. The preview flags shortened or omitted content. Choose this computer or an online host you have enabled. Remote imports use a Markdown attachment and leave a draft by default. |
| Prompt snippets | Search and insert text from **Prompts**. You can omit snippets from settings exports. File and WebDAV imports keep local snippets unless you explicitly choose replacement. |
| Execution model and advisors | The picker defaults to **No advisor**. **When the model asks** waits for an explicit question. Set it as the host default to include missing instructions with the next message, including after compaction. Preview or cancel before sending. Each chat keeps reviewing in the background. Return to read and send advice. After a reload, XTools checks unfinished requests. Manual, scheduled and completion reviews remain available. Reviews share context and use extra tokens. Automatic feedback to the original chat requires separate consent. |
| On-demand history images | Read the text first. Up to four project images load as they scroll into view. For five or more, choose an image or **Load all**. Retry failed images or click a loaded image to preview the original. |
| Current account quota | **Overview** shows remaining quota, reset times and when the data was fetched. Enable the 10% reminder and allow notifications to keep checking once a minute during chats. |
| Chats without a project | Open the project picker when starting a new chat and select **No project** below the action to add a project. |
| Wide conversation column | Turn it on in **XTools → Settings**. Content still fits the available space in narrow windows. |
| File previews | Open file and line references in replies. Search with **Ctrl+F / Command+F** and jump to the next or previous match with **Enter / Shift+Enter**. Search added, deleted, and context lines in both Git diffs and conversation change diffs. Switch back to a file tab to resume reading. |
| Projects and sessions | Project headers show counts for running sessions and sessions waiting for input. Drag regular sessions within a project or use **Alt+↑ / Alt+↓**. The reset button restores recent-activity order. In manual project sort mode, remote project order is saved per host and restored when its list reloads or the host reconnects. |
| Diagnostics and usage | Filter cache drops, cold cache writes, and compaction. Overview shows native context estimates, observed compactions, quota curves, and daily activity by model. Observed per-device totals are optional. |
| Editing and local search | Use the native **Undo message** action beside an eligible user message to restore the text to the composer. Enable plain-text and TXT attachment paste or local history search separately. Search covers messages, code, and terminal tool output retained by KAP. Search continues in batches while you browse results. Pause, resume or cancel at any time. Leaving the page pauses the scan. Local previews can open in an external editor. Supported clients handle folder drops natively. |
| Appearance and integrations | Adjust spacing, user message color, conversation font, and weight. Local CSS, appearance scripts, outbound notifications, and WebDAV have separate switches. Windows updates offer Stable and Beta channels. |

Confirming Undo removes the selected message and all later messages from the conversation. Handle file changes separately. Outbound notifications use anonymous status summaries. WebDAV sync includes portable settings, simple SSH aliases, and bookmark anchors. Outbound credentials use Windows DPAPI, macOS Keychain, or Linux Secret Service. [Feature controls and limits](docs/feature-management.md)

During generation, the strip estimates `≈ tok/s` from successive reasoning and answer chunks. A value carried over while waiting for output is labeled **Previous request**. After completion, XTools checks the streaming time against the same request’s output, including recorded timestamps for local history. If a complete stream was observed without API timing, the strip keeps an estimate.

When local or remote output arrives in batches, **≈ 57.1 tok/s · Avg** means output tokens divided by the full model step duration, including the wait for the first token. Hover to see the timing basis, first response, and cache hit rate. Failed or interrupted requests and incomplete samples show **— tok/s**. Other available metrics remain visible.

Request history retains up to 5,000 records from the past 30 days. Totals show known tokens and the number of samples with complete fields. First response from call start, first response from send time, and estimates each have their own timing basis. API-timed TPS uses the streaming time reported for a request, even for short replies. Model comparison requires an explicit requested and returned model pair from the same source.

Chats without a project appear under **No project** on the host that owns them. Kimi Code Desktop registers `.kimi-code-xtools-standalone` in that host's user directory when it creates a chat. Opening it for the first time may prompt you to trust the working directory.

XTools remote hosts use the account currently signed in. Kimi Code Desktop must remain running with Remote Control enabled on each host. Files and execution stay on the computer that owns the chat. Native SSH hosts can coexist with XTools remote hosts. To create an SSH project, use Kimi Code Desktop's native SSH entry and select the host and directory. [Remote Control maintenance notes](docs/remote-control.md)

The sidebar and project picker list local projects first, then group remote projects by host. If the bridge disconnects, both the sidebar and the device manager show **Disconnected** and label the last known device status when available.

With the Windows installer, the remote terminal accepts an SSH alias, `user@host`, or `ssh://user@host:port`. Open it from the chat header or press Ctrl + backtick. Windows hosts open the default SSH shell, and other hosts start in the project directory when it is available. Clear the address and save to remove the binding.

### Interface language

Open **XTools → Settings → Interface language** and choose **Follow Kimi Code**, **简体中文**, or **English**. XTools follows Desktop's language by default. Changes take effect immediately and are saved on this computer.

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

In **XTools → Settings → Version & maintenance**, set **Check for updates automatically** and **Install updates when found** independently. The install option applies to updates found by either a manual or scheduled check. When it is off, select **Update now** to install an available release once.

Run the command below from the source directory to enable both options. For a custom Desktop installation, append `--app "installation directory"` after `enable`.

```powershell
npm run desktop:update -- enable
```

With scheduled checks enabled, the Windows helper reads the selected channel’s static manifest on GitHub Pages every six hours. Stable tracks regular releases and Beta tracks prereleases. Static checks work without a GitHub login and during API rate limits. The installer downloads the package from GitHub Releases and verifies its size, SHA-256 and tagged commit. Windows requests administrator approval when it needs to write to a protected Desktop installation.

Idle windows reload after installation. Windows that are generating or contain an unsent draft show **Update ready, awaiting reload**. Select **Reload now** to refresh immediately. Remote conversations reopen on their original hosts. If Desktop is closed, it loads the update the next time it opens.

| Command | Purpose |
| --- | --- |
| `npm run desktop:update -- check` | Check the selected channel now and follow the automatic installation preference. |
| `npm run desktop:update -- install` | Check and install a newer release once. |
| `npm run desktop:update -- status` | Show the installed Release, check status, or failure reason. |
| `npm run desktop:update -- disable` | Disable scheduled checks and automatic installation. |

### Configuration repair

Under **Settings → Version & maintenance**, review deprecated `[loop_control]` keys before applying a change. XTools checks the file revision, validates the TOML and backs up the original. If you edited the file in the meantime, review the new preview before proceeding.

### Repair after Kimi Code updates

The Windows installer keeps an offline copy outside the Desktop directory. When a Kimi Code update replaces the XTools entry or its assets, the helper restores the last installed version only if the Desktop version and main bundle SHA-256 match a tested build. It pauses on unknown builds and blocks incompatible versions. This recovery runs independently of GitHub Release checks.

If the status says the repair is waiting for a refresh, reopen Kimi Code or navigate to **New Session** before pressing Ctrl+R. See `npm run desktop:update -- status` for the installed Release and repair state.

## License

[MIT](LICENSE)

## Community

- Community discussion: [LINUX DO](https://linux.do/)
- Issue tracker: [GitHub Issues](https://github.com/Arcueid77/kimi-code-xtools/issues)
