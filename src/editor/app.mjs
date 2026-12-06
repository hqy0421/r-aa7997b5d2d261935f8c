import { readProject, measurementKey, withBand } from '../design/project.mjs';
import { sampleLabels, sampleProject } from '../design/samples.mjs';
import { makePlan } from '../geometry/plan.mjs';
import { evaluateReading, makeReport, statusLabels as statusText } from '../inspection/report.mjs';
import { previewSvg, templateSvg } from '../template/svg.mjs';
import { fromProjectText, loadDraft, maxFileBytes, projectText, saveDraft } from '../records/project-file.mjs';
import { benchDesk } from './bench-desk.mjs';
import { caliperDesk } from './caliper-desk.mjs';
import { compareDesk } from './compare-desk.mjs';
import { crossingsDesk } from './crossings.mjs';
import { importDesk } from './import-desk.mjs';
import { inspectionDesk } from './inspection-desk.mjs';
import { profileDesk } from './profile-desk.mjs';
import { roundDesk } from './round-desk.mjs';
import { stockDesk } from './stock-desk.mjs';
import { tagDesk } from './tag-desk.mjs';
import { wireDesk } from './wire-desk.mjs';

const byId = (id) => document.getElementById(id);
const setup = byId('setup');
const choice = byId('sample');
const file = byId('file');
const drawing = byId('drawing');
const matrix = byId('matrix');
const matrixLegend = byId('matrix-legend');
const fretSelect = byId('fret');
const stringSelect = byId('string');
const readingNut = byId('reading-nut');
const readingBridge = byId('reading-bridge');
const nutHint = byId('nut-hint');
const bridgeHint = byId('bridge-hint');
const legacyNote = byId('legacy-note');
const clearNutButton = byId('clear-nut');
const clearBridgeButton = byId('clear-bridge');
const standardFields = [
  ['scale', '有效弦长', 250, 1200],
  ['fretCount', '品数', 1, 36, '1'],
  ['nutWidth', '琴枕处板宽', 16, 160],
  ['endWidth', '板尾宽', 16, 180],
  ['nutSpread', '琴枕弦距', 4, 148],
  ['bridgeSpread', '琴桥弦距', 4, 180],
  ['endAllowance', '末品后余长', 2, 100],
  ['toleranceMm', '位置允差 · mm', 0.01, 10],
  ['toleranceCents', '音分允差 · cent', 0.1, 200],
];

let project;
let plan;
let report;
let selected = { stringId: 's1', fret: 12 };

function element(tag, content = '') {
  const node = document.createElement(tag);
  node.textContent = content;
  return node;
}

function notify(message, kind = 'info', reveal = false) {
  const notice = byId('notice');
  notice.textContent = message;
  notice.className = `notice ${kind}`;
  notice.hidden = !message;
  if (message && reveal) notice.scrollIntoView({ block: 'nearest' });
}

function mm(number, digits = 2) {
  return number.toFixed(digits);
}

function signed(number, digits = 2) {
  const display = number.toFixed(digits);
  return Number(display) === 0 ? (0).toFixed(digits) : `${number > 0 ? '+' : ''}${display}`;
}

function numberInput(name, value, min, max, step = 'any') {
  const input = element('input');
  input.name = name;
  input.type = 'number';
  input.required = true;
  input.min = min;
  input.max = max;
  input.step = step;
  input.inputMode = step === '1' ? 'numeric' : 'decimal';
  input.value = value;
  return input;
}

function renderSetup() {
  setup.elements.namedItem('name').value = project.name;
  const fields = standardFields.map(([key, labelText, min, max, step]) => {
    const label = element('label', labelText);
    label.append(numberInput(key, project[key], min, max, step));
    return label;
  });
  byId('dimensions').replaceChildren(...fields);
  const rows = project.strings.map((string, index) => {
    const row = element('tr');
    const header = element('th', String(index + 1));
    header.scope = 'row';
    row.append(header);
    for (const [field, label, min, max] of [
      ['gauge', '线径', 0.08, 6], ['setback', '弦鞍补偿', -5, 25],
    ]) {
      const input = numberInput(`${field}-${string.id}`, string[field], min, max);
      input.setAttribute('aria-label', `第 ${index + 1} 弦${label}`);
      const cell = element('td');
      cell.append(input);
      row.append(cell);
    }
    return row;
  });
  byId('string-settings').replaceChildren(...rows);
}

