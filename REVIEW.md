# Review guide

Start the answer with the number of findings by level. No findings is a valid answer.

**Important** here means: sound or text of a meeting is lost, damaged, deleted without a command, attributed to the wrong meeting, or sent off the computer; an incomplete result is presented as complete; the usual path fails.

**Nit** at most: wording, naming, style, speed without a measurement. No more than five.

**Pre-existing**: report separately, including everything inherited from upstream WhisperLiveKit.

Always check:

- what happens to audio already on disk when this code fails halfway;
- two requests at the same time for one meeting;
- an unplugged device, a full disk, a killed recognition process;
- that a test would fail if the function returned silence, an empty list or the previous result.

Do not report: formatting and lints covered by the commands in `DEVELOPMENT.md`, the absence of an installer, requests to add access control to the window, which serves only its own user on 127.0.0.1. The door for the extension in `desktop/src/tab.rs` is different: a request that gets in without the right origin, or from the network without the key, is a blocking finding.

Evidence is `file:line` and the condition under which it goes wrong, not a guess from a name.
