// Графіки результатів бенчмарку на canvas: лінійний (з розкидом мін–макс) і стовпчиковий (з планками похибок).
//
// Графік малюється у 2 рази більшій роздільній здатності, ніж показується на сторінці, щоб збережене
// зображення (PNG, JPG, BMP) було чітким і в звіті. Кольори серій - у фіксованому порядку
// (перевірена палітра, яку розрізняють і люди з порушенням кольорового зору), текст - лише нейтральний.
//
// spec = {
//   type: 'line' | 'bar',
//   title, xLabel, yLabel,
//   xLog, yLog            - логарифмічна шкала по осі
//   yMin, yMax            - межі осі Y (якщо не задано - за даними)
//   xFormat, yFormat      - як підписувати значення
//   series: line - [{ name, points: [{ x, y, low, high }] }]
//           bar  - [{ name, values: [{ y, low, high }] }], categories: [назви груп]
//   stacked               - для bar: серії ставляться одна на одну
//   diagonal              - для line: пунктирна лінія y = x (ідеальне прискорення)
//   fit                   - для line: { slope, intercept, label } пряма лінійної регресії
//   marker                - для line: { x, label } вертикальна пунктирна позначка
// }

const CHART_SERIES_COLORS = ['#2a78d6', '#eb6834', '#1baf7a', '#eda100', '#e87ba4', '#008300', '#6250d6', '#e34948'];
const CHART_INK = {
  surface: '#ffffff',
  primary: '#1b1b1a',
  secondary: '#52514e',
  muted: '#8a8984',
  grid: '#ebeae6',
  axis: '#bdbcb5'
};
const CHART_WIDTH = 1100;    // логічний розмір (CSS-пікселі)
const CHART_HEIGHT = 540;
const CHART_SCALE = 2;       // у скільки разів більше пікселів у самому зображенні
const CHART_FONT = '"Segoe UI", Arial, sans-serif';

function drawBenchChart(canvas, spec) {
  canvas.width = CHART_WIDTH * CHART_SCALE;
  canvas.height = CHART_HEIGHT * CHART_SCALE;
  const ctx = canvas.getContext('2d');
  ctx.setTransform(CHART_SCALE, 0, 0, CHART_SCALE, 0, 0);
  ctx.fillStyle = CHART_INK.surface;
  ctx.fillRect(0, 0, CHART_WIDTH, CHART_HEIGHT);
  canvas.chartHits = [];   // точки для підказки при наведенні мишею

  if (!spec) {
    ctx.fillStyle = CHART_INK.muted;
    ctx.font = `18px ${CHART_FONT}`;
    ctx.textAlign = 'center';
    ctx.fillText('Тут з\'явиться графік результатів, коли бенчмарк завершиться', CHART_WIDTH / 2, CHART_HEIGHT / 2);
    return;
  }

  const seriesCount = spec.series.length;
  const directLabels = spec.type === 'line' && seriesCount >= 2 && seriesCount <= 4;
  const area = {
    left: 92,
    right: CHART_WIDTH - (directLabels ? 130 : 36),
    top: seriesCount > 1 || spec.diagonal || spec.fit ? 92 : 64,
    bottom: CHART_HEIGHT - 70
  };

  drawChartTitleAndLegend(ctx, spec, area);
  if (spec.type === 'bar') {
    drawBarChartBody(ctx, canvas, spec, area);
  } else {
    drawLineChartBody(ctx, canvas, spec, area, directLabels);
  }
}

// ---------- Шкали ----------

function makeScale(min, max, from, to, isLog) {
  if (isLog) {
    const lmin = Math.log10(min), lmax = Math.log10(max);
    return v => from + (Math.log10(v) - lmin) / (lmax - lmin || 1) * (to - from);
  }
  return v => from + (v - min) / (max - min || 1) * (to - from);
}

// "Гарні" поділки осі: 0, 20, 40 ... або 0.5, 1, 1.5 ...
function niceTicks(min, max, count = 5) {
  const span = max - min || Math.abs(max) || 1;
  const rawStep = span / count;
  const power = Math.pow(10, Math.floor(Math.log10(rawStep)));
  const step = [1, 2, 2.5, 5, 10].map(m => m * power).find(s => s >= rawStep) || rawStep;
  const start = Math.floor(min / step) * step;
  const end = Math.ceil(max / step) * step;
  const ticks = [];
  for (let v = start; v <= end + step / 2; v += step) ticks.push(Math.round(v / step) * step);
  return ticks;
}

