<p align="center">
  <img src="docs/images/banner.png" alt="Agent Desk: a web desk for Claude Code. Hand off a task, close the tab, come back to the result." width="100%">
</p>

<p align="center">
  <a href="https://github.com/lukegeel101/agent-desk/actions/workflows/ci.yml"><img src="https://github.com/lukegeel101/agent-desk/actions/workflows/ci.yml/badge.svg" alt="CI"></a>
  <img src="https://img.shields.io/badge/license-MIT-blue" alt="MIT license">
  <img src="https://img.shields.io/badge/node-%E2%89%A520-339933" alt="Node 20 or newer">
  <img src="https://img.shields.io/badge/server-zero%20dependencies-7dd3fc" alt="Server has zero dependencies">
  <img src="https://img.shields.io/badge/runs-Claude%20Code-d97757" alt="Runs Claude Code">
</p>

# Agent Desk

**A fast web desk for Claude Code.**
Hand off a task, close the tab, and come back to the result.

<p align="center">
  <img src="docs/images/demo.gif" alt="Handing off two tasks to Agent Desk; they run side by side while the tab is closed" width="100%">
</p>

## About

Agent Desk is one web page in front of Claude Code.
Every message you send becomes its own headless Claude Code run on a computer you leave switched on, in the folder you choose, with your own skills, MCP servers, CLAUDE.md and permission rules.
You can run several at once, read along while they work or close the tab and walk away, follow up later in the same conversation with full memory, and see in one list exactly what is waiting on you.

It is plain Node on the server with no dependencies, plus a React page, and it is MIT licensed.

## Why I built it

I stopped running my day from a terminal.

Claude Code is very good at doing the work, but a terminal is a bad place to hand work off.
The session dies when the laptop sleeps or the window closes.
Running three tasks means juggling three terminals.
I can't check on anything from my phone.
And when a run finishes, the one thing I actually need from it, the decision or sign-in or "hit send" that only I can do, is buried somewhere in a long reply.

So I moved every request I would have typed into `claude` into a page instead.
The runs live on an always-on computer at home, not in my browser, so I can hand something off from my laptop, close the lid, and check the result from my phone.

## Why it's useful

| In a terminal | In Agent Desk |
|---|---|
| The run stops when the window closes or the laptop sleeps | Runs live on the server; close the tab whenever |
| One task per terminal, juggled by hand | Several conversations side by side, the rest queued |
| Scroll back to find what the agent needs from you | Every "What you need to do" item lifted into one list, with Mark done |
| Desk-bound | Works from a phone over a private network |
| Cost and context hidden until you ask | Model, context used, tokens and cost on every reply |
| A refused action means opening a settings file | "Allow this" next to the refused action, confirmed on the computer's own screen |
| One vendor's models per tool | Claude and OpenAI models in one picker, switchable mid-conversation |
| Come back and wonder what finished | A pop, an unread count in the tab title, and a "needs you" filter |

The list is the part that changed how I work.
Agents are good at doing the work and much worse at telling you, clearly, the two things they couldn't do without you.
Every run now ends with that list, and clearing it is most of my job.

## How I use it

<p align="center">
  <img src="docs/images/how-i-use-it.png" alt="How a hand-off works: hand off, close the tab, it does the work, come back to the answer and a list of what only you can do" width="100%">
</p>

The desk runs all the time on a computer at home, started at login by the LaunchAgent in `deploy/`, in `auto` permission mode.
During the day I hand it anything I would otherwise have done at a keyboard: look something up and summarize it, draft a reply for me to send, analyze a spreadsheet, make a change in a repository, tidy up a folder.
I write the task the way I'd tell a person, start the next one, and close the tab.
When I come back, I read the answers, open the files it made, clear the "What you need to do" list, and follow up in the same conversation when something needs another pass.

## Screenshots

**Come back to finished work.**
The reply, the files it touched, and what each run cost.

![A finished reply: which region grew fastest, with a table and a chart file](docs/images/desk-reply.jpg)

