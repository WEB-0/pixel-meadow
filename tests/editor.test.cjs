const { test } = require('node:test');
const assert = require('node:assert/strict');
const { readFile } = require('node:fs/promises');
const { pathToFileURL } = require('node:url');
const { resolve } = require('node:path');
const { chromium } = require('playwright-core');

async function openEditor(t) {
  const browser = await chromium.launch({ channel: 'chrome' });
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
  page.setDefaultTimeout(10000);
  await page.goto(pathToFileURL(resolve(__dirname, '../index.html')).href);
  await page.waitForFunction(() => !document.querySelector('main').inert);
  return page;
}

async function downloadJSON(page, action) {
  const pending = page.waitForEvent('download');
  await action();
  const file = await pending;
  const path = await file.path();
  return { name: file.suggestedFilename(), path, data: JSON.parse(await readFile(path, 'utf8')) };
}

test('타일을 빠르게 칠하고 지워도 중간 칸과 한 획 단위의 배치 취소를 유지한다', async t => {
  const page = await openEditor(t);
  await page.click('#mapDesk summary');
  await page.click('#exampleTiles');
  await page.locator('#mapOut').evaluate(el => el.scrollIntoView({ block: 'center', behavior: 'instant' }));
  const box = await page.locator('#mapOut').boundingBox();
  const move = (x, y) => page.mouse.move(
    box.x + (x + 0.5) * box.width / 12, box.y + (y + 0.5) * box.height / 8
  );
  // 포인터 이동 이벤트 사이에 여러 칸을 건너뛰어 빠른 드래그를 재현합니다.
  async function stroke(start, ...rest) {
    await move(...start);
    await page.mouse.down();
    for (const point of rest) await move(...point);
    await page.mouse.up();
  }
  async function occupied() {
    const { data } = await downloadJSON(page, () => page.click('#mapJSON'));
    return data.tileIds.flatMap((id, index) => id ? [index] : []);
  }
  await stroke([1, 1], [8, 1]);
  const row = [13, 14, 15, 16, 17, 18, 19, 20];
  assert.deepEqual(await occupied(), row);
  await page.click('#mapErase');
  await stroke([7, 1], [3, 1]);
  assert.deepEqual(await occupied(), [13, 14, 20]);
  await page.click('#mapUndo');
  assert.deepEqual(await occupied(), row);
  await page.click('#mapRedo');
  assert.deepEqual(await occupied(), [13, 14, 20]);
  await page.click('#mapUndo');
  await page.click('#mapUndo');
  assert.deepEqual(await occupied(), []);

  await page.click('#bank button:first-child');
  await stroke([1, 1], [5, 5], [5, 2]);
  assert.deepEqual(await occupied(), [13, 26, 29, 39, 41, 52, 53, 65]);
  await page.click('#mapUndo');
  await stroke([0, 2], [-1, 2], [9, 2]);
  assert.deepEqual(await occupied(), [24, 33]);
});

test('프로젝트 저장 단축키와 버튼이 같은 편집 상태를 저장하고 복원한다', async t => {
  const page = await openEditor(t);
  await page.click('#sample');
  await page.selectOption('#fps', '12');
  await page.click('#mapDesk summary');
  await page.click('#exampleMap');
  await page.click('#voxelDesk summary');
  await page.click('#vSamples button:first-child');
  await page.fill('#projectName', '봄 정원.meadow');

  const clicked = await downloadJSON(page, () => page.click('#saveProject'));
  assert.equal(clicked.name, '봄 정원.meadow');
  assert.equal(clicked.data.frames.length, 4);
  assert.equal(clicked.data.view.fps, 12);
  assert.ok(clicked.data.map.ids.some(Boolean));
  assert.ok(clicked.data.voxel.cells.some(Boolean));

  const key = options => page.evaluate(options => {
    const event = new KeyboardEvent('keydown', { code: 'KeyS', key: 'ㄴ', bubbles: true, cancelable: true, ...options });
    document.activeElement.dispatchEvent(event);
    return event.defaultPrevented;
  }, options);
  await page.focus('#projectName');
  const saved = await downloadJSON(page, () => page.keyboard.press('Control+s'));
  assert.deepEqual(saved.data, clicked.data);
  const hangul = await downloadJSON(page, () => key({ metaKey: true }));
  assert.deepEqual(hangul.data, clicked.data);
  assert.equal(await page.locator('#projectName').evaluate(el => el === document.activeElement), true);

  await page.fill('#projectName', '다른 이름');
  await page.selectOption('#fps', '4');
  page.once('dialog', dialog => dialog.accept());
  await page.setInputFiles('#projectFile', saved.path);
  await page.waitForFunction(() => document.querySelector('#fileStatus').textContent.includes('열었습니다'));
  const restored = await downloadJSON(page, () => page.click('#saveProject'));
  assert.deepEqual(restored.data, clicked.data);

  // 저장 링크를 누르는 횟수를 동기적으로 확인합니다.
  await page.evaluate(() => {
    window.saves = 0;
    HTMLAnchorElement.prototype.click = () => window.saves++;
  });
  await key({ ctrlKey: true, isComposing: true });
  await key({ metaKey: true, repeat: true });
  assert.equal(await key({ ctrlKey: true, shiftKey: true }), false);
  assert.equal(await key({ ctrlKey: true, altKey: true }), false);
  assert.equal(await key({}), false);
  assert.equal(await page.evaluate(() => window.saves), 0);
});

test('지도 자르기와 예시 교체를 되돌리면 잘린 칸과 이전 획도 복구된다', async t => {
  const page = await openEditor(t);
  await page.click('#mapDesk summary');
  await page.click('#exampleTiles');
  const readMap = async () => (await downloadJSON(page, () => page.click('#mapJSON'))).data;
  const undo = page.locator('#mapUndo');
  const canvas = page.locator('#mapOut');
  await canvas.evaluate(el => el.scrollIntoView({ block: 'center', behavior: 'instant' }));
  const box = await canvas.boundingBox();
  await page.mouse.click(box.x + box.width * 0.95, box.y + box.height * 0.95);
  const original = await readMap();
  assert.ok(original.tileIds.at(-1));

  await page.fill('#mapCols', '5');
  await page.fill('#mapRows', '3');
  await page.selectOption('#tileSize', '32');
  page.once('dialog', dialog => dialog.accept());
  await page.click('#resizeMap');
  const small = await readMap();
  assert.deepEqual([small.columns, small.rows, small.tileSize], [5, 3, 32]);
  assert.deepEqual(small.tileIds, Array(15).fill(0));
  assert.equal(await undo.isEnabled(), true);

  await page.click('#resizeMap'); // 바뀐 값 없이 다시 적용해도 취소 기록은 그대로
  await page.click('#exampleMap');
  await undo.click();
  assert.deepEqual(await readMap(), small);
  await undo.click();
  assert.deepEqual(await readMap(), original);
  assert.equal(await page.inputValue('#mapCols'), '12');
  assert.equal(await page.inputValue('#mapRows'), '8');
  assert.equal(await page.inputValue('#tileSize'), '16');
  const saved = await downloadJSON(page, () => page.click('#saveProject'));
  assert.deepEqual(saved.data.map.ids, original.tileIds);
  await undo.click();
  assert.deepEqual((await readMap()).tileIds, Array(96).fill(0));
  assert.equal(await undo.isEnabled(), false);
});

