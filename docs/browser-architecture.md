# How the Chrome extension works

For setup and daily use, see [the guide](windows-program.md#the-chrome-extension).

The extension captures the sound of one tab and hands it to the Windows program.
The program treats it as any other recording: it stores the sound, shows the live
text, and transcribes everything again at the end.

## In the browser

The extension uses three Manifest V3 contexts with different lifetimes.

1. The [service worker](../chrome-extension/background.js) opens the side panel
   while the click still counts as a user gesture, makes sure the offscreen
   document exists, and gets a stream ID for the tab. The click itself starts
   nothing: **Record** does.
2. The [offscreen document](../chrome-extension/offscreen.js) owns the recording.
   Closing the panel does not touch it. It closes after the last meeting is complete.
3. The [side panel](../chrome-extension/sidepanel.js) shows a copy of the text and
   the controls.

Every meeting has its own [CaptureSession](../chrome-extension/capture-session.js)
and live file, held by [CaptureMeetings](../chrome-extension/capture-meetings.js).
One tab is recorded at a time. After **Finish** the session stays until the program has
made the final text, and the next recording, of the same tab or another, can begin
meanwhile: as soon as the program has all the sound of the previous one.

The [sound input](../chrome-extension/sound-input.js) plays the tab as before and
feeds an `AudioWorklet` at 16 kHz with two inputs: the tab and the microphone. It
cuts both into pieces of a quarter of a second that cover the same moments. The
microphone is never played.

## Between the browser and the program

The program listens on `127.0.0.1:47610` (`extension_port` in `settings.json`);
[tab.rs](../desktop/src/tab.rs) answers. Only `POST` requests with the origin of this
extension are accepted, so a web page cannot start a recording.

| Request | Does |
|---|---|
| `/hello` | the version of the protocol |
| `/start` | starts a recording and returns its key |
| `/sound` | 16-bit samples of the tab. With `X-Microphone`, as many samples of the microphone follow. `X-From` is the number of samples sent before, `X-At` is the moment when the last one was heard |
| `/alive` | sent every second when there is no sound: during a pause or after the end |
| `/order` | pause, microphone, finish |
| `/text` | the live text, or the final one |

The answers to `/start`, `/sound`, `/alive` and `/order` say where the recording is:
recording, ending, working, ready, failed, or gone if the program was started again.
This is how the extension learns what was clicked in the program. While the recording
runs, they also carry `clock`, the milliseconds since it began, so that the extension
can name moments on the clock of the program.

- A piece that arrives twice is stored once, and a missing piece is an error, so a
  lost answer neither doubles nor shifts the sound.
- Sound and orders share one queue, so a pause in the panel takes effect exactly where
  the user asked for it. A switch in the program counts from its own moment: sound that
  was heard before and arrives later is stored as it was meant then.
  When the program ends the recording, it waits two seconds for the sound on its way.
- The last click counts, in the panel or in the program.
- If the program does not answer, the sound waits in the browser for up to 30 seconds.
  If the browser is silent for 30 seconds, the program ends the recording and says so
  in the meeting.

## From another computer

With `extension_network` the program also listens on all addresses at the next port,
`47611`. There every request must carry the key from `settings.json`. The extension
sends the key only to an address outside the computer, and Chrome asks the user for
permission to reach it. The connection is not encrypted, so the program on
the other computer can switch the microphone off but not on.

## Limits

- One tab at a time, and one recording in the program at a time.
- Chrome does not let an extension capture its own pages or other extensions.
- Echo cancellation is requested, but headphones work better.
- The browser hands over the sound of a tab only after a click on the icon in that tab.
  The click opens the panel and records nothing; **Record** in the panel starts. Going to another
  site in the tab or restarting the browser calls for a new click.
- The recording runs on a clock of its own, not on that of the speakers, so trouble with
  the speakers does not cut it. The session compares the sound it got with the time that
  passed, says in the panel when some is missing, and tells the program how much.
