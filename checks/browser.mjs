import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { createWorkshopServer } from '../server.mjs';

async function until(predicate, description) {
  for (let attempt = 0; attempt < 100; attempt++) {
    if (await predicate()) return;
    await delay(70);
  }
  throw new Error('Timed out: ' + description);
}

async function connect(child) {
  let info = '';
  let failure;
  child.stderr.on('data', chunk => { info += chunk; });
  child.once('error', error => { failure = error; });
  await until(() => {
    if (failure) throw failure;
    return info.includes('DevTools listening on ws://127.0.0.1:');
  }, 'local browser started');
  const port = /DevTools listening on ws:\/\/127\.0\.0\.1:(\d+)/.exec(info)[1];
  const tabs = await (await fetch('http://127.0.0.1:' + port + '/json/list')).json();
  const socket = new WebSocket(tabs.find(item => item.type === 'page').webSocketDebuggerUrl);
  await once(socket, 'open');
  let sequence = 0;
  const pending = new Map();
  socket.addEventListener('message', event => {
    const result = JSON.parse(event.data);
    if (pending.has(result.id)) pending.get(result.id)(result);
  });
  async function send(method, params = {}) {
    const id = ++sequence;
    let timer;
    const reply = await new Promise((resolve, reject) => {
      timer = setTimeout(() => reject(new Error('Browser request timed out: ' + method)), 8_000);
      pending.set(id, resolve);
      socket.send(JSON.stringify({ id, method, params }));
    }).finally(() => {
      clearTimeout(timer);
      pending.delete(id);
    });
    if (reply.error) throw new Error(reply.error.message);
    return reply.result;
  }
  return {
    close: () => socket.close(), send,
    async evaluate(action) {
      const outcome = await send('Runtime.evaluate', {
        expression: '(' + action.toString() + ')()', returnByValue: true, awaitPromise: true,
      });
      if (outcome.exceptionDetails) throw new Error(outcome.exceptionDetails.exception?.description ?? outcome.exceptionDetails.text);
      return outcome.result.value;
    },
  };
}

