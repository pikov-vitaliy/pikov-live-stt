// Modified in 2026 by Vitaly Pikov for Pikov LiveSTT; based on WhisperLiveKit.
import { setLanguage, t, translatePage } from "./language.js";
import { themeAt } from "./theme.js";

/**
 * Obtains the microphone grant for this extension's origin.
 *
 * The capture itself runs in an offscreen document, which can call
 * getUserMedia but cannot show the permission prompt — it has no UI surface.
 * This page exists purely to put that prompt in front of the user once; the
 * grant then applies to the whole extension origin.
 */

const stateElement = document.getElementById("state");
const requestButton = document.getElementById("request");

function say(text) {
    stateElement.textContent = text;
}

async function alreadyGranted() {
    try {
        const status = await navigator.permissions?.query?.({ name: "microphone" });
        return status?.state === "granted";
    } catch {
        return false;
    }
}

async function requestMicrophone() {
    requestButton.disabled = true;
    say(t("Waiting for your answer in the browser prompt…"));

    try {
        const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
        // The grant is what we came for; holding the device open would keep the
        // recording indicator lit for no reason.
        stream.getTracks().forEach((track) => track.stop());

        // The recording it was asked for takes it at once, unless the user has
        // changed their mind while the prompt was open.
        const { recordMicrophone } = await chrome.storage.local.get({ recordMicrophone: false });
        const sessionId = new URLSearchParams(location.search).get("for");
        if (recordMicrophone && sessionId) {
            void chrome.runtime.sendMessage({ target: "offscreen", type: "microphone", on: true, sessionId }).catch(() => {});
        }

        say(t("Access granted. You can close this tab."));
        setTimeout(() => window.close(), 1200);
    } catch (error) {
        requestButton.disabled = false;
        const denied = error?.name === "NotAllowedError";
        say(denied
            ? t("Access denied. Your own words will not be in the transcript. Click the button again if you change your mind.")
            : t("Could not get access: {0}", error?.message || error));
    }
}

requestButton.addEventListener("click", () => { void requestMicrophone(); });

void (async () => {
    const { language, theme } = await chrome.storage.local.get({ language: "en", theme: null });
    setLanguage(language);
    document.documentElement.dataset.theme = themeAt(theme);
    translatePage(document);
    if (await alreadyGranted()) {
        say(t("Access was already granted. You can close this tab."));
        setTimeout(() => window.close(), 1200);
        return;
    }
    // Chrome shows the prompt without a click here because the page was opened
    // by an explicit user action in the panel; the button is the fallback.
    void requestMicrophone();
})();
