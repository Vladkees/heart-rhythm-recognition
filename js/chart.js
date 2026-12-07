// Графік ритму на canvas.
// Кожен удар серця намальовано як спрощений зубець ЕКГ, над ударами підписано інтервали між ними.

const CHART_PADDING = 40;   // відступ від країв, px
const CHART_MARGIN_TIME = 0.4;  // скільки секунд показати до першого удару і після останнього

const CHART_COLORS = {
  background: '#ffffff',
  grid: '#f6dfdf',
  line: '#37474f',
  normal: '#2e7d32',
  arrhythmia: '#c62828',
  text: '#37474f',
  muted: '#90a4ae'
};

// Сітка, як на папері для ЕКГ
function drawGrid(ctx, width, height) {
  ctx.fillStyle = CHART_COLORS.background;
  ctx.fillRect(0, 0, width, height);

  ctx.strokeStyle = CHART_COLORS.grid;
  ctx.lineWidth = 1;
  ctx.beginPath();
  for (let x = 0; x <= width; x += 20) {
    ctx.moveTo(x + 0.5, 0);
    ctx.lineTo(x + 0.5, height);
  }
  for (let y = 0; y <= height; y += 20) {
    ctx.moveTo(0, y + 0.5);
    ctx.lineTo(width, y + 0.5);
  }
  ctx.stroke();
}

// Порожній графік з підказкою (поки не введено всі 4 інтервали)
function drawEmptyChart(canvas) {
  const ctx = canvas.getContext('2d');
  drawGrid(ctx, canvas.width, canvas.height);

  ctx.fillStyle = CHART_COLORS.muted;
  ctx.font = '18px "Segoe UI", Arial';
  ctx.textAlign = 'center';
  ctx.fillText('Тут з\'явиться графік ритму, коли будуть введені всі 4 інтервали', canvas.width / 2, canvas.height / 2);
}

// result - відповідь мережі (з функції recognize) або null, якщо ще не розпізнавали
function drawRhythmChart(canvas, intervals, result) {
  const label = result ? result.label : null;
  const ctx = canvas.getContext('2d');
  const width = canvas.width;
  const height = canvas.height;
  drawGrid(ctx, width, height);

  // Моменти ударів у секундах (5 ударів дають 4 інтервали)
  const beatTimes = [CHART_MARGIN_TIME];
  for (const interval of intervals) {
    beatTimes.push(beatTimes[beatTimes.length - 1] + interval);
  }
  const totalTime = beatTimes[beatTimes.length - 1] + CHART_MARGIN_TIME;

  // Переводимо секунди в пікселі по горизонталі
  const pxPerSecond = (width - 2 * CHART_PADDING) / totalTime;
  const timeToX = time => CHART_PADDING + time * pxPerSecond;

  const baseline = height * 0.66;   // рівень "нуля" лінії
  const amplitude = height * 0.38;  // висота найбільшого зубця

  // Якщо інтервали дуже короткі, звужуємо зубці, щоб вони не налазили один на одного
  const beatScale = Math.min(1, Math.min(...intervals) * pxPerSecond / 95);

  let lineColor = CHART_COLORS.line;
  if (label === CLASS_NORMAL) lineColor = CHART_COLORS.normal;
  if (label === CLASS_ARRHYTHMIA) lineColor = CHART_COLORS.arrhythmia;

  ctx.strokeStyle = lineColor;
  ctx.lineWidth = 2;
  ctx.lineJoin = 'round';
  ctx.beginPath();
  ctx.moveTo(timeToX(0), baseline);
  for (const time of beatTimes) {
    drawBeat(ctx, timeToX(time), baseline, amplitude, beatScale);
  }
  ctx.lineTo(timeToX(totalTime), baseline);
  ctx.stroke();

  drawIntervalLabels(ctx, intervals, beatTimes, timeToX, baseline - amplitude - 16);
  drawTimeAxis(ctx, totalTime, timeToX, height - 12);
  drawChartTitle(ctx, intervals, result, width);
}

