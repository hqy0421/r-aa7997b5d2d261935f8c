import { measurementKey, readProject } from "../design/project.mjs";

const singleHeader = ["string", "fret", "x_mm"];
const bandHeader = ["string", "fret", "x_nut_mm", "x_bridge_mm"];
const fullHeader = ["string", "fret", "x_mm", "x_nut_mm", "x_bridge_mm"];

function csvLine(line) {
  const result = [];
  let value = "";
  let quoted = false;
  let after = false;
  for (let i = 0; i <= line.length; i++) {
    const ch = line[i];
    if (quoted) {
      if (ch === '"' && line[i + 1] === '"') { value += '"'; i++; }
      else if (ch === '"') { quoted = false; after = true; }
      else if (ch === undefined) throw new Error("存在未关闭的引号。");
      else value += ch;
    } else if (ch === "," || ch === undefined) {
      result.push(value.trim());
      value = "";
      after = false;
    } else if (after && !/\s/u.test(ch)) throw new Error("结束引号后只能继续下一列。");
    else if (ch === '"') {
      if (value.trim()) throw new Error("引号只能包住整列。");
      quoted = true;
      value = "";
    } else value += ch;
  }
  return result;
}

function parseMm(value, label, { allowEmpty = false } = {}) {
  if (value === "" && allowEmpty) return null;
  if (!/^(?:\d+(?:\.\d*)?|\.\d+)$/u.test(value) || !Number.isFinite(Number(value)) || Number(value) > 1300) {
    throw new Error(label + "需要是 0 到 1300 之间的毫米值。");
  }
  return Number(value);
}

function recordFromPieces(format, pieces) {
  const [stringId, label, ...rest] = pieces;
  if (!/^\d+$/u.test(label) || !Number.isInteger(Number(label))) {
    throw new Error("品位需要是整数。");
  }
  const fret = Number(label);
  if (format === "single") {
    if (pieces.length !== 3) throw new Error("每行需要弦标识、品位和毫米值三列。");
    const x = parseMm(rest[0], "实测毫米值");
    return { record: { stringId, fret, x } };
  }
  if (format === "band") {
    if (pieces.length !== 4) throw new Error("每行需要弦标识、品位、靠枕端和靠桥端四列。");
    const nut = parseMm(rest[0], "靠枕端毫米值", { allowEmpty: true });
    const bridge = parseMm(rest[1], "靠桥端毫米值", { allowEmpty: true });
    if (nut === null && bridge === null) throw new Error("靠枕端与靠桥端至少要填写一个。");
    if (nut !== null && bridge !== null && nut > bridge) throw new Error("靠枕端不能大于靠桥端。");
    return { record: { stringId, fret, ...(nut === null ? {} : { xNut: nut }),
      ...(bridge === null ? {} : { xBridge: bridge }) } };
  }
  // full：旧版单点 x_mm 与两端列共存，二选一。
  if (pieces.length !== 5) throw new Error("每行需要弦标识、品位、单点 X、靠枕端、靠桥端五列。");
  const xRaw = rest[0];
  const nut = parseMm(rest[1], "靠枕端毫米值", { allowEmpty: true });
  const bridge = parseMm(rest[2], "靠桥端毫米值", { allowEmpty: true });
  if (xRaw !== "") {
    if (nut !== null || bridge !== null) throw new Error("单点 X 与接触带两端不能同时填写。");
    return { record: { stringId, fret, x: parseMm(xRaw, "实测毫米值") } };
  }
  if (nut === null && bridge === null) throw new Error("单点 X 与两端至少要填写一个位置值。");
  if (nut !== null && bridge !== null && nut > bridge) throw new Error("靠枕端不能大于靠桥端。");
  return { record: { stringId, fret, ...(nut === null ? {} : { xNut: nut }),
    ...(bridge === null ? {} : { xBridge: bridge }) } };
}

export function checkMeasurementCsv(project, text) {
  if (typeof text !== "string" || text.length > 64_000) throw new Error("实测表需要小于 64 KB。");
  const lines = text.replace(/^\uFEFF/u, "").split(/\r?\n/u);
  const head = csvLine(lines[0]).join(",");
  const format = head === singleHeader.join(",") ? "single"
    : head === bandHeader.join(",") ? "band"
    : head === fullHeader.join(",") ? "full" : null;
  if (!format) throw new Error("第一行应为 " + singleHeader.join(",") + "，或 " + fullHeader.join(",") + "。");
  const strings = new Set(project.strings.map(item => item.id));
  const existing = new Map(project.measurements.map(item => [measurementKey(item.stringId, item.fret), item]));
  const seen = new Set();
  const readings = [];
  const issues = [];
  for (let i = 1; i < lines.length; i++) {
    if (!lines[i].trim()) continue;
    try {
      const pieces = csvLine(lines[i]);
      const { record } = recordFromPieces(format, pieces);
      if (!strings.has(record.stringId)) throw new Error("工件中没有弦 " + record.stringId + "。");
      if (record.fret < 1 || record.fret > project.fretCount) throw new Error("品位超出当前工件。");
      const name = measurementKey(record.stringId, record.fret);
      if (seen.has(name)) throw new Error("这份表重复记录了 " + name + "。");
      seen.add(name);
      readings.push({ ...record, key: name, previous: existing.get(name) ?? null });
    } catch (error) {
      issues.push({ line: i + 1, detail: error.message });
    }
  }
  if (!readings.length && !issues.length) issues.push({ line: 1, detail: "实测表还没有读数。" });
  return { readings, issues, repeats: readings.filter(row => row.previous !== null).length, format };
}

export function mergeReadings(project, text, replace) {
  const inspected = checkMeasurementCsv(project, text);
  if (inspected.issues.length) throw new Error("先修正实测表中的全部问题。");
  const rows = new Map(project.measurements.map(item => [measurementKey(item.stringId, item.fret), item]));
  for (const row of inspected.readings) {
    const { key, previous, ...record } = row;
    if (replace || !rows.has(key)) rows.set(key, record);
  }
  return readProject({ ...project, measurements: [...rows.values()] });
}

function csvCell(value) {
  return String(value ?? "");
}

export function measurementCsv(project) {
  const hasBands = project.measurements.some(item => item.xNut !== undefined || item.xBridge !== undefined);
  const header = hasBands ? fullHeader : singleHeader;
  const lines = [header.join(",")];
  for (const item of project.measurements) {
    if (hasBands) {
      lines.push([
        item.stringId, item.fret,
        item.x ?? "", item.xNut ?? "", item.xBridge ?? "",
      ].map(csvCell).join(","));
    } else {
      lines.push([item.stringId, item.fret, item.x].map(csvCell).join(","));
    }
  }
  return "\uFEFF" + lines.join("\r\n") + "\r\n";
}