test('타일맵에서 취소한 획과 크기 변경을 다시 실행하고 새로 칠하면 다시 실행 기록을 지운다', async t => {
  const page = await openEditor(t);
  await page.click('#mapDesk summary');
  await page.click('#exampleTiles');
  const undo = page.locator('#mapUndo');
  const redo = page.locator('#mapRedo');
  const readMap = async () => (await downloadJSON(page, () => page.click('#mapJSON'))).data;
  const paint = async col => {
    const canvas = page.locator('#mapOut');
    const { width, height } = await canvas.boundingBox();
    const cols = Number(await page.inputValue('#mapCols'));
    const rows = Number(await page.inputValue('#mapRows'));
    await canvas.click({ position: { x: (col + 0.5) * width / cols, y: height / (2 * rows) } });
  };
  await paint(0);
  const painted = await readMap();
  assert.ok(painted.tileIds[0]);
  await page.fill('#mapCols', '15');
  await page.click('#resizeMap');
  const wider = await readMap();
  assert.equal(wider.columns, 15);
  page.once('dialog', dialog => dialog.accept());
  await page.click('#exampleMap');
  const example = await readMap();
  await undo.click();
  await undo.click();
  await undo.click();
  assert.equal((await readMap()).tileIds[0], 0);
  assert.equal(await redo.count(), 1);
  await redo.click();
  assert.deepEqual(await readMap(), painted);
  await redo.click();
  assert.deepEqual(await readMap(), wider);
  assert.equal(await page.inputValue('#mapCols'), '15');
  await redo.click();
  assert.deepEqual(await readMap(), example);
  assert.equal(await redo.isDisabled(), true);
  await undo.click();
  await paint(0); // 이미 같은 타일인 칸
  assert.equal(await redo.isEnabled(), true);
  await paint(1);
  assert.equal(await redo.isDisabled(), true);
  await undo.click();
  assert.deepEqual(await readMap(), wider);
});

test('복셀 층을 빠르게 칠하고 지울 때 칸이 이어지고 한 획 단위로 취소된다', async t => {
  const page = await openEditor(t);
  await page.click('#voxelDesk summary');
  const grid = page.locator('#vGrid');
  await grid.evaluate(el => el.scrollIntoView({ block: 'center', behavior: 'instant' }));
  const box = await grid.boundingBox();
  const move = ([x, y]) => page.mouse.move(
    box.x + (x + 0.5) * box.width / 16, box.y + (y + 0.5) * box.height / 16
  );
  async function stroke(start, ...points) {
    await move(start);
    await page.mouse.down();
    for (const point of points) await move(point);
    await page.mouse.up();
  }
  async function occupied() {
    const { data } = await downloadJSON(page, () => page.keyboard.press('Control+s'));
    return data.voxel.cells.flatMap((value, i) => value ? [i] : []);
  }
  await stroke([1, 1], [7, 1], [10, 4]);
  const path = [17, 18, 19, 20, 21, 22, 23, 40, 57, 74];
  assert.deepEqual(await occupied(), path);
  await page.click('#vErase');
  await stroke([6, 1], [2, 1]);
  assert.deepEqual(await occupied(), [17, 23, 40, 57, 74]);
  await page.click('#vUndo');
  assert.deepEqual(await occupied(), path);
  await page.click('#vUndo');
  assert.deepEqual(await occupied(), []);
  await page.click('#vErase');
  await stroke([2, 2], [-1, 2], [8, 2]);
  assert.deepEqual(await occupied(), [34, 40]);
});

test('복셀 획과 예시 교체를 다시 실행하고 새 작업이나 파일을 열면 기록을 비운다', async t => {
  const page = await openEditor(t);
  await page.click('#voxelDesk summary');
  const redo = page.locator('#vRedo');
  assert.equal(await redo.count(), 1);
  assert.ok(await redo.isDisabled());
  const save = () => downloadJSON(page, () => page.keyboard.press('Control+s'));
  const grid = page.locator('#vGrid');
  await grid.click();
  const painted = await save();
  await page.click('#vErase');
  await grid.click();
  await page.click('#vUndo');
  await page.click('#vUndo');
  await redo.click();
  assert.deepEqual((await save()).data.voxel.cells, painted.data.voxel.cells);
  await redo.click();
  assert.ok(!(await save()).data.voxel.cells.some(Boolean));
  assert.ok(await redo.isDisabled());
  await page.click('#vSamples button:first-child');
  const sample = await save();
  await page.click('#vUndo');
  await redo.click();
  assert.deepEqual((await save()).data.voxel.cells, sample.data.voxel.cells);
  await page.click('#vUndo');
  await page.click('#vErase');
  await grid.click(); // 빈 칸을 지우는 동작은 기록을 바꾸지 않는다.
  assert.ok(await redo.isEnabled());
  await page.click('#vErase');
  await grid.click();
  assert.ok(await redo.isDisabled());
  await page.click('#vUndo');
  assert.ok(await redo.isEnabled());
  page.once('dialog', dialog => dialog.accept());
  await page.setInputFiles('#projectFile', sample.path);
  await page.waitForFunction(() => document.querySelector('#fileStatus').textContent.includes('열었습니다'));
  assert.ok(await redo.isDisabled());
  assert.ok(await page.locator('#vUndo').isDisabled());
});

test('실행 취소와 다시 실행은 포커스가 있는 캔버스의 기록만 바꾼다', async t => {
  const page = await openEditor(t);
  await page.click('#mapDesk summary');
  await page.click('#exampleTiles');
  await page.click('#mapOut');
  await page.click('#voxelDesk summary');
  await page.click('#vGrid');
  const map = page.locator('#mapRedo');
  const vox = page.locator('#vRedo');
  await page.keyboard.press('Control+z');
  assert.ok(await vox.isEnabled());
  assert.ok(await map.isDisabled());
  await page.keyboard.press('Control+Shift+z');
  assert.ok(await vox.isDisabled());
  await page.focus('#mapOut');
  await page.keyboard.press('Meta+z');
  assert.ok(await map.isEnabled());
  assert.ok(await vox.isDisabled());
  await page.keyboard.press('Control+y');
  assert.ok(await map.isDisabled());
  await page.focus('#projectName');
  await page.keyboard.press('Control+z');
  assert.ok(await map.isDisabled());
  assert.ok(await vox.isDisabled());
  await page.focus('#vIso');
  await page.keyboard.press('Meta+z');
  assert.ok(await vox.isEnabled());
  await page.keyboard.press('Meta+Shift+z');
  assert.ok(await vox.isDisabled());
});

