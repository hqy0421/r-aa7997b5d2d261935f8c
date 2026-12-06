import assert from "node:assert/strict";
import { test } from "node:test";
import { sampleProject } from "../src/design/samples.mjs";
import { readProject, withBand, withMeasurement } from "../src/design/project.mjs";
import { makePlan } from "../src/geometry/plan.mjs";
import { makeReport } from "../src/inspection/report.mjs";
import { checkMeasurementCsv, measurementCsv, mergeReadings } from "../src/inspection/measurements.mjs";
import { summarizePlan, highestOutliers } from "../src/inspection/statistics.mjs";
import { benchSheet } from "../src/template/bench-sheet.mjs";
import { previewSvg, templateSvg } from "../src/template/svg.mjs";
import { fromProjectText, projectText } from "../src/records/project-file.mjs";

const project = sampleProject(0);
const plan = makePlan(project);
const sel = { stringId: "s1", fret: 12 };
const ideal = 324; // s1 第 12 品目标 X

function cellFor(next, selection = sel) {
  const p = makePlan(next);
  const report = makeReport(next, p);
  const stringIndex = p.strings.findIndex(item => item.id === selection.stringId);
  return report.rows[selection.fret - 1].cells[stringIndex];
}

test("band rows persist both ends and round-trip through v1 JSON", () => {
  const next = withBand(project, sel, { nut: 323.9, bridge: 324.1 });
  const row = next.measurements.find(item => item.stringId === "s1" && item.fret === 12);
  assert.deepEqual(row, { stringId: "s1", fret: 12, xNut: 323.9, xBridge: 324.1 });
  const restored = fromProjectText(projectText(next));
  assert.deepEqual(restored, next);
  // 旧版单点行仍然原样保留并可被新读取逻辑接受。
  const legacy = sampleProject(1);
  assert.deepEqual(fromProjectText(projectText(legacy)), legacy);
});

test("a single end can be saved as 缺一端待测 and the other end later added", () => {
  let next = withBand(project, sel, { nut: 323.9, bridge: null });
  let cell = cellFor(next);
  assert.equal(cell.mode, "band");
  assert.equal(cell.status, "partial");
  assert.equal(cell.band.label, "缺一端待测");
  assert.equal(cell.band.ends.bridge, null);
  assert.equal(cell.band.ends.nut.status, "pass");
  // 补录靠桥端后整段合格。
  next = withBand(next, sel, { nut: 323.9, bridge: 324.1 });
  cell = cellFor(next);
  assert.equal(cell.status, "pass");
  assert.equal(cell.band.label, "合格");
  // 只清一端回到 partial，另一端保留。
  next = withBand(next, sel, { nut: null, bridge: 324.1 });
  cell = cellFor(next);
  assert.equal(cell.status, "partial");
  assert.equal(cell.band.ends.nut, null);
  assert.equal(cell.band.ends.bridge.measuredX, 324.1);
  // 两端都清空则删除记录，回到待测。
  next = withBand(next, sel, { nut: null, bridge: null });
  assert.equal(next.measurements.some(item => item.stringId === "s1" && item.fret === 12), false);
  assert.equal(cellFor(next).status, "missing");
});

test("segment verdict is pass only when both ends pass position and cents gates", () => {
  const passCell = cellFor(withBand(project, sel, { nut: 323.8, bridge: 324.2 }));
  assert.equal(passCell.status, "pass");
  assert.equal(passCell.band.ends.nut.status, "pass");
  assert.equal(passCell.band.ends.bridge.status, "pass");
  // 恰好压在位置允差边界上（±0.2）按合格处理。
  assert.ok(Math.abs(passCell.band.ends.nut.deltaMm - -0.2) < 1e-9);

  // 两端都超差 → 完全超差。
  const fullCell = cellFor(withBand(project, sel, { nut: 323.5, bridge: 324.6 }));
  assert.equal(fullCell.status, "full");
  assert.equal(fullCell.band.label, "完全超差");
  assert.equal(fullCell.band.ends.nut.status, "fail");
  assert.equal(fullCell.band.ends.bridge.status, "fail");

  // 一端合格、一端超差 → 跨过公差边界（单点读数会漏掉的情形）。
  const crossCell = cellFor(withBand(project, sel, { nut: 323.9, bridge: 324.6 }));
  assert.equal(crossCell.status, "cross");
  assert.equal(crossCell.band.label, "跨过公差边界");
  assert.equal(crossCell.band.ends.nut.status, "pass");
  assert.equal(crossCell.band.ends.bridge.status, "fail");
});

test("position and cents tolerances are checked independently at each end", () => {
  const tightCents = { ...project, toleranceCents: 1 };
  // 323.8 的位置偏差恰好 -0.2（位置允差内），但估计音分约 -2.1（音分允差外）。
  const cell = cellFor(withBand(tightCents, sel, { nut: 323.8, bridge: 324.2 }));
  const nut = cell.band.ends.nut;
  assert.equal(nut.positionOk, true);
  assert.equal(nut.centsOk, false);
  assert.equal(nut.status, "fail");
  assert.equal(cell.band.ends.bridge.status, "pass");
  assert.equal(cell.status, "cross");
});

