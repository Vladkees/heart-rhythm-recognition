// Експерименти бенчмарку. Кожен експеримент описує:
//   title, description - що вимірюється і що лишається незмінним
//   poolDefault        - скільки потоків брати за замовчуванням ('cores' - усі логічні ядра, або число)
//   ownPools           - експеримент сам створює пули потрібного розміру (тоді поле "Потоків" не показується)
//   fields             - поля налаштувань (кількість епох, швидкість навчання і т.д.)
//   warmUp(params)     - задача для "розігріву" кожного потоку перед замірами (результат не враховується)
//   run(ctx, params)   - виконує задачі і повертає результати
//   table(results)     - таблиця { columns, rows }
//   charts(results)    - графіки [{ title, spec }]
//   conclusion(results)- короткий висновок словами
//
// Відтворюваність. Повтор r використовує dataSeed = 1000 + r і initSeed = 2000 + r для всіх варіантів
// параметра. Тобто при порівнянні, наприклад, швидкостей навчання в повторі r мережі вчаться на тих самих
// даних з тими самими початковими вагами - різниця в результаті пояснюється лише параметром.

const DATA_TITLES = { clean: 'Чіткі', noisy: 'З шумом' };
const DATA_PHRASES = { clean: 'чіткі дані', noisy: 'дані з шумом' };   // для висновків

// Відмінювання: plural(4, ['мережа', 'мережі', 'мереж']) -> '4 мережі'
function plural(n, forms) {
  const mod10 = n % 10, mod100 = n % 100;
  let form = forms[2];
  if (mod10 === 1 && mod100 !== 11) form = forms[0];
  else if (mod10 >= 2 && mod10 <= 4 && (mod100 < 12 || mod100 > 14)) form = forms[1];
  return `${n} ${form}`;
}

function capitalize(text) {
  return text.charAt(0).toUpperCase() + text.slice(1);
}

function dataSeedFor(repeat) {
  return 1000 + repeat;
}

function initSeedFor(repeat, run = 0) {
  return 2000 + repeat * 100 + run;
}

function dataTypesFrom(value) {
  return value === 'both' ? ['clean', 'noisy'] : [value];
}

// ---------- Поля налаштувань (спільні шаблони) ----------

const FIELD = {
  dataTypes: (value = 'both') => ({
    key: 'dataTypes', label: 'Дані', type: 'select', default: value,
    options: [['both', 'Чіткі і з шумом'], ['clean', 'Чіткі'], ['noisy', 'З шумом']]
  }),
  dataType: (value = 'noisy') => ({
    key: 'dataType', label: 'Дані', type: 'select', default: value,
    options: [['clean', 'Чіткі'], ['noisy', 'З шумом']]
  }),
  perClass: (value = 300) => ({ key: 'perClass', label: 'Прикладів кожного класу', type: 'number', min: 50, max: 50000, step: 50, default: value }),
  hidden: (value = 8) => ({ key: 'hidden', label: 'Прихованих нейронів', type: 'number', min: 2, max: 64, default: value }),
  epochs: (value, label = 'Кількість епох', min = 1, max = 50000) => ({ key: 'epochs', label, type: 'number', min, max, default: value }),
  learningRate: (value = 0.3) => ({ key: 'learningRate', label: 'Швидкість навчання', type: 'number', min: 0.01, max: 0.99, step: 0.05, default: value }),
  earlyStop: (value = 'yes') => ({
    key: 'earlyStop', label: 'Рання зупинка (помилка < 0.005)', type: 'select', default: value,
    options: [['yes', 'Так, як у програмі'], ['no', 'Ні, усі епохи']]
  }),
  list: (key, label, value, options = {}) => Object.assign({ key, label, type: 'list', default: value }, options)
};

// ---------- Форматування ----------

function fixed(value, digits = 1) {
  return typeof value === 'number' && isFinite(value) ? value.toFixed(digits) : '—';
}

function pctOf(value, digits = 1) {
  return fixed(value * 100, digits);
}

function meanStd(stats, scale = 1, digits = 1) {
  return `${fixed(stats.mean * scale, digits)} ± ${fixed(stats.std * scale, digits)}`;
}

function minMax(stats, scale = 1, digits = 1) {
  return `${fixed(stats.min * scale, digits)}–${fixed(stats.max * scale, digits)}`;
}

function runsText(values, digits = 1, scale = 1) {
  return values.map(v => fixed(v * scale, digits)).join(' / ');
}

function bytesText(bytes) {
  if (bytes < 1024 * 1024) return (bytes / 1024).toFixed(0) + ' КБ';
  return (bytes / 1024 / 1024).toFixed(2) + ' МБ';
}

// Точка графіка зі статистики: середнє і розкид мін–макс
function statPoint(x, stats, scale = 1) {
  return { x, y: stats.mean * scale, low: stats.min * scale, high: stats.max * scale };
}

// "Застряглі" запуски: мережа не навчилась і вгадує (точність < 60 %). Через них середнє оманливе, тому
// в таблицях є і медіана, і кількість таких запусків
const FAILED_ACCURACY = 0.6;

function failedText(values) {
  const failed = values.filter(v => v < FAILED_ACCURACY).length;
  return failed === 0 ? '0' : `${failed} з ${values.length}`;
}

function sum(values) {
  return values.reduce((s, v) => s + v, 0);
}

// Задача навчання з перевіркою. Базові параметри + зміни
function trainTask(params, overrides) {
  return Object.assign({
    op: 'trainEval',
    dataType: 'noisy',
    perClass: params.perClass || 300,
    hidden: params.hidden || 8,
    learningRate: params.learningRate || 0.3,
    epochs: params.epochs || 2000,
    errorThresh: params.earlyStop === 'no' ? NO_EARLY_STOP : DEFAULT_ERROR_THRESHOLD,
    checkpoints: []
  }, overrides);
}

// Умовна "вартість" задачі для progress bar: епохи × навчальні приклади
function trainUnits(task) {
  const count = task.samples ? task.samples.length / 5 : task.perClass * 2;
  return task.epochs * count * TRAIN_SHARE / 1000;
}

const WARM_UP_TASK = {
  op: 'trainEval', dataType: 'noisy', perClass: 100, hidden: 8, learningRate: 0.3,
  epochs: 100, errorThresh: NO_EARLY_STOP, dataSeed: 1, initSeed: 1, checkpoints: []
};