test('스프라이트에서 그리는 도중에는 획을 유지하고 완성한 획만 취소·복구한다', async t => {
  const page = await openEditor(t);
  await page.click('#blank');
  const canvas = page.locator('#out');
  await canvas.hover();
  await page.mouse.down();
  await page.keyboard.press('Control+z');
  await page.mouse.up();
  const frame = async () => (await downloadJSON(page, () => page.keyboard.press('Control+s'))).data.frames.at(-1);
  const drawn = await frame();
  assert.equal(drawn.done.length, 1);
  await page.keyboard.press('Control+z');
  assert.deepEqual((await frame()).undone, drawn.done);
  await page.keyboard.press('Control+Shift+z');
  assert.deepEqual(await frame(), drawn);
  await page.keyboard.press('Meta+z');
  assert.equal((await frame()).done.length, 0);
  await page.keyboard.press('Meta+Shift+z');
  assert.deepEqual(await frame(), drawn);
});

test('배치 비우기는 타일과 지도 크기를 유지하고 한 번에 취소·복구된다', async t => {
  const page = await openEditor(t);
  await page.click('#mapDesk summary');
  const clear = page.locator('#mapClear');
  assert.equal(await clear.count(), 1);
  assert.ok(await clear.isDisabled());
  await page.click('#exampleMap');
  const map = async () => (await downloadJSON(page, () => page.keyboard.press('Control+s'))).data.map;
  const original = await map();
  assert.ok(original.ids.some(Boolean));
  await clear.click();
  const empty = { ...original, ids: original.ids.map(() => 0) };
  assert.deepEqual(await map(), empty);
  assert.ok(await clear.isDisabled());
  await page.click('#mapUndo');
  assert.deepEqual(await map(), original);
  await page.click('#mapRedo');
  assert.deepEqual(await map(), empty);
});

test('복셀을 바로 위 빈 층에만 복사하고 한 번에 취소·복구한다', async t => {
  const page = await openEditor(t);
  await page.click('#voxelDesk summary');
  const copy = page.locator('#vCopyUp');
  const grid = page.locator('#vGrid');
  const voxel = async () => (await downloadJSON(page, () => page.keyboard.press('Control+s'))).data.voxel;
  assert.equal(await copy.count(), 1);
  assert.ok(await copy.isDisabled());
  await grid.click();
  await page.fill('#vInk', '#ff0033');
  await grid.click({ position: { x: 20, y: 20 } });
  const original = await voxel();
  const bottom = original.cells.slice(0, 256);
  assert.equal(new Set(bottom.filter(Boolean)).size, 2);
  await copy.click();
  const copied = await voxel();
  assert.equal(copied.z, 1);
  assert.deepEqual(copied.cells, [...bottom, ...bottom, ...original.cells.slice(512)]);
  await page.click('#vUndo');
  assert.deepEqual((await voxel()).cells, original.cells);
  assert.ok(await copy.isDisabled());
  await page.click('#vRedo');
  assert.deepEqual(await voxel(), copied);
  await page.focus('#vz');
  await page.keyboard.press('Home');
  assert.ok(await copy.isDisabled());
  await page.keyboard.press('End');
  await grid.click();
  assert.ok(await copy.isDisabled());
  assert.equal((await voxel()).cells.length, 4096);
});

test('복셀 좌우 반전은 현재 층의 색과 빈칸만 맞바꾸며 한 번에 취소된다', async t => {
  const page = await openEditor(t);
  await page.click('#voxelDesk summary');
  const flip = page.locator('#vMirror');
  assert.equal(await flip.count(), 1);
  assert.ok(await flip.isDisabled());
  const grid = page.locator('#vGrid');
  const cells = async () => (await downloadJSON(page, () => page.keyboard.press('Control+s'))).data.voxel.cells;
  await grid.click({ position: { x: 18, y: 22 } });
  await page.click('#vCopyUp');
  await page.fill('#vInk', '#1122ee');
  await grid.click({ position: { x: 45, y: 52 } });
  const before = await cells();
  const expected = before.map((color, i) => i >= 256 && i < 512 ? before[i ^ 15] : color);
  assert.notDeepEqual(before, expected);
  await flip.click();
  assert.deepEqual(await cells(), expected);
  await page.click('#vUndo');
  assert.deepEqual(await cells(), before);
  await page.click('#vRedo');
  assert.deepEqual(await cells(), expected);
  await flip.click();
  assert.deepEqual(await cells(), before);
});

test('격자 회전은 선택한 층만 시계 방향으로 돌리고 네 번 돌리면 원상 복구된다', async t => {
  const page = await openEditor(t);
  await page.click('#voxelDesk summary');
  const rotate = page.locator('#vRotateLayer');
  assert.equal(await rotate.count(), 1);
  assert.ok(await rotate.isDisabled());
  await page.locator('#vGrid').click({ position: { x: 22, y: 48 } });
  await page.click('#vCopyUp');
  const model = async () => (await downloadJSON(page, () => page.keyboard.press('Control+s'))).data.voxel;
  const original = await model();
  const expected = structuredClone(original);
  for (let y = 0; y < 16; y++) {
    for (let x = 0; x < 16; x++) {
      expected.cells[256 + 16 * x + 15 - y] = original.cells[256 + 16 * y + x];
    }
  }
  await rotate.click();
  assert.deepEqual(await model(), expected);
  await page.click('#vUndo');
  assert.deepEqual(await model(), original);
  await page.click('#vRedo');
  for (let i = 0; i < 3; i++) await rotate.click();
  assert.deepEqual(await model(), original);
});

test('선택한 프레임 PNG는 배율을 적용하고 전체 시트에서는 비활성화된다', async t => {
  const page = await openEditor(t);
  await page.click('#sample');
  const save = page.locator('#framePNG');
  assert.equal(await save.count(), 1);
  await page.click('#sheetView');
  assert.ok(await save.isDisabled());
  if (!await page.locator('#framePick').isVisible()) await page.click('#desk summary');
  await page.selectOption('#framePick', '2');
  await page.selectOption('#exportScale', '2');
  const download = page.waitForEvent('download');
  await save.click();
  const file = await download;
  assert.match(file.suggestedFilename(), /^frame_3_/);
  const png = (await readFile(await file.path())).toString('base64');
  assert.ok(await page.evaluate(async data => {
    const img = new Image();
    img.src = 'data:image/png;base64,' + data;
    await img.decode();
    const sheet = document.querySelector('#out')._sheet;
    const {cellW:w, cellH:h, cols} = sheet;
    if (img.width !== 2*w || img.height !== 2*h) return false;
    const c = document.createElement('canvas');
    c.width = img.width; c.height = img.height;
    const ctx = c.getContext('2d');
    ctx.drawImage(img, 0, 0);
    const actual = c.toDataURL();
    ctx.clearRect(0, 0, c.width, c.height);
    ctx.imageSmoothingEnabled = false;
    ctx.drawImage(sheet.small, (2%cols)*w, Math.floor(2/cols)*h, w, h, 0, 0, c.width, c.height);
    return actual === c.toDataURL();
  }, png));
});

