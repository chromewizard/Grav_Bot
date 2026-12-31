# Grav Bot Teams on Windows (x64)

Windows 10 or Windows 11 (64-bit x64). This guide covers the portable folder layout, simultaneous team profiles, provider configuration, and source checks.

## Portable folder layout

Extract the entire portable archive to a regular folder before launching (do not run from inside a ZIP preview). Keep `Grav Bot Teams.exe` alongside the official Windows Electron runtime files and `resources\app\`.

```text
Grav Bot Teams\
├── Grav Bot Teams.exe
├── Team Board.html
├── Start here.txt
├── LICENSE
├── LICENSES.chromium.html
├── (official Electron runtime DLLs, .pak/.dat/.bin files, locales\)
└── resources\
    └── app\
        ├── package.json
        ├── main.js
        ├── preload.js
        ├── teams.js
        ├── providers.js
        ├── planner.js
        ├── Team Board.html
        ├── renderer\
        └── seed\
```

- **Standalone board:** Open `Team Board.html` directly in Microsoft Edge, Chrome, or Firefox. It runs locally with no network access, installation, account, or real files.
- **Desktop app:** Launch `Grav Bot Teams.exe`. An unsigned local preview may prompt Microsoft Defender SmartScreen. Keep your Windows security settings enabled. You can always use `Team Board.html` or run from source instead.

## Open teams and simultaneous profiles

Click **Teams** in the sidebar to open **Local Lab**, **Editorial**, **Engineering**, **Desktop**, or **Studio** in separate windows, create a custom team from a template, or choose **Open team board** to launch the bundled `resources\app\Team Board.html` in your default browser.

You can also launch specific teams from PowerShell:

```powershell
& ".\Grav Bot Teams.exe" --team=local-lab
& ".\Grav Bot Teams.exe" --team=editorial
& ".\Grav Bot Teams.exe" --team=engineering
& ".\Grav Bot Teams.exe" --team=desktop
```

Create a named custom team with a template on first launch:

```powershell
$env:GRAV_BOT_TEAM_TEMPLATE = "engineering"
& ".\Grav Bot Teams.exe" --team=release-review
```

- Each team runs in its own window with an isolated Electron session, workspace, dropped-files folder, and loopback preview port (`127.0.0.1:<port>`).
- Launching a team that is already open focuses its existing window.
- Team names accept 1–32 ASCII letters, digits, spaces, or hyphens starting with a letter or digit. Windows reserved device names (`CON`, `PRN`, `AUX`, `NUL`, `COM0`–`COM9`, `LPT0`–`LPT9`) are rejected.

## First run without an API key

1. Open **Teams → Local Lab** and select **Grav Bot**.
2. Type `Use Recursive Learning Audit Bot to audit the desktop plan.` and click **PM plan**. Planning runs locally with zero provider calls and shows $0.00 in Local Lab.
3. Open **Desktop Room** to inspect the team roster and room routing (address a responder by full name, such as `Recursive Learning Audit Bot`).
4. For live Local Lab replies, start your local Ollama service on `127.0.0.1:11434` with `llama3.1:8b-instruct-q4_K_M` already installed. Local Lab connects only to that loopback socket with no API keys, CLI tools, downloads, or cloud fallback.

## Data storage

- Team profiles are stored under `%APPDATA%\Grav Bot Teams\profiles\<team-id>\` (`electron\`, `persistence\`, `workspace\`, `dropped\`, `logs\`).
- Set `GRAV_BOT_TEAMS_DIR` to an absolute folder path to keep temporary or test profiles separate. Keep the same root across launches of those teams. `GRAV_BOT_DATA_DIR` and `GRAV_BOT_WORKSPACE` are ignored.
- Team profiles isolate app state only. Your provider logins and your Windows user account remain shared.

## Configure providers on Windows

For security, CLI discovery on Windows only executes direct native `.exe` binaries (`agy.exe`, `claude.exe`, `codex.exe`) with `shell: false`, piping prompts over `stdin`. Batch/script wrappers (`.cmd`, `.bat`, `.ps1`, `.vbs`), extensionless shims, relative `PATH` entries, and UNC paths (`\\server\share`) are not executed, and model text is never passed through `cmd.exe`.

| Platform | Windows setup | Default behavior |
| --- | --- | --- |
| Antigravity | Install `agy.exe` in `%USERPROFILE%\.local\bin` or on `PATH`, or set its absolute `.exe` path in **Studio → Engine settings** (`GRAV_BOT_AGY_PATH`). | Sandboxed plan mode |
| Claude Code | Install `claude.exe` on `PATH` or set `GRAV_BOT_CLAUDE_PATH` to `claude.exe`. | Text only, tools disabled |
| Codex | Install `codex.exe` on `PATH` or set `GRAV_BOT_CODEX_PATH` to `codex.exe`. | Read-only workspace |
| OpenAI-compatible API | Set `GRAV_BOT_API_BASE` (HTTPS or loopback HTTP such as `http://127.0.0.1:11434/v1`) and comma-separated `GRAV_BOT_API_MODELS`, plus `GRAV_BOT_API_KEY` if needed, then restart. | Text only, default effort, up to 2,048 output tokens |

## Windows UI and input notes

- **Window controls:** Uses the native Windows titlebar and minimize/maximize/close buttons. The default Electron menu bar is auto-hidden (press `Alt` to reveal it if needed). Standard shortcuts like `Ctrl+C`/`Ctrl+V` remain active.
- **Files and folders:** Drag and drop either files or folders from File Explorer onto the chat area or **Grav Bot's Computer** drawer. To browse, click **Folder / Files** and choose **Files** or **Folders**. You can select several items at once.
- **Voice input:** Press `Win+H` with the cursor in the message box to use Windows Voice Typing.

## Run from source and offline checks

Requires Node.js 22.12+ and npm. From the extracted source directory:

```powershell
npm ci
npm run check
npm test
npm start
```

Optional offline Electron checks (no model calls, disposable profiles):

```powershell
npm run test:ui
npm run test:teams
npm run test:board
```

## Build and check the portable ZIP

For a local build, use Python 3.10 or later and the [official Windows x64 Electron 45.1.0 archive](https://github.com/electron/electron/releases/download/v45.1.0/electron-v45.1.0-win32-x64.zip). From the source directory, run the following in PowerShell 7. Adjust the location of the downloaded archive if necessary.

```powershell
python scripts/package_windows.py . "$HOME\Downloads\electron-v45.1.0-win32-x64.zip" dist
pwsh -File scripts/test-windows.ps1 -PortableZip "dist\Grav-Bot-Teams-0.3.0-preview.2-Windows-x64.zip"
```

The packager checks the pinned Electron SHA-256 and Windows x64 executable header, copies only the listed application files and verifies each file in the ZIP. The native check needs x64 Node.js 22.12 or later. It verifies the matching `.zip.sha256` in the same folder, extracts the app to a temporary folder and opens four hidden team windows with disposable profiles. It checks rooms, roster membership, empty histories, the Local Lab model, the board and duplicate launches. It makes no model requests and removes the test profiles when finished. Only test software from a source you trust.