// Один удар: P-хвиля, QRS-комплекс і T-хвиля (дуже спрощено).
// x - момент удару (вершина зубця R), scale - наскільки стиснути по ширині
function drawBeat(ctx, x, baseline, amplitude, scale) {
  const s = scale;
  ctx.lineTo(x - 36 * s, baseline);
  ctx.quadraticCurveTo(x - 27 * s, baseline - amplitude * 0.15, x - 18 * s, baseline); // P
  ctx.lineTo(x - 6 * s, baseline);
  ctx.lineTo(x - 3 * s, baseline + amplitude * 0.1);   // Q
  ctx.lineTo(x, baseline - amplitude);                  // R
  ctx.lineTo(x + 4 * s, baseline + amplitude * 0.25);   // S
  ctx.lineTo(x + 8 * s, baseline);
  ctx.lineTo(x + 20 * s, baseline);
  ctx.quadraticCurveTo(x + 34 * s, baseline - amplitude * 0.3, x + 48 * s, baseline); // T
}

// Стрілки між сусідніми ударами і тривалість інтервалу над ними
function drawIntervalLabels(ctx, intervals, beatTimes, timeToX, y) {
  ctx.strokeStyle = CHART_COLORS.muted;
  ctx.fillStyle = CHART_COLORS.text;
  ctx.lineWidth = 1;
  ctx.font = '14px "Segoe UI", Arial';
  ctx.textAlign = 'center';

  intervals.forEach((interval, i) => {
    const x1 = timeToX(beatTimes[i]) + 3;
    const x2 = timeToX(beatTimes[i + 1]) - 3;

    ctx.beginPath();
    ctx.moveTo(x1, y);
    ctx.lineTo(x2, y);
    ctx.moveTo(x1 + 5, y - 4);
    ctx.lineTo(x1, y);
    ctx.lineTo(x1 + 5, y + 4);
    ctx.moveTo(x2 - 5, y - 4);
    ctx.lineTo(x2, y);
    ctx.lineTo(x2 - 5, y + 4);
    ctx.stroke();

    ctx.fillText(interval.toFixed(2) + ' с', (x1 + x2) / 2, y - 7);
  });
}

// Підписи часу внизу: 0 с, 1 с, 2 с ...
function drawTimeAxis(ctx, totalTime, timeToX, y) {
  ctx.fillStyle = CHART_COLORS.muted;
  ctx.font = '12px "Segoe UI", Arial';
  ctx.textAlign = 'center';
  for (let time = 0; time <= totalTime; time++) {
    ctx.fillText(time + ' с', timeToX(time), y);
  }
}

// Зверху: пульс, різниця інтервалів і результат (щоб збережена картинка була зрозумілою сама по собі)
function drawChartTitle(ctx, intervals, result, width) {
  const pulse = Math.round(60 / getMean(intervals));
  const difference = Math.max(...intervals) - Math.min(...intervals);
  const irregularity = Math.round(getIrregularity(intervals) * 100);

  ctx.textAlign = 'left';
  ctx.font = '15px "Segoe UI", Arial';
  ctx.fillStyle = CHART_COLORS.text;
  ctx.fillText(`Пульс: ${pulse} уд/хв     Різниця інтервалів: ${difference.toFixed(2)} с (${irregularity}%)`, CHART_PADDING, 28);

  if (result) {
    ctx.textAlign = 'right';
    ctx.font = 'bold 16px "Segoe UI", Arial';
    ctx.fillStyle = result.label === CLASS_NORMAL ? CHART_COLORS.normal : CHART_COLORS.arrhythmia;
    const confidence = Math.round(result.confidence * 100);
    ctx.fillText(`${CLASS_TITLES[result.label]}, впевненість ${confidence}%`, width - CHART_PADDING, 28);
  }
}
