// Run with node --test flow.cjs, with Playwright and Chrome available.
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { chromium, webkit } = require('playwright');
const { mkdir } = require('node:fs/promises');
const path = require('node:path');

const url = process.env.SITE_URL || 'http://localhost:8164/final/';
const evidence = process.env.EVIDENCE_DIR;
const macWebKit = process.env.TEST_BROWSER === 'webkit' && process.platform === 'darwin';
const nextControl = macWebKit ? 'Alt+Tab' : 'Tab';
const previousControl = macWebKit ? 'Alt+Shift+Tab' : 'Shift+Tab';
let browser;
before(async () => { browser = process.env.TEST_BROWSER === 'webkit' ? await webkit.launch() : await chromium.launch({ channel: 'chrome' });
  console.info('Browser:', browser.browserType().name(), browser.version()); });
after(async () => { await browser?.close(); });

async function capture(page, selector, name) {
  if (!evidence) return;
  await mkdir(evidence, { recursive: true });
  await page.locator(selector).screenshot({ path: path.join(evidence, name + '.png'), animations: 'disabled' });
}

async function visit(t, width) {
  const context = await browser.newContext({ viewport: { width, height: 844 }, reducedMotion: 'reduce', locale: 'ko-KR' });
  t.after(() => context.close());
  const page = await context.newPage();
  page.setDefaultTimeout(4500);
  await page.goto(url, { waitUntil: 'domcontentloaded' });
  return page;
}

async function enterPlan(page, title) {
  await page.locator('.hero a[href="#planner"]').click();
  await page.locator('#presentation-title').fill(title);
  await page.locator('#nickname').fill('학습자');
  await page.locator('#info-next').click();
  await page.locator('label:has(input[name="duration"][value="60"])').click();
  await page.locator('#qna-option').check();
  await page.locator('input[name="qna-count"][value="3"]').check();
  await page.locator('#option-next').click();
}

test('저장 완료 화면에서 방금 저장한 계획을 열고 Esc로 돌아온다', async (t) => {
  const page = await visit(t, 390);
  await enterPlan(page, 'CSS 그리드 복습');
  await page.locator('#save-plan').click();
  await page.locator('[data-step="4"]').waitFor({state:'visible'});
  await capture(page, '.complete-step', 'complete');
  const direct = page.getByRole('button', { name: '방금 저장한 계획 열기' });
  assert.ok(await direct.isVisible(), '완료 화면에 방금 저장한 계획을 바로 여는 버튼이 필요합니다.');
  await direct.press('Enter');
  const dialog = page.getByRole('dialog');
  assert.match(await dialog.innerText(), /CSS 그리드 복습/);
  assert.equal(await dialog.locator('#dialog-duration').innerText(), '60분');
  assert.equal(await dialog.locator('#dialog-qna').innerText(), '복습 문제 3개');
  await capture(page, '#plan-dialog', 'detail');
  await page.keyboard.press('Escape');
  assert.equal(await dialog.isVisible(), false);
  assert.equal(await direct.evaluate(el => el === document.activeElement), true);
  await page.locator('.complete-actions a[href="#archive"]').click();
  assert.equal(await page.locator('.plan-title').innerText(), 'CSS 그리드 복습');
});

test('첫 저장 실패 후 같은 버튼으로 재시도하면 입력을 보존하고 한 건만 저장한다', async (t) => {
  const page = await visit(t, 1280);
  await enterPlan(page, 'DOM 이벤트 실습');
  // Simulate a single failed write within an isolated browser context.
  await page.evaluate(() => {
    const original = Storage.prototype.setItem;
    Storage.prototype.setItem = function(key, value) {
      if (this === localStorage) {
        Storage.prototype.setItem = original;
        throw new DOMException('QA', 'QuotaExceededError');
      }
      return original.call(this, key, value);
    };
  });
  await page.locator('#save-plan').press('Enter');
  await page.locator('#submit-status.has-error').waitFor();
  assert.match(await page.locator('#submit-status').innerText(), /저장 공간/);
  const retry = page.getByRole('button', {name:'다시 저장하기'});
  assert.equal(await retry.evaluate(el => el === document.activeElement), true);
  assert.equal(await page.locator('#summary-title').innerText(), 'DOM 이벤트 실습');
  assert.equal(await page.locator('#plan-count').innerText(), '0');
  await retry.press('Enter');
  await page.locator('[data-step="4"]').waitFor({state:'visible'});
  await page.reload({waitUntil:'domcontentloaded'});
  assert.equal(await page.locator('.plan-title').allTextContents().then(x => x.join('|')), 'DOM 이벤트 실습');
  assert.equal(await page.locator('#presentation-title').inputValue(), '');
});

test('320px에서 영문 60자 제목으로 저장한 뒤 완료 안내와 목록에 가로 넘침이 없다', async t => {
  const page = await visit(t, 320);
  await enterPlan(page, 'W'.repeat(60));
  await page.locator('#save-plan').click();
  await page.locator('[data-step="4"]').waitFor({state:'visible'});
  for (const selector of ['#complete-message','#archive-status']) {
    const [content, available] = await page.locator(selector).evaluate(el => [el.scrollWidth, el.clientWidth]);
    assert.ok(content <= available+1, selector+' 내용 너비 '+content+' / 표시 너비 '+available);
  }
  assert.ok(await page.evaluate(()=> document.documentElement.scrollWidth <= innerWidth));
});

test('390px에서 학습 조건 하단 버튼의 위아래 순서가 Tab 순서와 같다', async t => {
  const page = await visit(t, 390);
  await page.locator('#presentation-title').fill('키보드 순서');
  await page.locator('#info-next').click();
  const prev = page.locator('#option-prev');
  const next = page.locator('#option-next');
  await prev.press(nextControl);
  assert.ok(await next.evaluate(el => el === document.activeElement));
  assert.ok((await prev.boundingBox()).y < (await next.boundingBox()).y, '이전 단계에서 다음 버튼으로 아래 방향으로 이동해야 합니다.');
});

