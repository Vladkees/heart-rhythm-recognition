// Автоматичний прогін усіх експериментів бенчмарку в Google Chrome (режим headless) - так отримано цифри для звіту.
// Скрипт відкриває benchmark.html, по черзі викликає benchApi.run(...) з тими самими функціями, що й кнопка
// "Запустити бенчмарк", і зберігає результати (JSON, CSV), графіки (PNG) і знімки екрана.
//
// Запуск (потрібен Node.js 22+ і запущений сервер програми, напр. start.bat):
//   node tools/run-benchmarks.js http://localhost:8080/ <папка для результатів> [експерименти через кому]
//
// Chrome керується через протокол DevTools (WebSocket), окремий тимчасовий профіль; нічого не встановлюється.

const fs = require('fs');
const path = require('path');
const os = require('os');
const { spawn } = require('child_process');

const BASE_URL = process.argv[2] || 'http://localhost:8080/';
const OUT_DIR = path.resolve(process.argv[3] || 'benchmark-results');
const ONLY = process.argv[4] ? process.argv[4].split(',') : null;
const CHROME = process.env.CHROME_PATH || 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe';
const PORT = 9333;

// Параметри, з якими запускався кожен експеримент для звіту
const PLAN = [
  ['fileSize', { repeats: 5 }],
  ['dataSize', { repeats: 5 }],
  ['neurons', { repeats: 10 }],
  ['epochs', { repeats: 10 }],
  ['learningRate', { repeats: 10 }],
  ['datasets', { repeats: 10 }],
  ['grid', { repeats: 10 }],
  ['poolScaling', { repeats: 5, workersList: [1, 2, 3, 4, 6, 8, 12, 16, 24], epochs: 1000 }],
  ['dataParallel', { repeats: 5 }],
  ['multiStart', { repeats: 10 }]
];

const MACHINE = { cpu: process.env.BENCH_CPU || '', ram: process.env.BENCH_RAM || '' };

function sleep(ms) {
  return new Promise(resolve => setTimeout(resolve, ms));
}

class Cdp {
  constructor(wsUrl) {
    this.ws = new WebSocket(wsUrl);
    this.nextId = 1;
    this.pending = new Map();
    this.ws.onmessage = event => {
      const message = JSON.parse(event.data);
      if (message.id && this.pending.has(message.id)) {
        const { resolve, reject } = this.pending.get(message.id);
        this.pending.delete(message.id);
        if (message.error) reject(new Error(message.error.message));
        else resolve(message.result);
      }
    };
  }
  open() {
    return new Promise((resolve, reject) => {
      this.ws.onopen = resolve;
      this.ws.onerror = reject;
    });
  }
  send(method, params = {}) {
    const id = this.nextId++;
    this.ws.send(JSON.stringify({ id, method, params }));
    return new Promise((resolve, reject) => this.pending.set(id, { resolve, reject }));
  }
  async evaluate(expression) {
    const result = await this.send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
    if (result.exceptionDetails) {
      throw new Error(result.exceptionDetails.exception ? result.exceptionDetails.exception.description : result.exceptionDetails.text);
    }
    return result.result.value;
  }
}

async function openPage(url) {
  const response = await fetch(`http://127.0.0.1:${PORT}/json/new?${encodeURIComponent(url)}`, { method: 'PUT' });
  const target = await response.json();
  const cdp = new Cdp(target.webSocketDebuggerUrl);
  await cdp.open();
  await cdp.send('Page.enable');
  await cdp.send('Runtime.enable');
  return cdp;
}

async function waitFor(cdp, expression, timeoutMs = 30000) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    try {
      if (await cdp.evaluate(expression)) return;
    } catch (error) {
      // сторінка ще завантажується
    }
    await sleep(200);
  }
  throw new Error('не дочекались: ' + expression);
}

async function screenshot(cdp, file, width = 1440) {
  const height = await cdp.evaluate('Math.ceil(document.documentElement.scrollHeight)');
  await cdp.send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: false });
  await sleep(300);
  const shot = await cdp.send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: true });
  fs.writeFileSync(file, Buffer.from(shot.data, 'base64'));
  // Координати елементів - щоб потім пронумерувати їх на знімку
  return height;
}