function logTicks(min, max) {
  const ticks = [];
  for (let p = Math.floor(Math.log10(min)); p <= Math.ceil(Math.log10(max)); p++) {
    for (const m of [1, 2, 5]) {
      const v = m * Math.pow(10, p);
      if (v >= min * 0.999 && v <= max * 1.001) ticks.push(v);
    }
  }
  return ticks;
}

function defaultFormat(v) {
  if (Math.abs(v) >= 10000) return (v / 1000).toFixed(0) + 'k';
  if (Math.abs(v) >= 100) return String(Math.round(v));
  if (Math.abs(v) >= 10) return String(Math.round(v * 10) / 10);
  return String(Math.round(v * 1000) / 1000);
}

// ---------- Заголовок, легенда, осі ----------

function drawChartTitleAndLegend(ctx, spec, area) {
  ctx.textBaseline = 'alphabetic';
  ctx.fillStyle = CHART_INK.primary;
  ctx.font = `600 20px ${CHART_FONT}`;
  ctx.textAlign = 'left';
  ctx.fillText(spec.title, area.left - 60, 34);

  // Легенда - рядок під заголовком (для двох і більше серій або допоміжних ліній)
  const items = spec.series.map((s, i) => ({ name: s.name, color: CHART_SERIES_COLORS[i % 8], kind: spec.type === 'bar' ? 'box' : 'line' }));
  if (spec.diagonal) items.push({ name: spec.diagonal, color: CHART_INK.muted, kind: 'dash' });
  if (spec.fit) items.push({ name: spec.fit.label, color: CHART_INK.secondary, kind: 'dash' });
  if (items.length < 2) return;

  ctx.font = `14px ${CHART_FONT}`;
  let x = area.left - 60;
  let y = 64;
  for (const item of items) {
    const width = ctx.measureText(item.name).width + 40;
    if (x + width > CHART_WIDTH - 20) {
      x = area.left - 60;
      y += 22;
    }
    ctx.strokeStyle = item.color;
    ctx.fillStyle = item.color;
    if (item.kind === 'box') {
      roundRect(ctx, x, y - 10, 14, 12, 3);
      ctx.fill();
    } else {
      ctx.lineWidth = 2.5;
      ctx.setLineDash(item.kind === 'dash' ? [6, 4] : []);
      ctx.beginPath();
      ctx.moveTo(x, y - 4);
      ctx.lineTo(x + 18, y - 4);
      ctx.stroke();
      ctx.setLineDash([]);
    }
    ctx.fillStyle = CHART_INK.secondary;
    ctx.textAlign = 'left';
    ctx.fillText(item.name, x + 24, y);
    x += width;
  }
}

function drawAxes(ctx, spec, area, xTicks, xScale, yTicks, yScale, xFormat, yFormat) {
  // Горизонтальна сітка - світла, щоб не відволікала від даних
  ctx.lineWidth = 1;
  ctx.font = `13px ${CHART_FONT}`;
  ctx.fillStyle = CHART_INK.secondary;
  ctx.textAlign = 'right';
  ctx.textBaseline = 'middle';
  for (const v of yTicks) {
    const y = Math.round(yScale(v)) + 0.5;
    ctx.strokeStyle = CHART_INK.grid;
    ctx.beginPath();
    ctx.moveTo(area.left, y);
    ctx.lineTo(area.right, y);
    ctx.stroke();
    ctx.fillText(yFormat(v), area.left - 10, y);
  }

  // Вісь X
  ctx.strokeStyle = CHART_INK.axis;
  ctx.beginPath();
  ctx.moveTo(area.left, area.bottom + 0.5);
  ctx.lineTo(area.right, area.bottom + 0.5);
  ctx.stroke();
  ctx.textAlign = 'center';
  ctx.textBaseline = 'top';
  for (const tick of xTicks) {
    const x = xScale(tick.value);
    ctx.strokeStyle = CHART_INK.axis;
    ctx.beginPath();
    ctx.moveTo(x, area.bottom);
    ctx.lineTo(x, area.bottom + 5);
    ctx.stroke();
    ctx.fillText(tick.label !== undefined ? tick.label : xFormat(tick.value), x, area.bottom + 9);
  }

  // Підписи осей
  ctx.fillStyle = CHART_INK.secondary;
  ctx.font = `14px ${CHART_FONT}`;
  ctx.textBaseline = 'alphabetic';
  ctx.fillText(spec.xLabel || '', (area.left + area.right) / 2, CHART_HEIGHT - 18);
  ctx.save();
  ctx.translate(24, (area.top + area.bottom) / 2);
  ctx.rotate(-Math.PI / 2);
  ctx.fillText(spec.yLabel || '', 0, 0);
  ctx.restore();
}

