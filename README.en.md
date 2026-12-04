# kimi-code-xtools

[简体中文](README.md) · English

An enhancement toolkit for Kimi Code Desktop on Windows.

## Features

| Feature | How to use it |
| --- | --- |
| XTools panel | Open **XTools** below **Search** in the sidebar to see generation speed or start a chat without a project. |
| Generation metrics | TPS appears to the left of the context ring. When the ring is hidden, TPS appears to the left of the model selector. Hover over TPS or focus it with the keyboard to see time to first token and cache hit rate. |
| Chats without a project | Select **No project** next to the project picker when starting a new chat. |

TPS uses the output token count and streaming duration of the latest model request. The `≈` prefix indicates that the duration was estimated from session events. Chats without a sample show `— TPS`.

Chats without a project share the `.kimi-code-xtools-chat` folder in your user directory. Kimi Code Desktop may ask you to trust this working directory the first time you open one.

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

The installer backs up the original renderer entry point. Restart Kimi Code Desktop to see **XTools** in the sidebar.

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
