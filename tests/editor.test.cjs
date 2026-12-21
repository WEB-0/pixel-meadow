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
  return { name: file.suggestedFilename(), data: JSON.parse(await readFile(await file.path(), 'utf8')) };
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
  await page.click('#mapUndo');
  assert.deepEqual(await occupied(), []);

  await page.click('#bank button:first-child');
  await stroke([1, 1], [5, 5], [5, 2]);
  assert.deepEqual(await occupied(), [13, 26, 29, 39, 41, 52, 53, 65]);
  await page.click('#mapUndo');
  await stroke([0, 2], [-1, 2], [9, 2]);
  assert.deepEqual(await occupied(), [24, 33]);
});