test("an end beyond the physical board is reported outside and keeps both end values", () => {
  const cell = cellFor(withBand(project, sel, { nut: 323.9, bridge: 520 }));
  assert.equal(cell.status, "outside");
  assert.equal(cell.band.ends.bridge.status, "outside");
  assert.equal(cell.band.ends.bridge.cents, null);
  assert.equal(cell.band.ends.nut.status, "pass");
});

test("invalid band rows are rejected with clear errors", () => {
  assert.throws(() => withBand(project, sel, { nut: 324.5, bridge: 324.1 }), /靠枕端位置不能大于靠桥端/);
  assert.throws(() => withBand(project, sel, { nut: 1400, bridge: 324.1 }), /靠枕端位置/);
  const raw = { ...project, measurements: [{ stringId: "s1", fret: 12 }] };
  assert.throws(() => readProject(raw), /没有任何位置值/);
  // 旧的单点接口仍然可用。
  const legacy = withMeasurement(project, sel, 324);
  assert.equal(legacy.measurements.find(r => r.stringId === "s1" && r.fret === 12).x, 324);
});

test("report totals count every cell under the new categories", () => {
  const next = withBand(project, { stringId: "s1", fret: 12 }, { nut: 323.5, bridge: 324.6 }); // full
  const next2 = withBand(next, { stringId: "s2", fret: 12 }, { nut: 323.9, bridge: 324.6 }); // cross
  const next3 = withBand(next2, { stringId: "s3", fret: 12 }, { nut: 323.9, bridge: null }); // partial
  const p3 = makePlan(next3);
  const report = makeReport(next3, p3);
  assert.equal(report.totals.full, 1);
  assert.equal(report.totals.cross, 1);
  assert.equal(report.totals.partial, 1);
  assert.equal(Object.values(report.totals).reduce((a, b) => a + b, 0),
    project.strings.length * project.fretCount);
});

test("CSV supports band columns, partial ends, and still imports the legacy three columns", () => {
  const bandCsv = "string,fret,x_nut_mm,x_bridge_mm\ns1,12,323.9,324.1\ns2,12,215.7,\n";
  const inspected = checkMeasurementCsv(project, bandCsv);
  assert.equal(inspected.issues.length, 0, inspected.issues.map(i => i.detail).join(";"));
  assert.equal(inspected.format, "band");
  const merged = mergeReadings(project, bandCsv, true);
  const s1 = merged.measurements.find(r => r.stringId === "s1" && r.fret === 12);
  assert.deepEqual(s1, { stringId: "s1", fret: 12, xNut: 323.9, xBridge: 324.1 });
  const s2 = merged.measurements.find(r => r.stringId === "s2" && r.fret === 12);
  assert.deepEqual(s2, { stringId: "s2", fret: 12, xNut: 215.7 });
  assert.equal(cellFor(merged, { stringId: "s2", fret: 12 }).status, "partial");

  // 旧三列格式行为不变。
  const legacyCsv = "string,fret,x_mm\ns1,1,34.6\n";
  const legacyChecked = checkMeasurementCsv(project, legacyCsv);
  assert.equal(legacyChecked.format, "single");
  const legacyMerged = mergeReadings(project, legacyCsv, true);
  assert.equal(legacyMerged.measurements.find(r => r.stringId === "s1" && r.fret === 1).x, 34.6);

  // 含两端记录时导出五列全格式，并可重新合入。
  const exported = measurementCsv(merged);
  assert.match(exported, /^\uFEFF?string,fret,x_mm,x_nut_mm,x_bridge_mm/u);
  const reimported = mergeReadings(merged, exported, true);
  assert.deepEqual(reimported.measurements.map(r => [r.stringId, r.fret, r.x ?? null, r.xNut ?? null, r.xBridge ?? null])
    .sort(), merged.measurements.map(r => [r.stringId, r.fret, r.x ?? null, r.xNut ?? null, r.xBridge ?? null]).sort());

  // 顺序颠倒的 band CSV 报行错误而不是静默接受。
  const bad = checkMeasurementCsv(project, "string,fret,x_nut_mm,x_bridge_mm\ns1,12,324.6,323.9\n");
  assert.equal(bad.issues.length, 1);
});

test("statistics aggregate segment categories and outliers use the worst end", () => {
  let next = withBand(project, { stringId: "s1", fret: 12 }, { nut: 323.9, bridge: 324.6 }); // cross
  next = withBand(next, { stringId: "s6", fret: 12 }, { nut: 323.5, bridge: 324.7 }); // full
  const pn = makePlan(next);
  const report = makeReport(next, pn);
  const summary = summarizePlan(pn, report);
  assert.equal(summary.all.cross, 1);
  assert.equal(summary.all.full, 1);
  const outliers = highestOutliers(summary.cells);
  assert.ok(outliers.length >= 2);
  assert.equal(outliers[0].stringId, "s6"); // 最差端偏差更大
});

test("printed sheet and preview SVG expose the band data but the 1:1 template does not", () => {
  const next = withBand(project, sel, { nut: 323.5, bridge: 324.6 });
  const p = makePlan(next);
  const report = makeReport(next, p);
  const sheet = benchSheet(next, p, report);
  assert.match(sheet, /靠枕端\/单点 mm/u);
  assert.match(sheet, /完全超差/u);
  const preview = previewSvg(p, report);
  assert.match(preview, /class="band-group band-full"/u);
  assert.match(preview, /data-band-key="s1:12"/u);
  assert.doesNotMatch(templateSvg(p), /band-group/u);
});