**Anything only you can do lands in one list.**
Runs are told to end with a "What you need to do" section; the page lifts it into the rail on the right and a "Needs you" filter.

![The "What you need to do" rail beside a drafted landlord reply, with Mark done](docs/images/desk-needs.jpg)

**From your phone.**
The layout collapses to one pane at a time.

<p align="center">
  <img src="docs/images/phone.jpg" alt="Agent Desk on a phone: the conversation list and a conversation with its needs list" width="80%">
</p>

The screenshots use made-up sample files.

## What it does

- **One message, one Claude Code run.** Each message runs `claude -p` in your chosen folder with your own Claude Code setup (skills, MCP servers, CLAUDE.md, permission rules).
- **Conversations remember.** A conversation is one Claude session: the first message starts it and follow-ups resume it.
- **Several at once.** Up to `DESK_MAX_PARALLEL` conversations run side by side; each conversation answers one message at a time, and later messages queue behind it.
- **Watch it work.** The current step, the steps so far and the reply streaming in as it is written, plus a Stop button.
- **"What you need to do".** Runs are told to end with that section when only you can do something; the page lifts those items into a rail and a "needs you" filter, with Mark done.
- **Close the tab whenever.** Runs live on the server, not in the browser; a pop plays and the tab title counts unread replies when they finish.
- **Context and cost at a glance.** Model, context used, tokens, run time, turns and the API-equivalent cost of each reply and conversation.
- **Add permission.** A refused action gets an "Allow this" button that opens the Add permission panel with the rule filled in; you can also type rules or paste an agent's JSON suggestion. Nothing is written until you click Add in a dialog on the desk computer's own screen, so an agent cannot grant itself a permission.
- **Claude or OpenAI models.** With the [Codex CLI](https://github.com/openai/codex) installed and signed in, the model picker also lists OpenAI models, which run through `codex exec`. Each conversation remembers its own model across browsers. New conversations start with the desk default unless you choose a model before sending. A handover or a newly opened destination inherits the source conversation?s model. You can switch between messages of one conversation; the new model is handed what the other one was asked and answered.
- **Fast to drive.** Enter sends, `N` starts a conversation, Shift+Up/Down switches conversations, Shift+Left/Right steps through messages, drafts are kept per conversation.
- **Titles, links, archive.** Conversations get a short title from a quick Haiku call, every link a reply mentions sits behind one Links button, and finished conversations can be archived.
- **Works on a phone.** The layout collapses to one pane at a time.

## Quick start

You need Node 20 or newer and [Claude Code](https://code.claude.com) installed and signed in (`claude` on your PATH).

```sh
git clone https://github.com/lukegeel101/agent-desk.git
cd agent-desk
npm run setup     # installs and builds the page
npm start         # http://127.0.0.1:4280
```

Open <http://127.0.0.1:4280> and send a message.

## Settings

To replace a conversation's chat bubble, put a PNG in `web/src/project-icons/<project-id>.png` using the ID from `projects.json`. Run `npm --prefix web run build` and refresh the page. These local icons are ignored by Git and included in the built page. Projects without an icon keep the chat bubble.

Copy `desk.env.example` to `desk.env` and uncomment what you need; environment variables win over the file.
The ones that matter most:

| Setting | Default | What it does |
|---|---|---|
| `DESK_WORKDIR` | your home folder | The folder every run starts in |
| `DESK_PERMISSION_MODE` | `acceptEdits` | How runs may act without asking: `acceptEdits`, `auto` or `bypassPermissions` |
| `DESK_MODEL` | `sonnet` | Default model for new messages (`opus`, `sonnet`, `haiku`, a versioned Claude model ID, or an OpenAI model ID); the page's picker overrides it |
| `DESK_CODEX_MODEL` | the Codex CLI's default model | The OpenAI model that gives second opinions and takes over after Claude's usage limit |
| `DESK_WORKBENCH_READ_URLS` | empty | Space-separated exact HTTPS URLs that Codex Workbench turns may read without asking. Redirects are disabled. |
| `DESK_CLAUDE_HOME` | `~/.claude` | Claude Code home. Desk reads enabled main and overflow versions from the newest local Claude Code catalog. Family options marked auto follow the CLI default for that family. |
| `DESK_OPENAI_MODELS` | the Codex CLI's own list | OpenAI models to offer, as `id=Label, id2=Label2`; `off` hides them. They appear only when `codex` is installed. While the page is open, Desk checks local CLI caches once a minute for additions. Restart to drop stale versions or enable a newly installed CLI |
| `DESK_PERMISSION_CONFIRM` | `dialog` | `none` lets Add permission write without the on-screen dialog (see Permissions) |
| `DESK_MAX_PARALLEL` | `3` | Runs at once |
| `DESK_TIMEOUT_MIN` | `60` | Run limit in minutes for Careful mode and profiles without their own timeout. Hand off runs have no deadline. |
| `DESK_EXTRA_ARGS` | none | Extra `claude` flags for every run, such as `--chrome` or `--add-dir ~/notes` |
| `DESK_SYSTEM_PROMPT_FILE` | built in | Replace the instructions appended to Claude Code's system prompt |

### Projects

Copy `projects.example.json` to `projects.json` (or point `DESK_PROJECTS` at another file) to give conversations a project.
A new conversation picks its project under the message box; its follow-ups stay in it, and the list can be filtered by project.

| Field | What it does |
|---|---|
| `id`, `name` | A short id (lowercase letters, digits, dashes) and the name the page shows |
| `path` | The folder its runs start in, so the project's own CLAUDE.md and `.claude/settings.json` apply |
| `read` | Files the agent is told to read before it changes anything (notes, memory, rules) |
| `maxRunning` | How many of its conversations run at once (default 1, so two runs never edit the same repo together) |
| `addDirs` | Extra folders its Claude runs may use (`--add-dir`) |
| `notes` | Extra instructions for every run in the project |
| `start` | What **Start project** (or `/start`) sends to begin a conversation; default: "Connect to the <name> project and read the memory files. Pull from origin so local is up to date." |
| `end` | What **End session** (or `/end`) sends in one of its conversations to close the work; default: "Update any memory files that need updating and prepare to close session, we will end here" (also used in conversations without a project) |
| `codexPush` | Branches a Careful-mode Codex run may push to without an Allow card, e.g. `["dev"]`: only a plain `git -C <project folder> push [-u] origin <branch>` (the hook can't see which folder a command runs in, so the command must name it; Codex is told this form); pushes without the folder, force pushes, other remotes, chained commands and everything else still ask |

### Permissions

Nobody is at a terminal to approve prompts, so the permission mode decides what a run may do on its own.
`acceptEdits` (the default) lets it edit files; any other tool needs an allow rule in your Claude Code settings, and refused actions are listed under the reply.
`auto` lets a classifier approve safe actions and block risky ones, which is how I run it day to day.
`bypassPermissions` allows everything; use it only on a machine and account you are comfortable handing over completely.

The built-in instructions also tell every run to work as carefully as in a terminal session (read the rules and memory that apply and check what was already done before changing anything, then plan), to ask and wait when a decision is genuinely yours, that your message approves only the actions it names, and to ask before anything destructive, irreversible, or sent on your behalf.

#### Careful mode or Hand off mode

A switch next to the model picker sets how a conversation works with you. **Each conversation has its own mode** (saved on the server, so every browser shares it): a new conversation starts in Careful mode unless you pick Hand off before sending; a conversation opened by another one (send_to_project, or Start fresh with a handover) takes that conversation's mode; a message sent to an existing conversation goes to one in the same mode: from Hand off mode a Careful conversation is skipped and a new Hand off one takes the message (so nothing stops to wait for you); from Careful mode the send card asks whether to use a Hand off conversation anyway or start a new Careful one. Switching applies to the conversation's next messages: each message keeps the mode it was sent in and shows a **hand-off** tag. A workbench item has its own mode, set under its message box (see below).

- **Careful mode** (default): it reads the rules and memory first, plans, and checks in when a decision is yours, with question cards and live permission prompts (below).
- **Hand off mode**, for when you are away (say, on your phone): the same care and safety rules, but it never waits. Open decisions get the most cautious reasonable choice; anything destructive, published, a permission change or a rule exception is skipped. Both are listed under "What you need to do" at the end, and the conversation shows as needing you. No question tool or permission prompts are given, since nobody would answer them. Runs started by other programs keep their own rules; a workbench item set to Hand off mode gets no question tool and no time limit, and is told not to stop and ask (its Approve / Tested/Confirmed / Undo still wait for you).

`DESK_HANDOFF_PROMPT_FILE` replaces the hand-off instructions, as `DESK_SYSTEM_PROMPT_FILE` does the default ones.

#### Questions and live permission prompts

Each Claude run the page starts gets the desk's own small MCP server (`server/desk-mcp.mjs`, passed with `--mcp-config`), which reaches you on the page the way the terminal does:

- **Questions.** Headless runs have no `AskUserQuestion`, so the run is given `mcp__desk__ask_user` instead (same shape: 1 to 4 questions, 2 to 4 options each, multi-select). The question appears as a card in the working reply, the conversation counts as "needs you", and the run waits until you pick an option or type your own answer.
- **Permission prompts.** The server is also the run's `--permission-prompt-tool`: whenever Claude Code would ask before an action, a card shows the tool and what it would do, with **Allow once**, **Deny** (with an optional reason sent back to Claude) and **Always allow…** (allows it now and opens Add permission with the matching rule). In `auto` mode the classifier approves most actions itself, so these appear only for what it would otherwise ask about.
- **Calendar.** The conversation list shows due, upcoming and undated follow-ups from new replies, including workbench items. The agent records a task with `Calendar | YYYY-MM-DD | check` or `Calendar | 4-6 weeks after merge | check`. Enter the verified merge date if it is unknown. Dates use the desk computer?s local day. Run now queues a new message in the original conversation, or sends it through the matching workbench item. Dismiss removes the reminder from the agenda. The calendar uses local desk state.
- **Messages to another project.** `mcp__desk__send_to_project` lets a conversation hand work or a question to another project's conversation instead of printing a prompt to paste. Each send shows a **Send this to …?** card with the message: **Send**, **Don't send** (with an optional reason), and "Start a new conversation instead". By default the desk continues that project's latest conversation when it is idle, was active in the last 12 hours and its context is under 60% full; otherwise it starts a new one, opened with the project's Start text. A message never goes into a working reply: a conversation named by id waits its turn. With `wait`, the sending run gets the other conversation's reply back (not within its own project, where it would wait behind itself). The receiver answers in its reply; writing back while the sender waits is refused, and a later write-back goes to the conversation that wrote. The received message shows "Sent from …" with a link back. Claude and Codex conversations both have it (Codex in Careful mode with `DESK_TOOLS=page`: questions + sends). In **Hand off mode** it is the only desk tool (`DESK_TOOLS=send`, no permission prompts) and sends go at once, with no card; the message says it was sent automatically, and chains have no length limit. Careful mode requires confirmation for each send and stops after three consecutive sends. Workbench runs never get it.

The server talks only to this desk, with a token made for that one run; it ends with the run. A question or prompt may wait as long as the run may last. Runs started by other programs (a profile, such as the workbench's) never get permission prompts: they keep exactly their own rules. A profile may opt into the question tool alone (`ask: true`, and `mcp__desk__ask_user` in its own `allowedTools`); the workbench does this for Discuss, where you are present, not for its unattended Implement and Adjust.

**Codex, in Careful mode, gets the same cards** (not a read-only second opinion, not in Hand off mode):

- **Questions:** the same MCP server (with `DESK_TOOLS=ask`, so only `ask_user`), given as `-c mcp_servers.desk.*` with `default_tools_approval_mode="approve"` for that one server (Codex otherwise refuses an MCP call in `exec` mode: "requires approval, but approval policy is never") and `tool_timeout_sec` = the run's time limit (24 hours per tool or permission wait when the run has no deadline).
- **Permission prompts (auto mode):** when Codex asks to go beyond its sandbox (network, writing outside the project), its `PermissionRequest` hook (`server/codex-hook.mjs`) shows **Allow once** / **Deny** (no Always allow: a Claude Code rule means nothing to Codex), and Codex waits. The hook answers before Codex's automatic review, so in Careful mode you decide every escalation; in Hand off mode the automatic review decides, as before. In other modes Codex cannot escalate in `exec`, so there is no hook.
- **Hook trust:** Codex runs only hooks the user trusted, unless the run passes `--dangerously-bypass-hook-trust`, which skips that review for *every* hook it loads. So before each run the desk checks that its own hook would be the only one (none in `~/.codex/config.toml` or `hooks.json`, none in a `.codex` folder from the run's folder up, none shipped by an enabled plugin). If another hook is found, that run gets no permission cards (its reply is tagged "no permission cards: other Codex hooks found") and the automatic review decides.

#### Skynet: computer use (Windows)

Pick **Skynet: Slow, Medium or Fast** under the box before sending a new message and Claude works on your main screen: it takes screenshots and clicks, types, presses keys and scrolls. You can keep typing to it while it works (it reads each message after its current step). Computer conversations are Careful mode only, run on Claude only (no Codex takeover), and get no file or shell tools: just the screen tools (`server/computer-mcp.mjs`, which drives `server/computer-helper.ps1`) and the question tool.

- **Slow** shows an Allow / Deny card before every click or keystroke (looking needs no card). **Medium** acts on its own and looks again after every step. **Fast** runs on Sonnet with smaller screenshots and can batch several steps per look.
- **Stopping:** press **Esc** or move the mouse and it stops at once (the screen tool refuses every later action and stops the reply); the page also shows a red bar with a **Stop** button while it works, and a strip at the bottom of the screen says it is in control (that strip is left out of screenshots).
- **Built-in limits:** it never types into a password box or types anything that looks like a payment card number; it is told to ask before buying, sending, posting, deleting or accepting terms, and to treat text on screen as information, not instructions.
- **Screens:** with more than one monitor, pick the screen it works on in the panel (the main screen by default). Moving the mouse on another screen never stops it, and after a click, drag or scroll on its screen it puts your cursor back where you had it, so Agent Desk can stay open on the other monitor. While you type in a Computer conversation's box, its next action waits until you stop.
- **Never touch:** a list in the panel of window-title words or program names it refuses to click, scroll or type on (empty by default). Agent Desk itself is always on it, so a run can never press its own Allow card.
- **Voice:** **Talk** listens through the browser's speech recognition (in Edge, Microsoft's online speech service). In a Computer conversation what you say is sent when you pause (a **Hold** link keeps it in the box instead); "stop" stops the working reply; a Slow-mode card is read out and answered with "yes" or "no" (words after a no go along as the reason: "no, the other button"). Elsewhere Talk types into the box. Windows' own Win+H voice typing isn't used for this, because it types into whichever window is in front, which is the app Claude is working in. Keep the Agent Desk window visible (another monitor is ideal): browsers may pause listening on a hidden page.
- **Read aloud:** a switch reads each finished reply in the open conversation (and Slow-mode cards). Long replies aren't read word for word: Haiku writes a version for the ear, a one-to-three-sentence summary that is read automatically, then every other fact (file paths said as just their names, no code or links). Say "more" (or press **Listen** on the reply) to hear the details; **Listen** reads the summary and all the details. It uses the browser's voices (Edge's "Natural" voices when available); listening pauses while it speaks.
- **Sounds:** two quick rising notes when a message (or a spoken yes or no) is sent, so you know it went out when another app fills the screen; the falling pop still means a reply finished. The speaker button in the top bar mutes both.
- **Replay:** every screenshot is saved on this computer under `data/computer/<conversation>/`. The panel above the conversation shows the latest one, steps back and forward or plays them, saves them as an MP4 (one second per step, needs `ffmpeg` on PATH), and deletes them.

#### Pictures and slash commands

- In chat or a workbench item, type `@` to choose an attached picture, or click its preview. Use the arrow keys and Enter or Tab to insert a tag, and Escape to close the picker. For example, “Make @img1 blue and @img2 green.” Tags start at @img1 for each message. Removing a picture removes its tags and renumbers later references to keep them matched.

- Paste, drop or pick up to 6 images (PNG, JPEG, GIF, WebP, 5 MB each) into the message box. Claude gets them as image blocks; Codex with `-i` (first and follow-up messages). They are kept under `data/uploads` and shown on the message. Pictures sent into a working Claude reply go with that message; Codex takes no messages mid-run, so one sent while Codex works waits its turn, pictures included.
- Type `/` for a menu of the slash commands and skills Claude offers in that project (read from its runs). They are sent as typed, as in the terminal: `/compact`, `/context`, `/usage`, skills such as `/code-review` all work, and a built-in command's own output becomes the reply. `/clear` (or `/new`), `/model <name>` and `/rename <title>` are handled by the page, since they change the terminal's own window there. With a Codex model picked, the menu lists only the page's own commands (`/start`, `/clear`, `/new`, `/model`, `/rename`): Claude's commands and skills mean nothing to Codex.
- **Suggested follow-up**, as in the terminal: page Claude runs pass `--prompt-suggestions`, and after a reply Claude Code may send the prompt it predicts you'll type next (`prompt_suggestion`, about a second after the result; the run waits for it before exiting). It shows greyed in the empty message box and as a "Suggested: … Tab" chip above it: **Tab** (or tapping the chip on a phone) fills it in to edit or send. Claude Code stays silent when the next step isn't obvious, and never suggests on a conversation's first reply (it skips while the prompt cache is cold); later replies, which resume the session, get them. Not for Codex replies or workbench turns.

#### Add permission

When a run is refused something you do want it to do, press **Allow this** next to the refused action, or **Add permission** under the message box.
The panel takes Claude Code permission rules, one per line (`Bash(npm test *)`, `mcp__linear__save_issue`), for the allow, ask or deny list, plus optional `autoMode.allow` sentences.
Pasting an agent's JSON suggestion (`{"permissions": {"allow": [...]}}`) fills it in.

Rules go to one of four places:

| Where | File | Applies to |
|---|---|---|
| This desk's runs only (default) | `data/claude-settings.json`, passed to each run with `--settings` | Runs started from the desk, in any folder |
| User settings | `~/.claude/settings.json` | Every Claude Code session and project |
| This folder, shared | `<DESK_WORKDIR>/.claude/settings.json` | That folder, once it is trusted in Claude Code |
| This folder, only me | `<DESK_WORKDIR>/.claude/settings.local.json` | That folder, once it is trusted in Claude Code |

The agents the desk runs can reach its local API too, so a request alone never writes a rule.
The server shows a dialog on its own screen listing every entry and the file, and writes only when someone clicks Add there (macOS; on Linux it uses `zenity`).
The file is backed up first, and each entry is read back after the write.
Allowing every shell command (`Bash`, `Bash(*)`) is refused.
On a headless machine with no way to show a dialog nothing is written, unless you set `DESK_PERMISSION_CONFIRM=none` and accept that anything on that computer could then add a rule.

### OpenAI models

Install the Codex CLI and sign in (`codex login`), then restart the desk: its models appear in the picker under "OpenAI (Codex)".
A conversation keeps one session per provider, so switching back and forth resumes each side and hands it only the messages it has not seen.
OpenAI runs are sandboxed by Codex rather than by Claude Code's permission rules: `acceptEdits` and `auto` let a run write inside the working folder with no network (`auto` also sends anything beyond that to Codex's automatic approval review), and `bypassPermissions` removes the sandbox.
Codex reports tokens and context but no dollar cost, so those replies show no cost.

#### Codex as a second opinion and as overflow

- **Second opinion from Codex**, under a conversation's latest finished Claude reply: Codex reviews that reply and what it changed (git status, diff, recent commits, the files involved) in a **read-only sandbox with no approvals**, and answers with problems, things worth checking and a verdict. It runs in the same conversation, so Claude's next turn is handed the review. It counts toward no project limit. It works in a workbench item's conversation too.
- **Continue with Codex**, under a Claude reply the plan's usage limit stopped: Codex takes the message over in the same conversation, under the desk's usual Codex sandbox, after checking what is already done. Not offered in workbench items, whose turns wait for Claude and the item's Resume.
- **Auto switch** lets Claude and Codex take over for each other when a usage limit stops a conversation. It keeps the previous Auto Codex setting (on by default). Claude uses the configured Claude default, falling back to Sonnet. The takeover goes ahead of queued messages. Until a known reset time, new messages use the available provider without changing the conversation?s model. Without a reset time the desk tries the selected model on each new message. A reply switches at most once. With the switch off, use Continue with Claude or Continue with Codex. Reviews and handover summaries stay on their original provider.

#### Start fresh with a handover

Under a conversation's latest finished reply (not in workbench items, which start a new part by themselves). The conversation's current model writes a short handover (goal, what's done, decisions and what was rejected, what's open, the next step, what to read first) without changing anything; Claude runs it with the writing tools and Bash turned off, Codex in its read-only sandbox. A new conversation in the same project then starts with the handover as its first message, linked both ways, and the old one is archived. Nothing runs there until you send a message; that first message is sent with the handover, in a fresh session, so the context starts small.

Codex reads `AGENTS.md`, not `CLAUDE.md`. To give it the same rules, put a global `~/.codex/AGENTS.md` that points at your Claude rules and memory (and tells Codex not to write the memory).

### Runs started by other programs (a review workbench)

A program on the same computer can hand the desk its agent runs, so they show live in a conversation and can be added to while they work.
It sends `X-Desk-Runner: <token>`, where the token is in `data/runner-token` (made on first start; the page never sees it):

| Call | What it does |
|---|---|
| `POST /api/run` `{text, model, project, thread, profile, title, workbench, images}` | Queues a Claude message under the profile's own rules; `thread` resumes that conversation (or names a new one). `images` names pictures the page uploaded (`POST /api/upload`), sent with the message. |
| `POST /api/run` with `profile: {"kind": "chat"}` | A normal turn in a workbench item's conversation (needs `workbench {month, item}` and the project): no profile, so the desk's own system prompt, permission mode, tools, permission prompts and question cards, as a message typed on the page. It runs in the item's mode, on the item's model, else `model`, else the desk's chosen model; Auto switch takes it over at Claude's limit like any message, and `GET /api/run/<id>` follows the takeover. |
| `GET /api/run/<id>` | Its status, error, context size and the last turn's result fields (`structured_output`, `is_error`, `api_error_status`, ...). |
| `POST /api/run/stop` `{id}` | Stops it. |
| `POST /api/workbench/register` `{url, token, month, label, project}` | A workbench on `127.0.0.1` checks in (every few seconds); the page then lists its items and passes its button clicks through `/api/workbench/choose`. |

A **profile** sets the run's permission mode (never `bypassPermissions`), `allowedTools`, `disallowedTools`, `addDirs`, `cwd`, `env`, `maxBudgetUsd`, `jsonSchema`, `systemPrompt`, `timeoutMinutes` and `ask`, and uses nothing from the desk's own settings or rules. A `readOnly` profile does not count toward its project's one-at-a-time limit.

With Auto switch enabled, Workbench Implement and Adjust runs with a result schema can continue with Codex after a Claude usage limit. The runner keeps polling the original run ID and receives the final structured result there. Known Claude limits also route new eligible runs directly to Codex. Codex uses a 16,000-generated-token stop threshold checked at response boundaries.

Codex Workbench runs use the Workbench tools for repository access. Denied Git operations stay blocked. The Full Update Log check runs in the command sandbox with network disabled. The layout-shift check (cls.mjs) loads pages in Chrome, so it runs outside the sandbox, and only for bombshellwax.com pages (a path or a bombshellwax.com address, with --preview, --desktop or --runs 1-5); any other address is refused. Files are read in parts and changed with edit_file; write_file does not replace files over 256 KB. Other Python calls and HTTPS reads outside the exact URL list show an Allow once or Deny card. HTTPS reads use GET and reject redirects.
The page shows `workbench.shown` instead of the full prompt, and a structured answer as readable text.

A workbench item reads like any conversation: its turns (every step and part) run top to bottom, pinned to the newest at the bottom. The item's card (plan, status, buttons) comes last, under the newest turn, and scrolls with the conversation; it folds to one line. When the workbench reports `say_routes`, the message box has one **Send**: the workbench reads the message as a normal conversation and plans, implements or adjusts as asked (otherwise the box keeps Discuss and Adjust). While a turn works, its progress bar and Stop button are in the card. Under the box, the item has its own **Careful / Hand off** switch, **Auto switch** and **model** (`POST /api/wb-item {month, item, style?, model?}`, kept in `state.wbItems` by `<month>:<item>` and covering all its steps and parts): they apply from its next turn, and the model (a Claude model, or the workbench's default) wins over the one the workbench asks for.

## Run it all the time

The point is a computer that keeps working while you are away from it.
On a Mac, `deploy/com.example.agent-desk.plist` is a LaunchAgent that starts the desk at login and restarts it if it stops; on Linux, use `deploy/agent-desk.service`.
Each file says how to install it.

### From your phone

By default the desk only answers the computer it runs on.
To reach it from your phone, put both on a private network such as [Tailscale](https://tailscale.com), then set:

```sh
DESK_HOST=100.x.y.z                 # the computer's Tailscale address
DESK_TOKEN=$(openssl rand -hex 32)  # required whenever DESK_HOST is not 127.0.0.1
```

Open `http://100.x.y.z:4280/?token=<your token>` once on the phone; the token moves into a cookie and out of the address bar.
Do not expose the desk to the public internet: whoever can send it a message can act as you on that computer.

## How it works

```mermaid
flowchart LR
    B["Browser<br/>(laptop or phone)"] -- "poll /api/state<br/>POST /api/send" --> S["server/index.mjs"]
    S --> D["server/desk.mjs<br/>queue + parser"]
    D -- "spawn" --> C["claude -p<br/>--output-format stream-json"]
    S -. "serves" .-> W["web/dist<br/>(React page)"]
    D --> J[("data/state.json")]
    C --> R[("data/runs/&lt;id&gt;.jsonl")]
```

- `server/` is plain Node with no dependencies: an HTTP server, a queue, and a parser for Claude Code's stream-json events.
- `web/` is a React and Tailwind page built with Vite; the server serves its `dist/` build.
- State is one JSON file in `data/`, written atomically; each run's raw event stream sits next to it in `data/runs/`.
- Writes require an `X-Desk` header, which forces a CORS preflight the server never approves, so other websites open in your browser cannot send it messages.
- Stopping the server stops its runs; on the next start, anything that was running is marked interrupted.

## Develop

```sh
npm start              # the server, on 4280
npm run dev            # the page with hot reload on 5199, talking to the server on 4280
npm run check          # server tests, lint, type check and build
```

`npm test` runs the server against `test/fake-claude.mjs`, a stand-in that prints stream-json like a real run, so the tests need no Claude account.
Known pitfalls are in [docs/gotchas.md](docs/gotchas.md).

## License

MIT