test('타일 채우기는 모서리와 행 경계를 넘지 않고 한 번에 취소·복구된다', async t => {
  const page = await openEditor(t);
  await page.click('#mapDesk summary');
  await page.click('#exampleTiles');
  const fill = page.locator('#mapFill');
  assert.equal(await fill.count(), 1);
  await page.fill('#mapCols', '3');
  await page.fill('#mapRows', '3');
  await page.click('#resizeMap');
  const grid = page.locator('#mapOut');
  const cell = async (x, y) => {
    const box = await grid.boundingBox();
    await grid.click({position: {x: (x + 0.5)*box.width/3, y: (y + 0.5)*box.height/3}});
  };
  const ids = async () => (await downloadJSON(page, () => page.keyboard.press('Control+s'))).data.map.ids;
  await page.click('#bank button:first-child');
  await cell(1, 2);
  await cell(0, 1);
  await page.click('#bank button:nth-child(2)');
  await fill.click();
  await cell(2, 2);
  const painted = [2,2,2,1,2,2,0,1,2];
  assert.deepEqual(await ids(), painted);
  await page.click('#mapUndo');
  assert.deepEqual(await ids(), [0,0,0,1,0,0,0,1,0]);
  await page.click('#mapRedo');
  assert.deepEqual(await ids(), painted);
  await page.click('#mapErase');
  await cell(2, 0);
  assert.deepEqual(await ids(), [0,0,0,1,0,0,0,1,0]);
});

test('모델 가운데 정렬은 모든 층의 상대 위치와 색을 유지하고 한 번에 취소된다', async t => {
  const page = await openEditor(t);
  await page.click('#voxelDesk summary');
  const center = page.locator('#vCenter');
  const cells = async () => (await downloadJSON(page, () => page.keyboard.press('Control+s'))).data.voxel.cells;
  assert.ok(await center.isDisabled());
  const grid = page.locator('#vGrid');
  await grid.click({ position: { x: 24, y: 24 } });
  await page.click('#vCopyUp');
  await page.fill('#vInk', '#000000');
  await grid.click({ position: { x: 56, y: 40 } });
  const before = await cells();
  await center.click();
  const after = await cells();
  // Width 3 gives six empty columns on the left. Height 2 gives seven rows above.
  const expected = Array(4096).fill(0);
  expected[7 * 16 + 6] = before[17];
  expected[256 + 7 * 16 + 6] = before[256 + 17];
  expected[256 + 8 * 16 + 8] = 1;
  assert.deepEqual(after, expected);
  assert.ok(await center.isDisabled());
  await page.click('#vUndo');
  assert.deepEqual(await cells(), before);
  await page.click('#vRedo');
  assert.deepEqual(await cells(), after);
});

test('현재 층 비우기는 아래층을 보존하고 취소와 복구를 지원한다', async t => {
  const page = await openEditor(t);
  await page.click('#voxelDesk summary');
  const clear = page.locator('#vClearLayer');
  const cells = async () => (await downloadJSON(page, () => page.keyboard.press('Control+s'))).data.voxel.cells;
  assert.ok(await clear.isDisabled());
  await page.click('#vGrid');
  const base = await cells();
  await page.click('#vCopyUp');
  const both = await cells();
  await clear.click();
  assert.ok(await clear.isDisabled());
  assert.deepEqual(await cells(), base);
  await page.click('#vUndo');
  assert.deepEqual(await cells(), both);
  await page.click('#vRedo');
  assert.deepEqual(await cells(), base);
});

test('배치 CSV는 JSON과 같은 타일 번호를 행별로 내보낸다', async t => {
  const page = await openEditor(t);
  await page.click('#mapDesk summary');
  await page.click('#exampleMap');
  const { data } = await downloadJSON(page, () => page.click('#mapJSON'));
  const pending = page.waitForEvent('download');
  await page.click('#mapCSV');
  const file = await pending;
  assert.equal(file.suggestedFilename(), 'tilemap.csv');
  const rows = (await readFile(await file.path(), 'utf8')).trim().split(/\r?\n/).map(row => row.split(',').map(Number));
  assert.equal(rows.length, data.rows);
  assert.ok(rows.every(row => row.length === data.columns));
  assert.deepEqual(rows.flat(), data.tileIds);
});

test('타일 찍기는 배치를 건드리지 않고 빈 칸에서 지우개를 고른다', async t => {
  const page = await openEditor(t);
  await page.click('#mapDesk summary');
  await page.click('#exampleTiles');
  const canvas = page.locator('#mapOut');
  const {width, height} = await canvas.boundingBox();
  const cell = {position: {x: width/2, y: height/2}};
  await page.click('#bank button:nth-child(2)');
  await canvas.click(cell);
  await page.click('#mapErase');
  await page.click('#mapPick');
  await canvas.click(cell);
  assert.equal(await page.textContent('#bank .active'), '2');
  assert.equal(await page.getAttribute('#mapPick','aria-pressed'), 'false');
  await canvas.click({position: {x: 4,y: 4}, modifiers: ['Alt']});
  assert.ok(await page.locator('#mapErase.active').count());
  await page.click('#mapUndo');
  const {data} = await downloadJSON(page, () => page.click('#mapJSON'));
  assert.ok(!data.tileIds.some(Boolean));
});

test('선택 영역 PNG는 배율을 반영하고 복사 버퍼를 변경하지 않는다', async t => {
  const page = await openEditor(t);
  await page.click('#sample');
  if (!await page.locator('#framePick').isVisible()) await page.click('#desk summary');
  await page.selectOption('#framePick', '2');
  await page.selectOption('#exportScale', '2');
  await page.click('[data-tool="move"]');
  const button = page.locator('#selectionPNG');
  assert.ok(await button.isDisabled());
  const canvas = page.locator('#out');
  await canvas.scrollIntoViewIfNeeded();
  const {x,y,width,height} = await canvas.boundingBox();
  await page.mouse.move(x+width*.3,y+height*.3);
  await page.mouse.down();
  await page.mouse.move(x+width*.6,y+height*.6,{steps:5});
  await page.mouse.up();
  const pending = page.waitForEvent('download');
  await button.click();
  const file = await pending;
  const png = await readFile(await file.path());
  assert.ok(await page.isDisabled('#pastePixels'));
  await page.click('#copyPixels');
  const [w,h] = (await page.textContent('#clipStatus')).match(/\d+/g).map(Number);
  assert.deepEqual([png.readUInt32BE(16),png.readUInt32BE(20)], [2*w,2*h]);
  await page.keyboard.press('Escape');
  assert.ok(await button.isDisabled());
});

