// Modified in 2026 by Vitaly Pikov for Pikov LiveSTT; based on WhisperLiveKit.

/** The rate at which the program stores sound. The browser converts to it. */
const RATE = 16_000;
const ANSWER_TIMEOUT_MS = 1_000;
const LATENCY_SECONDS = 0.1;

/**
 * Play the tab as before and hand its sound over in pieces. The microphone goes
 * beside it and never to the speakers: the user must not hear themselves.
 */
export async function createSoundInput(tabStream, onSound) {
    const playing = new AudioContext();
    // Without speakers of its own: a context that plays stands still whenever they do,
    // and the sound of that time would be missing from the recording. It then runs on a
    // timer, which comes late on a busy computer. With the usual 10 ms at a time a third
    // of the sound was lost there; with this much at a time, none.
    const heard = new AudioContext({ sampleRate: RATE, latencyHint: LATENCY_SECONDS, sinkId: { type: "none" } });
    const close = async () => {
        await Promise.all([playing, heard].map((context) => (context.state === "closed" ? null : context.close())));
    };
    try {
        playing.createMediaStreamSource(tabStream).connect(playing.destination);
        await heard.audioWorklet.addModule("sound-worklet.js");
        const pieces = new AudioWorkletNode(heard, "sound", {
            numberOfInputs: 2,
            numberOfOutputs: 1,
            outputChannelCount: [1],
            // Stereo becomes one channel.
            channelCount: 1,
            channelCountMode: "explicit",
            channelInterpretation: "speakers",
        });
        heard.createMediaStreamSource(tabStream).connect(pieces, 0, 0);
        // Its output is silence. Without a listener the browser would not run it.
        pieces.connect(heard.destination);

        let microphone = null;
        let asked = 0;
        const waiting = new Map();
        pieces.port.onmessage = ({ data }) => {
            if (data.answer) {
                waiting.get(data.answer)?.(true);
                waiting.delete(data.answer);
            } else {
                onSound(data);
            }
        };
        const ask = (on) => {
            asked += 1;
            const number = asked;
            return new Promise((resolve) => {
                waiting.set(number, resolve);
                pieces.port.postMessage({ on, number });
                setTimeout(() => resolve(false), ANSWER_TIMEOUT_MS);
            });
        };
        return {
            /** Start or stop. Resolves after the last piece has been handed over; false if it was not. */
            run: (on) => ask(on),
            /** Hand over what there is so far and go on as before. */
            flush: () => ask(),
            setMicrophone(stream) {
                microphone?.disconnect();
                microphone = stream ? heard.createMediaStreamSource(stream) : null;
                microphone?.connect(pieces, 0, 1);
            },
            close,
        };
    } catch (error) {
        await close();
        throw error;
    }
}
