# Kheira manual

For version 1.5.0. New to Kheira? Read the [quick guide](QUICK-GUIDE.md) first. To set it up, see [Installation](INSTALL.md).

Contents: [Words](#1-words-used-here) · [Operation page](#2-the-operation-page) · [Chat](#3-the-chat) ·
[Missions](#4-missions) · [Modes and approvals](#5-modes-and-approvals) · [Stop](#6-stop-and-resume) ·
[Apps and the canvas](#7-apps-and-the-canvas) · [Browser add-on](#8-the-browser-add-on) ·
[Windows programs](#9-windows-programs) · [Skills](#10-skills-teaching-kheira) · [Memory](#11-memory) ·
[Terminal](#12-terminal) · [Talk](#13-talk) · [Machines](#14-machines) · [Models](#15-assistant-and-model) ·
[Plan, audit, rules](#16-plan-findings-audit-and-rules) · [Extra tools](#17-extra-tools-mcp) · [Known limits](#18-known-limits)

## 1. Words used here

| Word | Meaning |
|---|---|
| Overlord | The main machine. It holds the page you use, the plans and the record |
| Minion | Any other machine that joined the overlord |
| Agent | The AI worker on a machine |
| Mission | A job with an objective and a plan |
| Canvas | The part of the page that shows the app or tab the agent works in |
| Skill | Steps Kheira has learned and can repeat |

## 2. The Operation page

- **Mission selector** (top left): pick a mission, show done and archived ones, or start a new one. Picking a mission changes both the
  page and the chat.
- **Waiting chip** (top right): appears when missions wait for you. Click it to go there.
- **Mode**: Apprentice, Operator, Supervisor. The label says whether you are changing this mission or the default for new ones.
- **Stop**.
- **Canvas** (left) and **Agent Chat** (right).
- **Settings** (the gear): *Owner and AI*, *Plan & alerts*, *Missions*, *New mission*, archive, clean up and delete, *Team*,
  *Connect my browser...*, *Restart agents*, *Restart Kheira*, *Start setup again*. The last one goes back to the Welcome page; your
  missions, machines and AI key are kept.

Open the page on several computers and they all show the same chat and work.

## 3. The chat

Each chat is separate. The Overlord chat is for general requests and work on the main machine. Each mission has its own
chat, and its questions and approvals appear only there. The top of the chat says who you are talking to.

**Commands**

| Type | Effect |
|---|---|
| `/new` | A fresh chat |
| `/stop` | End what is running now and close its open questions |
| `/steer <text>` | Add guidance without stopping the work |
| `/btw <question>` | Ask on the side; the running work is not touched |

**Fixed phrases.** These work even when the AI model is down.

| Say | Effect |
|---|---|
| `open notepad on <machine>`, `open https://...`, `close the app` | Open or close an app |
| `open https://... in the canvas` | Open it in Kheira's own browser |
| `show the plan`, `show the audit`, `show findings`, `open the rules` | Open that list |
| `hide the steps`, `show the steps` | Less or more detail in the chat |
| `show my skills`, `show my memory` | See what it learned or remembers |
| `full screen`, `exit full screen` | Change the view |
| `<machine> only: Operator`, `<machine> back to the mission mode` | Give one machine its own mode |
| `archive this mission`, `restore <name>`, `delete <name>`, `clean up old missions` | Shows a card; nothing happens until you press its button |
| `restart agents`, `restart the agents on <machine>` | Same: a card first |

## 4. Missions

### Create one

Choose **New mission**. Only the objective is required.

| Field | Use |
|---|---|
| Objective | What you want done, in a sentence or two |
| Name | A short name for the list |
| Roles, Systems | Who does what, and the web address, folder or program to use |
| Success criteria | What must be true at the end. Kheira checks these |
| Constraints | What it must not do |
| Sub goals, Interests, Scope, Working window | Under *More details*, all optional |
| How to plan | *Steps*: one ordered list. *Task cards*: separate pieces of work |

A good objective names the place, the action and the result: *"In the gate board at \<address\>, find
tonight's flights without a gate and list them with flight number, arrival time and aircraft type."* To choose the machine, name
it: *"On control-room-2, open ..."*

### Follow it

1. Kheira writes a plan and shows it in the chat: **Approve**, **Change** or **Deny**. With *Change*, say what should be different
   and it plans again.
2. Each step appears with its result. When Kheira could not prove a step worked, it says *not fully checked*. Look at those yourself.
3. If a step gets stuck, it asks you what to do: try again, change the step, skip it or stop.
4. The mission ends with a report. If you gave success criteria, they are checked first, and one only counts as met with recorded proof.
   Without any, the report says the work was not checked. You can overrule a check, with a note.

A finished mission can be set up again for a new run and keeps its earlier reports. A mission that has started cannot be edited.

## 5. Modes and approvals

| | Apprentice | Operator | Supervisor |
|---|---|---|---|
| Starting a mission | you approve | you approve | you approve |
| Each planned step | **you approve each one** | runs by itself, after one approval at the start of the run | runs by itself |
| A step it cannot confirm | asks you | asks you | stops and reports |

New missions use Operator unless you change the default. Kheira asks you to confirm when you switch to a mode with fewer checks.

**An approval waits 15 minutes.** No answer counts as no: nothing is done, and the chat says it ran out of time. You can press the
button, or type *approve* or *deny*.

**What it asks in every mode**

- *Tabs shared through the add-on*: before it pays, deletes, sends, accepts terms or submits a form it does not know.
- *Terminal commands*: always.

**What it does not ask**

> **Windows programs: Kheira does not ask before it saves, sends, buys or deletes, in any mode.** That is the owner's choice
> (22 December 2026). In Apprentice you approve the step, but not the clicks inside it. A request typed in the chat, outside a
> mission, runs straight away. Say clearly what it must not touch.

## 6. Stop and resume

- **Stop** acts at once. With a mission selected it stops that mission, and the others keep running.
- **Stop everything too** stops every machine and refuses new work until you resume.
- After a stop: **Resume**, **Cancel mission** (ends it) or **Lift stop only** (work may start again, but the mission stays stopped).
- Stop on a minion's own page stops only that machine.
- If a machine cannot be reached, run `trellisd ctl stop --clear` on it as administrator to clear its stop.

Stop does not undo what was already done.

## 7. Apps and the canvas

*Showing* above the canvas picks what you look at: an open app, the plan, the tasks or the terminal. An app opens in one of three ways:

1. **Your own browser** through the add-on, with your sign-ins.
2. **Kheira's own browser**: separate, not signed in to anything of yours.
3. **A Windows program** on that machine's desktop.

A standard install may ask you to allow a new website the first time. An install set to
[open mode](prototype-open-mode.md) does not.

**Take over** lets you use the app in the canvas yourself; the agent waits. Press **Hand back** when done. You can leave it a note.

## 8. The browser add-on

Works in Chrome and Edge ([how to install it](INSTALL.md#5-the-browser-add-on)). Its side panel has a chat, the attached tabs and Learn.

- Press **Attach this tab** to share a tab and **Detach this tab** to stop. Other tabs stay private.
- While a tab is attached the browser shows a bar saying it is being debugged. That is normal. Closing the bar disconnects the tab.
- After a browser restart or an update the add-on reconnects by itself, usually within three minutes. If the tab is missing, attach it again.
- Kheira's page tells you when the add-on is older than Kheira.

## 9. Windows programs

Ask for the program by name: *"open the berth planner and ..."*. Kheira reads the window, then clicks and types. Some programs accept only
the real mouse and keyboard, so **you may see the pointer move**. It holds back while you are typing. You must be signed in to
Windows on that machine with the screen unlocked.

It never touches:

- command windows and system tools
- programs running as administrator, and Windows' administrator prompt
- password fields
- its own pages
- and it never closes a window it did not open

## 10. Skills: teaching Kheira

1. Open the app and say *"watch me do 'export the shift report'"*, or press **Watch/Learn** in the add-on.
2. Do the task once. Passwords are never saved.
3. Say *"stop learning"*. In the review card choose what to keep.

Kheira tests a new skill and uses it when a job fits. *"Show my skills"* lists them with their health. There you can run, rename,
try again or delete one, on this machine or on every machine. Kheira also saves skills and lessons from its own work.

## 11. Memory

Kheira remembers facts, your preferences and lessons from past missions. To change something, just say it: *"remember that shift
reports go to the duty manager's folder"* or *"forget item 12"*. *"What do you remember about Line 3?"* searches it. Do not put passwords in the chat.

## 12. Terminal

Choose *Terminal* under *Showing*. It lists what the agents ran. You can type a command for any machine that is online:
**every command waits for your approval**, and is recorded with its result code.

## 13. Talk

Press **Talk** and speak in English or Chinese once it says *Listening*. Answers are read aloud. Start speaking to interrupt it. *Mute mic*
pauses it. Speech is turned into text on your own machine and no sound is stored. No Talk button means the voice files are
not installed on that machine ([how](INSTALL.md#6-talk-voice-optional)). More in [voice.md](voice.md).

## 14. Machines

**Settings, Team** lists the machines, adds new ones and links to each machine's own page.

A minion's page looks like the main one, for that machine only. *This machine* is its own chat. Below it are the missions
the overlord sent there, with every step as it comes in. The mode is shown there but changed on the overlord.

A joined machine cannot yet be removed from the page. As administrator on the main machine:

```powershell
& 'C:\Program Files\Trellis\bin\trellisd.exe' node list
& 'C:\Program Files\Trellis\bin\trellisd.exe' node revoke <id>
```

## 15. Assistant and model

**Settings, Owner and AI**: the assistant's name, the provider, the model, how hard it thinks (*Reasoning effort*), and the key.

- Leave the key empty to keep the stored one. Keys go into the machine's vault and are never shown again.
- The model applies to every agent on that machine except the small background helper. Each machine has its own setting.
- Kheira does not switch models by itself. If the chosen one fails, it says so.
- *Claude Code (subscription)* uses your Claude plan and needs *Sign in to Claude* on this page.
- Every model gets desktop control, but it helps only if the model can read pictures.
- *Isolation* gives each agent its own locked account, where it is installed.

## 16. Plan, findings, audit and rules

**Settings, Plan & alerts** opens four lists:

- **Plan**: the steps and where they stand.
- **Findings**: what the agents noticed.
- **Audit**: what was done, by whom and when. Export it as CSV or JSON.
- **Rules**: what agents may read, run and reach. Save a draft, check it, then publish to every machine. An older version can be
  published again.

## 17. Extra tools (MCP)

You can connect outside tool servers. Create `mcp.toml` in the agent settings folder (`C:\ProgramData\Trellis\auxconf`, on Linux
`/etc/trellis/auxiliary`, or `/etc/trellis/aux` until 1.4.7) and restart the agents:

```toml
[servers.docs]
url = "https://docs.example.com/mcp"

[servers.git]
command = "uvx"
args = ["mcp-server-git"]
```

A server gets whatever access you give it, so add only ones you trust.

## 18. Known limits

As of 25 December 2026:

- **A group on a local network (without Tailscale)** is new in 1.5.0 and has not been tried on real computers or phones yet. It takes
  Windows machines only, and the browser add-on cannot sign in to it. After the main machine gets a new name, or the network a new
  range, the certificate has to be made again by hand. See [On a local network](INSTALL-WINDOWS.md#8-on-a-local-network-without-tailscale).
- **A Windows machine updated from the main machine** keeps its old folder name `aux` until the installer is run on it once. It works
  either way.
- **Google Earth and Blender**: their picture area comes out blank to Kheira, so it cannot work in it.
- **Bitdefender** may quarantine Kheira's desktop-control helper. Desktop control then stops until you restore the file and add an exclusion.
- **Check on a web page.** The mission check may say a page does not show something the agent did read there. The report then says the work was
  not fully checked. Look at the page yourself.
- **After a machine drops out**, a planned mission goes on from the step it was on. Work started from the chat is sent again from step 1; the agent
  is told to look first and do only what is missing.
- **Kheira's own browser and the main chat.** In 1.3.1 the Overlord chat could not work in a page opened in Kheira's own browser. A fix is
  not confirmed, so open the site in your own browser through the add-on.
- **Talk**: hearing its own voice was fixed, but the full test of that fix is unfinished.
- **Alerts** appear on the page only. There are no Telegram or e-mail messages yet.
- **Phones**: the page is made for a computer screen.
