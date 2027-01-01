// Modified in 2026 by Vitaly Pikov for Pikov LiveSTT; based on WhisperLiveKit.
/**
 * The interface is written in English and looked up here for Russian.
 *
 * Background scripts always speak English. The side panel translates what they
 * send when it shows it, so a message needs no language of its own.
 */

const RUSSIAN = {
    " It will be recorded together with the tab.":
        " Он будет записан вместе со звуком вкладки.",
    " The first words appear a few seconds after someone starts speaking.":
        " Первые слова появляются через несколько секунд после начала речи.",
    " This recording is already running without it. It will be used from the next one.":
        " Текущая запись уже идёт без него – он подключится со следующего запуска захвата.",
    " Usually this means the tab is silent or the sound is playing somewhere else.":
        " Обычно это значит, что вкладка молчит или звук идёт мимо неё.",
    "## Text":
        "## Текст",
    "## Unconfirmed text":
        "## Нефинализированный фрагмент",
    "- Ended: {0}":
        "- Завершено: {0}",
    "- Exported: {0}":
        "- Экспортировано: {0}",
    "- Lines: {0}":
        "- Реплик: {0}",
    "- Source: browser tab audio":
        "- Источник: аудио вкладки браузера",
    "- Started (UTC): {0}":
        "- Начато (UTC): {0}",
    "- Started: {0}":
        "- Начато: {0}",
    "- Status: {0}":
        "- Статус: {0}",
    "> The server may still change this part.":
        "> Этот фрагмент может измениться после обработки сервером.",
    "> Transcribed automatically. Check the text and the speakers before you share it.":
        "> Автоматическая транскрипция. Перед распространением проверьте текст и атрибуцию спикеров.",
    "A finished transcript is available. Save the .md.":
        "Доступна завершённая стенограмма. Сохраните .md.",
    "A recording is running. Stop it first, or its transcript would be replaced.":
        "Сейчас идёт запись. Сначала остановите её, иначе текущая стенограмма будет заменена.",
    "Access denied. Your own words will not be in the transcript. Click the button again if you change your mind.":
        "Доступ отклонён. Без него ваши реплики в стенограмму не попадут – нажмите кнопку ещё раз, если передумали.",
    "Access granted. You can close this tab.":
        "Доступ разрешён. Вкладку можно закрыть.",
    "Access has to be granted once. Opening the request page.{0}":
        "Нужно один раз разрешить доступ – открываю страницу запроса.{0}",
    "Access was already granted. You can close this tab.":
        "Доступ уже был разрешён ранее. Вкладку можно закрыть.",
    "Address saved for the next meeting.":
        "Адрес сохранён для следующей встречи.",
    "Allow access":
        "Разрешить доступ",
    "Allow access to the microphone":
        "Разрешите доступ к микрофону",
    "An export contains every line of the session, not only the visible ones. Clipboard history or sync in your system may keep what you copy.":
        "Экспорт содержит все реплики этой сессии, а не только видимые. Буфер обмена может сохраняться программами истории или синхронизации ОС.",
    "An unfinished transcript is available. Save the .md.":
        "Доступна незавершённая стенограмма. Сохраните .md.",
    "Background task “{0}” failed: {1}":
        "Фоновая операция «{0}» не удалась: {1}",
    "Capturing conference tab audio…":
        "Подключаю звук вкладки…",
    "Clear selection":
        "Снять выделение",
    "Disconnect file":
        "Отключить файл",
    "Completed by the server":
        "Финализировано сервером",
    "Connected, but no audio has come from the tab yet. Make sure the tab is actually playing sound.":
        "Соединение есть, но аудио из вкладки ещё не пошло. Убедитесь, что во вкладке действительно играет звук.",
    "Connected. Waiting for the transcription server…":
        "Соединение есть. Жду сервер распознавания…",
    "Connecting…":
        "Подключение к сессии…",
    "Copy":
        "Копировать",
    "Copy all":
        "Копировать всё",
    "Copy selected":
        "Копировать выбранное",
    "Copy this line":
        "Копировать реплику",
    "Could not capture conference tab audio.":
        "Не удалось получить звук вкладки.",
    "Could not get access: {0}":
        "Не удалось получить доступ: {0}",
    "Could not keep a copy of the transcript. Save the .md before you start another meeting.":
        "Не удалось временно сохранить стенограмму. Сохраните .md до начала новой встречи.",
    "Could not keep a copy of the transcript: {0}":
        "Не удалось временно сохранить стенограмму: {0}",
    "Could not open the file: {0}":
        "Не удалось подключить файл: {0}",
    "Could not start tab audio recording.":
        "Не удалось начать запись звука вкладки.",
    "Could not start transcription.":
        "Не удалось запустить транскрипцию.",
    "Could not write to the file: {0}":
        "Запись в файл не удалась: {0}",
    "Delete permanently":
        "Удалить навсегда",
    "Dialogue":
        "Диалог – сплошной текст",
    "Enter a local address such as ws://127.0.0.1:8001/asr.":
        "Укажите локальный адрес вида ws://127.0.0.1:8001/asr.",
    "Error: {0}":
        "Ошибка: {0}",
    "Export":
        "Экспорт стенограммы",
    "Finished processing audio.":
        "Звук обработан.",
    "Finished, but the last second of audio may be missing.":
        "Готово, но последняя секунда звука могла не попасть в текст.",
    "Format":
        "Формат",
    "Interim export: the server has not confirmed the end yet":
        "Промежуточный экспорт – сервер ещё не подтвердил финализацию",
    "Larger text":
        "Увеличить текст",
    "Line copied.":
        "Реплика скопирована.",
    "Lines copied: {0}.":
        "Скопировано реплик: {0}.",
    "Lines selected: {0}":
        "Выбрано реплик: {0}",
    "Lines: {0}":
        "Реплик: {0}",
    "Live saving to a file":
        "Живая запись в файл",
    "Live saving to a file is off.":
        "Живая запись в файл отключена.",
    "Live transcript":
        "Живая транскрипция",
    "Local server":
        "Локальный сервер",
    "Make the transcript text larger":
        "Увеличить размер текста стенограммы",
    "Make the transcript text smaller":
        "Уменьшить размер текста стенограммы",
    "Meeting transcript":
        "Стенограмма видеоконференции",
    "Microphone":
        "Микрофон",
    "Microphone access is granted.{0}":
        "Доступ к микрофону есть.{0}",
    "No completed lines yet.":
        "Финализированных реплик пока нет.",
    "No connection to the local server. Check that the container is running and answers on 127.0.0.1:8001.":
        "Нет соединения с локальным сервером. Проверьте, что контейнер запущен и отвечает на 127.0.0.1:8001.",
    "No file is chosen for live saving.":
        "Файл для живой записи не выбран.",
    "Only a":
        "Разрешён только адрес",
    "Open here":
        "Открыть её здесь",
    "Open the conference in a browser tab before starting transcription.":
        "Сначала откройте встречу во вкладке браузера.",
    "Paused. The file is saved up to this point. Resume whenever you are ready.":
        "Пауза. Файл сохранён до этого места; продолжите, когда понадобится.",
    "Paused. The microphone is off. Click Resume to continue.":
        "Пауза. Микрофон отключён, запись возобновится по кнопке «Продолжить».",
    "Permission to write was not granted.":
        "Разрешение на запись не выдано.",
    "Pikov LiveSTT: microphone access":
        "Pikov LiveSTT – доступ к микрофону",
    "Plain text":
        "Простой текст",
    "Ready to transcribe.":
        "Готово к началу транскрипции.",
    "Ready. Click the extension icon in the conference tab to start.":
        "Готово. Нажмите иконку расширения на вкладке встречи.",
    "Ready. Open the meeting tab and click the extension icon.":
        "Готово. Откройте вкладку конференции и нажмите иконку расширения.",
    "Record my microphone":
        "Записывать мой микрофон",
    "Recording resumed.":
        "Запись продолжена.",
    "Recording: {0}":
        "Записываю: {0}",
    "Restarting transcription for another tab.":
        "Перехожу к другой вкладке.",
    "Save .md":
        "Сохранить .md",
    "Saved transcript deleted.":
        "Сохранённая стенограмма удалена.",
    "Screen cleared. Everything is still being saved.":
        "Экран очищен. В файл всё продолжает записываться.",
    "Selected lines":
        "Выбранные реплики",
    "Settings and help":
        "Настройки и справка",
    "Smaller text":
        "Уменьшить текст",
    "Speaker {0}":
        "Спикер {0}",
    "Stopped while waiting for final transcription.":
        "Остановлено: окончательный текст не дождались.",
    "Stopping transcription and processing final audio…":
        "Останавливаю и обрабатываю последний звук…",
    "Text":
        "Текст",
    "Text size: 18 px":
        "Размер текста: 18 px",
    "Text size: {0} px":
        "Размер текста: {0} px",
    "The browser cannot show this prompt from a background document, so it is on this page. The tab closes by itself once access is granted.":
        "Браузер не показывает такой запрос из фонового документа, поэтому он вынесен на эту страницу. После разрешения вкладку можно закрыть – она закроется сама.",
    "The browser does not allow access to the clipboard.":
        "Браузер не предоставляет доступ к буферу обмена.",
    "The extension records the sound of a tab. To have your own words in the transcript too, it needs the microphone. You are asked only once.":
        "Расширение записывает звук вкладки. Чтобы в стенограмму попадали и ваши собственные реплики, нужен доступ к микрофону – он запрашивается один раз.",
    "The file keeps updating even when this panel is closed.":
        "Файл обновляется, даже когда панель закрыта.",
    "The file updates only while this panel is open.":
        "Файл обновляется только пока панель открыта.",
    "The local transcription server connection failed.":
        "Не удалось соединиться с локальным сервером распознавания.",
    "The local transcription server disconnected.":
        "Локальный сервер распознавания отключился.",
    "The local transcription server sent an invalid response.":
        "Локальный сервер распознавания прислал неверный ответ.",
    "The recording was interrupted, for example because the browser closed. Open the transcript to read it and save it as":
        "Встреча прервалась, не дойдя до штатной остановки – например, браузер закрылся. Откройте, чтобы прочитать и сохранить в",
    "The microphone is not recorded. Only the other participants will be in the transcript.":
        "Микрофон не записывается – в стенограмму попадут только участники.",
    "The microphone is on only during a recording and is released when you stop. You can turn it off in the side panel at any time.":
        "Микрофон включается только на время захвата и отпускается, когда вы завершаете запись. Отключить его можно в боковой панели в любой момент.",
    "The microphone is recorded together with the tab.":
        "Микрофон записывается вместе со звуком вкладки.",
    "The transcription server must be a local ws:// endpoint.":
        "Сервер распознавания должен быть локальным адресом ws://.",
    "The transcription server path must be /asr.":
        "Путь сервера распознавания должен быть /asr.",
    "There is an unfinished transcript":
        "Осталась незавершённая стенограмма",
    "There is no permission to write to the chosen file.":
        "Нет разрешения на запись в выбранный файл.",
    "There is no text to copy.":
        "Нет текста для копирования.",
    "There is no text to export.":
        "Нет текста для экспорта.",
    "This browser cannot write to a chosen file.":
        "Этот браузер не поддерживает запись в выбранный файл.",
    "This extension supports the WebM server mode only.":
        "Расширение работает только с режимом сервера WebM.",
    "This meeting’s file is closed. Choose a file again for the next one.":
        "Файл этой встречи отвязан. Для новой записи выберите файл заново.",
    "This recording continues with the microphone. The change applies to the next one.":
        "Текущая запись продолжается с микрофоном – настройка применится со следующего запуска захвата.",
    "Transcribing tab audio locally.":
        "Распознаю звук вкладки на этом компьютере.",
    "Transcribing: {0} chunks sent, {1} updates received.":
        "Идёт распознавание: отправлено {0} фрагментов, получено {1} обновлений.",
    "Transcript copied.":
        "Стенограмма скопирована в буфер обмена.",
    "Transcript restored. Save the .md to keep it.":
        "Стенограмма восстановлена. Сохраните .md, чтобы закрепить результат.",
    "Transcript text size":
        "Размер текста стенограммы",
    "Transcript: {0}":
        "Стенограмма: {0}",
    "Transcription":
        "Управление транскрипцией",
    "Transcription stopped.":
        "Транскрипция остановлена.",
    "Unconfirmed text":
        "Нефинализированный фрагмент",
    "Unfinished transcript of the previous meeting":
        "Незавершённая стенограмма прошлой встречи",
    "Waiting for your answer in the browser prompt…":
        "Ожидаю вашего ответа в окне браузера…",
    "Timestamps":
        "С таймкодами",
    "Write to file…":
        "Писать в файл…",
    "Writing to files is turned off in this browser. In Brave, open brave://flags, find “File System Access API”, ":
        "Запись в файл выключена в браузере. В Brave: откройте brave://flags, найдите «File System Access API», ",
    "Writing to {0}. A .crswap file appears next to it for a moment during each save. That is normal.":
        "Пишу в {0}. Во время записи рядом ненадолго появляется файл .crswap – это нормально.",
    "You can close this panel and transcription goes on. Double-click a line to copy it, Ctrl+click to select it.":
        "Панель можно закрывать: транскрипция продолжится. Двойной клик по реплике копирует её, Ctrl+клик – добавляет к выделению.",
    "_No completed lines yet._":
        "_Финализированных реплик пока нет._",
    "address on localhost is allowed. A change applies to the next meeting.":
        "на localhost. Изменение применяется к следующей встрече.",
    "autosave":
        "автосохранение",
    "date unknown":
        "дата неизвестна",
    "enable it and restart the browser. Or use Save .md, Chrome or Edge.":
        "включите и перезапустите браузер. Либо используйте «Сохранить .md» или Chrome/Edge.",
    "microphone":
        "микрофон",
    "no time":
        "без метки времени",
    "part":
        "фрагмент",
    "transcript":
        "стенограмма",
    "transcript.md":
        "стенограмма.md",
    "untitled meeting":
        "встреча без названия",
    "{0} It begins: “{1}…”":
        "{0} Начало: «{1}…»",
    "{0} chunks sent ({1} KB), but the server hears no speech.":
        "Отправлено {0} фрагментов ({1} КБ), но сервер речи не слышит.",
    "{0} is saved in the browser’s downloads folder.":
        "Файл {0} сохранён в папку загрузок браузера.",
    "{0}, {1}. Lines: {2}.":
        "{0}, {1}. Реплик: {2}.",
    "↓ New lines":
        "↓ Новые реплики",
    "⏸ Pause":
        "⏸ Пауза",
    "⏹ Finish":
        "⏹ Завершить",
    "▶ Resume":
        "▶ Продолжить",
    "🧹 Clear screen":
        "🧹 Очистить экран",
};

