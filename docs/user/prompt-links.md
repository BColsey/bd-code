# Prompt links

A prompt link opens BD Code with a prompt ready to send. Use one to share a prompt, or to put a
one-click fix in a pull request comment.

A link never runs anything. It opens a draft. You read the prompt, then press Send. A link cannot
change your permission mode, branch, or worktree. Your own defaults apply.

## Make a link

The command palette has **Copy prompt link**, which copies the draft in the composer, when this
page is open on an address another device can reach: the local network, Tailscale, or a public
address, not on `localhost` or in the desktop app. On a GitHub project, **Copy prompt link with
repo and model** also adds the repository and the model you picked, and sent messages have a
**Copy prompt link** button on the same pages. You can also write a link by hand, on the address
of the environment it should open:

```
https://<environment-address>/new?prompt=Rate%20my%20swearing
https://<environment-address>/new?prompt=Fix%20the%20build&repo=owner/name&provider=codex&model=gpt-5.5
https://<environment-address>/new?pr=owner/name/123&prompt=Fix%20the%20failing%20check
```

| Parameter  | Meaning                                                                       |
| ---------- | ----------------------------------------------------------------------------- |
| `prompt`   | The prompt. Required, except on pull request links. At most 8,000 characters. |
| `repo`     | A GitHub repository, as `owner/name` or its URL.                              |
| `provider` | A provider such as `codex` or `claude`.                                       |
| `model`    | A model of that provider, by its id or name.                                  |
| `pr`       | A GitHub pull request, as `owner/name/123` or its URL.                        |

Encode the prompt for a URL. In JavaScript, use `encodeURIComponent`.

## Open a link

Open the link in a browser that is signed in to that environment. The environment's web app opens
the draft there.

- **No `repo`**: the draft opens without a project, on the machine you used last.
- **`repo`**: the draft opens in your most recently used project for that repository. A fork
  counts only for its own owner. When you do not have the repository, choose **Clone** or **Use
  without project**.
- **`provider` and `model`**: used when you have that provider set up. Otherwise your default
  model is used, and BD Code tells you.
- **`pr`**: opens the thread linked to that pull request on any connected machine, with the prompt
  in its composer. When no thread is linked, the draft goes on the pull request branch in a new
  worktree. BD Code checks the code out only after you confirm, because the checkout runs your
  setup script on it.

A thread link with a prompt, such as `https://<environment-address>/<environment>/<thread>?prompt=…`,
puts the prompt in that thread's composer. If you already typed a draft there, BD Code asks
before it replaces it.

BD Code removes characters you cannot see, such as zero-width and hidden tag characters, because
they can hide instructions for the agent. When a prompt had them, BD Code warns you that it may be
malicious.

## Share a thread

**Copy thread** copies a link such as `[Fix the login flow](t3-thread://v2/<environment>/<thread>)`.
It opens the thread in BD Code, in any app signed in to the machine that runs it, and nowhere
else. Paste it into a BD Code message or composer and it becomes a link to the thread there.
Only someone connected to that machine can open it.