test('층 PNG는 격자 없이 16픽셀로 내보낸다',async t=>{
  const page=await openEditor(t);
  await page.click('#voxelDesk summary');
  assert.ok(await page.isDisabled('#vLayerPNG'));
  await page.click('#vGrid');
  const pending=page.waitForEvent('download');
  await page.click('#vLayerPNG');
  const file=await pending;
  const png=await readFile(await file.path());
  assert.equal(file.suggestedFilename(),'layer_1.png');
  assert.deepEqual([png.readUInt32BE(16),png.readUInt32BE(20)],[16,16]);
});

test('지도 반전은 행 경계를 지키며 각각 취소된다',async t=>{
  const page=await openEditor(t);
  await page.click('#mapDesk summary');
  await page.click('#exampleMap');
  const read=async()=> (await downloadJSON(page,()=>page.click('#mapJSON'))).data;
  const a=await read();
  await page.click('#mapFlipX');
  const b=await read();
  assert.deepEqual(b.tileIds.slice(0,a.columns),a.tileIds.slice(0,a.columns).reverse());
  await page.click('#mapFlipY');
  assert.deepEqual((await read()).tileIds,[...a.tileIds].reverse());
  await page.click('#mapUndo');
  assert.deepEqual(await read(),b);
  await page.click('#mapUndo');
  assert.deepEqual(await read(),a);
});

test('떠 있는 복셀을 아래로 내려도 색 순서와 취소 기록을 유지한다',async t=>{
  const page=await openEditor(t);
  await page.click('#voxelDesk summary');
  const cells=async()=> (await downloadJSON(page,()=>page.keyboard.press('Control+s'))).data.voxel.cells;
  for(const color of ['#ff0000','#00ff00']){
    await page.focus('#vz');
    await page.keyboard.press('ArrowRight');
    await page.fill('#vInk',color);
    await page.click('#vGrid');
  }
  const initial=await cells();
  assert.equal(new Set(initial.filter(Boolean)).size,2);
  await page.click('#vGravity');
  assert.deepEqual(await cells(),initial.slice(256).concat(Array(256).fill(0)));
  await page.click('#vUndo');
  assert.deepEqual(await cells(),initial);
});

test('선택한 프레임 영역을 지운 뒤 한 번에 원복한다',async t=>{
  const page=await openEditor(t);
  await page.click('#sample');
  if (!await page.locator('#framePick').isVisible()) await page.click('#desk summary');
  await page.selectOption('#framePick','2');
  await page.click('[data-tool="move"]');
  const pixels=()=>page.evaluate(()=>document.querySelector('#out')._sheet.small.toDataURL());
  const before=await pixels();
  const canvas=page.locator('#out');
  await canvas.scrollIntoViewIfNeeded();
  const {x,y,width,height}=await canvas.boundingBox();
  await page.mouse.move(x+2,y+2);
  await page.mouse.down();
  await page.mouse.move(x+width-2,y+height-2,{steps:5});
  await page.mouse.up();
  await page.click('#eraseBox');
  assert.notEqual(await pixels(),before);
  await page.click('#undo');
  assert.equal(await pixels(),before);
});

test('전체 선택은 현재 프레임의 그림만 복사하고 Esc로 해제한다', async t => {
  const page = await openEditor(t);
  await page.click('#sample');
  if (!await page.locator('#framePick').isVisible()) await page.click('#desk summary');
  await page.selectOption('#framePick','2');
  await page.keyboard.press('Control+a');
  const expected = await page.locator('#out').evaluate(el => [el._sheet.cellW, el._sheet.heights[2]].join(' × '));
  await page.click('#copyPixels',{timeout:3000});
  assert.ok((await page.textContent('#clipStatus')).includes(expected));
  await page.keyboard.press('Escape');
  assert.ok(await page.isDisabled('#copyPixels'));
  await page.click('#selectFrame');
  assert.ok(await page.isEnabled('#selectionPNG'));
  await page.selectOption('#framePick','');
  assert.ok(await page.isDisabled('#selectFrame'));
});

test('선택 반전은 프레임 안의 픽셀만 뒤집고 한 번에 복구된다', async t => {
  const page = await openEditor(t);
  await page.click('#sample');
  if (!await page.locator('#framePick').isVisible()) await page.click('#desk summary');
  await page.selectOption('#framePick', '2');
  const pixels = axis => page.locator('#out').evaluate((el,axis) => {
    const {small,cellW:w,cellH:h,cols}=el._sheet;
    const x=(2%cols)*w,y=Math.floor(2/cols)*h;
    const c=document.createElement('canvas');
    c.width=small.width;c.height=small.height;
    const ctx=c.getContext('2d');ctx.drawImage(small,0,0);
    if(axis){
      ctx.clearRect(x,y,w,h);
      ctx.translate(x+(axis==='X'?w:0),y+(axis==='Y'?h:0));
      ctx.scale(axis==='X'?-1:1,axis==='Y'?-1:1);
      ctx.drawImage(small,x,y,w,h,0,0,w,h);
    }
    return c.toDataURL();
  },axis);
  const original=await pixels('');
  for(const axis of ['X','Y']){
    await page.click('#selectFrame');
    const expected=await pixels(axis);
    assert.notEqual(original,expected);
    await page.click('#flipBox'+axis);
    assert.equal(await pixels(''),expected);
    await page.click('#undo');
    assert.equal(await pixels(''),original);
  }
});

test('직사각형 지도 회전은 크기와 배치를 함께 바꾸고 취소·다시 실행된다', async t => {
  const page = await openEditor(t);
  await page.click('#mapDesk summary');
  await page.click('#exampleMap');
  const read = async () => (await downloadJSON(page, () => page.click('#mapJSON'))).data;
  const before = await read();
  await page.click('#mapRotate');
  const after = await read();
  assert.equal(after.columns, before.rows);
  assert.equal(after.rows, before.columns);
  assert.equal(await page.inputValue('#mapCols'), String(after.columns));
  assert.equal(await page.inputValue('#mapRows'), String(after.rows));
  assert.equal(after.tileSize, before.tileSize);
  for (let col = 0; col < before.columns; col++) {
    const column = before.tileIds.filter((_, i) => i % before.columns === col);
    assert.deepEqual(after.tileIds.slice(col * after.columns, (col + 1) * after.columns), column.reverse());
  }
  await page.click('#mapUndo');
  assert.deepEqual(await read(), before);
  await page.click('#mapRedo');
  assert.deepEqual(await read(), after);
  for (let i = 0; i < 3; i++) await page.click('#mapRotate');
  assert.deepEqual(await read(), before);
});

