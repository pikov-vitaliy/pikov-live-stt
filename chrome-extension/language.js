// Modified in 2026 by Vitaly Pikov for Pikov LiveSTT; based on WhisperLiveKit.
/**
 * The interface is written in English and looked up here for Russian.
 *
 * Background scripts always speak English. The side panel translates what they
 * send when it shows it, so a message needs no language of its own.
 */

const RUSSIAN = {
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
    "Access was already granted. You can close this tab.":
        "Доступ уже был разрешён ранее. Вкладку можно закрыть.",
    "Save and check":
        "Сохранить и проверить",
    "Checking…":
        "Проверяю…",
    "Saved. Pikov LiveSTT {0} answers. You can press Record.":
        "Сохранено. Pikov LiveSTT {0} отвечает. Можно нажимать «Начать запись».",
    "Saved. The key is missing: copy it from the settings of Pikov LiveSTT on the other computer.":
        "Сохранено. Не хватает ключа: скопируйте его из настроек Pikov LiveSTT на другом компьютере.",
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
    "Clear selection":
        "Снять выделение",
    "Disconnect file":
        "Отключить файл",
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
    "Could not start transcription.":
        "Не удалось запустить транскрипцию.",
    "Could not write to the file: {0}":
        "Запись в файл не удалась: {0}",
    "Delete permanently":
        "Удалить навсегда",
    "Dialogue":
        "Диалог – сплошной текст",
    "Error: {0}":
        "Ошибка: {0}",
    "Export":
        "Экспорт стенограммы",
    "Format":
        "Формат",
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
    "Make the transcript text larger":
        "Увеличить размер текста стенограммы",
    "Make the transcript text smaller":
        "Уменьшить размер текста стенограммы",
    "Meeting transcript":
        "Стенограмма видеоконференции",
    "Microphone":
        "Микрофон",
    "No completed lines yet.":
        "Финализированных реплик пока нет.",
    "No file is chosen for live saving.":
        "Файл для живой записи не выбран.",
    "Open here":
        "Открыть её здесь",
    "Open the conference in a browser tab before starting transcription.":
        "Сначала откройте встречу во вкладке браузера.",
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
    "Ready. Press Record to record this tab.":
        "Готово. Чтобы записать эту вкладку, нажмите «Начать запись».",
    "Chrome has not opened this tab to the extension yet. Click the Pikov LiveSTT icon on the tab, then press Record. Chrome’s own pages cannot be recorded.":
        "Chrome ещё не открыл расширению эту вкладку. Щёлкните на ней по значку Pikov LiveSTT, затем нажмите «Начать запись». Служебные страницы самого Chrome записать нельзя.",
    "Record my microphone":
        "Записывать мой микрофон",
    "Recording resumed.":
        "Запись продолжена.",
    "Recording: {0}":
        "Записываю: {0}",
    "live file":
        "живой файл",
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
    "The recording was interrupted, or you moved on to another tab. Open the transcript to read it and save it as":
        "Запись прервалась, или вы перешли к другой вкладке. Откройте стенограмму, чтобы прочитать и сохранить в",
    "The microphone is not recorded. Only the other participants will be in the transcript.":
        "Микрофон не записывается – в стенограмму попадут только участники.",
    "The microphone is on only during a recording and is released when you stop. You can turn it off in the side panel at any time.":
        "Микрофон включается только на время захвата и отпускается, когда вы завершаете запись. Отключить его можно в боковой панели в любой момент.",
    "The microphone is recorded together with the tab.":
        "Микрофон записывается вместе со звуком вкладки.",
    "An earlier transcript is available":
        "Есть стенограмма прошлой встречи",
    "There is no permission to write to the chosen file.":
        "Нет разрешения на запись в выбранный файл.",
    "There is no text to copy.":
        "Нет текста для копирования.",
    "There is no text to export.":
        "Нет текста для экспорта.",
    "This browser cannot write to a chosen file.":
        "Этот браузер не поддерживает запись в выбранный файл.",
    "This meeting’s file is closed. Choose a file again for the next one.":
        "Файл этой встречи отвязан. Для новой записи выберите файл заново.",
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
    "Transcript of an earlier meeting":
        "Стенограмма прошлой встречи",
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
    "{0} is saved in the browser’s downloads folder.":
        "Файл {0} сохранён в папку загрузок браузера.",
    "{0}, {1}. Lines: {2}.":
        "{0}, {1}. Реплик: {2}.",
    "New lines":
        "Новые реплики",
    "Record":
        "Начать запись",
    "Pause":
        "Пауза",
    "Finish":
        "Завершить",
    "Resume":
        "Продолжить",
    "Theme":
        "Тема",
    "Clear screen":
        "Очистить экран",
    "Connecting to Pikov LiveSTT…":
        "Подключаюсь к Pikov LiveSTT…",
    "Recording the tab. Pikov LiveSTT writes the text.":
        "Идёт запись вкладки. Текст пишет Pikov LiveSTT.",
    "Handing the last of the sound over…":
        "Передаю последний звук…",
    "The recording is complete. Pikov LiveSTT is making the final text…":
        "Запись завершена. Pikov LiveSTT готовит чистовой текст…",
    "The final text is ready. The recording is in the library of Pikov LiveSTT.":
        "Чистовой текст готов. Запись – в библиотеке Pikov LiveSTT.",
    "Pikov LiveSTT does not answer. Start the program and try again.":
        "Pikov LiveSTT не отвечает. Запустите программу и попробуйте ещё раз.",
    "Pikov LiveSTT does not answer. The sound waits here for up to 30 seconds.":
        "Pikov LiveSTT не отвечает. Звук ждёт здесь до 30 секунд.",
    "Pikov LiveSTT is already recording. Finish that recording first.":
        "Pikov LiveSTT уже ведёт запись. Сначала завершите её.",
    "Pikov LiveSTT was started again. What was recorded before is in its library.":
        "Pikov LiveSTT запущен заново. Записанное раньше – в его библиотеке.",
    "The final text could not be read. Look for the recording in the library of Pikov LiveSTT.":
        "Чистовой текст не читается. Запись ищите в библиотеке Pikov LiveSTT.",
    "Some of the sound is missing: the browser could not keep up. Close the programs you do not need.":
        "Часть звука пропала: браузер не успевает. Закройте лишние программы.",
    "The browser hands over no sound of the tab. Finish and start again.":
        "Браузер не передаёт звук вкладки. Завершите запись и начните снова.",
    "The microphone was disconnected.":
        "Микрофон отключился.",
    "The program was closed. It makes the final text after its next start.":
        "Программа закрыта. Чистовой текст она сделает после следующего запуска.",
    "The program could not make the final text.":
        "Программа не смогла сделать чистовой текст.",
    "The meeting was deleted in the program.":
        "Встречу удалили в программе.",
    "This extension is older than the program. Press the round arrow on its card on chrome://extensions.":
        "Расширение старее программы. Нажмите круглую стрелку на его карточке на странице chrome://extensions.",
    "This program is older than the extension. Update Pikov LiveSTT.":
        "Программа старее расширения. Обновите Pikov LiveSTT.",
    "Enter an address such as http://127.0.0.1:47610.":
        "Укажите адрес вида http://127.0.0.1:47610.",
    "Chrome was not allowed to reach that address.":
        "Chrome не получил разрешения обращаться по этому адресу.",
    "Key":
        "Ключ",
    "The key does not match. Copy it from the settings of Pikov LiveSTT.":
        "Ключ не подходит. Скопируйте его из настроек Pikov LiveSTT.",
    "The address and the key are in the settings of Pikov LiveSTT on the other computer. The sound travels there without encryption, so use this in a network you trust.":
        "Адрес и ключ показаны в настройках Pikov LiveSTT на том компьютере. Звук идёт туда без шифрования, поэтому включайте это только в сети, которой доверяете.",
    "There is no live text: {0}":
        "Живого текста нет: {0}",
    "The live text is off in the settings of Pikov LiveSTT. The final text appears after Finish.":
        "Живой текст выключен в настройках Pikov LiveSTT. Чистовой появится после «Завершить».",
    "The sound of the computer is off in Pikov LiveSTT. Only the microphone is recorded.":
        "В Pikov LiveSTT выключен звук компьютера. Записывается только микрофон.",
    "No sound has come from the tab yet. Make sure it is playing.":
        "Из вкладки пока не пришло звука. Проверьте, что в ней что-то играет.",
    "The first words appear a few seconds after someone starts speaking.":
        "Первые слова появятся через несколько секунд после начала речи.",
    "Access has to be granted once. Opening the request page.":
        "Нужно один раз разрешить доступ – открываю страницу запроса.",
    "Address of Pikov LiveSTT":
        "Адрес Pikov LiveSTT",
    "The program has to be running. It keeps the sound and the text of every recording in its library. A change of the address applies to the next meeting.":
        "Программа должна быть запущена. Звук и текст каждой записи она хранит в своей библиотеке. Новый адрес действует со следующей встречи.",
    "Me":
        "Я",
    "Unknown speaker":
        "Спикер не определён",
    "Final text":
        "Чистовой текст",
    "Draft: Pikov LiveSTT has not made the final text yet":
        "Черновик: Pikov LiveSTT ещё не сделал чистовой текст",
    "> The program may still change this part.":
        "> Этот фрагмент программа ещё может изменить.",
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
