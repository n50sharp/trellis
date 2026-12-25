# The Trellis screens, in plain words (owner guide)

> **Older page, kept for reference.** For version 1.5.0 read the [manual](MANUAL.md).

Open the overlord's address in a browser on your computer (desktop only). Trellis takes you to the step you are on:
Welcome, then Mission, then Team, then Operate. Each screen has a helper box on the side: ask it what to fill in.
It only answers; it never changes anything.

## 1. Welcome
- **How should I address you?** Your name, shown on the screens and written beside your approvals.
- **LLM model provider** and **Model**: pick from the list. The list is a data file, not code.
- **AI key**: the key for that provider. It goes into the vault on the overlord the moment you press Continue.
  It is never shown again, not on any screen, in any answer or in the audit. To change it, enter a new one.

## 2. Mission
- **Main Mission Objective**: what you want done, in a sentence.
- **Sub Mission Objectives**: smaller goals that together reach the main one.
- **User Roles**: the kinds of people who use your systems.
- **Systems / Applications**: the web apps the agents work in (their address).
Press the button at the bottom to let the overlord plan.

## 3. Team
A team member is a machine, not a person with a login. Add a name per machine; Trellis gives you one install line.
Copy it to that machine and run it. The row shows waiting, then joined.

## 4. Operate
The mission board, the live view of each machine's app, the trust mode and the Stop button, plus the **Terminal**.

## The terminal rule
Every terminal command waits for your OK. Pick a machine, type the command, press Run: nothing runs yet. Press
Approve and it runs on that machine; Deny and it never does. Each command is written in the audit with who
approved it, what was typed, the exit code and a fingerprint of the output (the output itself is not stored there).
Commands the policy forbids are refused even after your OK. There is no "always allow" and no automatic approval.

## What Apprentice means
Apprentice is the new name of the old **Advisor** mode: the agent watches and proposes, and does not act on its own.
Operator and Supervisor are unchanged. (The saved value is still `advisor`; only the label changed.)

## Not built yet
- Several people with their own logins (a team member is a machine). Sending the join request by e-mail or message
  (you copy the install line yourself; Telegram and e-mail come later).
- Streaming terminal output, an interactive shell, file transfer through the terminal, a terminal for the overlord's
  other users, and remembered approvals ("always allow"). Supervisor SOPs never pre-approve a terminal command.
- A new look: colours and fonts are unchanged and the live pane view stays.
- Removing the old pages: the old `/mission/` page (kept at `/mission/static/index.html`) and `setup.html` stay.
- Any-screen control, phone views and Telegram (release 2 or later). The admin pages and the exit test (sprint 16).