test('지도 빈 여백을 잘라도 안쪽 빈 칸과 타일은 보존되고 한 번에 되돌릴 수 있다', async t => {
  const page = await openEditor(t);
  await page.click('#mapDesk summary');
  await page.click('#exampleTiles');
  const trim = page.locator('#mapTrim');
  assert.ok(await trim.isDisabled());
  const map = async () => (await downloadJSON(page, () => page.keyboard.press('Control+s'))).data.map;
  const grid = page.locator('#mapOut');
  const start = await map();
  const cell = async (x, y) => {
    const box = await grid.boundingBox();
    await grid.click({position: {x: (x + 0.5)*box.width/start.cols, y: (y + 0.5)*box.height/start.rows}});
  };
  await page.click('#bank button:first-child');
  await cell(2, 2);
  await page.click('#bank button:nth-child(2)');
  await cell(4, 3);
  const full = await map();
  await trim.click();
  const small = { ...full, cols: 3, rows: 2, ids: [1, 0, 0, 0, 0, 2] };
  assert.deepEqual(await map(), small);
  assert.equal(await page.inputValue('#mapRows'), '2');
  await trim.click(); // Already tight: do not consume an undo step.
  await page.click('#mapUndo');
  assert.deepEqual(await map(), full);
  await page.click('#mapRedo');
  assert.deepEqual(await map(), small);
});

test('크기 기준에 따라 여백을 붙이고 잘릴 타일이 있을 때만 확인한다', async t => {
  const page = await openEditor(t);
  await page.click('#mapDesk summary');
  await page.click('#exampleMap');
  const read = async () => (await downloadJSON(page, () => page.click('#mapJSON'))).data;
  const resize = async (cols, rows, anchor) => {
    await page.fill('#mapCols', String(cols));
    await page.fill('#mapRows', String(rows));
    await page.selectOption('#mapAnchor', anchor);
    await page.click('#resizeMap');
  };
  const original = await read();
  const { columns: w, rows: h, tileIds } = original;
  const check = async (dx, dy) => {
    const expected = Array((w + 3) * (h + 3)).fill(0);
    tileIds.forEach((id, i) => expected[(Math.floor(i / w) + dy) * (w + 3) + i % w + dx] = id);
    assert.deepEqual((await read()).tileIds, expected);
  };
  await resize(w + 3, h + 3, 'se');
  await check(3, 3);
  await resize(w, h, 'se');
  assert.deepEqual(await read(), original);
  await resize(w + 3, h + 3, 'center');
  await check(1, 1);
  await resize(w, h, 'center');
  assert.deepEqual(await read(), original);
  let warning;
  page.once('dialog', d => { warning = d.message(); return d.dismiss(); });
  await resize(1, 1, 'ne');
  const lost = tileIds.filter(Boolean).length - Number(Boolean(tileIds[w - 1]));
  assert.ok(warning.includes(lost + '칸'));
  assert.deepEqual(await read(), original);
  await page.click('#mapUndo');
  await check(1, 1);
  await page.click('#mapRedo');
  assert.deepEqual(await read(), original);
});

test('프레임 순서를 뒤집어도 선택과 각 프레임에 그린 픽셀이 함께 이동한다', async t => {
  const page = await openEditor(t);
  await page.click('#sample');
  if (!await page.locator('#framePick').isVisible()) await page.click('#desk summary');
  const read = async () => (await downloadJSON(page, () => page.click('#saveProject'))).data;
  const order = p => p.frames.map(f => ({ ...f, asset: p.assets[f.asset] }));
  await page.selectOption('#framePick', '0');
  await page.click('[data-tool="pen"]');
  await page.click('#out');
  const orig = await read();
  assert.ok(orig.frames[0].done.length > 0);
  await page.click('#reverseFrames');
  const reversed = await read();
  assert.equal(reversed.view.frame, orig.frames.length - 1);
  assert.deepEqual(order(reversed), order(orig).reverse());
  await page.click('#undo');
  assert.equal((await read()).frames.at(-1).done.length, 0);
  await page.click('#redo');
  await page.click('#sheetView');
  await page.click('#reverseFrames');
  const final = await read();
  assert.equal(final.view.frame, null);
  assert.deepEqual(order(final), order(orig));
});

test('같은 타일 교체는 흩어진 칸만 바꾸고 한 번에 취소하며 빈 칸과 지우개도 처리한다', async t => {
  const page = await openEditor(t);
  await page.click('#mapDesk summary');
  await page.click('#exampleTiles');
  const read = async () => (await downloadJSON(page, () => page.click('#mapJSON'))).data.tileIds;
  const grid = page.locator('#mapOut');
  const box = await grid.boundingBox();
  const cell = x => grid.click({position:{x:(x+.5)*box.width/12,y:box.height/16}});
  const replace = async x => {
    await page.click('#mapReplace');
    await cell(x);
    assert.equal(await page.getAttribute('#mapReplace', 'aria-pressed'), 'false');
  };
  await page.click('#bank button:first-child');
  await cell(0); await cell(4);
  await page.click('#bank button:nth-child(3)');
  await cell(2);
  const initial = await read();
  await page.click('#bank button:nth-child(2)');
  await replace(0);
  assert.deepEqual((await read()).slice(0, 5), [2,0,3,0,2]);
  await replace(4);
  await page.click('#mapUndo');
  assert.deepEqual(await read(), initial);
  await page.click('#mapRedo');
  await page.click('#mapErase');
  await replace(4);
  assert.deepEqual((await read()).filter(Boolean), [3]);
  await page.click('#bank button:first-child');
  await replace(1);
  assert.deepEqual(await read(), initial.map(id => id || 1));
});

test('왕복 재생은 양 끝을 반복하지 않고 같은 순서로 GIF를 저장한다', async t => {
  const page = await openEditor(t);
  await page.click('#sample');
  const read = () => downloadJSON(page, () => page.click('#saveProject'));
  const original = await read();
  assert.equal(await page.isChecked('#pingPong'), false);
  await page.check('#pingPong');
  const saved = await read();
  assert.deepEqual(saved.data.frames, original.data.frames);
  assert.equal(saved.data.view.pingPong, true);
  const sequence = await page.evaluate(() => {
    const real = window.setInterval;
    let tick;
    window.setInterval = cb => { tick = cb; return 0; };
    const play = document.querySelector('#play');
    const frames = [];
    try {
      play.click();
      for (let i = 0; i < 7; i++) {
        frames.push(parseInt(document.querySelector('#frameNo').textContent));
        tick();
      }
      play.click();
    } finally { window.setInterval = real; }
    return frames;
  });
  assert.deepEqual(sequence, [1, 2, 3, 4, 3, 2, 1]);
  const pending = page.waitForEvent('download');
  await page.click('#gif');
  const bytes = await readFile(await (await pending).path());
  const frames = await page.evaluate(async encoded => {
    const data = Uint8Array.from(atob(encoded), c => c.charCodeAt(0));
    const decoder = new ImageDecoder({ data, type: 'image/gif' });
    await decoder.tracks.ready;
    const result = [];
    const canvas = document.createElement('canvas');
    for (let i = 0; i < decoder.tracks.selectedTrack.frameCount; i++) {
      const { image } = await decoder.decode({ frameIndex: i });
      canvas.width = image.displayWidth;
      canvas.height = image.displayHeight;
      canvas.getContext('2d').drawImage(image, 0, 0);
      result.push(canvas.toDataURL());
      image.close();
    }
    decoder.close();
    return result;
  }, bytes.toString('base64'));
  assert.equal(frames.length, 6);
  assert.notEqual(frames[1], frames[2]);
  assert.equal(frames[4], frames[2]);
  assert.equal(frames[5], frames[1]);
  for (const [project, checked] of [[original, false], [saved, true]]) {
    page.once('dialog', dialog => dialog.accept());
    await page.setInputFiles('#projectFile', project.path);
    await page.waitForFunction(value => document.querySelector('#pingPong').checked === value, checked);
  }
});