let language = "en";

export function setLanguage(value) {
    language = value === "ru" ? "ru" : "en";
}

export function getLanguage() {
    return language;
}

function russian(text) {
    if (Object.hasOwn(RUSSIAN, text)) {
        return RUSSIAN[text];
    }
    // "Could not write to the file: disk full" keeps its untranslated detail.
    const colon = text.indexOf(": ");
    const head = `${text.slice(0, colon)}: {0}`;
    return colon > 0 && Object.hasOwn(RUSSIAN, head)
        ? RUSSIAN[head].replace("{0}", () => text.slice(colon + 2))
        : text;
}

/** `text` in the chosen language with {0}, {1}… replaced by `values`. */
export function t(text, ...values) {
    const source = String(text ?? "");
    const found = language === "ru" ? russian(source) : source;
    return values.length ? found.replace(/\{(\d)\}/g, (_, index) => String(values[index] ?? "")) : found;
}

/** Translate the fixed words of a page. */
export function translatePage(page) {
    if (language !== "ru") {
        return;
    }
    page.documentElement.lang = "ru";
    const walker = page.createTreeWalker(page.documentElement, 4 /* text */);
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
        if (node.parentElement?.closest(".line-text")) {
            continue; // What was said stays as it was said.
        }
        const words = node.data.replace(/\s+/g, " ").trim();
        if (words) {
            const [before, after] = [/^\s/.test(node.data) ? " " : "", /\s$/.test(node.data) ? " " : ""];
            node.data = before + russian(words) + after;
        }
    }
    for (const attribute of ["aria-label", "title"]) {
        for (const element of page.querySelectorAll(`[${attribute}]`)) {
            element.setAttribute(attribute, russian(element.getAttribute(attribute)));
        }
    }
}