function renderDrawing() {
  drawing.innerHTML = previewSvg(plan, report);
  const narrowestNut = Math.min(...plan.strings.map((string) => string.nutClearance));
  const narrowestEnd = Math.min(...plan.strings.map((string) => string.endClearance));
  byId('clearances').replaceChildren(
    element('span', `板长 ${mm(plan.endX)} mm`),
    element('span', `枕侧最小余量 ${mm(narrowestNut)} mm`),
    element('span', `尾侧最小余量 ${mm(narrowestEnd)} mm`),
  );
  byId('conflicts').replaceChildren(...plan.conflicts.map((reason) => element('li', reason)));
  byId('conflicts').hidden = plan.conflicts.length === 0;
  byId('export').disabled = plan.conflicts.length > 0;
}

const legendItems = [
  ['pass', '整段合格'],
  ['full', '完全超差'],
  ['cross', '跨过公差边界'],
  ['partial', '缺一端待测'],
  ['fail', '单点超差'],
  ['outside', '板面范围外'],
  ['missing', '待测'],
];

function renderLegend() {
  matrixLegend.replaceChildren(...legendItems.map(([key, label]) => {
    const chip = element('span', null);
    chip.className = 'legend-chip';
    const dot = element('span');
    dot.className = `legend-dot ${key}`;
    dot.setAttribute('aria-hidden', 'true');
    chip.append(dot, document.createTextNode(label));
    return chip;
  }));
}

function bandLine(side, end) {
  const line = element('span');
  line.className = 'band-line';
  const sideTag = element('span', side === 'nut' ? '枕' : '桥');
  sideTag.className = 'band-side';
  let value;
  if (!end) {
    value = element('span', '缺');
    value.className = 'band-num band-blank';
  } else {
    value = element('b', signed(end.deltaMm));
    value.className = `band-num end-${end.status}`;
    value.title = `${statusText[end.status]} · 音分 ${end.cents === null ? '—' : `${signed(end.cents, 1)} cent`}`;
  }
  line.append(sideTag, value);
  return line;
}

function cellAriaLabel(row, cell, stringNumber) {
  const base = `${row.fret} 品 ${stringNumber} 弦，${statusText[cell.status]}`;
  if (cell.mode !== 'band' || !cell.band) {
    return `${base}${cell.deltaMm === null ? '' : `，${signed(cell.deltaMm)} 毫米`}`;
  }
  const describeEnd = (side, name) => {
    const end = cell.band.ends[side];
    if (!end) return `${name}未测`;
    return `${name} X ${mm(end.measuredX)} 毫米，偏差 ${signed(end.deltaMm)} 毫米，`
      + `音分 ${end.cents === null ? '—' : signed(end.cents, 1)}，${statusText[end.status]}`;
  };
  return `${base}；${describeEnd('nut', '靠枕端')}；${describeEnd('bridge', '靠桥端')}`;
}

function renderMatrix() {
  const totals = report.totals;
  byId('counts').textContent = `${totals.pass} 合格 · ${totals.full} 完全超差 · ${totals.cross} 跨边界 · `
    + `${totals.partial} 缺一端 · ${totals.fail + totals.outside} 需核对 · ${totals.missing} 待测`;
  const head = element('thead');
  const header = element('tr');
  for (const title of ['品位', ...plan.strings.map((string) => `弦 ${string.number}`)]) {
    const th = element('th', title);
    th.scope = 'col';
    header.append(th);
  }
  head.append(header);
  const body = element('tbody');
  for (const row of report.rows) {
    const tr = element('tr');
    const th = element('th', String(row.fret));
    th.scope = 'row';
    tr.append(th);
    for (const [index, cell] of row.cells.entries()) {
      const button = element('button');
      button.type = 'button';
      button.dataset.fret = row.fret;
      button.dataset.string = cell.stringId;
      button.className = cell.status;
      button.setAttribute('aria-label', cellAriaLabel(row, cell, index + 1));
      if (cell.mode === 'band' && cell.band) {
        button.classList.add('band-cell');
        button.append(
          bandLine('nut', cell.band.ends.nut),
          bandLine('bridge', cell.band.ends.bridge),
        );
      } else {
        button.textContent = cell.deltaMm === null ? '·' : signed(cell.deltaMm);
      }
      const td = element('td');
      td.append(button);
      tr.append(td);
    }
    body.append(tr);
  }
  matrix.replaceChildren(head, body);
  renderLegend();
}

function fillSelect(select, values) {
  select.replaceChildren(...values.map(([value, label]) => new Option(label, value)));
}

function detailItem(labelText, content) {
  const item = element('div');
  item.append(element('dt', labelText));
  const dd = element('dd');
  if (content instanceof Node) dd.append(content);
  else dd.textContent = content;
  item.append(dd);
  return item;
}