test('Tiled 지도는 여러 줄 타일셋 PNG와 같은 크기·타일 번호로 저장한다', async t => {
  const page = await openEditor(t);
  await page.click('#mapDesk summary');
  assert.ok(await page.isDisabled('#mapTiled'));
  await page.click('#exampleMap');
  await page.click('#sample');
  for (let i = 0; i < 3; i++) await page.click('#registerAll');
  const count = await page.locator('#bank button').count();
  assert.ok(count > 16);
  await page.locator('#bank button').last().click();
  const grid = page.locator('#mapOut');
  const {width, height} = await grid.boundingBox();
  const cell = x => grid.click({position: {x: (x + 0.5) * width / 12, y: height / 16}});
  await cell(0);
  await page.click('#mapErase');
  await cell(1);
  const {data: native} = await downloadJSON(page, () => page.click('#mapJSON'));
  const {name, data: map} = await downloadJSON(page, () => page.click('#mapTiled'));
  assert.equal(name, 'tilemap.tmj');
  assert.equal(map.orientation, 'orthogonal');
  assert.deepEqual([map.width, map.height], [native.columns, native.rows]);
  assert.deepEqual(map.layers[0].data, native.tileIds);
  assert.deepEqual(map.layers[0].data.slice(0, 2), [count, 0]);
  const set = map.tilesets[0];
  assert.deepEqual([set.firstgid, set.columns, set.tilecount], [1, 16, count]);
  const pending = page.waitForEvent('download');
  await page.click('#atlasPNG');
  const atlas = await pending;
  assert.equal(atlas.suggestedFilename(), set.image);
  const png = await readFile(await atlas.path());
  assert.deepEqual([png.readUInt32BE(16), png.readUInt32BE(20)], [set.imagewidth, set.imageheight]);
  assert.deepEqual([map.tilewidth, map.tileheight], [native.tileSize, native.tileSize]);
});

test('한 칸 순환 이동은 빈 칸을 포함해 경계를 넘기고 타일과 변경 이력을 보존한다', async t => {
  const page = await openEditor(t);
  await page.click('#mapDesk summary');
  const buttons = page.locator('#mapShift button');
  assert.equal(await page.locator('#mapShift button:disabled').count(), 4);
  await page.click('#exampleMap');
  const read = async () => (await downloadJSON(page, () => page.keyboard.press('Control+s'))).data.map;
  const original = await read();
  const { cols, rows, ids } = original;
  const shifted = (dx, dy) => {
    const moved = Array(ids.length);
    ids.forEach((id, i) => {
      const x = (i % cols + dx + cols) % cols;
      const y = (Math.floor(i / cols) + dy + rows) % rows;
      moved[y * cols + x] = id;
    });
    return { ...original, ids: moved };
  };
  await buttons.nth(0).click();
  assert.deepEqual(await read(), shifted(-1, 0));
  await page.click('#mapUndo');
  assert.deepEqual(await read(), original);
  await page.click('#mapRedo');
  assert.deepEqual(await read(), shifted(-1, 0));
  await buttons.nth(1).click();
  assert.deepEqual(await read(), shifted(-1, -1));
  await buttons.nth(3).click();
  assert.deepEqual(await read(), shifted(0, -1));
  await buttons.nth(2).click();
  assert.deepEqual(await read(), original);
});

test('GIMP 팔레트 파일은 프리셋과 직접 입력하거나 추출한 색을 순서대로 담는다', async t => {
  const page = await openEditor(t);
  const save = page.locator('#savePalette');
  async function palette(id) {
    const pending = page.waitForEvent('download');
    await save.click();
    const file = await pending;
    assert.equal(file.suggestedFilename(), 'palette-' + id + '.gpl');
    return (await readFile(await file.path(), 'utf8')).trimEnd().split('\n');
  }
  await page.click('#palList [data-id="1bit"]');
  assert.deepEqual(await palette('1bit'), [
    'GIMP Palette', 'Name: Pixel Meadow 1bit', 'Columns: 2', '#',
    '  0   0   0\t#000000', '255 255 255\t#ffffff'
  ]);
  await page.click('#palList [data-id="none"]');
  assert.ok(await save.isDisabled());
  await page.click('#palList [data-id="custom"]');
  await page.fill('#customHex', '');
  assert.ok(await save.isDisabled());
  await page.fill('#customHex', '#0099FF, fe0102');
  assert.deepEqual((await palette('custom')).slice(4), ['  0 153 255\t#0099ff', '254   1   2\t#fe0102']);
  await page.click('#sample');
  await page.click('#extract');
  const hex = (await page.inputValue('#customHex')).split(', ');
  assert.ok(hex.length > 0 && hex.length <= 8);
  assert.deepEqual((await palette('custom')).slice(4).map(line => line.split('\t')[1]), hex);
});

test('팔레트 열기로 저장한 GPL을 다시 적용하고 프로젝트에 같은 색을 남긴다', async t => {
  const page = await openEditor(t);
  await page.click('#sample');
  await page.click('#palList [data-id="1bit"]');
  const image = () => page.locator('#out').evaluate(el => el._sheet.small.toDataURL());
  const expectedImage = await image();
  const pending = page.waitForEvent('download');
  await page.click('#savePalette');
  const saved = await pending;
  await page.click('#palList [data-id="none"]');
  assert.notEqual(await image(), expectedImage);
  assert.ok(await page.isDisabled('#savePalette'));
  const picker = page.waitForEvent('filechooser');
  await page.click('#loadPalette');
  await (await picker).setFiles(await saved.path());
  await page.waitForFunction(() => document.querySelector('#extractMsg').textContent.includes('2색'));
  assert.equal(await page.getAttribute('#palList [data-id="custom"]', 'aria-pressed'), 'true');
  assert.equal(await image(), expectedImage);
  assert.equal(await page.inputValue('#customHex'), '#000000, #ffffff');
  assert.equal(await page.locator('#inks button').count(), 2);
  assert.ok(await page.isEnabled('#savePalette'));
  const { data } = await downloadJSON(page, () => page.click('#saveProject'));
  assert.equal(data.settings.palId, 'custom');
  assert.deepEqual(data.settings.customColors, ['#000000', '#ffffff']);
});

