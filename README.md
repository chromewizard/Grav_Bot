# Grav Bot Teams

Open several AI teams side by side. Give one specialist the floor in a shared room, review a PM's proposed assignments and ask the **Recursive Learning Audit Bot** what the evidence actually supports.

**[Download for Windows x64](https://github.com/chromewizard/Grav_Bot/releases/download/v0.3.0-preview.2/Grav-Bot-Teams-0.3.0-preview.2-Windows-x64.zip)** · **[Download for Apple silicon Mac](https://github.com/chromewizard/Grav_Bot/releases/download/v0.3.0-preview.1/Grav-Bot-Teams-0.3.0-preview.1-macOS-arm64.zip)** · **[Download the standalone Team Board](https://github.com/chromewizard/Grav_Bot/releases/download/v0.3.0-preview.1/Grav-Bot-Team-Board.html)**

[Windows notes and checksum](https://github.com/chromewizard/Grav_Bot/releases/tag/v0.3.0-preview.2) · [Mac and board notes and checksums](https://github.com/chromewizard/Grav_Bot/releases/tag/v0.3.0-preview.1)

| To try | What to open |
| --- | --- |
| **The exercise from [Ian’s article](https://www.linkedin.com/pulse/before-you-let-ai-organize-your-desktop-try-fool-two-words-ian-mclean-98asc/)** | Open the downloaded HTML file in a desktop browser. No account, installation, model or real files required. |
| **Windows 10 or 11 on x64** | Choose **Extract All**, open the extracted folder and launch **Grav Bot Teams.exe**. See the [Windows guide](docs/WINDOWS.md) for setup and source builds. |
| **Apple silicon Mac** | Unzip the Mac download and open **Grav Bot Teams.app**. Requires Apple silicon and macOS 13 or later. Includes the board and optional team launchers. |
| **Mac source** | [Download the source ZIP](https://github.com/chromewizard/Grav_Bot/archive/refs/tags/v0.3.0-preview.1.zip) and follow the [build instructions](#run-from-source-on-macos). |

**Preview 0.3.0-preview.1.** The Mac app is signed locally and has no Apple notarization. macOS may block it. Keep your security settings enabled. You can use the standalone board or run the source yourself.

## Windows x64 preview · 0.3.0-preview.2

On a Windows 10 or 11 x64 PC, extract the entire Windows ZIP, then open **Grav Bot Teams.exe**. Keep the runtime files together. This preview has no Grav Bot publisher signature. Keep Windows protections enabled. You can open **Team Board.html** independently in a browser.

See the [Windows guide](docs/WINDOWS.md) for local setup, profile locations and testing from this source tree. The Mac and browser links above point to the original preview.

## Try a team without an API key

1. Open **Teams → Local Lab**. Select **Grav Bot**, the project manager. Type “Use Recursive Learning Audit Bot to audit the desktop plan.”
2. Click **PM plan**. Look for Grav Bot, Hot Librarian and Recursive Learning Audit Bot. This preview needs no model. Leave **Send** alone until you have a provider.
3. Open **Desktop Room** in Local Lab to see the team. A room selects one responder per message. Use a member’s full name. **New Group** creates another room.
4. Open **Teams → Editorial** or **Engineering**. Each window keeps its own roster, conversations and work files. **Teams → Open team board** opens the browser exercise.

![Team picker showing the five built-in profiles and the new team controls](docs/teams.png)

## Can you catch two unsupported words?

On the **Desktop** deck, choose **Run audit**. File 03 is on hold, but somebody has called it a *sent duplicate*. What proves it was sent? What proves its contents match another file?

Select **Remove false claim → Recheck once**. Read the suggested rule and its exception. Choose **Approve check → View team brief** to see the lesson in the next brief. **Retire check** removes it. A person copies the brief between the board and the app. The browser exercise uses local rules, while a live bot reply requires a model.

![The audit identifies the unsupported claim on fictional card 03](docs/audit.png)

[First-run guide](Start%20here.txt) · [Version and storage notes](docs/PUBLIC_PREVIEW.md) · [Report an issue without including private data](https://github.com/chromewizard/Grav_Bot/issues)

## Run from source on macOS

Use Node.js 22.12 or newer and npm. Open Terminal in the extracted source directory. The first launch may download the pinned Electron runtime.

```sh
npm ci
npm run check
npm test
npm start
```

Use `npm run package:mac` on Apple silicon to build the ZIP locally. The default Studio profile includes 21 example bots and rooms. There is no built-in Slack connection. Opening a fresh preview makes no model calls. A live request needs a configured provider with access to the selected model.

## Run several teams

Click **Teams** in the sidebar to open or create another team. Desktop, Editorial and Engineering each include their own specialists, one shared room and a Recursive Learning Audit Bot. From the source folder, you can instead run each command in a separate terminal.

```sh
npm start -- --team=local-lab
npm start -- --team=editorial
npm start -- --team=engineering
npm start -- --team=desktop
GRAV_BOT_TEAM_TEMPLATE=engineering npm start -- --team=release-review
```

The reserved **Local Lab** profile adopts the Desktop roster and restricts every bot to an already-installed `llama3.1:8b-instruct-q4_K_M` served by your local Ollama on `127.0.0.1:11434`. It only issues direct text completion requests on explicit send. No API key, CLI tool, redirect, cloud fallback or model download is used. The planner shows zero provider fees in this profile. Local compute still draws power. A Desktop template alone does not enable this restriction.

A new custom profile without a template starts with just the PM. Pick a unique team name consisting of 1–32 letters, digits, spaces or hyphens, starting with a letter or number. Case, spaces and hyphens are normalized. A template applies only at first creation. Choose from studio, editorial, engineering, desktop and blank. For a temporary scratch root set `GRAV_BOT_TEAMS_DIR` to a fresh directory. Keep the same root for all launches of those teams. This build ignores `GRAV_BOT_DATA_DIR` and `GRAV_BOT_WORKSPACE` to avoid inadvertently mixing teams.

`npm run test:teams` launches hidden Electron instances with disposable profiles and loopback listeners for concurrent verification. All model messages remain unsent.

## Make a first plan

1. Select a bot. Open **Bot → Platform → Model → Effort** and choose **Save Changes**. The same controls appear when creating a bot or room. Configure the individual members of a room because each member uses its own settings when replying.
2. Select the primary Grav Bot and type “Design a lake landscape with one duck. Have QA check the phone crop before the approved handoff to Relay.”
3. Open **PM plan**. Check the roles, model choices and estimated costs. On a plan with a positive estimate, enter a target of `0` to see the plan blocked. Clear the target to compare.
4. **Apply plan** saves the listed bots’ defaults until changed and updates the draft. It makes no provider calls. Send only when ready to share the draft and its context with the selected provider.

The local planner uses English keywords, task length and bot profiles. Its illustrative USD rates cover one estimated turn per seat. **The target only controls which plans can be applied.** Providers may charge differently, and a direct send or later handoff can exceed the target. See [PM planning and rate assumptions](docs/PM_SKILL.md).

## Configure providers

| Platform | Setup | Default behavior |
| --- | --- | --- |
| Antigravity | Sign in separately. Verify the absolute path to `agy` under **Studio → Engine settings**. Use `agy models` to check account access. | Sandboxed plan mode |
| Claude Code | Install and sign in to `claude`. Set `GRAV_BOT_CLAUDE_PATH` for a custom executable. | Text only, tools disabled |
| Codex | Install and sign in to `codex`. Set `GRAV_BOT_CODEX_PATH` for a custom executable. | Read-only workspace |
| OpenAI-compatible API | Set `GRAV_BOT_API_BASE` and comma-separated `GRAV_BOT_API_MODELS` in the launch environment. Supply `GRAV_BOT_API_KEY` privately if required. | Text only, default effort, up to 2,048 output tokens |

The app appends `/chat/completions` to the API base. Use HTTPS or HTTP on loopback, such as `http://127.0.0.1:11434/v1` for a compatible local server. Restart after changing the launch environment. Keep secrets out of prompts, commits and URLs. The menus show local configuration and supported presets. Access, availability and quotas depend on the provider.

## Data and handoffs

- Conversations, settings, browser sessions, staged files and working folders live under `~/Library/Application Support/Grav Bot Teams/profiles/<team-id>/`. Provider accounts and the macOS login remain shared. Team profiles provide logical organization only. `GRAV_BOT_AGY_PATH` sets the initial Antigravity executable path.
- Sending may transmit recent messages, file paths and attachment excerpts to a provider. Check the destination first. The app allocates a different loopback preview port per team at startup.
- By default a handoff puts a message in the receiving bot’s conversation. Open that bot and send explicitly to continue. Automatic routing and restart resumption are disabled. A failed request never triggers a paid fallback to another model.
- Leave **Allow Antigravity to use local tools without asking** off. Turning it on bypasses Antigravity’s permission prompts and may allow local changes.

This build has no automatic migration of personal data or application settings. No real provider was used during the team isolation tests.

## Credits

Built by Ian McLean with AI assistance, inspired by his experience coordinating work in Grok Bot. This independent project uses original SVG avatars and system fonts. It has no affiliation with Google or xAI. The owner has not selected a blanket open-source license. Electron is a separate dependency under its own license.