// =====================================================================================
const EXPERIMENTS = {

  // ---------- 1. Розмір файлу ----------
  fileSize: {
    title: 'Розмір файлу (0.5–10 МБ) → час читання, розбору і навчання',
    description: 'Для файлів CSV і JSON розміром до 0.5, 1, 5 і 10 МБ (від 9 тис. до 390 тис. прикладів) окремо вимірюються: читання файлу, розбір, підготовка входів, перетворення у формат brain.js, кожна епоха навчання і розпізнавання тестових прикладів. Мережа 4–8–2, швидкість 0.3. Рекомендовано 1 потік, щоб задачі не заважали одна одній.',
    poolDefault: 1,
    fields: [FIELD.epochs(5, 'Епох на кожен файл', 2, 50)],
    warmUp: () => WARM_UP_TASK,
    async run(ctx, params) {
      const files = ctx.data.benchFiles;
      if (files.length === 0) {
        throw new Error('немає файлів для заміру. Запустіть програму через start.bat (файли bench-data) або виберіть папку з файлами.');
      }
      const jobs = [];
      const unitsOf = file => file.bytes / 100000 * params.epochs;
      ctx.plan(sum(files.map(unitsOf)) * params.repeats);
      // Спершу всі файли в повторі 1, потім у повторі 2 і т.д. - так "розігрів" не припадає на один файл
      for (let r = 0; r < params.repeats; r++) {
        for (const file of files) {
          const message = { op: 'fileBench', name: file.name, epochs: params.epochs, hidden: 8, learningRate: 0.3, seed: dataSeedFor(r) };
          if (file.url) message.url = file.url; else message.file = file.file;
          jobs.push(ctx.task(ctx.pool, message, unitsOf(file)).then(result => Object.assign(result, { file: file.name, format: file.format, repeat: r })));
        }
      }
      const raw = await Promise.all(jobs);

      const rows = files.map(file => {
        const runs = raw.filter(run => run.file === file.name);
        // Час епохи в одному запуску - середнє по епохах, крім першої (у першій "розігрів" JIT)
        const epochPerRun = runs.map(run => getStats(run.epochMs.slice(1)).mean);
        return {
          name: file.name, bytes: runs[0].bytes, samples: runs[0].samples, trainCount: runs[0].trainCount,
          read: getStats(runs.map(r => r.readMs)),
          parse: getStats(runs.map(r => r.parseMs)),
          parseRuns: runs.map(r => r.parseMs),
          prep: getStats(runs.map(r => r.prepMs)),
          brainFormat: getStats(runs.map(r => r.formatMs)),
          epoch: getStats(epochPerRun),
          epochRuns: epochPerRun,
          firstEpoch: getStats(runs.map(r => r.epochMs[0])),
          infer: getStats(runs.map(r => r.inferUsPerSample)),
          accuracy: getStats(runs.map(r => r.testAccuracy)),
          fileFormat: file.format
        };
      }).sort((a, b) => (a.fileFormat === b.fileFormat ? a.bytes - b.bytes : a.fileFormat.localeCompare(b.fileFormat)));
      return { rows, raw };
    },
    table(results) {
      return {
        columns: ['Файл', 'Розмір', 'Прикладів', 'Читання, мс', 'Розбір, мс (сер. ± σ)', 'Розбір: запуски, мс', 'Підготовка входів, мс',
          'Формат brain.js, мс', 'Епоха, мс (сер. ± σ)', 'Епоха: запуски, мс', 'Перша епоха, мс', 'Розпізнавання, мкс/приклад'],
        rows: results.rows.map(row => [row.name, bytesText(row.bytes), row.samples, fixed(row.read.mean), meanStd(row.parse), runsText(row.parseRuns),
          fixed(row.prep.mean), fixed(row.brainFormat.mean), meanStd(row.epoch), runsText(row.epochRuns), fixed(row.firstEpoch.mean), fixed(row.infer.mean, 2)])
      };
    },
    charts(results) {
      const formats = [...new Set(results.rows.map(r => r.fileFormat))];
      const byFormat = metric => formats.map(format => ({
        name: format.toUpperCase(),
        points: results.rows.filter(r => r.fileFormat === format).map(r => statPoint(r.bytes / 1048576, r[metric]))
      }));
      return [
        { title: 'Розмір файлу → час розбору', spec: { type: 'line', title: 'Розмір файлу → час розбору (parseCsv / parseJson)', xLabel: 'Розмір файлу, МБ', yLabel: 'Час розбору, мс', xFromZero: true, series: byFormat('parse') } },
        { title: 'Розмір файлу → час однієї епохи', spec: { type: 'line', title: 'Розмір файлу → час однієї епохи навчання', xLabel: 'Розмір файлу, МБ', yLabel: 'Час епохи, мс', xFromZero: true, series: byFormat('epoch') } },
        {
          title: 'Кількість прикладів → час однієї епохи',
          spec: {
            type: 'line', title: 'Навчальних прикладів → час однієї епохи (обидва формати)', xLabel: 'Навчальних прикладів, тис.', yLabel: 'Час епохи, мс', xFromZero: true,
            series: [{ name: 'Час епохи', points: results.rows.slice().sort((a, b) => a.trainCount - b.trainCount).map(r => statPoint(r.trainCount / 1000, r.epoch)) }]
          }
        }
      ];
    },
    conclusion(results) {
      const big = results.rows.filter(r => r.bytes > 8 * 1048576);
      const parts = big.map(r => `${r.fileFormat.toUpperCase()} ${bytesText(r.bytes)} (${r.samples} прикладів): розбір ${fixed(r.parse.mean, 0)} мс, одна епоха ${fixed(r.epoch.mean, 0)} мс`);
      const perSample = results.rows.map(r => r.epoch.mean * 1000 / r.trainCount);
      return `Найбільші файли — ${parts.join('; ')}. Час епохи на один навчальний приклад: ${fixed(Math.min(...perSample), 2)}–${fixed(Math.max(...perSample), 2)} мкс, тобто епоха росте пропорційно кількості прикладів, а формат файлу впливає лише на розбір.`;
    }
  },

  // ---------- 2. Кількість прикладів ----------
  dataSize: {
    title: 'Кількість прикладів → час навчання',
    description: 'Однакова кількість епох без ранньої зупинки, змінюється лише кількість прикладів. Перевіряється, чи час навчання росте лінійно (у ЛР2 оцінено складність O(епохи × приклади × ваги)). Рекомендовано 1 потік: так вимірюється чистий час одного навчання.',
    poolDefault: 1,
    fields: [
      FIELD.list('values', 'Прикладів кожного класу (через кому)', '150, 300, 600, 1200, 2400, 4800', { integer: true, min: 50, max: 50000 }),
      FIELD.epochs(200, 'Кількість епох (усі, без ранньої зупинки)'),
      FIELD.dataType('noisy'), FIELD.hidden(8), FIELD.learningRate(0.3)
    ],
    warmUp: () => WARM_UP_TASK,
    async run(ctx, params) {
      const jobs = [];
      const tasks = [];
      for (let r = 0; r < params.repeats; r++) {
        for (const perClass of params.values) {
          tasks.push(trainTask(params, { dataType: params.dataType, perClass, dataSeed: dataSeedFor(r), initSeed: initSeedFor(r), errorThresh: NO_EARLY_STOP, repeat: r }));
        }
      }
      ctx.plan(sum(tasks.map(trainUnits)));
      for (const task of tasks) {
        jobs.push(ctx.task(ctx.pool, task, trainUnits(task)).then(result => Object.assign(result, { perClass: task.perClass, repeat: task.repeat })));
      }
      const raw = await Promise.all(jobs);
      const rows = params.values.map(perClass => {
        const runs = raw.filter(run => run.perClass === perClass);
        const time = getStats(runs.map(r => r.trainTimeMs));
        const epoch = getStats(runs.map(r => r.epochTimeMs));
        return {
          perClass, total: perClass * 2, trainCount: runs[0].counts.train,
          time, timeRuns: runs.map(r => r.trainTimeMs), epoch,
          firstEpoch: getStats(runs.map(r => r.firstEpochMs)),
          usPerSample: epoch.mean * 1000 / runs[0].counts.train,
          accuracy: getStats(runs.map(r => r.testAccuracy))
        };
      });
      const fit = linearFit(rows.map(row => ({ x: row.trainCount, y: row.time.mean })));
      return { rows, raw, fit };
    },
    table(results) {
      return {
        columns: ['Прикладів (усього / навчальних)', 'Запуски 1…N, мс', 'Мін, мс', 'Макс, мс', 'Середнє, мс', 'Медіана, мс', 'σ, мс',
          'Епоха, мс', 'Перша епоха, мс', 'мкс на приклад за епоху', 'Точність, %'],
        rows: results.rows.map(row => [`${row.total} / ${row.trainCount}`, runsText(row.timeRuns, 0), fixed(row.time.min, 0), fixed(row.time.max, 0),
          fixed(row.time.mean, 0), fixed(row.time.median, 0), fixed(row.time.std, 1), fixed(row.epoch.mean, 2), fixed(row.firstEpoch.mean, 2),
          fixed(row.usPerSample, 3), meanStd(row.accuracy, 100)])
      };
    },
    charts(results) {
      const fit = results.fit;
      return [
        {
          title: 'Навчальних прикладів → час навчання',
          spec: {
            type: 'line', title: `Навчальних прикладів → час навчання (${results.params.epochs} епох)`, xLabel: 'Навчальних прикладів', yLabel: 'Час навчання, мс', xFromZero: true,
            series: [{ name: 'Час навчання (сер., мін–макс)', points: results.rows.map(r => statPoint(r.trainCount, r.time)) }],
            fit: { slope: fit.slope, intercept: fit.intercept, label: `Лінійна регресія, R² = ${fit.r2.toFixed(4)}` }
          }
        },
        {
          title: 'Навчальних прикладів → мкс на приклад',
          spec: {
            type: 'line', title: 'Час обробки одного прикладу за епоху', xLabel: 'Навчальних прикладів (логарифмічна шкала)', yLabel: 'мкс на приклад за епоху', xLog: true, yMin: 0,
            series: [{ name: 'мкс на приклад', points: results.rows.map(r => ({ x: r.trainCount, y: r.usPerSample })) }]
          }
        }
      ];
    },
    conclusion(results) {
      const first = results.rows[0], last = results.rows[results.rows.length - 1];
      return `Від ${first.trainCount} до ${last.trainCount} навчальних прикладів (×${(last.trainCount / first.trainCount).toFixed(1)}) час навчання зріс з ${fixed(first.time.mean, 0)} до ${fixed(last.time.mean, 0)} мс (×${(last.time.mean / first.time.mean).toFixed(1)}). Лінійна регресія: R² = ${results.fit.r2.toFixed(4)}, ≈ ${fixed(results.fit.slope * 1000 / results.params.epochs, 3)} мкс на приклад за епоху — залежність лінійна.`;
    }
  },

  // ---------- 3. Кількість епох (крива навчання) ----------
  epochs: {
    title: 'Кількість епох → точність (крива навчання)',
    description: 'Мережа навчається до максимальної кількості епох без ранньої зупинки, а на контрольних епохах перевіряється точність на тестових і перевірочних даних. Показує, скільки епох реально потрібно. Додатково фіксується, на якій епосі спрацювала б рання зупинка програми (помилка < 0.005).',
    poolDefault: 'cores',
    fields: [
      FIELD.list('checkpoints', 'Контрольні епохи (через кому)', '1, 5, 10, 25, 50, 100, 250, 500, 1000, 2000, 3000, 5000', { integer: true, min: 1, max: 50000 }),
      FIELD.dataTypes('both'), FIELD.perClass(300), FIELD.hidden(8), FIELD.learningRate(0.3)
    ],
    warmUp: () => WARM_UP_TASK,
    async run(ctx, params) {
      const maxEpoch = Math.max(...params.checkpoints);
      const tasks = [];
      for (const dataType of dataTypesFrom(params.dataTypes)) {
        for (let r = 0; r < params.repeats; r++) {
          tasks.push(trainTask(params, { dataType, epochs: maxEpoch, errorThresh: NO_EARLY_STOP, checkpoints: params.checkpoints, dataSeed: dataSeedFor(r), initSeed: initSeedFor(r), repeat: r }));
        }
      }
      ctx.plan(sum(tasks.map(trainUnits)));
      const raw = await Promise.all(tasks.map(task => ctx.task(ctx.pool, task, trainUnits(task)).then(result => Object.assign(result, { dataType: task.dataType, repeat: task.repeat }))));
      const rows = [];
      const convergence = [];
      for (const dataType of dataTypesFrom(params.dataTypes)) {
        const runs = raw.filter(run => run.dataType === dataType);
        for (const epoch of params.checkpoints) {
          const points = runs.map(run => run.curve.find(p => p.epoch === epoch));
          rows.push({
            dataType, epoch,
            test: getStats(points.map(p => p.test)),
            testRuns: points.map(p => p.test),
            validation: getStats(points.map(p => p.validation)),
            error: getStats(points.map(p => p.error)),
            time: getStats(points.map(p => p.timeMs))
          });
        }
        const converged = runs.filter(run => run.converged);
        convergence.push({
          dataType, total: runs.length, count: converged.length,
          epochs: getStats(converged.map(run => run.converged.epoch)),
          test: getStats(converged.map(run => run.converged.test)),
          time: getStats(converged.map(run => run.converged.timeMs))
        });
      }
      return { rows, convergence, raw };
    },
    table(results) {
      const rows = results.rows.map(row => [DATA_TITLES[row.dataType], row.epoch, meanStd(row.test, 100), pctOf(row.test.median), minMax(row.test, 100), runsText(row.testRuns, 1, 100),
        failedText(row.testRuns), pctOf(row.validation.mean), fixed(row.error.mean, 4), fixed(row.time.mean, 0)]);
      for (const c of results.convergence) {
        rows.push([DATA_TITLES[c.dataType], `рання зупинка: ${c.count} з ${c.total} запусків, епоха ${fixed(c.epochs.mean, 0)} (${minMax(c.epochs, 1, 0)})`,
          c.count ? meanStd(c.test, 100) : '—', c.count ? pctOf(c.test.median) : '—', c.count ? minMax(c.test, 100) : '—', '', '', '', '< 0.005', c.count ? fixed(c.time.mean, 0) : '—']);
      }
      return { columns: ['Дані', 'Епох', 'Точність на тестових, % (сер. ± σ)', 'Медіана, %', 'Мін–макс, %', 'Запуски, %', 'Застряглих (< 60 %)', 'Перевірочна, % (сер.)', 'Помилка MSE (сер.)', 'Час до цієї епохи, мс'], rows };
    },
    charts(results) {
      const types = [...new Set(results.rows.map(r => r.dataType))];
      return [
        {
          title: 'Епохи → точність',
          spec: {
            type: 'line', title: 'Кількість епох → точність на тестових даних', xLabel: 'Епох (логарифмічна шкала)', yLabel: 'Точність, %', xLog: true, yMax: 100,
            xTicks: results.params.checkpoints, yFormat: v => v.toFixed(0),
            series: types.map(t => ({ name: DATA_TITLES[t], points: results.rows.filter(r => r.dataType === t).map(r => statPoint(r.epoch, r.test, 100)) }))
          }
        },
        {
          title: 'Епохи → помилка',
          spec: {
            type: 'line', title: 'Кількість епох → помилка на навчальних даних (MSE)', xLabel: 'Епох (логарифмічна шкала)', yLabel: 'Помилка MSE (логарифмічна шкала)', xLog: true, yLog: true,
            xTicks: results.params.checkpoints, yFormat: v => (v >= 0.01 ? v.toFixed(2) : v.toFixed(3)),
            series: types.map(t => ({ name: DATA_TITLES[t], points: results.rows.filter(r => r.dataType === t).map(r => statPoint(r.epoch, r.error)) }))
          }
        }
      ];
    },
    conclusion(results) {
      const parts = [];
      for (const type of [...new Set(results.rows.map(r => r.dataType))]) {
        const rows = results.rows.filter(r => r.dataType === type);
        const best = rows.reduce((a, b) => (b.test.mean > a.test.mean + 1e-9 ? b : a));
        const enough = rows.find(r => r.test.mean >= best.test.mean - 0.005);
        let text = `${DATA_PHRASES[type]}: найвища середня точність ${pctOf(best.test.mean)} % на ${best.epoch} епохах`;
        if (enough.epoch < best.epoch) text += `, а вже на ${enough.epoch} епохах ${pctOf(enough.test.mean)} % (гірше менше ніж на 0.5 в. п.)`;
        const last = rows[rows.length - 1];
        const failed = last.testRuns.filter(v => v < FAILED_ACCURACY);
        if (failed.length > 0) text += `; медіана ${pctOf(last.test.median)} %, бо ${failed.length} з ${last.testRuns.length} запусків застрягли (${failed.map(v => pctOf(v)).join(', ')} %)`;
        parts.push(text);
      }
      return parts.join('; ') + '.';
    }
  },

  // ---------- 4. Швидкість навчання ----------
  learningRate: {
    title: 'Швидкість навчання → точність і кількість епох',
    description: 'Змінюється лише швидкість навчання (learningRate), інші параметри однакові. Вимірюється точність на тестових даних, скільки епох знадобилось до ранньої зупинки і чи зупинка взагалі спрацювала.',
    poolDefault: 'cores',
    fields: [
      FIELD.list('values', 'Швидкості навчання (через кому)', '0.01, 0.05, 0.1, 0.2, 0.3, 0.5, 0.7, 0.9', { min: 0.001, max: 0.99 }),
      FIELD.epochs(2000, 'Максимум епох'), FIELD.earlyStop('yes'), FIELD.dataTypes('both'), FIELD.perClass(300), FIELD.hidden(8)
    ],
    warmUp: () => WARM_UP_TASK,
    async run(ctx, params) {
      const tasks = [];
      for (const dataType of dataTypesFrom(params.dataTypes)) {
        for (const learningRate of params.values) {
          for (let r = 0; r < params.repeats; r++) {
            tasks.push(trainTask(params, { dataType, learningRate, dataSeed: dataSeedFor(r), initSeed: initSeedFor(r), repeat: r }));
          }
        }
      }
      ctx.plan(sum(tasks.map(trainUnits)));
      const raw = await Promise.all(tasks.map(task => ctx.task(ctx.pool, task, trainUnits(task)).then(result => Object.assign(result, { dataType: task.dataType, learningRate: task.learningRate, repeat: task.repeat }))));
      const rows = [];
      for (const dataType of dataTypesFrom(params.dataTypes)) {
        for (const learningRate of params.values) {
          const runs = raw.filter(run => run.dataType === dataType && run.learningRate === learningRate);
          rows.push({
            dataType, learningRate,
            test: getStats(runs.map(r => r.testAccuracy)), testRuns: runs.map(r => r.testAccuracy),
            validation: getStats(runs.map(r => r.validationAccuracy)),
            epochs: getStats(runs.map(r => r.epochs)),
            converged: runs.filter(r => r.error <= DEFAULT_ERROR_THRESHOLD).length, total: runs.length,
            error: getStats(runs.map(r => r.error)),
            time: getStats(runs.map(r => r.trainTimeMs))
          });
        }
      }
      return { rows, raw };
    },
    table(results) {
      return {
        columns: ['Дані', 'Швидкість', 'Точність на тестових, % (сер. ± σ)', 'Медіана, %', 'Мін–макс, %', 'Запуски, %', 'Застряглих (< 60 %)', 'Перевірочна, %', 'Епох (сер., мін–макс)', 'Помилка < 0.005', 'Помилка MSE', 'Час, мс'],
        rows: results.rows.map(row => [DATA_TITLES[row.dataType], row.learningRate, meanStd(row.test, 100), pctOf(row.test.median), minMax(row.test, 100), runsText(row.testRuns, 1, 100), failedText(row.testRuns),
          pctOf(row.validation.mean), `${fixed(row.epochs.mean, 0)} (${minMax(row.epochs, 1, 0)})`, `${row.converged} з ${row.total}`, fixed(row.error.mean, 4), fixed(row.time.mean, 0)])
      };
    },
    charts(results) {
      const types = [...new Set(results.rows.map(r => r.dataType))];
      return [
        {
          title: 'Швидкість → точність',
          spec: {
            type: 'line', title: 'Швидкість навчання → точність на тестових даних', xLabel: 'Швидкість навчання (логарифмічна шкала)', yLabel: 'Точність, %', xLog: true, yMax: 100,
            xTicks: results.params.values, yFormat: v => v.toFixed(0),
            series: types.map(t => ({ name: DATA_TITLES[t], points: results.rows.filter(r => r.dataType === t).map(r => statPoint(r.learningRate, r.test, 100)) }))
          }
        },
        {
          title: 'Швидкість → кількість епох',
          spec: {
            type: 'line', title: 'Швидкість навчання → скільки епох тривало навчання', xLabel: 'Швидкість навчання (логарифмічна шкала)', yLabel: 'Епох', xLog: true, yMin: 0,
            xTicks: results.params.values,
            series: types.map(t => ({ name: DATA_TITLES[t], points: results.rows.filter(r => r.dataType === t).map(r => statPoint(r.learningRate, r.epochs)) }))
          }
        }
      ];
    },
    conclusion(results) {
      return [...new Set(results.rows.map(r => r.dataType))].map(type => {
        const rows = results.rows.filter(r => r.dataType === type);
        const best = rows.reduce((a, b) => (b.test.mean > a.test.mean + 1e-9 ? b : a));
        const worst = rows.reduce((a, b) => (b.test.mean < a.test.mean ? b : a));
        const failed = rows.filter(r => r.testRuns.some(v => v < FAILED_ACCURACY)).map(r => `${r.learningRate} — ${failedText(r.testRuns)}`);
        return `${DATA_PHRASES[type]}: найкраща швидкість ${best.learningRate} (${meanStd(best.test, 100)} %, медіана ${pctOf(best.test.median)} %, ${fixed(best.epochs.mean, 0)} епох), найгірша ${worst.learningRate} (${meanStd(worst.test, 100)} %)` +
          (failed.length ? `; застряглі запуски: ${failed.join(', ')}` : '');
      }).join('; ') + '.';
    }
  },

  // ---------- 5. Кількість нейронів ----------
  neurons: {
    title: 'Кількість нейронів → точність і час',
    description: 'Змінюється кількість нейронів прихованого шару, кількість епох однакова (без ранньої зупинки), тому час епохи порівнюється чесно. Кількість ваг мережі 4–N–2 дорівнює 7N + 2. Рекомендовано 1 потік для чистого заміру часу.',
    poolDefault: 1,
    fields: [
      FIELD.list('values', 'Нейронів у прихованому шарі (через кому)', '2, 4, 8, 16, 32', { integer: true, min: 1, max: 128 }),
      FIELD.epochs(1000, 'Кількість епох (усі, без ранньої зупинки)'), FIELD.dataTypes('both'), FIELD.perClass(300), FIELD.learningRate(0.3)
    ],
    warmUp: () => WARM_UP_TASK,
    async run(ctx, params) {
      const tasks = [];
      for (let r = 0; r < params.repeats; r++) {
        for (const dataType of dataTypesFrom(params.dataTypes)) {
          for (const hidden of params.values) {
            tasks.push(trainTask(params, { dataType, hidden, errorThresh: NO_EARLY_STOP, dataSeed: dataSeedFor(r), initSeed: initSeedFor(r), repeat: r }));
          }
        }
      }
      ctx.plan(sum(tasks.map(t => trainUnits(t) * (1 + t.hidden / 8))));
      const raw = await Promise.all(tasks.map(task => ctx.task(ctx.pool, task, trainUnits(task) * (1 + task.hidden / 8)).then(result => Object.assign(result, { dataType: task.dataType, hidden: task.hidden, repeat: task.repeat }))));
      const rows = [];
      for (const dataType of dataTypesFrom(params.dataTypes)) {
        for (const hidden of params.values) {
          const runs = raw.filter(run => run.dataType === dataType && run.hidden === hidden);
          rows.push({
            dataType, hidden, weights: 7 * hidden + 2,
            test: getStats(runs.map(r => r.testAccuracy)), testRuns: runs.map(r => r.testAccuracy),
            error: getStats(runs.map(r => r.error)),
            time: getStats(runs.map(r => r.trainTimeMs)),
            epoch: getStats(runs.map(r => r.epochTimeMs))
          });
        }
      }
      const timing = params.values.map(hidden => {
        return { hidden, weights: 7 * hidden + 2, epoch: getStats(raw.filter(r => r.hidden === hidden).map(r => r.epochTimeMs)) };
      });
      const fit = linearFit(timing.map(t => ({ x: t.weights, y: t.epoch.mean })));
      return { rows, raw, timing, fit };
    },
    table(results) {
      return {
        columns: ['Дані', 'Нейронів', 'Ваг', 'Точність на тестових, % (сер. ± σ)', 'Медіана, %', 'Мін–макс, %', 'Запуски, %', 'Застряглих (< 60 %)', 'Помилка MSE', 'Час навчання, мс (сер. ± σ)', 'Епоха, мс'],
        rows: results.rows.map(row => [DATA_TITLES[row.dataType], row.hidden, row.weights, meanStd(row.test, 100), pctOf(row.test.median), minMax(row.test, 100), runsText(row.testRuns, 1, 100), failedText(row.testRuns),
          fixed(row.error.mean, 4), meanStd(row.time, 1, 0), fixed(row.epoch.mean, 3)])
      };
    },
    charts(results) {
      const types = [...new Set(results.rows.map(r => r.dataType))];
      return [
        {
          title: 'Нейрони → точність',
          spec: {
            type: 'line', title: `Нейронів у прихованому шарі → точність (${results.params.epochs} епох)`, xLabel: 'Нейронів (логарифмічна шкала)', yLabel: 'Точність, %', xLog: true, yMax: 100,
            xTicks: results.params.values, yFormat: v => v.toFixed(0),
            series: types.map(t => ({ name: DATA_TITLES[t], points: results.rows.filter(r => r.dataType === t).map(r => statPoint(r.hidden, r.test, 100)) }))
          }
        },
        {
          title: 'Кількість ваг → час епохи',
          spec: {
            type: 'line', title: 'Кількість ваг мережі → час однієї епохи', xLabel: 'Ваг у мережі (7N + 2)', yLabel: 'Час епохи, мс', xFromZero: true,
            series: [{ name: 'Час епохи (сер., мін–макс)', points: results.timing.map(t => statPoint(t.weights, t.epoch)) }],
            fit: { slope: results.fit.slope, intercept: results.fit.intercept, label: `Лінійна регресія, R² = ${results.fit.r2.toFixed(4)}` }
          }
        }
      ];
    },
    conclusion(results) {
      const t = results.timing;
      return `Час епохи зростає з ${fixed(t[0].epoch.mean, 3)} мс (${plural(t[0].hidden, ['нейрон', 'нейрони', 'нейронів'])}) до ${fixed(t[t.length - 1].epoch.mean, 3)} мс (${plural(t[t.length - 1].hidden, ['нейрон', 'нейрони', 'нейронів'])}), лінійно від кількості ваг (R² = ${results.fit.r2.toFixed(4)}). ` +
        [...new Set(results.rows.map(r => r.dataType))].map(type => {
          const rows = results.rows.filter(r => r.dataType === type);
          return `${DATA_TITLES[type]} (медіана): ` + rows.map(r => `${r.hidden} — ${pctOf(r.test.median)} %` + (r.testRuns.some(v => v < FAILED_ACCURACY) ? ` (застряглих ${failedText(r.testRuns)})` : '')).join(', ');
        }).join('; ') + '.';
    }
  },

  // ---------- 6. Набори даних з папок ----------
  datasets: {
    title: 'Набір даних (папки assets) → точність',
    description: 'Навчання на наборах із папок: окремо кожна підпапка (csv/clean, csv/noisy, json/clean, json/noisy), усі чіткі, усі з шумом і вся папка assets. Набори можна вибрати галочками нижче або вибрати іншу папку. Показує, як якість даних впливає на точність (формат файлу впливати не повинен).',
    poolDefault: 'cores',
    needsGroups: true,
    fields: [FIELD.epochs(2000, 'Максимум епох'), FIELD.earlyStop('yes'), FIELD.hidden(8), FIELD.learningRate(0.3)],
    warmUp: () => WARM_UP_TASK,
    async run(ctx, params) {
      const groups = ctx.data.groups.filter(g => g.selected);
      if (groups.length === 0) throw new Error('не вибрано жодного набору даних (галочки під полями експерименту).');
      const tasks = [];
      for (const group of groups) {
        for (let r = 0; r < params.repeats; r++) {
          tasks.push(trainTask(params, { samples: group.packed, dataSeed: dataSeedFor(r), initSeed: initSeedFor(r), group: group.id, repeat: r }));
        }
      }
      ctx.plan(sum(tasks.map(trainUnits)));
      const raw = await Promise.all(tasks.map(task => {
        const { group, repeat } = task;
        const message = Object.assign({}, task);
        delete message.group;
        delete message.repeat;
        return ctx.task(ctx.pool, message, trainUnits(task)).then(result => Object.assign(result, { group, repeat }));
      }));
      const rows = groups.map(group => {
        const runs = raw.filter(run => run.group === group.id);
        return {
          id: group.id, title: group.title, files: group.files.length, count: group.count, loadMs: group.loadMs,
          test: getStats(runs.map(r => r.testAccuracy)), testRuns: runs.map(r => r.testAccuracy),
          sensitivity: getStats(runs.map(r => r.sensitivity)),
          specificity: getStats(runs.map(r => r.specificity)),
          epochs: getStats(runs.map(r => r.epochs)),
          time: getStats(runs.map(r => r.trainTimeMs))
        };
      });
      return { rows, raw };
    },
    table(results) {
      return {
        columns: ['Набір', 'Файлів', 'Прикладів', 'Точність на тестових, % (сер. ± σ)', 'Медіана, %', 'Мін–макс, %', 'Запуски, %', 'Чутливість, %', 'Специфічність, %', 'Епох (сер.)', 'Час навчання, мс'],
        rows: results.rows.map(row => [row.title, row.files, row.count, meanStd(row.test, 100), pctOf(row.test.median), minMax(row.test, 100), runsText(row.testRuns, 1, 100),
          pctOf(row.sensitivity.mean), pctOf(row.specificity.mean), fixed(row.epochs.mean, 0), fixed(row.time.mean, 0)])
      };
    },
    charts(results) {
      const low = Math.min(...results.rows.map(r => r.test.min)) * 100;
      return [{
        title: 'Набір → точність',
        spec: {
          type: 'bar', dots: true, title: 'Набір даних → точність на тестових даних (точка — середнє, планка — мін–макс)', xLabel: 'Набір даних', yLabel: 'Точність, %',
          yMin: Math.max(0, Math.floor((low - 1) / 2) * 2), yMax: 100, yFormat: v => (Number.isInteger(v) ? v.toFixed(0) : v.toFixed(1)),
          categories: results.rows.map(r => r.id),
          series: [{ name: 'Точність, %', values: results.rows.map(r => ({ y: r.test.mean * 100, low: r.test.min * 100, high: r.test.max * 100 })) }]
        }
      }];
    },
    conclusion(results) {
      const best = results.rows.reduce((a, b) => (b.test.mean > a.test.mean ? b : a));
      const worst = results.rows.reduce((a, b) => (b.test.mean < a.test.mean ? b : a));
      return `Найвища точність — «${best.title}» (${meanStd(best.test, 100)} %), найнижча — «${worst.title}» (${meanStd(worst.test, 100)} %).`;
    }
  },

  // ---------- 7. Пошук найкращої конфігурації ----------
  grid: {
    title: 'Пошук найкращої конфігурації: дані × нейрони × швидкість × епохи',
    description: 'Перебираються всі поєднання кількості нейронів і швидкості навчання; кожна мережа навчається до найбільшої кількості епох, а точність перевіряється на кожній контрольній епосі. Найкраща конфігурація вибирається за середньою точністю на ПЕРЕВІРОЧНИХ даних (при рівності — менше епох), а її якість оцінюється на ТЕСТОВИХ даних, яких вибір не бачив.',
    poolDefault: 'cores',
    fields: [
      FIELD.list('hiddenList', 'Нейронів (через кому)', '4, 8, 16', { integer: true, min: 1, max: 128 }),
      FIELD.list('rateList', 'Швидкості навчання (через кому)', '0.05, 0.1, 0.3, 0.6, 0.9', { min: 0.001, max: 0.99 }),
      FIELD.list('checkpoints', 'Епох (контрольні точки, через кому)', '100, 250, 500, 1000, 2000, 5000', { integer: true, min: 1, max: 50000 }),
      FIELD.dataTypes('both'), FIELD.perClass(300)
    ],
    warmUp: () => WARM_UP_TASK,
    async run(ctx, params) {
      const maxEpoch = Math.max(...params.checkpoints);
      const tasks = [];
      for (let r = 0; r < params.repeats; r++) {
        for (const dataType of dataTypesFrom(params.dataTypes)) {
          for (const hidden of params.hiddenList) {
            for (const learningRate of params.rateList) {
              tasks.push(trainTask(params, { dataType, hidden, learningRate, epochs: maxEpoch, errorThresh: NO_EARLY_STOP, checkpoints: params.checkpoints, dataSeed: dataSeedFor(r), initSeed: initSeedFor(r), repeat: r }));
            }
          }
        }
      }
      ctx.plan(sum(tasks.map(t => trainUnits(t) * (1 + t.hidden / 8))));
      const raw = await Promise.all(tasks.map(task => ctx.task(ctx.pool, task, trainUnits(task) * (1 + task.hidden / 8))
        .then(result => Object.assign(result, { dataType: task.dataType, hidden: task.hidden, learningRate: task.learningRate, repeat: task.repeat, network: undefined }))));

      const configs = [];
      for (const dataType of dataTypesFrom(params.dataTypes)) {
        for (const hidden of params.hiddenList) {
          for (const learningRate of params.rateList) {
            const runs = raw.filter(run => run.dataType === dataType && run.hidden === hidden && run.learningRate === learningRate);
            for (const epoch of params.checkpoints) {
              const points = runs.map(run => run.curve.find(p => p.epoch === epoch));
              configs.push({
                dataType, hidden, learningRate, epoch,
                validation: getStats(points.map(p => p.validation)),
                test: getStats(points.map(p => p.test)),
                testRuns: points.map(p => p.test),
                error: getStats(points.map(p => p.error)),
                time: getStats(points.map(p => p.timeMs))
              });
            }
          }
        }
      }
      // Вибір: більша середня точність на перевірочних -> менше епох -> менший час
      const best = {};
      for (const dataType of dataTypesFrom(params.dataTypes)) {
        const list = configs.filter(c => c.dataType === dataType).sort(compareConfigs);
        best[dataType] = list[0];
      }
      return { configs, best, raw: raw.map(r => Object.assign({}, r, { curve: r.curve })) };
    },
    table(results) {
      const rows = [];
      for (const dataType of Object.keys(results.best)) {
        const list = results.configs.filter(c => c.dataType === dataType).sort(compareConfigs);
        const reference = list.find(c => c.hidden === 8 && c.learningRate === 0.3 && c.epoch === 2000);
        const shown = list.slice(0, 12);
        if (reference && !shown.includes(reference)) shown.push(reference);
        for (const c of shown) {
          const mark = c === results.best[dataType] ? '★ найкраща' : (c === reference ? 'як у ЛР2' : '');
          rows.push([DATA_TITLES[dataType], c.hidden, c.learningRate, c.epoch, meanStd(c.validation, 100), meanStd(c.test, 100), pctOf(c.test.median), minMax(c.test, 100),
            runsText(c.testRuns, 1, 100), failedText(c.testRuns), fixed(c.error.mean, 4), fixed(c.time.mean, 0), mark]);
        }
      }
      return { columns: ['Дані', 'Нейронів', 'Швидкість', 'Епох', 'Перевірочна, % (сер. ± σ)', 'Тестова, % (сер. ± σ)', 'Тестова медіана, %', 'Тестова мін–макс, %', 'Тестова: запуски, %', 'Застряглих (< 60 %)', 'Помилка MSE', 'Час, мс', 'Примітка'], rows };
    },
    charts(results) {
      return Object.keys(results.best).map(dataType => {
        const hidden = results.best[dataType].hidden;
        return {
          title: `${DATA_TITLES[dataType]}: епохи × швидкість`,
          spec: {
            type: 'line', title: `${capitalize(DATA_PHRASES[dataType])}, ${plural(hidden, ['нейрон', 'нейрони', 'нейронів'])}: епохи і швидкість → точність на тестових даних`,
            xLabel: 'Епох (логарифмічна шкала)', yLabel: 'Точність, % (середнє)', xLog: true, xTicks: results.params.checkpoints, yFormat: v => v.toFixed(0),
            series: results.params.rateList.map(rate => ({
              name: `швидкість ${rate}`,
              points: results.configs.filter(c => c.dataType === dataType && c.hidden === hidden && c.learningRate === rate).map(c => ({ x: c.epoch, y: c.test.mean * 100 }))
            }))
          }
        };
      });
    },
    conclusion(results) {
      return Object.keys(results.best).map(dataType => {
        const c = results.best[dataType];
        return `${capitalize(DATA_PHRASES[dataType])}: найкраща конфігурація — ${plural(c.hidden, ['нейрон', 'нейрони', 'нейронів'])}, швидкість ${c.learningRate}, ${c.epoch} епох: перевірочна точність ${meanStd(c.validation, 100)} %, тестова ${meanStd(c.test, 100)} % (мін ${pctOf(c.test.min)}, макс ${pctOf(c.test.max)}), час ${fixed(c.time.mean, 0)} мс`;
      }).join('. ') + '.';
    }
  },

  // ---------- 8. Масштабування пулу потоків ----------
  poolScaling: {
    title: 'Паралельність: кількість потоків (Web Workers) → час і прискорення',
    description: 'Той самий набір незалежних задач навчання (за замовчуванням 24 мережі по 500 епох) виконується пулом з різною кількістю Worker\'ів. Час рахується від роздачі задач до отримання останнього результату (запуск пулу вимірюється окремо). Прискорення = час з 1 потоком / час з N потоками, ефективність = прискорення / N.',
    poolDefault: 'cores',
    ownPools: true,
    fields: [
      FIELD.list('workersList', 'Кількість потоків (через кому)', '1, 2, 3, 4, 6, 8, 12', { integer: true, min: 1, max: 64 }),
      { key: 'tasks', label: 'Задач (мереж) у наборі', type: 'number', min: 2, max: 240, default: 24 },
      FIELD.epochs(500, 'Епох у кожній задачі'), FIELD.dataType('noisy'), FIELD.perClass(300), FIELD.hidden(8), FIELD.learningRate(0.3)
    ],
    async run(ctx, params) {
      const tasks = [];
      for (let i = 0; i < params.tasks; i++) {
        tasks.push(trainTask(params, { dataType: params.dataType, errorThresh: NO_EARLY_STOP, dataSeed: dataSeedFor(i), initSeed: initSeedFor(i) }));
      }
      const batchUnits = sum(tasks.map(trainUnits));
      ctx.plan(batchUnits * params.workersList.length * params.repeats);
      const rows = [];
      const raw = [];
      for (const workers of params.workersList) {
        const walls = [], startups = [], taskTimes = [];
        for (let r = 0; r < params.repeats; r++) {
          ctx.checkStopped();
          const { pool, startupMs } = await ctx.createPool(workers);
          const start = performance.now();
          const results = await Promise.all(tasks.map(task => ctx.task(pool, task, trainUnits(task))));
          const wall = performance.now() - start;
          ctx.closePool(pool);
          walls.push(wall);
          startups.push(startupMs);
          taskTimes.push(getStats(results.map(x => x.trainTimeMs)).mean);
          raw.push({ workers, repeat: r, wallMs: wall, startupMs, taskTimesMs: results.map(x => x.trainTimeMs) });
          ctx.log(`Потоків ${workers}, повтор ${r + 1}: ${tasks.length} задач за ${(wall / 1000).toFixed(2)} с`);
        }
        rows.push({ workers, wall: getStats(walls), wallRuns: walls, startup: getStats(startups), taskTime: getStats(taskTimes) });
      }
      const base = rows.find(r => r.workers === 1) || rows[0];
      for (const row of rows) {
        row.speedup = base.wall.mean / row.wall.mean * base.workers;
        row.efficiency = row.speedup / row.workers;
      }
      return { rows, raw, coreCount: ctx.coreCount };
    },
    table(results) {
      return {
        columns: ['Потоків', 'Запуски 1…N, с', 'Мін, с', 'Макс, с', 'Середнє, с', 'Медіана, с', 'σ, с', 'Прискорення', 'Ефективність, %', 'Час однієї задачі, мс', 'Запуск пулу, мс'],
        rows: results.rows.map(row => [row.workers, runsText(row.wallRuns, 2, 0.001), fixed(row.wall.min / 1000, 2), fixed(row.wall.max / 1000, 2), fixed(row.wall.mean / 1000, 2),
          fixed(row.wall.median / 1000, 2), fixed(row.wall.std / 1000, 3), fixed(row.speedup, 2) + '×', fixed(row.efficiency * 100, 0), fixed(row.taskTime.mean, 0), fixed(row.startup.mean, 0)])
      };
    },
    charts(results) {
      const ticks = results.rows.map(r => r.workers);
      return [
        {
          title: 'Потоків → прискорення',
          spec: {
            type: 'line', title: 'Кількість потоків (Web Workers) → прискорення', xLabel: 'Потоків у пулі', yLabel: 'Прискорення, разів', xTicks: ticks, xFromZero: false, yMin: 0,
            // вісь трохи вища за найбільше прискорення: ідеальна лінія обрізається, а виміряні точки не стискаються
            yMax: Math.ceil(Math.max(...results.rows.map(r => r.speedup)) * 1.4),
            series: [{ name: 'Виміряне прискорення', points: results.rows.map(r => ({ x: r.workers, y: r.speedup })) }],
            diagonal: 'Ідеальне прискорення (y = N)',
            marker: { x: results.coreCount, label: `логічних ядер: ${results.coreCount}` }
          }
        },
        {
          title: 'Потоків → час',
          spec: {
            type: 'line', title: 'Кількість потоків → час виконання набору задач', xLabel: 'Потоків у пулі', yLabel: 'Час, с', xTicks: ticks, yMin: 0, yFormat: v => v.toFixed(1),
            series: [{ name: 'Час (сер., мін–макс)', points: results.rows.map(r => ({ x: r.workers, y: r.wall.mean / 1000, low: r.wall.min / 1000, high: r.wall.max / 1000 })) }]
          }
        }
      ];
    },
    conclusion(results) {
      const best = results.rows.reduce((a, b) => (b.speedup > a.speedup ? b : a));
      const base = results.rows[0];
      return `Найбільше прискорення — ${fixed(best.speedup, 2)}× при ${best.workers} потоках (ефективність ${fixed(best.efficiency * 100, 0)} %): ${fixed(base.wall.mean / 1000, 2)} с → ${fixed(best.wall.mean / 1000, 2)} с. Час однієї задачі зростає з ${fixed(base.taskTime.mean, 0)} до ${fixed(best.taskTime.mean, 0)} мс через спільні ресурси ядер.`;
    }
  },

  // ---------- 9. Паралельне навчання однієї мережі ----------
  dataParallel: {
    title: 'Паралельне навчання ОДНІЄЇ мережі (поділ даних і усереднення ваг)',
    description: 'Навчальні приклади діляться на N частин, кожен Worker проходить епоху на своїй частині, після кожної епохи сторінка усереднює ваги і розсилає їх знову. Порівнюється з звичайним навчанням в одному Worker\'і на малому (як у програмі) і великому наборі. Вимірюється час епохи, з нього — обчислення і синхронізація, та точність.',
    poolDefault: 'cores',
    ownPools: true,
    fields: [
      FIELD.list('sizes', 'Прикладів кожного класу (через кому)', '300, 30000', { integer: true, min: 50, max: 100000 }),
      FIELD.list('epochsList', 'Епох для кожного набору (через кому)', '1000, 30', { integer: true, min: 1, max: 10000 }),
      FIELD.list('workersList', 'Потоків (через кому)', '2, 4, 6', { integer: true, min: 2, max: 64 }),
      FIELD.dataType('noisy'), FIELD.hidden(8), FIELD.learningRate(0.3)
    ],
    async run(ctx, params) {
      if (params.epochsList.length !== params.sizes.length) throw new Error('кількість значень «Епох» має дорівнювати кількості наборів.');
      const plans = params.sizes.map((perClass, i) => ({ perClass, epochs: params.epochsList[i] }));
      ctx.plan(sum(plans.map(p => p.perClass * 2 * TRAIN_SHARE * p.epochs / 1000 * (1 + params.workersList.length))) * params.repeats);
      const rows = [];
      const raw = [];
      for (const plan of plans) {
        const units = plan.perClass * 2 * TRAIN_SHARE * plan.epochs / 1000;
        // Звичайне навчання в одному Worker'і (як у програмі)
        const baseRuns = [];
        for (let r = 0; r < params.repeats; r++) {
          ctx.checkStopped();
          const { pool } = await ctx.createPool(1);
          const task = trainTask(params, { dataType: params.dataType, perClass: plan.perClass, epochs: plan.epochs, errorThresh: NO_EARLY_STOP, dataSeed: dataSeedFor(r), initSeed: initSeedFor(r) });
          const result = await ctx.task(pool, task, units);
          ctx.closePool(pool);
          baseRuns.push({ totalMs: result.trainTimeMs, computeMs: result.trainTimeMs, accuracy: result.testAccuracy });
        }
        rows.push(summarizeParallelRows(plan, 'Один Worker (звичайне навчання)', 1, baseRuns));
        raw.push({ plan, workers: 1, runs: baseRuns });

        for (const workers of params.workersList) {
          const runs = [];
          for (let r = 0; r < params.repeats; r++) {
            ctx.checkStopped();
            runs.push(await runDataParallel(ctx, params, plan, workers, r, units));
          }
          rows.push(summarizeParallelRows(plan, `${workers} ${workers > 4 ? "Worker'ів" : "Worker'и"}, усереднення ваг`, workers, runs));
          raw.push({ plan, workers, runs });
        }
      }
      for (const row of rows) {
        const base = rows.find(r => r.perClass === row.perClass && r.workers === 1);
        row.speedup = base.total.mean / row.total.mean;
      }
      return { rows, raw };
    },
    table(results) {
      return {
        columns: ['Прикладів (навчальних)', 'Епох', 'Спосіб', 'Час навчання, мс (сер. ± σ)', 'Мін–макс, мс', 'Епоха, мс', 'З неї обчислення, мс', 'Синхронізація, мс', 'Прискорення', 'Точність, %'],
        rows: results.rows.map(row => [row.trainCount, row.epochs, row.method, meanStd(row.total, 1, 0), minMax(row.total, 1, 0), fixed(row.epochMs, 3),
          fixed(row.computeEpochMs, 3), fixed(row.syncEpochMs, 3), fixed(row.speedup, 2) + '×', meanStd(row.accuracy, 100)])
      };
    },
    charts(results) {
      return [...new Set(results.rows.map(r => r.perClass))].map(perClass => {
        const rows = results.rows.filter(r => r.perClass === perClass);
        return {
          title: `${rows[0].trainCount} прикладів: час епохи`,
          spec: {
            type: 'bar', stacked: true, title: `${rows[0].trainCount} навчальних прикладів: з чого складається час однієї епохи`,
            xLabel: 'Спосіб навчання', yLabel: 'Час епохи, мс',
            categories: rows.map(r => (r.workers === 1 ? '1 Worker (звичайне)' : `${r.workers} ${r.workers > 4 ? "Worker'ів" : "Worker'и"} (усереднення)`)),
            series: [
              { name: 'Обчислення (найповільніший потік)', values: rows.map(r => ({ y: r.computeEpochMs })) },
              { name: 'Синхронізація ваг (повідомлення, усереднення)', values: rows.map(r => ({ y: r.syncEpochMs })) }
            ]
          }
        };
      });
    },
    conclusion(results) {
      return [...new Set(results.rows.map(r => r.perClass))].map(perClass => {
        const rows = results.rows.filter(r => r.perClass === perClass);
        const base = rows[0];
        const best = rows.reduce((a, b) => (b.speedup > a.speedup ? b : a));
        if (best === base) {
          return `${base.trainCount} прикладів: паралельне навчання однієї мережі повільніше за один Worker (найкраще ${fixed(rows[1].speedup, 2)}×), бо синхронізація (${fixed(rows[1].syncEpochMs, 2)} мс) довша за саму епоху (${fixed(base.epochMs, 2)} мс)`;
        }
        return `${base.trainCount} прикладів: найкраще ${fixed(best.speedup, 2)}× при ${best.workers} потоках, точність ${pctOf(best.accuracy.mean)} % проти ${pctOf(base.accuracy.mean)} % в одному Worker'і`;
      }).join('; ') + '.';
    }
  },

  // ---------- 10. Паралельні перезапуски (кнопка "Навчити") ----------
  multiStart: {
    title: 'Паралельні перезапуски: N мереж одночасно, вибір найкращої',
    description: 'Так працює кнопка «Навчити мережу» в ЛР3: N мереж з різними початковими вагами навчаються одночасно в N Worker\'ах на тих самих даних, найкраща вибирається за точністю на перевірочних даних, а оцінюється на тестових. Вимірюється точність вибраної мережі і загальний час (від роздачі задач до останнього результату). Прискорення пулу = N × час однієї мережі (рядок N = 1) / загальний час N мереж. Суму часу мереж у пулі для цього не беремо: у пулі мережі ділять ядра і кожна вчиться повільніше, ніж сама.',
    poolDefault: 'cores',
    ownPools: true,
    fields: [
      FIELD.list('workersList', 'Мереж одночасно (через кому)', '1, 2, 4, 6, 8, 12', { integer: true, min: 1, max: 64 }),
      FIELD.epochs(2000, 'Максимум епох'), FIELD.earlyStop('yes'), FIELD.dataTypes('both'), FIELD.perClass(300), FIELD.hidden(8), FIELD.learningRate(0.3)
    ],
    async run(ctx, params) {
      const types = dataTypesFrom(params.dataTypes);
      const units = trainUnits(trainTask(params, {}));
      ctx.plan(units * sum(params.workersList) * params.repeats * types.length);
      const rows = [];
      const raw = [];
      for (const dataType of types) {
        for (const workers of params.workersList) {
          const selected = [], average = [], walls = [], taskSums = [];
          for (let r = 0; r < params.repeats; r++) {
            ctx.checkStopped();
            const { pool } = await ctx.createPool(workers);
            const start = performance.now();
            const results = await Promise.all(Array.from({ length: workers }, (_, k) =>
              ctx.task(pool, trainTask(params, { dataType, dataSeed: dataSeedFor(r), initSeed: initSeedFor(r, k) }), units)));
            const wall = performance.now() - start;
            ctx.closePool(pool);
            const best = results.reduce((a, b) => (b.validationAccuracy > a.validationAccuracy || (b.validationAccuracy === a.validationAccuracy && b.error < a.error) ? b : a));
            selected.push(best.testAccuracy);
            average.push(getStats(results.map(x => x.testAccuracy)).mean);
            walls.push(wall);
            taskSums.push(sum(results.map(x => x.trainTimeMs)));
            raw.push({ dataType, workers, repeat: r, wallMs: wall, runs: results.map(x => ({ validation: x.validationAccuracy, test: x.testAccuracy, epochs: x.epochs, error: x.error, trainTimeMs: x.trainTimeMs })) });
          }
          rows.push({
            dataType, workers,
            selected: getStats(selected), selectedRuns: selected,
            average: getStats(average),
            wall: getStats(walls),
            taskSum: getStats(taskSums)
          });
        }
      }
      return { rows, raw };
    },
    table(results) {
      return {
        columns: ['Дані', 'Мереж одночасно', 'Точність вибраної, % (сер. ± σ)', 'Медіана, %', 'Мін–макс, %', 'Запуски, %', 'Окрема мережа в середньому, %', 'Час, мс (сер. ± σ)', 'Сума часу мереж у пулі, мс', 'Прискорення пулу'],
        rows: results.rows.map(row => [DATA_TITLES[row.dataType], row.workers, meanStd(row.selected, 100), pctOf(row.selected.median), minMax(row.selected, 100), runsText(row.selectedRuns, 1, 100),
          pctOf(row.average.mean), meanStd(row.wall, 1, 0), fixed(row.taskSum.mean, 0), speedupText(multiStartSpeedup(results, row))])
      };
    },
    charts(results) {
      const types = [...new Set(results.rows.map(r => r.dataType))];
      const ticks = [...new Set(results.rows.map(r => r.workers))];
      return [
        {
          title: 'Мереж одночасно → точність',
          spec: {
            type: 'line', title: 'Мереж навчається одночасно → точність вибраної мережі', xLabel: 'Мереж (потоків) одночасно', yLabel: 'Точність на тестових, %', xTicks: ticks, yMax: 100, yFormat: v => v.toFixed(1),
            series: types.map(t => ({ name: DATA_TITLES[t], points: results.rows.filter(r => r.dataType === t).map(r => statPoint(r.workers, r.selected, 100)) }))
          }
        },
        {
          title: 'Мереж одночасно → час',
          spec: {
            type: 'line', title: 'Мереж навчається одночасно → загальний час', xLabel: 'Мереж (потоків) одночасно', yLabel: 'Час, мс', xTicks: ticks, yMin: 0,
            series: types.map(t => ({ name: DATA_TITLES[t], points: results.rows.filter(r => r.dataType === t).map(r => statPoint(r.workers, r.wall)) }))
          }
        }
      ];
    },
    conclusion(results) {
      return [...new Set(results.rows.map(r => r.dataType))].map(type => {
        const rows = results.rows.filter(r => r.dataType === type);
        const one = rows[0], last = rows[rows.length - 1];
        const speedup = multiStartSpeedup(results, last);
        const speedupPart = speedup !== null && last.workers > 1
          ? ` (по черзі ≈ ${fixed(speedup.sequentialMs, 0)} мс, прискорення пулу ≈ ${fixed(speedup.value, 1)}×)`
          : '';
        return `${DATA_PHRASES[type]}: ${plural(one.workers, ['мережа', 'мережі', 'мереж'])} — ${meanStd(one.selected, 100)} % за ${fixed(one.wall.mean, 0)} мс, ${plural(last.workers, ['мережа', 'мережі', 'мереж'])} — ${meanStd(last.selected, 100)} % за ${fixed(last.wall.mean, 0)} мс${speedupPart}`;
      }).join('; ') + '.';
    }
  }
};