function verdictChip(status) {
  const chip = element('span', statusText[status] ?? '—');
  chip.className = `verdict-chip ${status}`;
  return chip;
}

function endSummary(cell, side, title) {
  const box = element('span');
  box.className = 'end-summary';
  if (cell.mode === 'band' && cell.band) {
    const end = cell.band.ends[side];
    if (!end) {
      box.append(element('span', `${title}：未记录，待补测`));
      return box;
    }
    const lines = [
      [`X ${mm(end.measuredX)} mm`, ''],
      [`位置偏差 ${signed(end.deltaMm)} mm`, end.positionOk ? 'num-ok' : 'num-bad'],
      [`估计音分 ${end.cents === null ? '—' : `${signed(end.cents, 1)} cent`}`,
        end.cents === null ? '' : (Math.abs(end.cents) <= project.toleranceCents + 1e-9 ? 'num-ok' : 'num-bad')],
    ];
    for (const [text, cls] of lines) {
      const line = element('span', text);
      line.className = `end-line ${cls}`;
      box.append(line);
    }
    box.append(verdictChip(end.status));
    return box;
  }
  if (cell.mode === 'single' && cell.measuredX !== null) {
    box.append(element('span', `旧版单点 X ${mm(cell.measuredX)} mm`));
    box.append(element('span', `位置偏差 ${signed(cell.deltaMm)} mm`));
    box.append(element('span', `估计音分 ${cell.cents === null ? '—' : `${signed(cell.cents, 1)} cent`}`));
    box.append(verdictChip(cell.status));
    return box;
  }
  box.append(element('span', '—'));
  return box;
}

function updateEndHint(input, hint, side) {
  if (input.value === '') {
    hint.textContent = '';
    hint.className = 'end-hint';
    return;
  }
  const x = input.valueAsNumber;
  const string = plan.strings.find((item) => item.id === selected.stringId);
  const fret = plan.frets[selected.fret - 1];
  if (!Number.isFinite(x) || !string || !fret) {
    hint.textContent = '请输入有效毫米值。';
    hint.className = 'end-hint hint-fail';
    return;
  }
  const result = evaluateReading(project, plan, fret, string, x);
  if (result.status === 'outside') {
    hint.textContent = `超出板面/弦鞍范围（目标 X ${mm(result.idealX)}）`;
  } else {
    const position = result.positionOk ? '位置✓' : '位置✗';
    const cents = result.cents === null ? '音分—' : `音分${result.cents >= 0 ? '+' : ''}${result.cents.toFixed(1)}✓/✗`;
    hint.textContent = `Δ ${signed(result.deltaMm)} mm · ${position} · ${cents} · ${statusText[result.status]}`;
  }
  hint.className = `end-hint hint-${result.status}`;
}

function renderSelection() {
  const string = plan.strings.find((item) => item.id === selected.stringId);
  const cell = report.rows[selected.fret - 1].cells[string.number - 1];
  fretSelect.value = selected.fret;
  stringSelect.value = selected.stringId;

  if (cell.mode === 'band' && cell.band) {
    readingNut.value = cell.band.ends.nut?.measuredX ?? '';
    readingBridge.value = cell.band.ends.bridge?.measuredX ?? '';
    legacyNote.hidden = true;
    legacyNote.textContent = '';
    clearNutButton.disabled = !cell.band.ends.nut;
    clearBridgeButton.disabled = !cell.band.ends.bridge;
  } else {
    readingNut.value = '';
    readingBridge.value = '';
    clearNutButton.disabled = true;
    clearBridgeButton.disabled = true;
    if (cell.mode === 'single' && cell.measuredX !== null) {
      legacyNote.hidden = false;
      legacyNote.textContent = `该弦位是旧版单点读数（X ${mm(cell.measuredX)} mm，${statusText[cell.status]}）；在上方补录靠枕、靠桥两端后即转为接触带记录。`;
    } else {
      legacyNote.hidden = true;
      legacyNote.textContent = '';
    }
  }
  byId('remove').disabled = cell.measuredX === null;
  updateEndHint(readingNut, nutHint, 'nut');
  updateEndHint(readingBridge, bridgeHint, 'bridge');

  const resultContent = document.createDocumentFragment();
  resultContent.append(verdictChip(cell.status));
  if (cell.mode === 'band' && cell.band) {
    const count = cell.band.recorded.length;
    resultContent.append(element('span', count === 2 ? '两端均已记录' : `仅记录 ${count === 1 ? (cell.band.recorded[0] === 'nut' ? '靠枕端' : '靠桥端') : '0 端'}`));
  } else if (cell.mode === 'single' && cell.measuredX !== null) {
    resultContent.append(element('span', '旧版单点判定'));
  }
  byId('detail').replaceChildren(
    detailItem('目标 X', `${mm(cell.idealX)} mm`),
    detailItem('整段结果', resultContent),
    detailItem('靠枕端', endSummary(cell, 'nut', '靠枕端')),
    detailItem('靠桥端', endSummary(cell, 'bridge', '靠桥端')),
  );

  const key = measurementKey(selected.stringId, selected.fret);
  for (const node of matrix.querySelectorAll('button[data-fret]')) {
    const active = measurementKey(node.dataset.string, node.dataset.fret) === key;
    node.setAttribute('aria-pressed', String(active));
  }
  for (const node of drawing.querySelectorAll('.crossing')) {
    node.classList.toggle('active', measurementKey(node.dataset.string, node.dataset.fret) === key);
  }
  for (const node of drawing.querySelectorAll('.band-group')) {
    node.classList.toggle('active', node.dataset.bandKey === key);
  }
}

