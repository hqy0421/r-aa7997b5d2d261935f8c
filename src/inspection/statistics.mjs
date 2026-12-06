import { worstEnd } from "./report.mjs";

function describe(cells) {
  const measured = cells.filter(cell => cell.measuredX !== null);
  const validCents = measured.map(cell => cell.cents).filter(value => value !== null);
  const values = measured.map(cell => cell.deltaMm);
  const max = cells.reduce((current, cell) => {
    const worst = worstEnd(cell);
    const magnitude = worst ? Math.abs(worst.deltaMm)
      : (cell.deltaMm === null ? null : Math.abs(cell.deltaMm));
    if (magnitude === null) return current;
    if (!current || magnitude > current.magnitude) {
      return { cell, magnitude, deltaMm: worst?.deltaMm ?? cell.deltaMm };
    }
    return current;
  }, null);
  const mean = array => array.length ? array.reduce((sum, item) => sum + item, 0) / array.length : null;
  return {
    total: cells.length, read: measured.length,
    pass: cells.filter(cell => cell.status === "pass").length,
    full: cells.filter(cell => cell.status === "full").length,
    cross: cells.filter(cell => cell.status === "cross").length,
    partial: cells.filter(cell => cell.status === "partial").length,
    out: cells.filter(cell => cell.status === "outside").length,
    fail: cells.filter(cell => cell.status === "fail").length,
    average: mean(values), averageCents: mean(validCents),
    rms: values.length ? Math.sqrt(mean(values.map(value => value ** 2))) : null,
    max: max?.cell ?? null,
  };
}

// 需要复查的整段类别：完全超差、跨过边界，以及旧版单点超差和板面外。
export const reviewStatuses = new Set(["full", "cross", "fail", "outside"]);

export function summarizePlan(plan, report) {
  const cells = report.rows.flatMap(row => row.cells.map(cell => ({ ...cell, fret: row.fret })));
  const bands = plan.strings.map(string => ({
    id: string.id, title: "弦 " + string.number,
    ...describe(cells.filter(cell => cell.stringId === string.id)),
  }));
  const byFret = report.rows.map(row => ({
    id: row.fret, title: "第 " + row.fret + " 品",
    ...describe(cells.filter(cell => cell.fret === row.fret)),
  }));
  return { all: describe(cells), bands, frets: byFret, cells };
}

export function matchReadings(report, { wire = "", match = "", from = 1, to = 36 } = {}) {
  if (!Number.isInteger(from) || !Number.isInteger(to) || from < 1 || to < from) {
    throw new Error("请选择有效的起始品位和结束品位。");
  }
  return report.cells.filter(entry => (!wire || wire === entry.stringId) && (!match || match === entry.status) &&
    entry.fret >= from && entry.fret <= to);
}

export function highestOutliers(rows) {
  return rows.filter(row => reviewStatuses.has(row.status))
    .map(row => ({ row, worst: worstEnd(row) }))
    .sort((a, b) =>
      Math.abs(b.worst?.deltaMm ?? b.row.deltaMm ?? 0) - Math.abs(a.worst?.deltaMm ?? a.row.deltaMm ?? 0)
      || a.row.fret - b.row.fret
      || a.row.stringId.localeCompare(b.row.stringId))
    .map(item => item.row);
}