async function main() {
  for (const dir of ['results', 'charts', 'screens']) fs.mkdirSync(path.join(OUT_DIR, dir), { recursive: true });
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'bench-chrome-'));
  const chrome = spawn(CHROME, [
    '--headless=new', `--remote-debugging-port=${PORT}`, `--user-data-dir=${profile}`,
    '--no-first-run', '--no-default-browser-check', '--disable-extensions',
    // Без цих прапорців Chrome вважає сторінку без вікна фоновою і знижує пріоритет її потоків:
    // у пробному прогоні час тих самих задач "плавав" на 30-50 %
    '--disable-background-timer-throttling', '--disable-renderer-backgrounding', '--disable-backgrounding-occluded-windows',
    '--disable-features=CalculateNativeWinOcclusion,IntensiveWakeUpThrottling', 'about:blank'
  ], { stdio: 'ignore' });

  try {
    await waitForChrome();
    const cdp = await openPage(new URL('benchmark.html', BASE_URL).href);
    await cdp.send('Emulation.setDeviceMetricsOverride', { width: 1440, height: 1000, deviceScaleFactor: 1, mobile: false });
    await waitFor(cdp, 'typeof benchApi !== "undefined"');
    await cdp.evaluate('benchApi.ready()');
    // точна версія браузера приходить асинхронно (userAgentData)
    await waitFor(cdp, `!benchApi.environment().browser.includes('.0.0.0')`, 5000).catch(() => {});
    await cdp.evaluate(`document.getElementById('cpuInput').value = ${JSON.stringify(MACHINE.cpu)}; document.getElementById('ramInput').value = ${JSON.stringify(MACHINE.ram)}; true`);
    const environment = await cdp.evaluate('benchApi.environment()');
    if (!ONLY || !ONLY.includes('charts')) {
      fs.writeFileSync(path.join(OUT_DIR, 'environment.json'), JSON.stringify(environment, null, 2));
    }
    console.log('Середовище:', environment.browser, environment.logicalCores, 'потоків, таймер', environment.timerResolutionMs, 'мс');

    // Режим charts: не вимірювати заново, а перемалювати графіки зі збережених результатів (results/*.json)
    if (ONLY && ONLY.includes('charts')) {
      for (const [id] of PLAN) {
        const file = path.join(OUT_DIR, 'results', `${id}.json`);
        if (!fs.existsSync(file)) continue;
        await cdp.evaluate(`(benchApi.results()['${id}'] = ${fs.readFileSync(file, 'utf8')}, true)`);
        const images = await cdp.evaluate(`benchApi.chartImages('${id}')`);
        images.forEach((image, index) => {
          fs.writeFileSync(path.join(OUT_DIR, 'charts', `${id}-${index + 1}.png`), Buffer.from(image.dataUrl.split(',')[1], 'base64'));
        });
        console.log(`[${id}] графіків перемальовано: ${images.length}`);
      }
      // показати підставлені результати в інтерфейсі (список історії, таблиця, графік)
      await cdp.evaluate(`(Object.keys(benchApi.results()).length && showResults(Object.keys(benchApi.results()).pop()), true)`);
    }

    const summary = [];
    for (const [id, overrides] of PLAN) {
      if (ONLY && !ONLY.includes(id)) continue;
      const start = Date.now();
      await cdp.evaluate(`benchApi.run('${id}', ${JSON.stringify(overrides)})`);
      const seconds = (Date.now() - start) / 1000;
      const results = await cdp.evaluate(`JSON.stringify(benchApi.results()['${id}'])`);
      fs.writeFileSync(path.join(OUT_DIR, 'results', `${id}.json`), results);
      const table = await cdp.evaluate(`benchApi.table('${id}')`);
      const csv = [table.columns].concat(table.rows).map(row => row.map(cell => {
        const text = String(cell);
        return /[",\n]/.test(text) ? '"' + text.replace(/"/g, '""') + '"' : text;
      }).join(',')).join('\r\n');
      fs.writeFileSync(path.join(OUT_DIR, 'results', `${id}.csv`), '\uFEFF' + csv);
      const images = await cdp.evaluate(`benchApi.chartImages('${id}')`);
      images.forEach((image, index) => {
        fs.writeFileSync(path.join(OUT_DIR, 'charts', `${id}-${index + 1}.png`), Buffer.from(image.dataUrl.split(',')[1], 'base64'));
      });
      const conclusion = await cdp.evaluate(`benchApi.conclusion('${id}')`);
      summary.push({ id, seconds, conclusion, charts: images.map(i => i.title) });
      console.log(`[${id}] ${seconds.toFixed(1)} с: ${conclusion}`);
      fs.writeFileSync(path.join(OUT_DIR, 'summary.json'), JSON.stringify(summary, null, 2));
    }

    // Знімки для звіту: сторінка бенчмарку з результатами і головна сторінка після навчання й розпізнавання
    if (!ONLY || ONLY.includes('screens')) {
      await shootMainPage();
      // Знімок під час виконання: повторюємо експеримент "Швидкість навчання" (ті самі seed - та сама точність)
      // і знімаємо сторінку, коли виконано третину роботи
      const [lrId, lrOverrides] = PLAN.find(([id]) => id === 'learningRate');
      cdp.evaluate(`benchApi.run('${lrId}', ${JSON.stringify(lrOverrides)}).then(() => true)`).catch(() => {});
      await waitFor(cdp, 'document.getElementById("benchProgress").value > 35', 600000);
      await screenshot(cdp, path.join(OUT_DIR, 'screens', 'benchmark-running.png'));
      await waitFor(cdp, 'document.getElementById("stopButton").disabled', 600000);
      await cdp.evaluate(`(document.getElementById('historySelect').value = 'poolScaling', document.getElementById('historySelect').dispatchEvent(new Event('change')), true)`).catch(() => {});
      await screenshot(cdp, path.join(OUT_DIR, 'screens', 'benchmark-results.png'));
      await saveBoxes(cdp, path.join(OUT_DIR, 'screens', 'benchmark-results.boxes.json'), BENCH_ELEMENTS);
    }
    cdp.ws.close();
  } finally {
    chrome.kill();
    await sleep(500);
    try {
      fs.rmSync(profile, { recursive: true, force: true });
    } catch (error) {
      // профіль може бути ще заблокований Chrome - не страшно
    }
  }
}