const directory = await mkdtemp(join(tmpdir(), 'stringbed-browser-'));
const server = createWorkshopServer();
server.listen(0, '127.0.0.1');
await once(server, 'listening');
const origin = 'http://127.0.0.1:' + server.address().port;
const browser = spawn(process.env.CHROMIUM_BIN ?? 'chromium', [
  '--headless', '--disable-gpu', '--no-sandbox', '--remote-debugging-port=0', '--remote-debugging-address=127.0.0.1',
  '--window-size=1360,1024', '--user-data-dir=' + join(directory, 'profile'), 'about:blank',
], { stdio: ['ignore', 'ignore', 'pipe'] });
const finished = new Promise(resolve => browser.once('close', resolve));
let page;
try {
  page = await connect(browser);
  const evaluate = page.evaluate;
  await page.send('Page.navigate', { url: origin });
  await until(() => evaluate(() => document.querySelector('#drawing svg')), 'main preview');

  const seen = await evaluate(() => {
    const dialog = document.querySelector('#bench-workshop');
    const open = id => document.querySelector('[data-bench="' + id + '"]').click();
    const clickText = value => {
      const btn = [...dialog.querySelectorAll('button')].find(item => item.textContent === value);
      if (!btn) throw new Error('dialog button not found: ' + value);
      btn.click();
      return btn;
    };
    const enter = (caption, value) => {
      const item = [...dialog.querySelectorAll('label')].find(item => item.firstChild && item.firstChild.nodeValue === caption);
      if (!item) throw new Error('dialog label not found: ' + caption);
      const field = item.querySelector('input,textarea,select');
      field.value = value;
      field.dispatchEvent(new Event('input', { bubbles: true }));
      return field;
    };
    const status = () => dialog.querySelector('[role=status]').textContent;
    const setSelect = (id, value) => {
      const el = document.querySelector(id);
      el.value = String(value);
      el.dispatchEvent(new Event('change', { bubbles: true }));
    };
    const idealOf = () => Number.parseFloat(document.querySelectorAll('#detail dd')[0].textContent);
    const cellBtn = (stringId, fret) =>
      document.querySelector('#matrix button[data-string="' + stringId + '"][data-fret="' + fret + '"]');
    const submitBand = (nut, bridge) => {
      const nutInput = document.querySelector('#reading-nut');
      const bridgeInput = document.querySelector('#reading-bridge');
      nutInput.value = nut === null ? '' : String(nut);
      bridgeInput.value = bridge === null ? '' : String(bridge);
      nutInput.dispatchEvent(new Event('input', { bubbles: true }));
      bridgeInput.dispatchEvent(new Event('input', { bubbles: true }));
      document.querySelector('#reading').requestSubmit();
    };

    // 1) 配位台：在默认的 12 品截面点第 2 弦的行按钮，主表应跳到 s2 并关闭弹窗。
    open('crossings');
    const wireCount = dialog.querySelectorAll('svg circle').length;
    clickText('2');
    const picked = [document.querySelector('#string').value, dialog.open];

    // 2) 旧版三列单点 CSV 仍然可导入；该弦位显示旧版说明而不是两端输入。
    open('import');
    enter('实测表', 'string,fret,x_mm\ns2,3,101.85\n');
    clickText('核对全部行');
    const inspected = status();
    clickText('确认合入当前工件');
    setSelect('#fret', 3);
    setSelect('#string', 's2');
    const legacy = {
      noteHidden: document.querySelector('#legacy-note').hidden,
      note: document.querySelector('#legacy-note').textContent,
      nut: document.querySelector('#reading-nut').value,
      bridge: document.querySelector('#reading-bridge').value,
      cellClass: cellBtn('s2', 3).className,
      detail: document.querySelector('#detail').textContent,
    };

    // 3) 接触带两端录入：一合格一超差 → 跨过公差边界。
    setSelect('#fret', 5);
    setSelect('#string', 's1');
    const ideal5 = idealOf();
    submitBand((ideal5 - 0.05).toFixed(2), (ideal5 + 0.9).toFixed(2));
    const crossButton = cellBtn('s1', 5);
    const cross = {
      cls: crossButton.className,
      lines: crossButton.querySelectorAll('.band-line').length,
      aria: crossButton.getAttribute('aria-label'),
    };
    const countsAfterCross = document.querySelector('#counts').textContent;

    // 4) 两端都超差 → 完全超差。
    setSelect('#fret', 7);
    setSelect('#string', 's3');
    const ideal7 = idealOf();
    submitBand((ideal7 - 1).toFixed(2), (ideal7 + 1).toFixed(2));
    const fullCls = cellBtn('s3', 7).className;
    const countsAfterFull = document.querySelector('#counts').textContent;

    // 5) 只录靠枕端 → 缺一端待测，靠桥清除按钮禁用。
    setSelect('#fret', 6);
    setSelect('#string', 's2');
    const ideal6 = idealOf();
    submitBand((ideal6 + 0.05).toFixed(2), null);
    const partialCls = cellBtn('s2', 6).className;
    const partialClear = {
      nutDisabled: document.querySelector('#clear-nut').disabled,
      bridgeDisabled: document.querySelector('#clear-bridge').disabled,
    };

    // 6) 点矩阵里的跨边界格子：两端独立回填；只清靠枕端后保留靠桥端，回到缺一端。
    cellBtn('s1', 5).click();
    const reopened = {
      nut: document.querySelector('#reading-nut').value,
      bridge: document.querySelector('#reading-bridge').value,
      legacyHidden: document.querySelector('#legacy-note').hidden,
    };
    document.querySelector('#clear-nut').click();
    const afterClear = {
      cls: cellBtn('s1', 5).className,
      nut: document.querySelector('#reading-nut').value,
      bridge: document.querySelector('#reading-bridge').value,
      nutClearDisabled: document.querySelector('#clear-nut').disabled,
      bridgeClearDisabled: document.querySelector('#clear-bridge').disabled,
      noticeWarning: document.querySelector('#notice').classList.contains('warning'),
    };
    const legend = document.querySelector('#matrix-legend').textContent;
    const overlay = document.querySelector("#drawing svg .band-group[data-band-key='s1:5']")?.getAttribute('class') ?? null;

    // 7) 汇总台用真实的整段分类渲染三种新状态。
    open('inspection');
    const inspectionText = dialog.textContent;
    dialog.close();

    // 8) 其余工位巡演（与旧 E2E 相同的契约）。
    open('stock');
    const adequate = status();
    enter('宽度 mm', 25);
    clickText('复核尺寸');
    const shortage = status();
    dialog.close();
    open('jobs');
    enter('工单名称', '琴工交接实测');
    enter('经手人', '当天复核');
    clickText('将装配与实测记入工单');
    const job = status();
    dialog.close();
    open('round');
    enter('核查单名称', '靠枕实测首轮');
    enter('经手人', '当天复核');
    clickText('开实测核查单');
    const roundExists = status();
    const observation = dialog.querySelector('[aria-label="核查备注"]');
    observation.value = '复核通过';
    observation.closest('form').querySelector('input[type=checkbox]').checked = true;
    observation.closest('form').requestSubmit();
    const checked = status();
    dialog.close();
    open('tags');
    enter('首页已用格数', 3);
    clickText('重新排版');
    const firstLabel = dialog.querySelector('svg [data-slot]').dataset.slot;
    dialog.close();
    open('profile');
    enter('工艺余量 mm', 15);
    clickText('复核');
    const room = dialog.querySelectorAll('svg circle').length;
    dialog.close();
    open('wire');
    enter('每条料长 mm', 31);
    clickText('安排剪切');
    const wireShortage = status();
    dialog.close();

    return {
      wireCount, picked, inspected, legacy, ideal5, ideal6, cross, countsAfterCross,
      fullCls, countsAfterFull, partialCls, partialClear, reopened, afterClear, legend, overlay,
      inspectionText, adequate, shortage, job, roundExists, checked, firstLabel, room, wireShortage,
    };
  });

  assert.equal(seen.wireCount, 6);
  assert.deepEqual(seen.picked, ['s2', false]);
  assert.match(seen.inspected, /1 条有效/u);

  // 旧版单点读数的兼容展示。
  assert.equal(seen.legacy.noteHidden, false);
  assert.match(seen.legacy.note, /101\.85/u);
  assert.match(seen.legacy.note, /旧版单点/u);
  assert.equal(seen.legacy.nut, '');
  assert.equal(seen.legacy.bridge, '');
  assert.equal(seen.legacy.cellClass, 'fail');
  assert.match(seen.legacy.detail, /101\.85/u);

  // 三种要求的状态分别出现。
  assert.ok(seen.cross.cls.split(' ').includes('cross'), seen.cross.cls);
  assert.equal(seen.cross.lines, 2);
  assert.match(seen.cross.aria, /跨过公差边界/u);
  assert.match(seen.cross.aria, /靠枕端/u);
  assert.match(seen.cross.aria, /靠桥端/u);
  assert.match(seen.countsAfterCross, /1 跨边界/u);
  assert.ok(seen.fullCls.split(' ').includes('full'), seen.fullCls);
  assert.match(seen.countsAfterFull, /1 完全超差/u);
  assert.ok(seen.partialCls.split(' ').includes('partial'), seen.partialCls);
  assert.equal(seen.partialClear.nutDisabled, false);
  assert.equal(seen.partialClear.bridgeDisabled, true);
  assert.match(seen.legend, /完全超差/u);
  assert.match(seen.legend, /跨过公差边界/u);
  assert.match(seen.legend, /缺一端待测/u);
  assert.match(seen.inspectionText, /完全超差/u);
  assert.match(seen.inspectionText, /跨过公差边界/u);
  assert.match(seen.inspectionText, /缺一端待测/u);
  assert.match(seen.overlay ?? '', /band-partial/u);
  assert.match(seen.overlay ?? '', /active/u);

  // 点格子后两端独立回填；清一端后另一端保留。
  assert.ok(Math.abs(Number(seen.reopened.nut) - (seen.ideal5 - 0.05)) < 0.011, seen.reopened.nut);
  assert.ok(Math.abs(Number(seen.reopened.bridge) - (seen.ideal5 + 0.9)) < 0.011, seen.reopened.bridge);
  assert.equal(seen.reopened.legacyHidden, true);
  assert.ok(seen.afterClear.cls.split(' ').includes('partial'), seen.afterClear.cls);
  assert.equal(seen.afterClear.nut, '');
  assert.ok(Math.abs(Number(seen.afterClear.bridge) - (seen.ideal5 + 0.9)) < 0.011);
  assert.equal(seen.afterClear.nutClearDisabled, true);
  assert.equal(seen.afterClear.bridgeClearDisabled, false);
  assert.equal(seen.afterClear.noticeWarning, false);

  // 其余工位契约保持不变。
  assert.match(seen.adequate, /放得下/u);
  assert.match(seen.shortage, /宽度还差/u);
  assert.match(seen.job, /琴工交接实测/u);
  assert.match(seen.roundExists, /30 个实测点/u);
  assert.match(seen.checked, /已更新第 1 品/u);
  assert.equal(seen.firstLabel, '4');
  assert.ok(seen.room > 0);
  assert.match(seen.wireShortage, /超出单根料条/u);

  // 保存（浏览器暂存）后重新打开：被改正过的格子仍能独立查看每一端。
  await page.send('Page.reload');
  await until(() => evaluate(() => document.querySelector('#drawing svg')), 'reloaded workbench');
  const bandAfterReopen = await evaluate(() => {
    const button = document.querySelector('#matrix button[data-string="s1"][data-fret="5"]');
    button.click();
    const viewed = {
      cls: button.className,
      nut: document.querySelector('#reading-nut').value,
      bridge: document.querySelector('#reading-bridge').value,
      aria: button.getAttribute('aria-label'),
      ideal: Number.parseFloat(document.querySelectorAll('#detail dd')[0].textContent),
    };
    // 在重开后的界面里独立改正两端：都填到目标附近的合格值并保存。
    const nutInput = document.querySelector('#reading-nut');
    const bridgeInput = document.querySelector('#reading-bridge');
    nutInput.value = (viewed.ideal - 0.05).toFixed(2);
    bridgeInput.value = (viewed.ideal + 0.05).toFixed(2);
    nutInput.dispatchEvent(new Event('input', { bubbles: true }));
    bridgeInput.dispatchEvent(new Event('input', { bubbles: true }));
    document.querySelector('#reading').requestSubmit();
    const corrected = document.querySelector('#matrix button[data-string="s1"][data-fret="5"]');
    return {
      viewed,
      correctedCls: corrected.className,
      correctedNut: document.querySelector('#reading-nut').value,
      correctedBridge: document.querySelector('#reading-bridge').value,
    };
  });
  assert.ok(bandAfterReopen.viewed.cls.split(' ').includes('partial'), bandAfterReopen.viewed.cls);
  assert.equal(bandAfterReopen.viewed.nut, '');
  assert.ok(Math.abs(Number(bandAfterReopen.viewed.bridge) - (bandAfterReopen.viewed.ideal + 0.9)) < 0.011);
  assert.match(bandAfterReopen.viewed.aria, /缺一端待测/u);
  assert.match(bandAfterReopen.viewed.aria, /靠枕端未测/u);
  assert.ok(bandAfterReopen.correctedCls.split(' ').includes('pass'), bandAfterReopen.correctedCls);
  assert.ok(Math.abs(Number(bandAfterReopen.correctedNut) - (bandAfterReopen.viewed.ideal - 0.05)) < 0.011);
  assert.ok(Math.abs(Number(bandAfterReopen.correctedBridge) - (bandAfterReopen.viewed.ideal + 0.05)) < 0.011);

  // 再重开一次：重开后的改正也已持久化，两端仍在且整段合格。
  await page.send('Page.reload');
  await until(() => evaluate(() => document.querySelector('#drawing svg')), 'second reload');
  const bandPersisted = await evaluate(() => {
    const button = document.querySelector('#matrix button[data-string="s1"][data-fret="5"]');
    button.click();
    return {
      cls: button.className,
      nut: document.querySelector('#reading-nut').value,
      bridge: document.querySelector('#reading-bridge').value,
      ideal: Number.parseFloat(document.querySelectorAll('#detail dd')[0].textContent),
    };
  });
  assert.ok(bandPersisted.cls.split(' ').includes('pass'), bandPersisted.cls);
  assert.ok(Math.abs(Number(bandPersisted.nut) - (bandPersisted.ideal - 0.05)) < 0.011);
  assert.ok(Math.abs(Number(bandPersisted.bridge) - (bandPersisted.ideal + 0.05)) < 0.011);

  const restored = await evaluate(() => {
    const dialog = document.querySelector('dialog');
    document.querySelector('[data-bench=jobs]').click();
    const job = dialog.textContent.includes('琴工交接实测');
    dialog.close();
    document.querySelector('[data-bench=round]').click();
    const round = dialog.textContent.includes('靠枕实测首轮') && dialog.textContent.includes('1 / 30');
    return [job, round];
  });
  assert.deepEqual(restored, [true, true]);
  console.log('PASS: real browser recorded dual-end bands, showed cross/full/partial states, corrected one end and persisted both ends across reloads, legacy CSV and all bench desks still work');
} finally {
  page?.close();
  browser.kill();
  await finished;
  await new Promise(resolve => server.close(resolve));
  await rm(directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 150 });
}