test('팔레트 열기는 이름과 주석을 건너뛰고 잘못된 파일에서는 기존 색을 유지한다', async t => {
  const page = await openEditor(t);
  const load = async (text, expected) => {
    await page.setInputFiles('#paletteFile', {
      name: '내 색.gpl', mimeType: 'text/plain', buffer: Buffer.from(text)
    });
    await page.waitForFunction(s => document.querySelector('#extractMsg').textContent.includes(s), expected);
    assert.equal(await page.inputValue('#paletteFile'), '');
  };
  const valid = '\uFEFFGIMP Palette\r\nName: 정원\r\nColumns: 2\r\n# 주석\r\n\r\n  1\t21 255  123 #123456\r\n255 0 2\r\n1 21 255';
  const colors = '#0115ff, #ff0002, #0115ff';
  await load(valid, '3색');
  assert.equal(await page.inputValue('#customHex'), colors);
  for (const [text, message] of [
    ['0 0 0', 'GIMP'],
    ['GIMP Palette\n# empty', '색이 없어요'],
    ['GIMP Palette\n0 0 0\n256 2 3', '3번째 줄'],
    ['GIMP Palette\n12 22', '2번째 줄'],
    ['GIMP Palette\n' + '0 0 0\n'.repeat(4097), '4096색'],
    ['#'.repeat(256 * 1024 + 1), '256 KB']
  ]) {
    await load(text, message);
    assert.equal(await page.inputValue('#customHex'), colors);
    assert.equal(await page.getAttribute('#palList [data-id="custom"]', 'aria-pressed'), 'true');
  }
  await page.click('#palList [data-id="none"]');
  await load(valid, '3색');
  assert.ok(await page.isVisible('#customHex'));
});

test('팔레트 파일을 읽는 도중 선택한 다른 색을 나중에 덮어쓰지 않는다', async t => {
  const page = await openEditor(t);
  await page.evaluate(async () => {
    const input = document.querySelector('#paletteFile');
    const files = new DataTransfer();
    const file = new File([], 'slow.gpl');
    let finish;
    file.text = () => new Promise(resolve => { finish = resolve; });
    files.items.add(file);
    input.files = files.files;
    const pending = input.onchange({target: input});
    document.querySelector('#palList [data-id="1bit"]').click();
    finish('GIMP Palette\n255 0 0');
    await pending;
  });
  assert.equal(await page.getAttribute('#palList [data-id="1bit"]', 'aria-pressed'), 'true');
  assert.equal(await page.textContent('#extractMsg'), '');
});

async function clickFrameCell(page, x, y) {
  const canvas = page.locator('#out');
  const position = await canvas.evaluate((el, [x,y]) => {
    const {cellW, cellH} = el._sheet;
    const scale = Math.min(el.clientWidth/cellW, el.clientHeight/cellH);
    return {x: el.clientWidth/2 + (x + .5 - cellW/2)*scale,
            y: el.clientHeight/2 + (y + .5 - cellH/2)*scale};
  }, [x, y]);
  await canvas.click({ position });
}

test('채우기는 대각선 너머로 번지지 않고 같은 색을 다시 눌러도 한 획으로 취소된다', async t => {
  const page = await openEditor(t);
  await page.click('[data-res="8"]');
  await page.click('#blank');
  await clickFrameCell(page, 0, 1);
  await clickFrameCell(page, 1, 0);
  const image = () => page.locator('#out').evaluate(el => el._sheet.small.toDataURL());
  const before = await image();
  await page.click('[data-tool="fill"]');
  await page.locator('#inks button').first().click();
  assert.equal(await page.getAttribute('[data-tool="fill"]', 'aria-pressed'), 'true');
  await clickFrameCell(page, 1, 1);
  const filled = await image();
  assert.notEqual(filled, before);
  await clickFrameCell(page, 7, 7);
  const saved = await downloadJSON(page, () => page.click('#saveProject'));
  const strokes = saved.data.frames[0].done;
  assert.deepEqual(strokes.map(s => s.length), [1, 1, 61]);
  assert.ok(strokes[2].every(p => p.u > 1/8 || p.v > 1/8));
  await page.click('#undo');
  assert.equal(await image(), before);
  await page.click('#redo');
  assert.equal(await image(), filled);
  await page.click('#rotate');
  page.once('dialog', dialog => dialog.accept());
  await page.setInputFiles('#projectFile', saved.path);
  await page.waitForFunction(() => document.querySelector('#fileStatus').textContent.includes('열었습니다'));
  assert.equal(await image(), filled);
  await page.click('#undo');
  assert.equal(await image(), before);
});

test('채우기는 같은 RGB의 투명도를 구별하고 다른 프레임과 위쪽 여백을 건드리지 않는다', async t => {
  const page = await openEditor(t);
  await page.click('[data-res="8"]');
  await page.click('#palList [data-id="none"]');
  const images = await page.evaluate(() => [8, 4].map(height => {
    const c = document.createElement('canvas');
    c.width = 8;
    c.height = height;
    const cx = c.getContext('2d');
    cx.fillRect(0, 0, 4, height);
    cx.globalAlpha = .5;
    cx.fillRect(4, 0, 4, height);
    return c.toDataURL().split(',')[1];
  }));
  await page.setInputFiles('#file', images.map((s,i) => ({
    name: i + '.png', mimeType: 'image/png', buffer: Buffer.from(s, 'base64')
  })));
  await page.click('#desk summary');
  await page.selectOption('#framePick', '1');
  await page.click('[data-tool="fill"]');
  await page.fill('#ink', '#ff0033');
  await clickFrameCell(page, 6, 2);
  assert.ok(await page.isDisabled('#undo'));
  await clickFrameCell(page, 6, 6);
  const {data} = await downloadJSON(page, () => page.click('#saveProject'));
  assert.deepEqual(data.frames[0].done, []);
  const [batch] = data.frames[1].done;
  assert.equal(batch.length, 16);
  assert.ok(batch.every(p => p.color === '#ff0033' && p.u > .5 && p.alpha === 255));
  assert.deepEqual([...new Set(batch.map(p => p.v))].sort(), [.125, .375, .625, .875]);
});

test('채우기는 128칸 크기의 빈 프레임 전체를 한 번에 칠하고 취소한다', async t => {
  const page = await openEditor(t);
  await page.click('[data-res="128"]');
  await page.click('#blank');
  await page.click('[data-tool="fill"]');
  await page.fill('#ink', '#123456');
  await page.click('#out');
  const alpha = () => page.locator('#out').evaluate(el => {
    const canvas = el._sheet.small;
    return canvas.getContext('2d').getImageData(0,0,128,128).data.filter((v,i) => i%4 === 3 && v === 255).length;
  });
  assert.equal(await alpha(), 128*128);
  await page.click('#undo');
  assert.equal(await alpha(), 0);
});
