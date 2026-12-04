# kimi-code-xtools

[简体中文](README.md) · English

An enhancement toolkit for Kimi Code Desktop on Windows.

## Features

| Feature | How to use it |
| --- | --- |
| XTools panel | Open **XTools** below **Search** in the sidebar to see generation speed or start a chat without a project. |
| Remote chats | Open **Remote hosts → Manage** below the sidebar project list. Select a device with Remote Control enabled, expand its projects, and continue a chat in the main conversation pane. |
| Generation metrics | TPS appears to the left of the context ring. When the ring is hidden, TPS appears to the left of the model selector. Hover over TPS or focus it with the keyboard to see time to first token and cache hit rate. |
| Chats without a project | Open the project picker when starting a new chat and select **No project** below the action to add a project. |

TPS uses the output token count and streaming duration of the latest model request. The `≈` prefix indicates that the duration was estimated from session events. Chats without a sample show `— TPS`.

Chats without a project share the `.kimi-code-xtools-standalone` folder in your user directory. Kimi Code Desktop implicitly registers this folder when it creates a chat and displays the group in the project list. The first chat may prompt you to trust the working directory.

Remote hosts use the account currently signed in. Kimi Code Desktop must remain running with Remote Control enabled on each host. Files and execution stay on the computer that owns the chat. [Remote Control maintenance notes](docs/remote-control.md)

## Installation

### Install with an agent

Copy this prompt into an agent that can run commands on your computer.

```text
Install kimi-code-xtools on my Windows computer.

1. Use the source already in the current workspace if available. Otherwise, get it from https://github.com/Arcueid77/kimi-code-xtools.
2. Run npm run desktop:install from the source directory. If Kimi Code Desktop is installed in a custom directory, append -- --app "installation path".
3. Run npm run desktop:status to check the installation. Use the same argument if you specified a custom directory.
4. Report the result. On success, remind me to restart Kimi Code Desktop. If permissions block the installation, give me the full command and working directory to use in an administrator terminal.
```

### Install manually

Download the source or clone the repository, then run the following command from the project directory. If Kimi Code Desktop is installed under `Program Files`, use an administrator terminal.

```powershell
npm run desktop:install
```

The installer backs up the original renderer entry point and starts the Remote Control bridge. Restart Kimi Code Desktop to see **XTools** and **Remote hosts** in the sidebar.

Pass `--app` if the client is in a custom directory.

```powershell
npm run desktop:install -- --app "D:\Apps\Kimi Code"
```

## Status, updates, and removal

| Command | What it does |
| --- | --- |
| `npm run desktop:status` | Checks whether XTools is registered in the client startup entry. |
| `npm run desktop:install` | Applies the current version. Run it again after a client update to reapply XTools. |
| `npm run desktop:uninstall` | Restores the original startup entry. Restart the client after removal. |

For a custom install directory, append `-- --app "installation path"` to the command.