test('첫 화면부터 키보드로 오류를 고치고 복원한 초안을 저장·조회한 뒤 새 계획을 시작한다', async t => {
  const page = await visit(t, 390);
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  async function tabTo(selector) {
    const target = page.locator(selector);
    for (let step=0; step<40; step++) {
      if (await target.evaluate(el => el === document.activeElement)) return;
      await page.keyboard.press(nextControl);
    }
    assert.fail('Tab 키로 도달하지 못한 요소 '+selector);
  }
  async function activate(selector) {
    await tabTo(selector);
    await page.keyboard.press('Enter');
  }
  assert.match(await page.locator('h1').innerText(), /계획/);
  await activate('#menu-toggle');
  await activate('#main-nav a[href="#planner"]');
  assert.equal(await page.locator('#menu-toggle').getAttribute('aria-expanded'),'false');
  await activate('#info-next');
  assert.equal(await page.locator('#presentation-title').getAttribute('aria-invalid'),'true');
  assert.equal(await page.locator('#presentation-title').evaluate(el=>el===document.activeElement),true);
  assert.ok(await page.locator('#title-error').isVisible());
  await page.keyboard.insertText('CSS 그리드 복습');
  await tabTo('#nickname'); await page.keyboard.insertText('학습자');
  await activate('#info-next');
  await tabTo('input[name="duration"]:checked'); await page.keyboard.press('ArrowRight');
  assert.equal(await page.locator('input[name="duration"]:checked').inputValue(),'60');
  await tabTo('#qna-option'); await page.keyboard.press('Space');
  await tabTo('input[name="qna-count"]:checked'); await page.keyboard.press('ArrowRight');
  await page.reload({waitUntil:'domcontentloaded'});
  assert.ok(await page.locator('[data-step="2"]').isVisible());
  assert.match(await page.locator('#draft-status').innerText(), /복원/);
  assert.equal(await page.locator('input[name="qna-count"]:checked').inputValue(),'3');
  await activate('#option-next');
  assert.equal(await page.locator('#summary-title').innerText(),'CSS 그리드 복습');
  assert.equal(await page.locator('#summary-nickname').innerText(),'학습자');
  await activate('#save-plan');
  await page.locator('[data-step="4"]').waitFor({state:'visible'});
  await tabTo('#open-saved-plan');
  assert.ok(await page.locator('#open-saved-plan').evaluate(el =>
    el.matches(':focus-visible') && getComputedStyle(el).outlineStyle !== 'none'));
  await page.keyboard.press('Enter');
  assert.match(await page.getByRole('dialog').innerText(),/60분/);
  await page.keyboard.press('Escape');
  assert.equal(await page.locator('#open-saved-plan').evaluate(el=>el===document.activeElement),true);
  await page.keyboard.press(nextControl); await page.keyboard.press(previousControl);
  assert.equal(await page.locator('#open-saved-plan').evaluate(el=>el===document.activeElement),true);
  await activate('.complete-actions a');
  assert.equal(await page.locator('.plan-title').innerText(),'CSS 그리드 복습');
  await activate('#restart-button');
  assert.ok(await page.locator('[data-step="1"]').isVisible());
  assert.equal(await page.locator('#presentation-title').inputValue(),'');
  assert.equal(await page.locator('.plan-title').innerText(),'CSS 그리드 복습');
  assert.deepEqual(errors,[]);
});

test('상세 닫기 직후 이동한 초점이 늦은 close 이벤트에 끌려가지 않는다', async t => {
  const page = await visit(t, 390);
  await enterPlan(page, '키보드 상세 조회');
  await page.locator('#save-plan').click();
  await page.locator('#open-saved-plan').click();
  const destination = await page.evaluate(async () => {
    const dialog = document.querySelector('#plan-dialog');
    const nextLink = document.querySelector('.complete-actions a');
    const closed = new Promise(resolve => dialog.addEventListener('close', resolve, {once: true}));
    document.querySelector('#dialog-done').click();
    nextLink.focus();
    await closed;
    return document.activeElement === nextLink;
  });
  assert.ok(destination, '상세를 닫고 다음 링크로 이동한 사용자의 초점을 유지해야 합니다.');
});

test('첫 화면에 대상과 과업이 보이고 모바일 터치로 저장·조회할 수 있다', async t => {
  const context = await browser.newContext({viewport:{width:390,height:844},isMobile:true,hasTouch:true,locale:'ko-KR'});
  t.after(() => context.close());
  const page = await context.newPage();
  await page.goto(url, {waitUntil:'domcontentloaded'});
  const hero = page.locator('.hero');
  assert.match(await hero.innerText(), /학생|초보 개발자/, '첫 화면에는 대상 사용자가 드러나야 합니다.');
  await hero.locator('a[href="#planner"]').tap();
  const title = page.locator('#presentation-title');
  await title.tap(); await title.fill('터치로 만든 학습 계획');
  await page.locator('#info-next').tap();
  await page.locator('label:has(input[name="duration"][value="15"])').tap();
  await page.locator('#option-next').tap();
  await page.locator('#save-plan').tap();
  await page.locator('#open-saved-plan').tap();
  assert.equal(await page.locator('#dialog-title').innerText(),'터치로 만든 학습 계획');
  assert.equal(await page.locator('#dialog-duration').innerText(),'15분');
  await page.locator('#dialog-done').tap();
  await page.locator('.complete-actions a').tap();
  assert.equal(await page.locator('.plan-title').innerText(),'터치로 만든 학습 계획');
});
