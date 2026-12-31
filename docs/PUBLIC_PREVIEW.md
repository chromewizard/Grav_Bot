# Grav Bot Teams · 0.3.0-preview.1

[Get the downloads](https://github.com/chromewizard/Grav_Bot/releases/tag/v0.3.0-preview.1) · [Walk through the five-file exercise](../Start%20here.txt) · [Planner and cost assumptions](PM_SKILL.md)

## What you can try

- **Team windows.** Studio, Desktop, Editorial, Engineering and Local Lab have their own profiles and working folders. You can also create a named team from a template. Opening an existing team brings it forward.
- **Rooms.** One member answers each message. The longest matching full name wins. Next comes a unique first name, then the first member in the room. Configure the responding member’s platform, model and effort individually.
- **The PM.** Preview assignments and an illustrative cost for each role before sending. The PM uses local rules. The estimate cannot enforce a provider spending limit.
- **Recursive Learning Audit Bot.** In Desktop, Local Lab, Editorial or Engineering, give the auditor a parent card, child IDs, a revision and the supporting evidence. Its instructions call for one correction and one recheck before a person decides. This is a prompt for a model, so check its work.
- **The board.** Open the bundled board or the separate HTML download. Create a deck, add a card and add subtasks up to three levels deep. The board checks the practice examples locally and records your own checks for custom work. Approving a rule adds it to later briefs for that deck. A person copies the brief to a team. No automatic dispatch or retraining occurs.

## Storage and upgrades

The app creates new profiles under `~/Library/Application Support/Grav Bot Teams/profiles/`. The Desktop profile starts with an empty workspace. It never opens your actual desktop automatically. Older Grav Bot data is left in place. You can quit this preview and reopen your previous app. Back up a team's profile privately before changing versions. The teams share the same OS login, and can share provider access and billing.

The board uses browser storage when available. Different file locations or browsers may have separate data. Use one tab at a time. Export notes before moving the board or updating the app. Exported text is a record, not a restorable database.

## Packaging and limitations

The Mac ZIP targets Apple silicon on macOS 13 or later. This is an ad hoc signed preview without Apple notarization. The source and standalone board remain available if macOS blocks the app. There is no packaged Intel Mac, Windows or Linux app in this release.

To check the downloaded files, save SHA256SUMS alongside them. In that folder run `shasum -a 256 -c SHA256SUMS` if you downloaded both assets, or use `shasum -a 256 filename` for an individual file and compare its hash. Checksums help detect incomplete downloads.

Run `npm run test:ui`, `npm run test:teams` and `npm run test:board` after the tests in the README. These use disposable Electron profiles and no model calls. On Apple silicon, `npm run build:mac` creates the app under `dist/`. To package it with the board, instructions and shortcuts, run `npm run package:mac`. No personal profile is copied into the build.

## What was checked

The offline suite covers the planner, provider selection, member routing, handoffs, local-only settings, empty histories and separate profiles. Electron checks cover simultaneous windows, duplicate launches, workspace previews, persistence and the board’s audit and learning cycle. Availability and behavior of live services depend on your installation and account.
