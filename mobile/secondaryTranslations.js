// A Russian singular ending (for example 21 нота) can still be plural in English.
export function noteCountLabel(language,t,count) {
  let key='{count} нот';
  if (language==='en') {
    if (count===1) key='{count} нота';
  } else {
    const last=count%10, lastTwo=count%100;
    if (lastTwo<11 || lastTwo>14) {
      if (last===1) key='{count} нота';
      else if (last>=2 && last<=4) key='{count} ноты';
    }
  }
  return t(key,{count});
}

export function midiFileMessage(t,message) {
  const bars=/^Максимальная длина проекта — (\d+) такта\.$/.exec(message);
  if (bars) return t('Максимальная длина проекта — {count} такта.',{count:bars[1]});
  const notes=/^Максимум (\d+) (?:MIDI-)?нот\.$/.exec(message);
  if (notes) {
    const key=message.includes('MIDI-')?'Максимум {count} MIDI-нот.':'Максимум {count} нот.';
    return t(key,{count:notes[1]});
  }
  return t(message);
}

export default {
  'Звук дорожки «{part}»':'{part} track audio',
  'Не удалось переключить звук дорожек.':'Could not switch the track mix.',
  'Ударные':'Drums', 'Клавиши':'Keys', 'Бас':'Bass', 'Скрипка':'Violin',
  '{count} нота':'{count} note', '{count} ноты':'{count} notes', '{count} нот':'{count} notes',
  'Следующие два такта':'Next two bars', 'Предыдущие два такта':'Previous two bars',
  'Такт {bar}':'Bar {bar}', '{part}, такт {bar}':'{part}, bar {bar}',
  'Редактировать: {part}':'Edit {part}',
  '{notes}. Открыть редактор с такта {bar}':'{notes}. Open the editor at bar {bar}',
  'Первый такт':'First bar', 'Предыдущий такт':'Previous bar', 'Следующий такт':'Next bar', 'Последний такт':'Last bar',
  'Размер четыре четверти':'Four-four time', 'Нотная сетка':'Note grid',
  'Щелчок добавляет или удаляет ноту. Перетащите ноту, чтобы переместить её. Колесо прокручивает высоту, Shift с колесом — такты. На трекпаде прокручивайте двумя пальцами.':
    'Click to add or delete a note. Drag a note to move it. Scroll to change pitches or Shift-scroll to move through bars. On a trackpad, scroll with two fingers.',
  'Касание пустой клетки добавляет ноту, касание ноты удаляет её. Удерживайте ноту для редактирования или переноса. Перетащите линию для перемотки. Листайте сетку в любом направлении.':
    'Tap an empty cell to add a note or tap a note to delete it. Hold a note to edit or move it. Drag the playhead to seek. Swipe the grid to scroll.',
  'Новая нота':'New note', 'Длина':'Length', 'Длительность {value}':'Note length {value}', 'Сила':'Velocity',
  'Тише':'Decrease velocity', 'Громче':'Increase velocity', 'Сдвинуть':'Move',
  'На {fraction} раньше':'Move earlier by a {fraction} note', 'На {fraction} позже':'Move later by a {fraction} note',
  'На шестнадцатую раньше':'Move a sixteenth note earlier', 'На шестнадцатую позже':'Move a sixteenth note later',
  'Строкой выше':'Move up one row', 'Строкой ниже':'Move down one row',
  'Удалить выбранную ноту':'Delete selected note', 'Удалить ноту':'Delete note',
  '{note} {octave}':'{note}{octave}', '{note}, октава {octave}':'{note}, octave {octave}',
  'До':'C', 'До♯':'C♯', 'Ре':'D', 'Ре♯':'D♯', 'Ми':'E', 'Фа':'F',
  'Фа♯':'F♯', 'Соль':'G', 'Соль♯':'G♯', 'Ля':'A', 'Си♭':'B♭', 'Си':'B',
  'До-диез':'C sharp', 'Ре-диез':'D sharp', 'Фа-диез':'F sharp', 'Соль-диез':'G sharp', 'Си-бемоль':'B flat',
  'Бочка':'Kick', 'Малый':'Snare', 'Хэт закр.':'Closed hat', 'Хэт откр.':'Open hat', 'Хлопок':'Clap',
  'Римшот':'Side stick', 'Крэш':'Crash', 'Райд':'Ride', 'Том низ.':'Low tom', 'Бас-бочка':'Acoustic kick',
  'Малый эл.':'E. snare', 'Том нап.':'Low floor tom', 'Том нап. 2':'High floor tom', 'Пед. хэт':'Pedal hat', 'Том ср.':'Low mid tom',
  'Том выс.':'High mid tom', 'Том верх.':'High tom', 'Чайна':'China', 'Колокол':'Ride bell', 'Бубен':'Tambourine',
  'Сплэш':'Splash', 'Ковбелл':'Cowbell', 'Крэш 2':'Crash 2', 'Вибраслэп':'Vibraslap', 'Райд 2':'Ride 2',
  'Бонго в.':'High bongo', 'Бонго н.':'Low bongo', 'Конга гл.':'Muted conga', 'Конга в.':'High conga', 'Конга н.':'Low conga',
  'Тимбал в.':'High timbale', 'Тимбал н.':'Low timbale', 'Агого в.':'High agogo', 'Агого н.':'Low agogo', 'Кабаса':'Cabasa',
  'Маракас':'Maracas', 'Свист к.':'Short whistle', 'Свист д.':'Long whistle', 'Гуиро к.':'Short güiro', 'Гуиро д.':'Long güiro',
  'Клавес':'Claves', 'Короб. в.':'High block', 'Короб. н.':'Low block', 'Куика гл.':'Muted cuica', 'Куика':'Open cuica',
  'Треуг. гл.':'Muted triangle', 'Треуг.':'Open triangle',
  '{position} из {length}':'{position} of {length}', 'Позиция воспроизведения':'Playback position',
  'Изменение на один такт':'Adjust by one bar', 'На такт вперёд':'Forward one bar', 'На такт назад':'Back one bar',

  'Дорожка {number}':'Track {number}', 'Канал {number}':'Channel {number}', 'Программа {number}':'Program {number}',
  'Пропустить':'Skip', 'Пропущено':'Skipped', 'Выбрать партию':'Choose a part', 'Импорт MIDI':'MIDI import',
  'Проверьте, в какую партию попадёт каждый источник. Источники с одной и той же партией объединятся.':
    'Choose a part for each source. Sources assigned to the same part will be merged.',
  'В файле нет дорожек с нотами.':'This file has no tracks with notes.', 'Без назначения · {count}':'Unassigned · {count}',
  'Пропустить оставшиеся':'Skip unassigned', 'Выберите хотя бы одну партию.':'Choose at least one part.',
  'Отмена':'Cancel', 'Сохранить и открыть':'Save and open', 'Сохраняем…':'Saving…',
  'Поделиться MIDI':'Share MIDI', 'Аккомпанемент':'Accompaniment',
  'Не удалось загрузить библиотеку.':'Couldn’t load the library.', 'MIDI-файлы':'MIDI files',
  'Не удалось завершить операцию.':'Couldn’t complete the operation.',
  'Сохранено в библиотеке — {title}.':'Saved “{title}” to your library.',
  'Выберите MIDI-файл размером до 4 МБ.':'Choose a MIDI file of up to 4 MB.',
  'В этом MIDI-файле нет нот.':'This MIDI file has no notes.',
  'Назначьте хотя бы одну дорожку с нотами.':'Assign at least one track that contains notes.',
  'MIDI сохранён в библиотеке. В редакторе используется начальный темп файла.':
    'MIDI saved to your library. The editor uses the file’s initial tempo.',
  'MIDI сохранён в библиотеке.':'MIDI saved to your library.',
  'Исходный файл недоступен.':'The original file is unavailable.',
  'Название проекта':'Project name', 'Название':'Name', 'Сохранить в библиотеку':'Save to library',
  'Импортировать MIDI':'Import MIDI', 'Моя библиотека':'My library',
  'Здесь появятся сохранённые проекты и импортированные MIDI.':'Your saved projects and imported MIDI files will appear here.',
  'Открыть проект {name}':'Open project {name}', 'Сохранить исходный MIDI, {name}':'Save original MIDI for {name}',
  'Сохранить исходный MIDI':'Save original MIDI', 'Экспорт в Cubase':'Export to Cubase',
  'Темп и все партии с нотами сохранятся в одном MIDI-файле. В Cubase каждый инструмент откроется на своей дорожке.':
    'The MIDI file includes the tempo and all parts with notes. In Cubase, each instrument opens on its own track.',
  'Сохранить MIDI':'Save MIDI', 'Поделиться файлом':'Share file',

  'Введите название от 1 до 80 символов в одну строку.':'Enter a single-line name between 1 and 80 characters.',
  'Неверный идентификатор проекта.':'Invalid project ID.', 'Некорректные параметры проекта.':'Invalid project settings.',
  'Проект содержит некорректную MIDI-ноту.':'The project contains an invalid MIDI note.',
  'Не удалось прочитать исходный MIDI-файл.':'Couldn’t read the original MIDI file.',
  'Сохранённый проект не найден.':'The saved project could not be found.',
  'Не удалось прочитать сохранённый проект.':'Couldn’t read the saved project.',
  'Неподдерживаемый формат сохранённого проекта.':'This saved project format is unsupported.',
  'Недопустимый темп MIDI.':'Invalid MIDI tempo.', 'Некорректная длительность MIDI-проекта.':'Invalid MIDI project length.',
  'Максимальный размер MIDI-файла — 4 МБ.':'The maximum MIDI file size is 4 MB.',
  'Файл не распознан как MIDI.':'This file could not be recognized as MIDI.',
  'Некорректный заголовок MIDI.':'Invalid MIDI header.',
  'Поддерживаются MIDI форматов 0 и 1 с делением PPQ.':'Supported MIDI formats are 0 and 1 with PPQ timing.',
  'MIDI-файл обрывается.':'The MIDI file ends unexpectedly.', 'Некорректная длина MIDI-события.':'Invalid MIDI event length.',
  'Не найдена MIDI-дорожка.':'MIDI track not found.', 'Дорожка MIDI обрывается.':'A MIDI track ends unexpectedly.',
  'Слишком много событий в MIDI-файле.':'The MIDI file contains too many events.',
  'Максимальная длина проекта — {count} такта.':'The maximum project length is {count} bars.',
  'Некорректное событие MIDI.':'Invalid MIDI event.', 'Мета-событие MIDI обрывается.':'A MIDI meta event ends unexpectedly.',
  'Некорректный конец MIDI-дорожки.':'Invalid MIDI end-of-track event.',
  'Неподдерживаемое системное событие MIDI.':'Unsupported MIDI system event.', 'Некорректные данные MIDI.':'Invalid MIDI data.',
  'Максимум {count} MIDI-нот.':'The limit is {count} MIDI notes.', 'В файле нет MIDI-нот.':'This file contains no MIDI notes.',
  'Укажите назначение MIDI-дорожек.':'Choose a part for each MIDI track.',
  'Неизвестная партия для MIDI-дорожки.':'The selected part for this MIDI track is unknown.',

  'Диктовка отменена.':'Dictation canceled.',
  'Для распознавания через OpenAI введите API-ключ.':'Enter your OpenAI API key to transcribe speech.',
  'Чтобы записать голос, разрешите доступ к микрофону.':'Allow microphone access to record your voice.',
  'Для записи откройте приложение и нажмите «Надиктовать».':'Open the app and tap Dictate to record.',
  'Запись прервалась. Нажмите «Надиктовать» ещё раз.':'Recording was interrupted. Tap Dictate to try again.',
  'Не удалось включить микрофон. Проверьте доступ в настройках устройства.':'Couldn’t start the microphone. Check microphone access in device settings.',
  'Запись пуста. Нажмите «Надиктовать» и произнесите промпт.':'The recording is empty. Tap Dictate and speak your prompt.',
  'Речь не распознана. Попробуйте ещё раз.':'No speech was detected. Try again.',
  'Текст добавлен в промпт.':'The transcript was added to your prompt.', 'Не удалось расшифровать запись.':'Couldn’t transcribe the recording.',
  'Надиктовать':'Dictate', 'Расшифровать':'Transcribe', 'Настройки микрофона':'Microphone settings',
  'Откройте настройки устройства и разрешите микрофон.':'Open device settings and allow microphone access.',
  'Идёт запись…':'Recording…', 'Включаю микрофон…':'Starting microphone…', 'Распознаю речь…':'Transcribing…',
  'Кнопка «Расшифровать» отправляет запись в OpenAI по вашему API-ключу.':'Tap Transcribe to send the recording to OpenAI using your API key.',
  'Без API-ключа можно надиктовать текст микрофоном клавиатуры.':'You can also dictate using your keyboard’s microphone without an API key.',
  'Введите личный ключ OpenAI для диктовки.':'Enter your OpenAI API key to use dictation.',
  'Запись не найдена. Попробуйте ещё раз.':'Recording not found. Try again.',
  'Запись пуста. Запишите фразу ещё раз.':'The recording is empty. Record your phrase again.',
  'Запись больше 25 МБ. Запишите более короткую фразу.':'The recording is over 25 MB. Record a shorter phrase.',
  'Истекло время ожидания ответа OpenAI.':'OpenAI took too long to respond.',
  'Не удалось отправить запись. Проверьте подключение к интернету.':'Couldn’t send the recording. Check your internet connection.',
  'OpenAI не смог обработать запись. Запишите фразу ещё раз.':'OpenAI couldn’t process the recording. Record your phrase again.',
  'Модель распознавания недоступна в вашем проекте OpenAI.':'The transcription model is unavailable in your OpenAI project.',
  'Запись слишком велика. Запишите более короткую фразу.':'The recording is too large. Record a shorter phrase.',
  'Настройки проекта':'Project settings', 'Лимиты организации':'Organization limits',
  'Закрыть':'Close', 'Открыть оплату OpenAI':'Open OpenAI billing', 'Лимит OpenAI':'OpenAI limit'
};
