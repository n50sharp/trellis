# Kheira quick guide

The basics, for an operations team whose Kheira is already installed. Everything else is in the [manual](MANUAL.md).
The ships, flights, programs and addresses in the examples are made up. Use the names from your own software.

## 1. Open it

Go to your Kheira address (`https://<main machine>.<your tailnet>.ts.net:4443/mission/`) on a computer signed in to your
Tailscale account. You see the **Operation** page: the **canvas** on the left shows what the agent sees, and the **Agent Chat**
is on the right.

## 2. Ask for something

Type in the chat as you would to a person:

- *"Open the berth planner and tell me which berths are free tonight."*
- *"Open https://gates.example.com and list the flights that have no gate."*

Start with questions like these, which only read. Ask for changes once you have seen it find the right screen.

The agent does the steps, shows them, and tells you the result.

## 3. Let it work in your own browser tab

Use this for sites where you are signed in. Open **Settings** (the gear), **Connect my browser...** and follow the steps once. Then open the
tab, press **Attach this tab** in the add-on, and ask. Only attached tabs are shared.

## 4. Give it a bigger job: a mission

1. Pick **New mission** in the mission list at the top.
2. Write the objective in one clear sentence. Say which app or address to use and what the finished result looks like:
   *"In the stock system at https://stock.example.com, find the parts below their minimum level and give me a table with
   part, stock and minimum."*
3. Read the plan in the chat. Press **Approve**, or **Change** and say what should be different.
4. Follow it in the chat. A chip at the top tells you when a mission is waiting for you.

## 5. Choose how much it asks you

| Mode | What happens |
|---|---|
| **Apprentice** | Every run needs your approval |
| **Operator** | You approve the plan, then answer the odd question |
| **Supervisor** | It runs by itself after one approval and reports back |

Start with Apprentice for a new kind of job. **In Windows programs Kheira does not ask before it saves, sends, buys or
deletes, in any mode**, so say clearly what it must not touch.

## 6. Stop it

- The **Stop** button stops the mission you are looking at. *Stop everything too* stops all machines.
- `/stop` in the chat ends what the agent is doing right now.

## 7. Teach it

Say *"watch me do 'shift handover report'"*, do the task once in the app, then say *"stop learning"* and keep what it saved. Kheira can
repeat it later. *"Show my skills"* lists what it knows.

## Handy words

| Say | To |
|---|---|
| `new chat` | start fresh |
| `/steer use berth 8, not berth 7` | add a hint while it works |
| `/btw what have you found so far?` | ask on the side without disturbing it |
| `show the plan` | see the steps |
| `what do you remember about berth 8` | search its memory |
| `hide the steps` | keep the chat short |

## When it goes wrong

1. Read its last message. It normally says what stopped it.
2. Say what you see and what you wanted. It can look again and carry on.
3. If it seems stuck: `/stop`, then `new chat`.
4. If the page itself misbehaves: **Settings**, **Restart agents**.
