# Plugins

A plugin adds a panel to BD Code: a page that sits beside your threads, can put prompts in the message box, start threads, open files and follow what your agents are doing. Plugins work on web and desktop. The mobile app does not show plugins.

## Install a plugin

Open **Settings → Plugins**, or choose **Open plugins** in the command palette. Under **Install a plugin**, enter one of:

- `github:owner/repo`
- an `https://` or `ssh://` git address, or `git@host:path`
- a folder on the computer running BD Code

Plain `http://` addresses are refused. BD Code fetches the plugin, checks it, and shows what it asks for before anything is installed: its trust level, its permissions, the web addresses it may reach and, for a helper process, the program it runs. Nothing is installed until you choose **Install**.

BD Code records which files it installed. If a plugin's files change outside BD Code, it stops loading and shows **Its files changed outside BD Code** until you choose **Review** and agree to the new files. **Check for update** fetches the plugin again from where it came from and shows the new commit; BD Code asks again when the update wants more than you agreed to, and always for helper processes and full-trust plugins. **Remove** deletes its files, its saved settings and your consent.

To work on a plugin of your own, tick **Link a local folder instead of copying it**. BD Code then loads the folder as it is, without checking its files, so your edits load the next time you open the panel.

## Use a plugin

Each plugin with a panel adds **Open _plugin name_** to the command palette, and Settings → Plugins has an **Open** button. A panel opens as a tab of the thread's right panel, beside Checklist and Files, so the message box stays usable; on a phone it is the panel's sheet, closed the same way. It opens as a dialog instead when the plugin asks only for the `modal` slot or no thread is on screen. Plugins with the `thread-toolbar` slot show their small frame at the top of the window. Commands a plugin contributes appear in the palette as **_Plugin name_: _command_**.

A prompt a plugin puts in the message box or in a new thread waits for you to read and send it. If the thread already has a draft, BD Code asks before replacing it. Hidden characters are removed from such a prompt, and BD Code warns you when it does. Only a plugin with the `threads:send` permission can send a message itself, and only to the thread on screen; BD Code refuses a message with hidden characters.

If a panel tries to leave the page BD Code gave it, BD Code closes it and tells you. It stays closed until you open it again from Settings.

## Trust levels

Every plugin has one trust level, shown in Settings and next to its panel.

| Trust level     | What it is                                      | What it can reach                                                                                      |
| --------------- | ----------------------------------------------- | ------------------------------------------------------------------------------------------------------ |
| Panel           | A version 2 page with no web addresses          | Only what BD Code hands it through its permissions. It cannot read your sessions or make web requests. |
| Connected panel | A version 2 page that lists web addresses       | The same, plus web requests to the addresses it lists and nothing else.                                |
| Helper process  | A plugin that starts a program on this computer | Anything your user account can reach. The program runs with your user rights.                          |
| Full trust      | An older plugin, written for version 1          | Anything you can do in BD Code, including reading your sessions and running commands.                  |

Panels and connected panels run in a sealed frame: they have no access to BD Code's page, cookies or sign-in, cannot submit forms or open windows, and their own browser storage is not available, so they save settings through the `storage` permission instead. BD Code blocks WebRTC from sealed frames in Chrome, Edge and other Chromium browsers from version 157; this was tested in 158. The desktop app is expected to block it too, but that has not been checked. In Chromium 152 to 156 a panel cannot open a WebRTC connection itself, though it may crash its own tab trying. Firefox, Safari and older browsers give BD Code no way to block it fully: there, a sealed frame can still reach a server of its choice through WebRTC. Treat anything a panel can see as something it could send out.

**Helper processes** are off until you turn on **Helper processes** in Settings → Plugins. While it is off, no helper program runs, including those of version 1 plugins. A helper program starts with only `PATH`, `HOME`, `LANG`, the temp folder, its port and the variables its plugin declares, not BD Code's own environment.

**Full trust** is for older plugins, written for version 1. They load the way they always have, inside BD Code itself, after a warning. Installing, updating or enabling a full-trust plugin or a helper process needs a connection that may run terminal commands. Install one only if you trust its author as much as BD Code.

## Write a plugin

A plugin is a folder with a `plugin.json` and the page it shows. [`bd/plugin-samples/thread-companion`](../../bd/plugin-samples/thread-companion) is a complete example that uses every command below and lists the events it receives.

### The manifest

```json
{
  "id": "thread-companion",
  "name": "Thread companion",
  "version": "1.0.0",
  "description": "Prompts and notes for the thread on screen.",
  "apiVersion": 2,
  "runtime": { "type": "static", "entry": "index.html" },
  "slots": ["right-panel"],
  "permissions": ["prompt:inject", "threads:create", "events:thread", "storage"],
  "network": ["https://api.example.com"],
  "subscriptions": ["thread:selected", "agent:status"],
  "contributes": {
    "commands": [
      {
        "id": "summarise",
        "title": "Summarise this thread",
        "prompt": "Summarise what this thread has done so far."
      }
    ]
  }
}
```