// Прискорення пулу в експерименті "Паралельні перезапуски".
// N мереж по черзі навчались би ≈ N × час однієї мережі, виміряний окремо (рядок N = 1 тих самих даних).
// Суму часу мереж, виміряних у пулі, для цього не беремо: там мережі ділять ядра і кожна вчиться
// повільніше, ніж сама (експеримент "Кількість потоків"), тож сума завищила б прискорення майже вдвічі.
function multiStartSpeedup(results, row) {
  const base = results.rows.find(r => r.dataType === row.dataType && r.workers === 1);
  if (!base) return null;
  const sequentialMs = row.workers * base.wall.mean;
  return { sequentialMs, value: sequentialMs / row.wall.mean };
}

function speedupText(speedup) {
  return speedup === null ? '—' : `${fixed(speedup.value, 1)}×`;
}

// Порівняння конфігурацій для вибору найкращої (сітка)
function compareConfigs(a, b) {
  if (Math.abs(b.validation.mean - a.validation.mean) > 1e-9) return b.validation.mean - a.validation.mean;
  if (a.epoch !== b.epoch) return a.epoch - b.epoch;
  return a.time.mean - b.time.mean;
}

// ---------- Паралельне навчання однієї мережі: координатор ----------
//
// 1. Дані генеруються з seed, діляться 70/10/20, навчальні - на workers частин.
// 2. Кожен Worker отримує свою частину (shardInit) і однакові початкові ваги.
// 3. Кожна епоха: ваги -> усі Worker'и (shardEpoch) -> кожен навчає свою копію на своїй частині ->
//    сторінка усереднює ваги пропорційно розміру частин. Наступна епоха починається з середніх ваг.
async function runDataParallel(ctx, params, plan, workers, repeat, units) {
  const random = createSeededRandom(dataSeedFor(repeat));
  const nativeRandom = Math.random;
  Math.random = random;
  let samples;
  try {
    samples = generateDataset(plan.perClass, DATA_TYPES[params.dataType]);
  } finally {
    Math.random = nativeRandom;
  }
  const { train, test } = splitSamples(samples, random);
  const shardSize = Math.ceil(train.length / workers);
  const shards = [];
  for (let i = 0; i < workers; i++) shards.push(train.slice(i * shardSize, (i + 1) * shardSize));

  const { pool } = await ctx.createPool(workers);
  try {
    const inits = await Promise.all(shards.map((shard, i) => pool.runOn(i, { op: 'shardInit', samples: packSamples(shard), hidden: params.hidden, learningRate: params.learningRate, initSeed: initSeedFor(repeat) })));
    let weights = inits[0].weights;
    const counts = inits.map(x => x.count);
    const totalCount = sum(counts);
    let computeMs = 0;
    const start = performance.now();
    for (let epoch = 0; epoch < plan.epochs; epoch++) {
      ctx.checkStopped();
      const results = await Promise.all(shards.map((_, i) => pool.runOn(i, { op: 'shardEpoch', weights: weights.slice() })));
      // Усереднення: кожна вага = сума (вага в частині × розмір частини) / усього прикладів
      const average = new Float64Array(weights.length);
      results.forEach((result, i) => {
        const share = counts[i] / totalCount;
        for (let k = 0; k < average.length; k++) average[k] += result.weights[k] * share;
      });
      weights = average;
      computeMs += Math.max(...results.map(x => x.computeMs));
      ctx.advance(units / plan.epochs);
    }
    const totalMs = performance.now() - start;
    const net = networkFromFlatWeights(weights, params.hidden);
    return { totalMs, computeMs, accuracy: evaluateNetwork(net, test).accuracy };
  } finally {
    ctx.closePool(pool);
  }
}

function summarizeParallelRows(plan, method, workers, runs) {
  const total = getStats(runs.map(r => r.totalMs));
  const compute = getStats(runs.map(r => r.computeMs));
  return {
    perClass: plan.perClass, trainCount: Math.round(plan.perClass * 2 * TRAIN_SHARE), epochs: plan.epochs, method, workers,
    total, totalRuns: runs.map(r => r.totalMs),
    epochMs: total.mean / plan.epochs,
    computeEpochMs: compute.mean / plan.epochs,
    syncEpochMs: Math.max(0, (total.mean - compute.mean) / plan.epochs),
    accuracy: getStats(runs.map(r => r.accuracy))
  };
}