// Головна сторінка: згенерувати дані, навчити 4 мережі паралельно, розпізнати приклад аритмії
async function shootMainPage() {
  const cdp = await openPage(new URL('index.html', BASE_URL).href);
  await cdp.send('Emulation.setDeviceMetricsOverride', { width: 1440, height: 1000, deviceScaleFactor: 1, mobile: false });
  await waitFor(cdp, 'typeof onTrainClick === "function"');
  await cdp.evaluate(`document.getElementById('generateButton').click(); true`);
  await cdp.evaluate(`onTrainClick().then(() => true)`);
  await cdp.evaluate(`fillIntervals([0.78, 1.05, 0.64, 0.93]); onRecognizeClick(); true`);
  await screenshot(cdp, path.join(OUT_DIR, 'screens', 'main-page.png'));
  await saveBoxes(cdp, path.join(OUT_DIR, 'screens', 'main-page.boxes.json'), ['#parallelRunsInput', '#trainButton', '#trainProgress', '#trainStatus', '#networkInfoButton', 'a.button.primary']);
  await cdp.evaluate(`showNetworkInfo(); true`);
  await sleep(300);
  await screenshot(cdp, path.join(OUT_DIR, 'screens', 'main-network-info.png'));
  cdp.ws.close();
}

// Елементи сторінки бенчмарку, які нумеруються на знімку у звіті
const BENCH_ELEMENTS = ['#envTable', '#cpuInput', '#experimentSelect', '#experimentFields', '#runButton', '#stopButton', '#benchProgress',
  '#historySelect', '#conclusion', '#chartSelect', '#benchCanvas', '#formatSelect', '#saveChartButton', '#resultsTable', '#saveCsvButton', '#saveJsonButton', '#saveAllButton', '#saveLogButton', '#logList'];

async function saveBoxes(cdp, file, selectors) {
  const boxes = await cdp.evaluate(`(${JSON.stringify(selectors)}).map(s => { const el = document.querySelector(s); if (!el) return null; const r = el.getBoundingClientRect(); return { selector: s, x: r.left + scrollX, y: r.top + scrollY, width: r.width, height: r.height }; })`);
  fs.writeFileSync(file, JSON.stringify(boxes, null, 2));
}

async function waitForChrome() {
  for (let i = 0; i < 100; i++) {
    try {
      const response = await fetch(`http://127.0.0.1:${PORT}/json/version`);
      if (response.ok) return;
    } catch (error) {
      // ще запускається
    }
    await sleep(200);
  }
  throw new Error('Chrome не запустився');
}

main().catch(error => {
  console.error(error);
  process.exit(1);
});