| Field                   | Meaning                                                                                                                                                                                                                                                                                      |
| ----------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `id`                    | The plugin's folder name: lower-case letters, digits, `.`, `_` and `-`.                                                                                                                                                                                                                      |
| `name`, `version`       | Shown in Settings, the palette and the panel header.                                                                                                                                                                                                                                         |
| `description`, `author` | Optional, shown in Settings.                                                                                                                                                                                                                                                                 |
| `apiVersion`            | `2` for everything on this page. Without it, the plugin is version 1 and runs with full trust; `permissions`, `network` and `contributes` are then ignored.                                                                                                                                  |
| `runtime`               | `{ "type": "static", "entry": "index.html" }` (the default) serves a page from the folder. `{ "type": "sidecar", "command", "args", "env" }` starts a helper program, which must listen on the port in `PORT` and needs the `sidecar` permission.                                            |
| `slots`                 | Where the panel can appear: `right-panel`, `sidebar-tab`, `modal` or `thread-toolbar`. Defaults to `right-panel`.                                                                                                                                                                            |
| `permissions`           | What the plugin may do, from the table below. An unknown name refuses the plugin.                                                                                                                                                                                                            |
| `network`               | Up to 16 exact `https://` or `wss://` origins the page may send requests to, such as `https://api.example.com:8443`. No paths or wildcards.                                                                                                                                                  |
| `subscriptions`         | Events to receive. Leave it empty to receive every event your permissions allow.                                                                                                                                                                                                             |
| `contributes.commands`  | Up to 32 palette commands. Each has an `id`, a `title` and a `prompt`. A command puts its prompt in the message box and needs `prompt:inject`; with `"thread": true` it opens a new thread instead and needs `threads:create`, and may also set `provider` and `mode` (`plan` or `default`). |

| Permission       | Lets the plugin                                                                              |
| ---------------- | -------------------------------------------------------------------------------------------- |
| `prompt:inject`  | Put text in the message box                                                                  |
| `threads:create` | Open a new thread with a prompt, for you to send                                             |
| `threads:send`   | Send a message to the thread on screen                                                       |
| `files:open`     | Open a file from the thread's folder                                                         |
| `events:thread`  | See thread and project titles and agent status                                               |
| `events:content` | Read the messages you send. Only a connected panel receives the text; see [Events](#events). |
| `storage`        | Save its own settings, up to 256 KB                                                          |
| `sidecar`        | Run a helper program                                                                         |

### The page

The page runs with inline scripts and styles, images from `data:` and `blob:` URLs, and the plugin's own files. It cannot load anything from elsewhere, and it can send web requests only to the origins in `network`. Do not use WebRTC: BD Code removes it from the page, and blocks it wherever the browser lets it. Start the page with `<!doctype html>`; BD Code adds a small script of its own right after it. The page can be a single HTML file, or have scripts, styles or images in separate files.

### Talking to BD Code

A page talks to BD Code with `postMessage` to its parent window. Messages keep the `m3:` names from version 1. The page never names itself: BD Code knows which plugin sent a message by the frame it came from.

Send a command:

```js
parent.postMessage(
  {
    version: 1,
    type: "m3:command",
    id: "call-1",
    command: "prompt:inject",
    payload: { text: "…" },
  },
  "*",
);
```

BD Code answers with `{ version: 1, type: "m3:response", id: "call-1", ok: true, result }`, or `ok: false` with an `error` that says why, for example when the plugin lacks the permission. Check that a reply's `event.source` is `parent` before you trust it.

| Command         | Payload                                              | Needs            | Result                                                                                                                  |
| --------------- | ---------------------------------------------------- | ---------------- | ----------------------------------------------------------------------------------------------------------------------- |
| `plugin:ready`  | none                                                 | nothing          | `{ apiVersion: 2, permissions, theme, context }`                                                                        |
| `context:get`   | none                                                 | nothing          | `{ projectId, threadId }`, plus `projectName` and `threadTitle` with `events:thread`                                    |
| `theme:get`     | none                                                 | nothing          | `{ mode: "light" \| "dark", variables }`, the theme's CSS variables such as `--background`                              |
| `prompt:inject` | `{ text }`                                           | `prompt:inject`  | `{ placed }`: `false` while BD Code asks whether to replace an existing draft                                           |
| `thread:create` | `{ text?, provider?, mode? }`                        | `threads:create` | `{ opened, provider, placed }`. Opens a new thread in the project on screen with the prompt as a draft; it never sends. |
| `threads:send`  | `{ text }`                                           | `threads:send`   | `{ sent }`. Only to the thread on screen, when it is idle and on this computer.                                         |
| `file:open`     | `{ path, line? }`, a path inside the thread's folder | `files:open`     | `{ opened }`                                                                                                            |
| `storage:get`   | `{ key }`                                            | `storage`        | the saved value, or `null`                                                                                              |
| `storage:set`   | `{ key, value }`; `value: null` deletes              | `storage`        | nothing                                                                                                                 |

Text is at most 65 536 characters and a storage key 1 to 256 characters.

### Events

Events arrive as `{ version: 1, type: "m3:event", event, payload, timestamp }`. Each carries `environmentId`, `projectId` and `threadId` where they apply.

| Event               | Payload adds        | Needs                               |
| ------------------- | ------------------- | ----------------------------------- |
| `thread:selected`   | `title`             | `events:thread`                     |
| `workspace:changed` | `projectName`       | `events:thread`                     |
| `agent:spawned`     | `title`, `status`   | `events:thread`                     |
| `agent:status`      | `status`            | `events:thread`                     |
| `thread:updated`    | `title`, `archived` | `events:thread`                     |
| `message:sent`      | `messageId`, `text` | `events:thread` or `events:content` |
| `plugins:reloaded`  | nothing             | nothing                             |

`message:sent` includes the message `text` only for a plugin with `events:content` that also lists web addresses in `network`. Any other plugin is told that you sent a message, never what it said: a panel without web addresses is the one you were told cannot send data out, and in Firefox, Safari and older browsers WebRTC would still let it send text it could read.

## Version 1 plugins

Plugins written for version 1 keep working. They have full trust, so BD Code warns you before installing one and again before every update. They use the same `m3:` messages and the commands version 1 offered, and their page can still load the SDK from `/api/m3-plugins/sdk.js`, as `window.M3Plugin` or `window.BDPlugin`. To run with fewer rights, a plugin moves to `apiVersion: 2`, declares its permissions, and replaces SDK calls with the messages above.