// ---------- Лінійний графік ----------

function drawLineChartBody(ctx, canvas, spec, area, directLabels) {
  const points = spec.series.flatMap(s => s.points);
  const xs = points.map(p => p.x);
  const ysAll = points.flatMap(p => [p.y, p.low, p.high]).filter(v => typeof v === 'number' && isFinite(v));
  if (spec.diagonal) ysAll.push(...xs);

  let xMin = Math.min(...xs), xMax = Math.max(...xs);
  if (!spec.xLog && spec.xFromZero) xMin = 0;
  let yMin = spec.yMin !== undefined ? spec.yMin : Math.min(...ysAll);
  let yMax = spec.yMax !== undefined ? spec.yMax : Math.max(...ysAll);
  if (!spec.yLog && spec.yMin === undefined && yMin > 0 && yMin < (yMax - yMin) * 0.6) yMin = 0;

  let yTickValues;
  if (spec.yLog) {
    yTickValues = logTicks(yMin, yMax);
    yMin = Math.min(yMin, yTickValues[0]);
    yMax = Math.max(yMax, yTickValues[yTickValues.length - 1]);
  } else {
    yTickValues = niceTicks(yMin, yMax);
    if (spec.yMin === undefined) yMin = yTickValues[0];
    if (spec.yMax === undefined) yMax = yTickValues[yTickValues.length - 1];
    yTickValues = yTickValues.filter(v => v >= yMin - 1e-9 && v <= yMax + 1e-9);
  }

  // Невеликий відступ по X, щоб крайні точки не лежали на рамці
  const xPad = spec.xLog ? 0 : (xMax - xMin) * 0.03;
  const xScale = makeScale(spec.xLog ? xMin / 1.15 : xMin - xPad, spec.xLog ? xMax * 1.15 : xMax + xPad, area.left, area.right, spec.xLog);
  const yScale = makeScale(yMin, yMax, area.bottom, area.top, spec.yLog);
  const xFormat = spec.xFormat || defaultFormat;
  const yFormat = spec.yFormat || defaultFormat;

  let xTickValues;
  if (spec.xTicks) xTickValues = spec.xTicks;
  else if (spec.xLog) xTickValues = logTicks(xMin, xMax);
  else xTickValues = niceTicks(xMin, xMax, 6).filter(v => v >= xMin - xPad && v <= xMax + xPad);
  drawAxes(ctx, spec, area, xTickValues.map(v => ({ value: v })), xScale, yTickValues, yScale, xFormat, yFormat);

  ctx.save();
  ctx.beginPath();
  ctx.rect(area.left, area.top - 6, area.right - area.left, area.bottom - area.top + 6);
  ctx.clip();

  // Допоміжні лінії: ідеальне прискорення, лінійна регресія, вертикальна позначка
  ctx.setLineDash([6, 4]);
  ctx.lineWidth = 1.5;
  if (spec.diagonal) {
    ctx.strokeStyle = CHART_INK.muted;
    ctx.beginPath();
    ctx.moveTo(xScale(xMin), yScale(xMin));
    ctx.lineTo(xScale(xMax), yScale(xMax));
    ctx.stroke();
  }
  if (spec.fit) {
    ctx.strokeStyle = CHART_INK.secondary;
    ctx.beginPath();
    ctx.moveTo(xScale(xMin), yScale(spec.fit.intercept + spec.fit.slope * xMin));
    ctx.lineTo(xScale(xMax), yScale(spec.fit.intercept + spec.fit.slope * xMax));
    ctx.stroke();
  }
  if (spec.marker) {
    ctx.strokeStyle = CHART_INK.axis;
    const x = xScale(spec.marker.x);
    ctx.beginPath();
    ctx.moveTo(x, area.top);
    ctx.lineTo(x, area.bottom);
    ctx.stroke();
  }
  ctx.setLineDash([]);

  // Смуга розкиду (мін–макс) під лінією - напівпрозора
  spec.series.forEach((series, i) => {
    const pts = series.points.filter(p => p.low !== undefined && p.high !== undefined);
    if (pts.length < 2) return;
    ctx.fillStyle = hexToRgba(CHART_SERIES_COLORS[i % 8], 0.14);
    ctx.beginPath();
    pts.forEach((p, k) => (k === 0 ? ctx.moveTo(xScale(p.x), yScale(p.high)) : ctx.lineTo(xScale(p.x), yScale(p.high))));
    for (let k = pts.length - 1; k >= 0; k--) ctx.lineTo(xScale(pts[k].x), yScale(pts[k].low));
    ctx.closePath();
    ctx.fill();
  });

  // Лінії і маркери
  spec.series.forEach((series, i) => {
    const color = CHART_SERIES_COLORS[i % 8];
    ctx.strokeStyle = color;
    ctx.lineWidth = 2.5;
    ctx.lineJoin = 'round';
    ctx.beginPath();
    series.points.forEach((p, k) => (k === 0 ? ctx.moveTo(xScale(p.x), yScale(p.y)) : ctx.lineTo(xScale(p.x), yScale(p.y))));
    ctx.stroke();
    for (const p of series.points) {
      const x = xScale(p.x), y = yScale(p.y);
      ctx.fillStyle = CHART_INK.surface;
      ctx.beginPath();
      ctx.arc(x, y, 6, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = color;
      ctx.beginPath();
      ctx.arc(x, y, 4.5, 0, Math.PI * 2);
      ctx.fill();
      canvas.chartHits.push({ x, y, text: hitText(spec, series.name, xFormat(p.x), p, yFormat) });
    }
  });
  ctx.restore();

  if (spec.marker) {
    ctx.fillStyle = CHART_INK.secondary;
    ctx.font = `13px ${CHART_FONT}`;
    ctx.textAlign = 'left';
    ctx.fillText(spec.marker.label, xScale(spec.marker.x) + 6, area.top + 14);
  }

  // Підписи серій праворуч від останньої точки (для 2-4 серій), розсунуті, щоб не налазили
  if (directLabels) {
    const labels = spec.series.map((s, i) => {
      const last = s.points[s.points.length - 1];
      return { name: s.name, y: yScale(last.y), x: xScale(last.x), color: CHART_SERIES_COLORS[i % 8] };
    }).sort((a, b) => a.y - b.y);
    for (let k = 1; k < labels.length; k++) {
      if (labels[k].y - labels[k - 1].y < 18) labels[k].y = labels[k - 1].y + 18;
    }
    ctx.font = `600 13px ${CHART_FONT}`;
    ctx.textAlign = 'left';
    ctx.textBaseline = 'middle';
    for (const label of labels) {
      ctx.fillStyle = label.color;
      ctx.fillRect(area.right + 10, label.y - 1, 8, 3);
      ctx.fillStyle = CHART_INK.primary;
      ctx.fillText(shortenLabel(ctx, label.name, 100), area.right + 22, label.y);
    }
    ctx.textBaseline = 'alphabetic';
  }
}

// ---------- Стовпчиковий графік ----------

function drawBarChartBody(ctx, canvas, spec, area) {
  const categories = spec.categories;
  const seriesCount = spec.series.length;
  let yMax = 0;
  for (let c = 0; c < categories.length; c++) {
    if (spec.stacked) {
      yMax = Math.max(yMax, spec.series.reduce((sum, s) => sum + (s.values[c] ? s.values[c].y : 0), 0));
    } else {
      for (const s of spec.series) {
        const v = s.values[c];
        if (v) yMax = Math.max(yMax, v.high !== undefined ? v.high : v.y);
      }
    }
  }
  let yMin = spec.yMin !== undefined ? spec.yMin : 0;
  if (spec.yMax !== undefined) yMax = spec.yMax;
  let yTicks = niceTicks(yMin, yMax);
  if (spec.yMax === undefined) yMax = yTicks[yTicks.length - 1];
  yTicks = yTicks.filter(v => v >= yMin - 1e-9 && v <= yMax + 1e-9);
  const yScale = makeScale(yMin, yMax, area.bottom, area.top, false);
  const yFormat = spec.yFormat || defaultFormat;

  const groupWidth = (area.right - area.left) / categories.length;
  const xScale = v => area.left + groupWidth * (v + 0.5);
  drawAxes(ctx, spec, area, categories.map((name, i) => ({ value: i, label: name })), xScale, yTicks, yScale, defaultFormat, yFormat);

  const barSlots = spec.stacked ? 1 : seriesCount;
  const barWidth = Math.min(64, (groupWidth * 0.7) / barSlots);
  const gap = 2;   // 2 px між сусідніми стовпчиками
  for (let c = 0; c < categories.length; c++) {
    let stackBase = yMin;
    spec.series.forEach((series, i) => {
      const v = series.values[c];
      if (!v) return;
      const color = CHART_SERIES_COLORS[i % 8];
      const slot = spec.stacked ? 0 : i;
      const x = xScale(c) - (barSlots * barWidth) / 2 + slot * barWidth + gap / 2;
      const bottomValue = spec.stacked ? stackBase : yMin;
      const topValue = spec.stacked ? stackBase + v.y : v.y;
      const yTop = yScale(topValue);
      const yBottom = yScale(bottomValue) - (spec.stacked && i > 0 ? gap : 0);
      ctx.fillStyle = color;
      if (spec.dots) {
        // Точковий графік: вісь не починається з нуля, тому стовпчики тут спотворили б різницю -
        // показуємо лише точку (середнє) і планку мін–макс
        const cx = x + (barWidth - gap) / 2;
        ctx.fillStyle = CHART_INK.surface;
        ctx.beginPath();
        ctx.arc(cx, yTop, 8, 0, Math.PI * 2);
        ctx.fill();
        ctx.fillStyle = color;
        ctx.beginPath();
        ctx.arc(cx, yTop, 6.5, 0, Math.PI * 2);
        ctx.fill();
      } else {
        const isTop = !spec.stacked || i === seriesCount - 1;
        roundRect(ctx, x, yTop, barWidth - gap, Math.max(1, yBottom - yTop), isTop ? 4 : 0, true);
        ctx.fill();
      }
      if (spec.stacked) stackBase += v.y;

      // Планка похибки: від мінімуму до максимуму повторних запусків
      if (!spec.stacked && v.low !== undefined && v.high !== undefined) {
        const cx = x + (barWidth - gap) / 2;
        ctx.strokeStyle = CHART_INK.primary;
        ctx.lineWidth = 1.5;
        ctx.beginPath();
        ctx.moveTo(cx, yScale(v.low));
        ctx.lineTo(cx, yScale(v.high));
        ctx.moveTo(cx - 6, yScale(v.low));
        ctx.lineTo(cx + 6, yScale(v.low));
        ctx.moveTo(cx - 6, yScale(v.high));
        ctx.lineTo(cx + 6, yScale(v.high));
        ctx.stroke();
      }
      canvas.chartHits.push({ x: x + barWidth / 2, y: yTop, text: hitText(spec, series.name, categories[c], v, yFormat) });
    });
  }
}

// ---------- Допоміжне ----------

function hitText(spec, seriesName, xText, p, yFormat) {
  let text = `${seriesName}: ${xText} → ${yFormat(p.y)}`;
  if (p.low !== undefined && p.high !== undefined) text += ` (мін ${yFormat(p.low)}, макс ${yFormat(p.high)})`;
  return text;
}

function roundRect(ctx, x, y, width, height, radius, topOnly = false) {
  const r = Math.min(radius, width / 2, height);
  ctx.beginPath();
  ctx.moveTo(x, y + height);
  ctx.lineTo(x, y + r);
  ctx.quadraticCurveTo(x, y, x + r, y);
  ctx.lineTo(x + width - r, y);
  ctx.quadraticCurveTo(x + width, y, x + width, y + r);
  if (topOnly) {
    ctx.lineTo(x + width, y + height);
  } else {
    ctx.lineTo(x + width, y + height - r);
    ctx.quadraticCurveTo(x + width, y + height, x + width - r, y + height);
    ctx.lineTo(x + r, y + height);
    ctx.quadraticCurveTo(x, y + height, x, y + height - r);
  }
  ctx.closePath();
}

function hexToRgba(hex, alpha) {
  const n = parseInt(hex.slice(1), 16);
  return `rgba(${(n >> 16) & 255}, ${(n >> 8) & 255}, ${n & 255}, ${alpha})`;
}

function shortenLabel(ctx, text, maxWidth) {
  if (ctx.measureText(text).width <= maxWidth) return text;
  while (text.length > 3 && ctx.measureText(text + '…').width > maxWidth) text = text.slice(0, -1);
  return text + '…';
}

// Підказка при наведенні мишею: найближча точка в радіусі 24 px
function attachChartTooltip(canvas, tooltip) {
  canvas.addEventListener('mousemove', event => {
    const rect = canvas.getBoundingClientRect();
    const x = (event.clientX - rect.left) * (CHART_WIDTH / rect.width);
    const y = (event.clientY - rect.top) * (CHART_HEIGHT / rect.height);
    let best = null, bestDistance = 24;
    for (const hit of canvas.chartHits || []) {
      const d = Math.hypot(hit.x - x, hit.y - y);
      if (d < bestDistance) {
        best = hit;
        bestDistance = d;
      }
    }
    if (best === null) {
      tooltip.hidden = true;
      return;
    }
    tooltip.textContent = best.text;
    tooltip.hidden = false;
    tooltip.style.left = (best.x * rect.width / CHART_WIDTH) + 'px';
    tooltip.style.top = (best.y * rect.height / CHART_HEIGHT) + 'px';
  });
  canvas.addEventListener('mouseleave', () => {
    tooltip.hidden = true;
  });
}