function update(next, refreshSetup = false) {
  project = next;
  plan = makePlan(project);
  report = makeReport(project, plan);
  selected = {
    stringId: plan.strings.some((string) => string.id === selected.stringId)
      ? selected.stringId : plan.strings[0].id,
    fret: Math.min(project.fretCount, selected.fret),
  };
  byId('project-title').textContent = project.name;
  byId('spec').textContent = `${project.strings.length} 弦 · ${project.fretCount} 品 · ${project.scale} mm 有效弦长`;
  if (refreshSetup) renderSetup();
  fillSelect(fretSelect, plan.frets.map(({ number }) => [number, `${number} 品`]));
  fillSelect(stringSelect, plan.strings.map(({ id, number }) => [id, `弦 ${number}`]));
  renderDrawing();
  renderMatrix();
  renderSelection();
}

function commit(next, message, refreshSetup = false) {
  update(next, refreshSetup);
  try {
    saveDraft(window.localStorage, project);
    notify(message);
  } catch {
    notify(`${message} 浏览器未能暂存，可下载工件文件保留修改。`, 'warning', true);
  }
}

function download(content, type, suffix) {
  const name = project.name.replace(/[<>:"/\\|?*\u0000-\u001f]/g, '_');
  const url = URL.createObjectURL(new Blob([content], { type }));
  const link = element('a');
  link.download = `${name}.${suffix}`;
  link.href = url;
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
}

setup.addEventListener('submit', (event) => {
  event.preventDefault();
  const values = new FormData(setup);
  const next = { ...project, name: values.get('name') };
  for (const [key] of standardFields) next[key] = Number(values.get(key));
  if (project.measurements.some((row) => row.fret > next.fretCount)) {
    notify('仍有读数位于要移除的品位。请先保存工件副本，再清除这些读数。', 'warning', true);
    return;
  }
  next.strings = project.strings.map((string) => ({
    id: string.id,
    gauge: Number(values.get(`gauge-${string.id}`)),
    setback: Number(values.get(`setback-${string.id}`)),
  }));
  try {
    commit(readProject(next), '已更新装配尺寸。', true);
  } catch (error) {
    notify(error.message, 'warning', true);
  }
});

function selectFromElement(event) {
  const target = event.target.closest('[data-string][data-fret]');
  if (target) {
    selected = { stringId: target.dataset.string, fret: Number(target.dataset.fret) };
    renderSelection();
  }
}

matrix.addEventListener('click', selectFromElement);
drawing.addEventListener('click', selectFromElement);
for (const select of [fretSelect, stringSelect]) {
  select.addEventListener('change', () => {
    selected = { stringId: stringSelect.value, fret: Number(fretSelect.value) };
    renderSelection();
  });
}

function readEndInput(input) {
  return input.value === '' ? null : input.valueAsNumber;
}

byId('reading').addEventListener('submit', (event) => {
  event.preventDefault();
  const nut = readEndInput(readingNut);
  const bridge = readEndInput(readingBridge);
  try {
    const next = withBand(project, selected, { nut, bridge });
    let message;
    if (nut === null && bridge === null) message = '已清除该弦位的接触带记录。';
    else if (nut !== null && bridge !== null) message = '已记录靠枕端与靠桥端，整段判定已更新。';
    else if (nut !== null) message = '已记录靠枕端；靠桥端仍缺，状态为“缺一端待测”。';
    else message = '已记录靠桥端；靠枕端仍缺，状态为“缺一端待测”。';
    commit(next, message);
  } catch (error) {
    notify(error.message, 'warning', true);
  }
});
byId('remove').addEventListener('click', () => {
  commit(withBand(project, selected, { nut: null, bridge: null }), '已移除该弦位的全部记录。');
});

function clearOneEnd(side) {
  const cell = report.rows[selected.fret - 1].cells[
    plan.strings.findIndex((item) => item.id === selected.stringId)];
  if (cell.mode !== 'band' || !cell.band) return;
  const otherSide = side === 'nut' ? 'bridge' : 'nut';
  const sideName = side === 'nut' ? '靠枕端' : '靠桥端';
  const otherName = otherSide === 'nut' ? '靠枕端' : '靠桥端';
  const current = {
    nut: cell.band.ends.nut?.measuredX ?? null,
    bridge: cell.band.ends.bridge?.measuredX ?? null,
  };
  const otherRetained = current[otherSide] !== null;
  current[side] = null;
  try {
    commit(withBand(project, selected, current), otherRetained
      ? `已只清${sideName}，${otherName}记录保留。`
      : `已清除${sideName}；该弦位已无端点记录，回到待测。`);
  } catch (error) {
    notify(error.message, 'warning', true);
  }
}
clearNutButton.addEventListener('click', () => clearOneEnd('nut'));
clearBridgeButton.addEventListener('click', () => clearOneEnd('bridge'));
readingNut.addEventListener('input', () => updateEndHint(readingNut, nutHint, 'nut'));
readingBridge.addEventListener('input', () => updateEndHint(readingBridge, bridgeHint, 'bridge'));

choice.add(new Option('载入样件…', ''));
sampleLabels.forEach((label, index) => choice.add(new Option(label, index)));
choice.addEventListener('change', () => {
  if (choice.value === '') return;
  const index = Number(choice.value);
  choice.value = '';
  if (window.confirm('载入样件将替换工作台当前内容。继续吗？')) {
    commit(sampleProject(index), '已载入合成样件。', true);
  }
});

const open = byId('open');
open.addEventListener('click', () => file.click());
file.addEventListener('change', async () => {
  const chosen = file.files[0];
  if (!chosen) return;
  file.value = '';
  open.disabled = true;
  try {
    if (chosen.size > maxFileBytes) throw new Error('工件文件超过 256 KiB。');
    const imported = fromProjectText(await chosen.text());
    if (window.confirm('打开工件将替换工作台当前内容。继续吗？')) {
      commit(imported, '工件与实测读数已打开。', true);
    }
  } catch (error) {
    notify(error.message, 'warning', true);
  } finally {
    open.disabled = false;
  }
});

byId('archive').addEventListener('click', () => {
  download(projectText(project), 'application/json', 'stringbed.json');
});
byId('export').addEventListener('click', () => {
  download(templateSvg(plan), 'image/svg+xml', 'svg');
});

const bench = byId('bench-workshop');
function goTo(stringId, fret) {
  const hasWire = plan.strings.some(wire => wire.id === stringId);
  const hasFret = plan.frets.some(mark => mark.number === fret);
  if (!(hasWire && hasFret)) return;
  selected = { stringId, fret };
  renderSelection();
  bench.close();
  fretSelect.focus();
}

const desks = {
  jobs: () => benchDesk(bench, project, next => commit(next, '已从工单打开工件。', true)),
  caliper: () => caliperDesk(bench),
  compare: () => compareDesk(bench, project, goTo),
  crossings: () => crossingsDesk(bench, plan, selected, goTo),
  import: () => importDesk(bench, project, next => commit(next, '已导入实测。')),
  inspection: () => inspectionDesk(bench, project, plan, report, goTo),
  profile: () => profileDesk(bench, plan, goTo),
  round: () => roundDesk(bench, project, plan, report, goTo),
  stock: () => stockDesk(bench, plan),
  tags: () => tagDesk(bench, project, plan),
  wire: () => wireDesk(bench, plan),
};
for (const trigger of document.querySelectorAll('[data-bench]')) {
  trigger.addEventListener('click', () => {
    try {
      desks[trigger.dataset.bench]();
      bench.showModal();
    } catch (error) {
      notify(error.message, 'warning', true);
    }
  });
}

let saved;
try {
  saved = loadDraft(window.localStorage);
} catch {
  notify('无法读取浏览器暂存，已打开合成样件。', 'warning');
}
update(saved ?? sampleProject(), true);
