# Voice in Agent Chat

You can talk to the agent instead of typing, and hear replies spoken aloud.

## Turning Talk on

1. Open **Agent Chat**.
2. Click **Talk**.
3. When the status says **Listening**, speak normally. There is no push-to-talk button.
4. Click the button again to stop talking and end the voice session.

While Talk is active, the status beside the button shows what is happening:

- **Listening** — waiting for you to speak.
- **Thinking** — turning your speech into text and waiting for the agent's reply.
- **Speaking** — reading the agent's reply aloud.
- **Muted** — microphone listening is paused.

## Microphone permission

The first time you click **Talk**, your browser asks for permission to use your microphone. Allow it so Agent Chat can hear you.

If you block or deny microphone access, Talk turns off and shows a permission error. To fix it, allow microphone access for the site in your browser settings and click **Talk** again.

## Talk does nothing

If you click **Talk** and nothing appears in chat, check the status text next to the button:

- **Starting voice...** — the browser is loading the voice files and starting the speech engine. Wait until it changes to **Listening** before speaking.
- **Listening** — the microphone is open and waiting for speech.
- **Hearing you** — your speech is being detected.
- **Thinking** — your speech is being turned into text and sent to the agent.

If it stays on **Listening** and never changes to **Hearing you**:

1. **Check the browser lock icon** in the address bar and make sure **Microphone** is set to **Allow**.
2. **Check your Windows input level** in **Settings → Sound → Input**. Speak normally and confirm the input level bar moves. If it does not move, pick the right microphone or unmute it.

What each message means:

- `No sound from the microphone. Check the input device.` — Talk is on, but the microphone stream has been silent for 8 seconds. Check the selected input device or mute switch.
- `Voice did not start on this machine. Try again.` — the speech engine did not answer within 20 seconds. Click **Talk** again.

## English and Chinese

You can speak in English or Chinese. The local speech-to-text model understands both automatically.

The agent's spoken replies use your browser's built-in voice (`speechSynthesis`):

- It picks an English or Chinese voice matching the language of the reply.
- It speaks sentence by sentence as the reply arrives.
- If your browser has no voice installed for that language, Agent Chat shows the reply as text only and tells you once.

## Interrupting

You do not have to wait for the agent to finish speaking:

- Just start talking. Once you speak for about a quarter of a second (so brief background noise or speaker echo is ignored), the browser stops speaking immediately, cancels the rest of the spoken reply, and listens to you.
- Clicking **Talk** to end the session also stops any spoken reply right away.

## Mute

While Talk is on, click **Mute mic** to pause listening without ending the session. The status changes to **Muted**. Click **Unmute mic** when you want the agent to listen again.

## When the voice pack is missing

If the voice files are not installed on the machine whose page you opened, Talk cannot start and shows:

`voice pack not installed on <machine>`

Typed chat continues to work as usual.

## Privacy

- Audio never leaves the machine whose page you opened.
- Nothing is recorded or saved as audio.
- Voice detection runs in your browser, and speech-to-text runs locally on that machine.
- Only the recognized text is sent to chat and saved in chat history, the same as text you type.

## Talk in the add-on side panel

The Kheira browser add-on has the same Talk, in its side panel.

1. Open the side panel and connect it to a machine.
2. Click **Talk**, next to **Send** under the message box.
3. When it says **Listening**, speak normally. What you say is sent to chat, and the answer is read aloud. Answers to typed messages stay silent.

The words under the message box are the same as in Agent Chat: **Starting voice...**, **Listening**, **Hearing you**, **Thinking**, **Speaking**, **Muted**, and errors in red. While Talk is on, the microphone button next to **Talk** mutes and unmutes.

Talk stops when you click **Talk** again, open **Learn**, start a **New chat**, close or hide the side panel, or the add-on loses its connection.

### Allowing the microphone

The browser allows the microphone for the add-on once. Some browsers do not show that question inside a side panel, so the first time you click **Talk** a tab opens:

1. The side panel says `Allow the microphone in the tab that just opened.`
2. In that tab, click **Allow microphone** and allow it when the browser asks. The microphone is switched off again at once.
3. Go back to the side panel. Talk starts by itself.

If nothing is allowed within a minute, the side panel says `The microphone is not allowed for the Kheira add-on. Click Talk to try again.` If you blocked it earlier, the browser will not ask again: click **Open microphone settings** in that tab and allow it there.

### When there is no Talk button

Talk only shows when it can work. It is hidden when:

- the add-on is not connected to a machine
- this add-on build has no voice files
- the voice pack is not installed on the connected machine

The speech detection files come inside the add-on. Speech-to-text still runs on the connected machine: your audio goes to that machine and nowhere else.

## How the orchestrator installs the voice pack

The orchestrator builds a single archive of the pinned voice files (verified by file size and SHA-256) and unpacks it onto each machine:

1. Build the archive from the repo root:

   ```bash
   scripts/voice-pack.sh voice-pack.tar.gz
   ```

   (You can pass an optional second argument for a mirror base URL.)

2. Unpack it into the machine's voice folder (`TRELLIS_VOICE_DIR`, or `<aux state dir>/voice`, which defaults to `/var/lib/trellis/auxiliary/state/voice` on Linux and `%ProgramData%\Trellis\auxstate\voice` on Windows; until 1.4.7: `/var/lib/trellis/aux/state/voice` and `%ProgramData%\Trellis\aux\state\voice`):

   ```bash
   tar -xzf voice-pack.tar.gz -C <voice-folder>
   ```

The pack includes the browser voice-detection files (`vad-web`, `Silero VAD`, `onnxruntime-web`), the local speech-to-text model (`SenseVoiceSmall`), and the `sherpa-onnx` runtime; spoken replies use your browser's built-in voice, so the pack carries no speaking model.
