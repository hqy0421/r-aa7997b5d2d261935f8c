import { isBandRow, measurementKey, rowEnds } from '../design/project.mjs';

// 工作表中整段接触带的判定类别。前三项是本次需求要求分别显示的状态，
// fail/outside/missing 沿用旧版单点读数的既有类别。
export const segmentStatus = Object.freeze({
  pass: 'pass',             // 两端都同时通过位置与音分允差
  full: 'full',             // 完全超差：两端都超出允差
  cross: 'cross',           // 跨过公差边界：一端合格、另一端超差
  partial: 'partial',       // 缺一端待测：只录了靠枕端或靠桥端
  missing: 'missing',       // 该弦位没有任何记录
  fail: 'fail',             // 旧版单点读数超差
  outside: 'outside',       // 读数落到板面/弦鞍范围外
});

export const statusLabels = Object.freeze({
  pass: '合格',
  full: '完全超差',
  cross: '跨过公差边界',
  partial: '缺一端待测',
  missing: '待测',
  fail: '超差',
  outside: '板面范围外',
});

export const endLabels = Object.freeze({
  nut: '靠枕端',
  bridge: '靠桥端',
});

const EPS = 1e-9;

export function evaluateReading(project, plan, fret, string, measuredX) {
  const idealX = fret.crossings.find((crossing) => crossing.stringId === string.id).x;
  if (measuredX === undefined || measuredX === null) {
    return { idealX, measuredX: null, deltaMm: null, cents: null, status: 'missing' };
  }
  const deltaMm = measuredX - idealX;
  if (measuredX >= string.saddleX || measuredX > plan.endX) {
    return { idealX, measuredX, deltaMm, cents: null, status: 'outside' };
  }
  // For a straight projected string the longitudinal ratio equals the along-string ratio.
  const cents = -1200 * Math.log1p(-measuredX / string.saddleX) / Math.LN2 - fret.number * 100;
  const positionOk = Math.abs(deltaMm) <= project.toleranceMm + EPS;
  const centsOk = Math.abs(cents) <= project.toleranceCents + EPS;
  const status = positionOk && centsOk ? 'pass' : 'fail';
  return { idealX, measuredX, deltaMm, cents, status, positionOk, centsOk };
}

function evaluateEnd(project, plan, fret, string, side, x) {
  const evaluated = evaluateReading(project, plan, fret, string, x);
  return { side, ...evaluated };
}

// 依据两端各自的完整判定（位置 + 音分）给整段分类。
export function classifyBand(ends) {
  const nut = ends.nut ?? null;
  const bridge = ends.bridge ?? null;
  const present = [nut, bridge].filter(Boolean);
  if (present.length === 0) return segmentStatus.missing;
  if (present.length === 1) return segmentStatus.partial;
  if (nut.status === segmentStatus.outside || bridge.status === segmentStatus.outside) {
    return segmentStatus.outside;
  }
  const nutPass = nut.status === segmentStatus.pass;
  const bridgePass = bridge.status === segmentStatus.pass;
  if (nutPass && bridgePass) return segmentStatus.pass;
  // 一端在双允差内、另一端至少违反一项，正是平冠跨过公差边界、单点会漏检的情形。
  if (nutPass !== bridgePass) return segmentStatus.cross;
  return segmentStatus.full;
}

// 取两端中 |位置偏差| 最大的一端，供复查排序与“最差端”展示。
export function worstEnd(cell) {
  const ends = cell?.band ? Object.values(cell.band.ends).filter(Boolean) : [];
  if (!ends.length) return null;
  return ends.reduce((worst, end) =>
    (!worst || Math.abs(end.deltaMm) > Math.abs(worst.deltaMm)) ? end : worst, null);
}

function buildCell(project, plan, fret, string, row) {
  if (!row) {
    const empty = evaluateReading(project, plan, fret, string, undefined);
    return { stringId: string.id, mode: 'single', band: null, ...empty };
  }
  if (!isBandRow(row)) {
    // 旧版单点读数：判定与历史完全一致。
    const evaluated = evaluateReading(project, plan, fret, string, row.x);
    return { stringId: string.id, mode: 'single', band: null, ...evaluated };
  }

  const rawEnds = rowEnds(row);
  const ends = {
    nut: rawEnds.nut === null ? null : evaluateEnd(project, plan, fret, string, 'nut', rawEnds.nut),
    bridge: rawEnds.bridge === null ? null
      : evaluateEnd(project, plan, fret, string, 'bridge', rawEnds.bridge),
  };
  const status = classifyBand(ends);
  const present = [ends.nut, ends.bridge].filter(Boolean);
  // 供旧有的汇总/核查单使用的代表点：两端齐备取平冠中点，只录一端就取该端。
  const representativeX = present.length === 2
    ? (ends.nut.measuredX + ends.bridge.measuredX) / 2
    : present[0].measuredX;
  const representative = evaluateReading(project, plan, fret, string, representativeX);
  const cell = {
    stringId: string.id,
    mode: 'band',
    ...representative,
    status,
    band: {
      ends,
      status,
      label: statusLabels[status],
      recorded: present.map((end) => end.side),
    },
  };
  cell.band.worst = worstEnd(cell);
  return cell;
}

export function makeReport(project, plan) {
  const readings = new Map(project.measurements.map(
    (row) => [measurementKey(row.stringId, row.fret), row],
  ));
  const totals = {
    pass: 0, full: 0, cross: 0, partial: 0,
    fail: 0, outside: 0, missing: 0,
  };
  const rows = plan.frets.map((fret) => ({
    fret: fret.number,
    cells: plan.strings.map((string) => {
      const row = readings.get(measurementKey(string.id, fret.number));
      const cell = buildCell(project, plan, fret, string, row);
      totals[cell.status] += 1;
      return cell;
    }),
  }));
  return { rows, totals };
}
