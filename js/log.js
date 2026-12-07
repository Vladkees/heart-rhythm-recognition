// Журнал операцій: що і коли зробила програма, скільки це тривало, які були помилки.
// Показується внизу сторінки, його можна зберегти у текстовий файл.

const logEntries = [];
const logList = document.getElementById('logList');
const logPlaceholder = document.getElementById('logPlaceholder');

// type: 'info', 'success' або 'error'
function addLog(text, type = 'info') {
  const time = new Date().toLocaleTimeString('uk-UA');
  logEntries.push({ time, text, type });

  const item = document.createElement('li');
  item.className = 'log-' + type;
  item.innerHTML = `<span class="log-time">${time}</span>`;
  item.append(text);
  logList.appendChild(item);
  logList.scrollTop = logList.scrollHeight;
  logPlaceholder.hidden = true;
}

function clearLog() {
  logEntries.length = 0;
  logList.innerHTML = '';
  logPlaceholder.hidden = false;
}

function logToText() {
  const typeNames = { info: 'INFO', success: 'OK', error: 'ERROR' };
  return logEntries
    .map(entry => `${entry.time}  [${typeNames[entry.type]}]  ${entry.text}`)
    .join('\r\n');
}

// Час виконання у зручному вигляді: "0.4 мс", "35 мс", "1.82 с".
// Браузер міряє час з точністю близько 0.1 мс, тому менші значення показуємо як "< 0.1 мс".
function formatTime(ms) {
  if (ms < 0.1) return '< 0.1 мс';
  if (ms < 1) return ms.toFixed(1) + ' мс';
  if (ms < 1000) return Math.round(ms) + ' мс';
  return (ms / 1000).toFixed(2) + ' с';
}
