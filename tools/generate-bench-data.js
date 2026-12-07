// Генерує файли для експерименту "Розмір файлу" (bench-data/csv і bench-data/json) і data-manifest.json.
// Запускати не обов'язково: готові файли вже лежать у папці програми. Потрібен лише, щоб відтворити їх:
//   node tools/generate-bench-data.js
//
// Дані генеруються тими самими функціями, що й у програмі (js/data.js), з seed, тому файли щоразу однакові.
// Розміри: до 0.5, 1, 5 і 10 МБ (як у методичці). Це справжні дані потрібної кількості прикладів,
// а не "розтягнутий" маленький файл.

const fs = require('fs');
const path = require('path');
const vm = require('vm');

const appDir = path.join(__dirname, '..');
const context = { console, Math };
vm.createContext(context);
for (const file of ['js/data.js', 'js/bench-core.js']) {
  vm.runInContext(fs.readFileSync(path.join(appDir, file), 'utf8'), context, { filename: file });
}

const KB = 1024;
const MB = 1024 * 1024;
const SIZES = [
  { label: '0.5MB', limit: 500 * KB },
  { label: '1MB', limit: MB },
  { label: '5MB', limit: 5 * MB },
  { label: '10MB', limit: 10 * MB }
];
const FORMATS = {
  csv: dataset => vm.runInContext('datasetToCsv', context)(dataset),
  json: dataset => vm.runInContext('datasetToJson', context)(dataset)
};

function generate(perClass, seed) {
  context.Math.random = vm.runInContext('createSeededRandom', context)(seed);
  return vm.runInContext('generateDataset', context)(perClass, vm.runInContext('DATA_TYPES.noisy', context));
}

const manifest = {
  note: 'Перелік файлів для сторінки бенчмарку. Створюється скриптом tools/generate-bench-data.js',
  assets: [
    'assets/csv/clean/rhythms_clean.csv',
    'assets/csv/noisy/rhythms_noisy.csv',
    'assets/json/clean/rhythms_clean.json',
    'assets/json/noisy/rhythms_noisy.json'
  ],
  benchmark: []
};

for (const [format, serialize] of Object.entries(FORMATS)) {
  const dir = path.join(appDir, 'bench-data', format);
  fs.mkdirSync(dir, { recursive: true });
  for (const size of SIZES) {
    // Оцінюємо байти на приклад і підбираємо кількість, щоб файл був трохи меншим за межу (≈ 97–99 %)
    const probe = serialize(generate(500, 7)).length / 1000;
    let perClass = Math.floor(size.limit * 0.985 / probe / 2);
    let text = serialize(generate(perClass, 7));
    while (Buffer.byteLength(text) > size.limit) {
      perClass = Math.floor(perClass * 0.995);
      text = serialize(generate(perClass, 7));
    }
    const relative = `bench-data/${format}/rhythms_noisy_${size.label}.${format}`;
    fs.writeFileSync(path.join(appDir, relative), text);
    const bytes = Buffer.byteLength(text);
    manifest.benchmark.push({ path: relative, bytes, samples: perClass * 2 });
    console.log(`${relative}: ${perClass * 2} прикладів, ${bytes} байт (${(bytes / size.limit * 100).toFixed(1)} % від межі)`);
  }
}

fs.writeFileSync(path.join(appDir, 'data-manifest.json'), JSON.stringify(manifest, null, 2) + '\n');
console.log('data-manifest.json оновлено');
