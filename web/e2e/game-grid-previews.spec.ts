import { expect, test, Page, Locator } from '@playwright/test';
import axe from 'axe-core';
import { writeFile } from 'node:fs/promises';
import { TEAM_TOTALS, COMPACT_TOTALS } from './fixtures/game-grid-previews/team-totals.mjs';
import type { AxeResults } from 'axe-core';

async function fixture(page: Page, details = false) {
  await page.clock.install({ time: new Date('2026-10-07T16:00:00Z') });
  // Every network request is limited to this isolated local fixture server.
  await page.route('**/*', (route) => new URL(route.request().url()).hostname === '127.0.0.1' ? route.continue() : route.abort());
  await page.goto(details ? '/?details=1' : '/');
}
const trigger = (page: Page, id = 1) => page.getByRole('button', { name: new RegExp(`(?:Show|Hide) Fixture Team ${String(id).padStart(2, '0')} (?:upcoming category forecasts|team preview)`) });
const panel = (page: Page, id = 1) => page.locator(`#game-grid-team-details-${id}`);
async function fits(locator: Locator, width: number) {
  const boxes = await locator.locator('dt, dd, button, a, h3, h4, h5, p').evaluateAll((nodes) => nodes.map((node) => {
    const box = node.getBoundingClientRect();
    return { left: box.left, right: box.right, width: box.width, scroll: node.scrollWidth, client: node.clientWidth };
  }));
  for (const box of boxes) {
    expect(box.left).toBeGreaterThanOrEqual(-1);
    expect(box.right).toBeLessThanOrEqual(width + 1);
    expect(box.scroll).toBeLessThanOrEqual(box.client + 1);
  }
}

test('visible player view control enters and leaves goalie content without changing schedule state', async ({ page }) => {
  await page.setViewportSize({ width: 1920, height: 1000 });
  await fixture(page);
  const group = page.getByRole('group', { name: 'Player view', exact: true });
  await expect(group.getByRole('button', { name: 'Skater', exact: true })).toHaveAttribute('aria-pressed', 'true');
  await expect(page.locator('[data-goalie-cell]')).toHaveCount(0);
  await page.getByRole('button', { name: '10-Day', exact: true }).click();
  const date = await page.getByLabel('Selected week range').textContent();
  await group.getByRole('button', { name: 'Goalie', exact: true }).click();
  await expect(page.locator('[data-goalie-id="847001"]').first()).toContainText('Win 57%');
  await expect(page.locator('[data-goalie-id="847001"]').first()).toContainText('Start 70%');
  await expect(page.getByRole('button', { name: '10-Day', exact: true })).toHaveAttribute('aria-pressed', 'true');
  await expect(page.getByLabel('Selected week range')).toHaveText(date!);
  await group.getByRole('button', { name: 'Skater', exact: true }).focus();
  await page.keyboard.press('Enter');
  await expect(page.locator('[data-goalie-cell]')).toHaveCount(0);
  await expect(group.getByRole('button', { name: 'Skater', exact: true })).toHaveAttribute('aria-pressed', 'true');
});

test('goalie cells preserve structure with approved minimum geometry and restore Skater sizing', async ({ page }, testInfo) => {
  await page.clock.install({ time: new Date('2026-10-07T16:00:00Z') });
  await page.route('**/*', route => new URL(route.request().url()).hostname === '127.0.0.1' ? route.continue() : route.abort());
  const shape = () => page.locator('[class*="masterTableScroll"] table, table[class*="teamPreviewGrid"], table[class*="mobileCompactTable"]').first().evaluate(table => {
    const origin = table.getBoundingClientRect();
    // The fixture-only toolbar wraps differently when its Change goalie button is present.
    const appTop = document.querySelector('[class*="mainGridContainer"], [class*="mobileGameGridAll"]')!.getBoundingClientRect().top;
    return { headers: [...table.querySelectorAll('thead th')].map(n => n.textContent),
      surrounding: ['[class*="gameGridHeaderContent"]', '[class*="controlsBar"]', '[aria-label="Game Grid legend"]', '[aria-label="Info about Game Grid metrics"]', '[class*="titleRow"]', '[class*="mobileHeaderActions"]'].map(selector => {
        const r = document.querySelector(selector)?.getBoundingClientRect();
        return r ? [r.x, r.y - appTop, r.width, r.height].map(v => Math.round(v * 10) / 10) : null;
      }),
      table: [origin.x, origin.y - appTop, origin.width, origin.height].map(v => Math.round(v * 10) / 10),
      cells: [...table.querySelectorAll('tr,th,td')].map(n => { const b = n.getBoundingClientRect();
        return [b.x - origin.x, b.y - origin.y, b.width, b.height].map(v => Math.round(v * 10) / 10); }) };
  });
  for (const width of [1920, 1440, 1180, 1024, 768, 520, 390, 320]) {
    await page.setViewportSize({ width, height: 1000 });
    for (const mode of ['7-Day', '10-Day']) {
      await page.goto('/?teams=32');
      await (width < 480 ? page.getByRole('radio', { name: mode === '7-Day' ? '7 days' : '10 days', exact: true }) : page.getByRole('button', { name: mode, exact: true })).click();
      // The switch renders in a transition; measure only once the grid has the chosen number of days.
      await expect.poll(async () => /12/.test((await shape()).headers.join(' '))).toBe(mode === '10-Day'); // Oct 12 is day 8
      await expect(page.locator('tbody tr').first()).toBeVisible();
      const baseline = await shape();
      await page.goto('/?teams=32&view=goalies&goalie-extremes');
      await (width < 480 ? page.getByRole('radio', { name: mode === '7-Day' ? '7 days' : '10 days', exact: true }) : page.getByRole('button', { name: mode, exact: true })).click();
      // The switch renders in a transition; measure only once the grid has the chosen number of days.
      await expect.poll(async () => /12/.test((await shape()).headers.join(' '))).toBe(mode === '10-Day'); // Oct 12 is day 8
      await expect(page.locator('tbody tr').first()).toBeVisible();
      await expect(page.locator('td [data-goalie-id="847001"]').first()).toContainText('Start 100%');
      const metrics = await page.locator('td [data-goalie-cell]').evaluateAll(nodes => nodes.map(n => {
        const box = n.getBoundingClientRect(), cell = n.closest('td')!.getBoundingClientRect();
        const top = n.firstElementChild!, [win, logo, start] = [...top.children].map(child => child.getBoundingClientRect());
        const name = n.lastElementChild!.getBoundingClientRect();
        return { size: getComputedStyle(n).fontSize, width: cell.width, height: cell.height, overflow: n.scrollWidth > n.clientWidth,
          arranged: win.right <= logo.left + .5 && logo.right <= start.left + .5
            && Math.abs((logo.left + logo.right) / 2 - (box.left + box.right) / 2) <= .5
            && name.top >= top.getBoundingClientRect().bottom - .5 && Math.abs(name.width - box.width) <= .5,
          probabilityOverflow: [top.children[0], top.children[2]].some(column => [...column.children].some(label => label.getBoundingClientRect().width > column.getBoundingClientRect().width + .5)),
          outside: [...n.querySelectorAll('img, span')].some(child => { const r = child.getBoundingClientRect(); return r.left < box.left - .5 || r.right > box.right + .5 || r.bottom > box.bottom + .5; }) };
      }));
      expect(metrics.length).toBeGreaterThan(0);
      expect(await page.locator('td [data-goalie-cell]').evaluateAll(nodes => nodes.every(n => !/[✓◇?]/.test(n.textContent ?? '')))).toBe(true);
      expect(metrics.every(m => m.size === '12px' && m.width >= 79.9 && m.height >= 48.9 && m.arranged && !m.probabilityOverflow && !m.overflow && !m.outside)).toBe(true);
      const goalieShape = await shape();
      expect(goalieShape.headers).toEqual(baseline.headers);
      expect(goalieShape.cells.length).toBe(baseline.cells.length);
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1)).toBe(true);
      if (width === 1440 && mode === '7-Day') await page.screenshot({ path: testInfo.outputPath('goalie-1440-100-percent.png') });
      await page.getByRole('group', { name: 'Player view', exact: true }).getByRole('button', { name: 'Skater', exact: true }).click();
      await expect(page.locator('[data-goalie-cell]')).toHaveCount(0);
      expect(await shape()).toEqual(baseline);
    }
  }
});

test('goalie detail defines conditional win, handles keyboard focus and reopens after mobile layout change', async ({ page }, testInfo) => {
  await page.setViewportSize({ width: 1440, height: 1000 });
  await page.clock.install({ time: new Date('2026-10-07T16:00:00Z') });
  await page.route('**/*', route => new URL(route.request().url()).hostname === '127.0.0.1' ? route.continue() : route.abort());
  await page.goto('/?view=goalies');
  const cell = page.locator('[data-goalie-id="847001"]').first();
  await expect(cell).toContainText('Win 57%');
  const button = cell.locator('..');
  await expect(button).toHaveAccessibleName(/Samuel Montembeault.*Win if starting 57%.*Start 70%/);
  await button.focus(); await button.press('Enter');
  await expect(page.getByRole('dialog')).toContainText("chance of receiving the credited win if they start");
  await expect(page.getByRole('dialog')).toContainText('Samuel Montembeault');
  await expect(page.getByRole('dialog')).toContainText('Confirmed');
  await page.keyboard.press('Tab');
  await expect(page.getByText('Source and timing for Samuel Montembeault', { exact: true })).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(page.getByRole('dialog')).toContainText('synthetic-not-scientific');
  await page.keyboard.press('Escape'); await expect(button).toBeFocused();
  await button.press('Space'); await expect(page.getByRole('dialog')).toBeVisible();
  await page.addScriptTag({ content: axe.source });
  const result = await page.evaluate(async () => (window as any).axe.run(document.querySelector('[role="dialog"]')));
  expect(result.violations).toEqual([]);
  await page.screenshot({ path: testInfo.outputPath('goalie-details.png') });
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await expect(page.locator('td [data-goalie-id="847001"]').first()).toContainText('Start 70%');
  await page.setViewportSize({ width: 1440, height: 1000 });
  await expect(page.locator('[data-goalie-id="847001"]').first()).toContainText('Start 70%');
  await page.getByRole('button', { name: 'Open grid controls' }).click();
  await page.getByRole('button', { name: 'Toggle orientation' }).click();
  await expect(page.locator('[data-goalie-id="847001"]').first()).toContainText('Start 70%');
});

test('phone Tips describes the cells each player view renders', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await fixture(page);
  const tips = page.getByRole('dialog', { name: 'Game Grid Legend', exact: true });
  await page.getByRole('button', { name: /tips|legend/i }).first().click();
  await expect(tips).toContainText('The corner flag marks H home or A away.');
  await tips.getByRole('button', { name: 'Close legend' }).click();
  await page.goto('/?view=goalies');
  const surname = page.locator('td [data-goalie-id="847001"] > span').first();
  await expect(surname).toHaveCSS('color', 'rgb(142, 237, 158)');
  await page.getByRole('button', { name: /tips|legend/i }).first().click();
  await expect(tips).toContainText('The name is green when the starter is confirmed and yellow when projected.');
  await expect(tips).not.toContainText('corner flag');
  await expect(tips).not.toContainText('heatmap');
});

test('mobile goalie cells truncate long names and open full accessible details by touch', async ({ browser }, testInfo) => {
  const context = await browser.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });
  const page = await context.newPage();
  try {
    await fixture(page);
    await page.goto('/?view=goalies&goalie-long-name&goalie-extremes');
    const cell = page.locator('td [data-goalie-id="847001"]').first();
    await expect(cell).toContainText('Win 100%');
    const surname = cell.locator('[title="Alexandre Gauthier-Desjardins"]');
    expect(await surname.evaluate(n => getComputedStyle(n).textOverflow === 'ellipsis' && n.scrollWidth > n.clientWidth)).toBe(true);
    const button = cell.locator('..');
    await expect(button).toHaveAccessibleName(/Alexandre Gauthier-Desjardins/);
    await button.tap();
    const dialog = page.getByRole('dialog', { name: 'Goalie matchup details', exact: true });
    await expect(dialog).toContainText('Alexandre Gauthier-Desjardins');
    await expect(dialog).toContainText('Confirmed');
    await fits(dialog, 390);
    await page.addScriptTag({ content: axe.source });
    expect((await page.evaluate(async () => (window as any).axe.run(document.querySelector('[role="dialog"]')))).violations).toEqual([]);
    await page.screenshot({ path: testInfo.outputPath('mobile-goalie-details.png') });
    await dialog.getByRole('button', { name: 'Close goalie matchup details' }).tap();
    await expect(button).toBeFocused();
  } finally { await context.close(); }
});

test('goalie replacement never pairs a new name with old percentages; puck drop removes forecasts', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 1000 });
  await page.clock.install({ time: new Date('2026-10-08T22:59:59Z') });
  await page.route('**/*', route => new URL(route.request().url()).hostname === '127.0.0.1' ? route.continue() : route.abort());
  await page.goto('/?view=goalies');
  await expect(page.locator('[data-goalie-id="847001"]').first()).toContainText('Win 57%');
  await page.evaluate(() => {
    (window as any).__goalieFrames = [];
    new MutationObserver(() => (window as any).__goalieFrames.push([...document.querySelectorAll('[data-goalie-id="847002"]')].map(n => n.textContent))).observe(document.body, { childList: true, subtree: true, characterData: true, attributes: true });
  });
  await page.getByRole('button', { name: 'Change goalie fixture' }).click();
  const changed = page.locator('[data-goalie-id="847002"]').first();
  await expect(changed).toContainText('Luukkonen');
  await expect(changed).toContainText('Win —'); await expect(changed).toContainText('Start —');
  expect(await page.evaluate(() => (window as any).__goalieFrames.flat().every((s: string) => !/57%|70%/.test(s)))).toBe(true);
  await page.clock.fastForward(1000);
  const closed = page.getByRole('button', { name: /^Pregame window ended,/ }).first();
  await expect(closed).toBeVisible();
  await expect(closed).toContainText('Win —');
  await expect(closed.locator('[data-goalie-cell] > span')).toHaveText('—');
});

test('goalie cells show unavailable for unqualified, failed and partial-source states', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 1000 });
  await page.clock.install({ time: new Date('2026-10-07T16:00:00Z') });
  await page.route('**/*', route => new URL(route.request().url()).hostname === '127.0.0.1' ? route.continue() : route.abort());
  await page.goto('/?view=goalies&goalie-unqualified');
  const named = page.locator('[data-goalie-id="847001"]').first();
  await expect(named).toContainText('Win —'); await expect(named).toContainText('Start —');
  await page.goto('/?view=goalies&goalie-error');
  await expect(page.locator('[data-goalie-cell] > span').first()).toHaveText('—');
  await expect(page.getByRole('button', { name: /^Goalie unavailable,/ }).first()).toBeVisible();
  await expect(page.locator('[data-goalie-cell]').first()).toContainText('Win —');
  await page.goto('/?view=goalies');
  await expect(named).toContainText('Win 57%');
  await page.getByRole('button', { name: 'Partial schedule fixture' }).click();
  await expect(page.locator('[data-goalie-id="847001"]')).toHaveCount(0);
  // Preserve the existing grid's incomplete-schedule state, including withheld cells.
  await expect(page.locator('[data-schedule-state="unavailable"]')).toBeVisible();
  await expect(page.locator('[data-goalie-cell]')).toHaveCount(0);
});

test('goalie workload opens from existing Info without layout shifts, with honest windows and keyboard controls', async ({ page }, testInfo) => {
  await page.setViewportSize({ width: 1440, height: 1000 });
  await page.clock.install({ time: new Date('2026-10-07T16:00:00Z') });
  await page.route('**/*', route => new URL(route.request().url()).hostname === '127.0.0.1' ? route.continue() : route.abort());
  await page.goto('/');
  const skaterInfo = page.locator('summary[aria-label="Info about Game Grid metrics"]');
  await skaterInfo.press('Enter');
  await expect(skaterInfo.locator('..')).toHaveAttribute('open');
  await expect(page.getByText(/Based on results so far, not a forecast/)).toBeVisible();
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await skaterInfo.press('Enter');
  await expect(skaterInfo.locator('..')).not.toHaveAttribute('open');
  await page.goto('/?view=goalies');
  await expect(page.locator('[data-goalie-id="847001"]').first()).toBeVisible();
  const info = page.getByLabel('Info about Game Grid metrics');
  const layout = () => page.evaluate(() => ({
    height: document.documentElement.scrollHeight,
    boxes: ['[class*="gameGridHeaderContent"]', '[class*="controlsBar"]', '[aria-label="Game Grid legend"]', '[aria-label="Info about Game Grid metrics"]', '[class*="masterTableScroll"] table'].map(selector => {
      const r = document.querySelector(selector)!.getBoundingClientRect();
      return [r.x + scrollX, r.y + scrollY, r.width, r.height].map(v => Math.round(v * 10) / 10);
    }),
  }));
  const before = await layout();
  await info.focus(); await info.press('Enter');
  const dialog = page.getByRole('dialog', { name: 'Game Grid metrics', exact: true });
  const close = dialog.getByRole('button', { name: 'Close game grid metrics' });
  await expect(close).toBeFocused();
  await expect(dialog).toContainText('chance of receiving the credited win if they start');
  expect(await layout()).toEqual(before);
  const history = page.getByRole('region', { name: 'Historical goalie workload' });
  await expect(history).toContainText('5 resolved starts; 1 unresolved');
  await expect(history).toContainText('Data through: 2026-10-06');
  await expect(history).toContainText('through 2026-10-07');
  await history.getByLabel('Historical lookback').selectOption('days-7');
  await expect(history).toContainText('Lookback: 2026-10-01 through 2026-10-07');
  await history.getByLabel('Team', { exact: true }).selectOption('F2');
  await expect(history).toContainText('No completed games in this lookback');
  await history.getByLabel('Team', { exact: true }).selectOption('F1');
  const segments = await history.locator('[role="img"] > span').evaluateAll(nodes => nodes.map(node => ({
    share: node.getBoundingClientRect().width / node.parentElement!.getBoundingClientRect().width,
    color: getComputedStyle(node).backgroundColor,
  })));
  expect(segments.map(s => s.color)).toEqual(['rgb(110, 215, 224)', 'rgb(255, 205, 117)', 'rgb(120, 125, 134)']);
  for (const [i, share] of [3 / 6, 2 / 6, 1 / 6].entries()) expect(segments[i].share).toBeCloseTo(share, 2);
  await page.addScriptTag({ content: axe.source });
  const result = await page.evaluate(async () => (window as any).axe.run(document.querySelector('[role="dialog"]')));
  expect(result.violations).toEqual([]);
  await close.focus(); await page.keyboard.press('Shift+Tab');
  await expect(history.getByLabel('Historical lookback')).toBeFocused();
  await page.keyboard.press('Tab'); await expect(close).toBeFocused();
  expect(await history.evaluate(el => el.getBoundingClientRect().width)).toBeGreaterThan(450);
  await fits(dialog, 1440);
  expect(await dialog.evaluate(el => [...el.querySelectorAll('p, select, h2')].every(child => {
    const r = child.getBoundingClientRect();
    const box = el.getBoundingClientRect();
    const y = (r.top + r.bottom) / 2;
    if (y <= box.top || y >= box.bottom) return true;
    return el.contains(document.elementFromPoint((r.left + r.right) / 2, y));
  }))).toBe(true);
  await page.screenshot({ path: testInfo.outputPath('goalie-workload-info.png') });
  await page.keyboard.press('Escape');
  await expect(info).toBeFocused();
  await expect(history).not.toBeVisible();
  expect(await layout()).toEqual(before);
  await info.press('Space'); await expect(dialog).toBeVisible();
  await close.click(); await expect(info).toBeFocused();
  await page.setViewportSize({ width: 1024, height: 768 });
  await expect(page.locator('[data-goalie-cell]').first()).toBeVisible();
  await expect.poll(() => page.locator('[class*="masterTableScroll"]').evaluate(el => el.getBoundingClientRect().width)).toBeLessThan(1024);
  // The table takes its new width a moment after its frame does; measure only once it has.
  await expect.poll(async () => (await layout()).boxes[4][2]).toBeLessThan(before.boxes[4][2]);
  const narrowBefore = await layout();
  await info.press('Enter'); await expect(dialog).toBeVisible();
  expect(await layout()).toEqual(narrowBefore);
  await fits(dialog, 1024);
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(dialog).toHaveCount(0);
  await expect(page.locator('[data-goalie-cell]').first()).toBeVisible();
  await page.setViewportSize({ width: 1440, height: 1000 });
  await expect(dialog).toHaveCount(0);
  await expect(page.locator('[data-goalie-cell]').first()).toBeVisible();
});

test('Date Range goalie cells retain schedule structure, equal widths and contained scrolling', async ({ page }, testInfo) => {
  await page.clock.install({ time: new Date('2026-10-07T16:00:00Z') });
  await page.route('**/*', route => new URL(route.request().url()).hostname === '127.0.0.1' ? route.continue() : route.abort());
  for (const width of [1440, 390]) {
    await page.setViewportSize({ width, height: 900 });
    await page.goto('/?date-range&goalie-long-name');
    const table = page.locator('table');
    await expect(table.locator('tbody tr')).toHaveCount(32);
    const shape = await table.locator('thead th').allTextContents();
    const originalCellWidth = await table.locator('tbody tr').first().locator('td').nth(5).evaluate(el => el.getBoundingClientRect().width);
    const group = page.getByRole('group', { name: 'Player view' });
    await group.getByRole('button', { name: 'Goalie', exact: true }).click();
    const cell = page.locator('[data-goalie-id="847001"]').first();
    await expect(cell).toContainText('Win 57%');
    await expect(cell).toContainText('Start 70%');
    const innerFits = await cell.evaluate(el => {
      const box = el.closest('td')!.getBoundingClientRect();
      return [...el.querySelectorAll('span')].every(span => { const r = span.getBoundingClientRect(); return r.left >= box.left && r.right <= box.right; });
    });
    expect(innerFits).toBe(true);
    expect(await table.locator('thead th').allTextContents()).toEqual(shape);
    const boxes = await table.locator('tbody tr').first().locator('td').evaluateAll(nodes => nodes.slice(1).map(el => ({ width: el.getBoundingClientRect().width, height: el.getBoundingClientRect().height })));
    expect(Math.max(...boxes.map(b => b.width)) - Math.min(...boxes.map(b => b.width))).toBeLessThan(.25);
    expect(boxes.every(b => b.width >= 79.9 && b.height >= 48.9)).toBe(true);
    const scroll = page.getByRole('region', { name: 'Goalie Date Range grid' });
    expect(await scroll.evaluate(el => el.scrollWidth > el.clientWidth)).toBe(true);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1)).toBe(true);
    await cell.locator('..').focus(); await page.keyboard.press('Enter');
    const dialog = page.getByRole('dialog', { name: 'Goalie matchup details', exact: true });
    await expect(dialog).toContainText('Alexandre Gauthier-Desjardins');
    await fits(dialog, width);
    await page.keyboard.press('Escape');
    await page.screenshot({ path: testInfo.outputPath(`date-range-goalie-${width}.png`) });
    await group.getByRole('button', { name: 'Skater', exact: true }).click();
    await expect(page.locator('[data-goalie-cell]')).toHaveCount(0);
    expect(await table.locator('tbody tr').first().locator('td').nth(5).evaluate(el => el.getBoundingClientRect().width)).toBe(originalCellWidth);
  }
});

test('transposed goalie grid centers between equal rails and four-week Info supports mobile workload', async ({ page }, testInfo) => {
  await page.setViewportSize({ width: 1440, height: 1000 });
  await page.clock.install({ time: new Date('2026-10-07T16:00:00Z') });
  await page.route('**/*', route => new URL(route.request().url()).hostname === '127.0.0.1' ? route.continue() : route.abort());
  await page.goto('/?view=goalies');
  await page.getByRole('button', { name: 'Open grid controls' }).click();
  await page.getByRole('button', { name: 'Toggle orientation' }).click();
  const region = page.getByRole('region', { name: 'Transposed goalie schedule, horizontally scrollable' });
  await expect(region.locator('[data-goalie-id="847001"]').first()).toContainText('Win 57%');
  const columns = await region.locator('thead th').evaluateAll(nodes => nodes.map(n => n.getBoundingClientRect().width));
  expect(Math.min(...columns)).toBeGreaterThanOrEqual(79.9);
  expect(Math.max(...columns) - Math.min(...columns)).toBeLessThan(.25);
  const rails = await page.locator('[data-grid-layout="legacy-vertical"]').evaluate(el => ['leftRail', 'centerGrid', 'rightRail'].map(name => {
    const r = el.querySelector(`[class*="${name}"]`)!.getBoundingClientRect(); return { x: r.x, width: r.width };
  }));
  expect(rails[0].width).toBeCloseTo(rails[2].width, 1);
  expect(rails[1].x + rails[1].width / 2).toBeCloseTo(720, 0);
  expect(await region.evaluate(el => el.scrollWidth > el.clientWidth)).toBe(true);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1)).toBe(true);
  await page.getByRole('button', { name: 'Expand opponent details', exact: true }).click();
  await page.getByRole('button', { name: 'Expand four-week columns', exact: true }).click();
  await page.getByRole('button', { name: '10-Day', exact: true }).click();
  for (const width of [1024, 1440, 1920]) {
    await page.setViewportSize({ width, height: 1000 });
    const widths = await page.locator('[data-grid-layout="legacy-vertical"]').evaluate(el => ['leftRail', 'rightRail'].map(name => el.querySelector(`[class*="${name}"]`)!.getBoundingClientRect().width));
    expect(widths[0]).toBeCloseTo(widths[1], 1);
    expect(await region.locator('thead th').evaluateAll(nodes => nodes.every(n => n.getBoundingClientRect().width >= 79.9))).toBe(true);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1)).toBe(true);
    for (const name of ['Opponent source statistics', 'Four-week schedule statistics']) {
      const scroller = page.getByRole('region', { name, exact: true });
      expect(await scroller.evaluate(el => el.scrollWidth > el.clientWidth)).toBe(true);
      expect(await scroller.locator('thead button').evaluateAll(nodes => nodes.every(node => node.scrollWidth <= node.clientWidth + 1))).toBe(true);
    }
    if (width === 1440) await page.screenshot({ path: testInfo.outputPath('transposed-expanded-goalies-1440.png') });
  }
  await page.setViewportSize({ width: 390, height: 844 });
  const info = page.getByLabel('Info about four-week forecast');
  await info.click();
  const dialog = page.getByRole('dialog', { name: 'four-week forecast', exact: true });
  await expect(dialog.getByRole('region', { name: 'Historical goalie workload' })).toContainText('5 resolved starts; 1 unresolved');
  await fits(dialog, 390);
  await page.screenshot({ path: testInfo.outputPath('four-week-goalie-info-390.png') });
  await page.keyboard.press('Escape'); await expect(info).toBeFocused();
});

test('public goalie readers keep percentages withheld, load history lazily and discard obsolete team responses', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 1000 });
  await page.clock.install({ time: new Date('2026-10-07T16:00:00Z') });
  await page.route('**/*', route => new URL(route.request().url()).hostname === '127.0.0.1' ? route.continue() : route.abort());
  const calls: string[] = [];
  let releaseSecond: (() => void) | undefined;
  const history = (teamId: number) => ({ version: 'goalie-workload-view-v1', seasonId: 20262027, seasonStartsOn: '2026-07-01', teamId,
    source: 'Synthetic stored schedule and official-start labels', revision: 'fixture', observedAt: '2026-10-07T15:00:00Z', dataThrough: '2026-10-06',
    basis: 'current_recorded_results', coverageBasis: 'stored_regular_season_schedule', scheduleVerifiedThrough: '2026-10-07', scheduleComplete: true, appearancesComplete: true,
    games: [{ gameId: 99, team: `F${teamId}`, date: '2026-10-06', seasonId: 20262027, state: 'final', completedAt: null,
      finality: { basis: 'single_stored_game_end', observedAt: '2026-10-07T15:00:00Z' } }],
    appearances: [{ goalieId: 847001, name: 'Samuel Montembeault', gameId: 99, team: `F${teamId}`, date: '2026-10-06', opponent: 'F4', home: true, started: true,
      wins: null, losses: null, otLosses: null, saves: null, shotsAgainst: null, goalsAgainst: null, toiSeconds: null, shutouts: null, qualityStart: null }],
  });
  await page.route('**/api/v1/forge/goalies?*', async route => {
    const query = new URL(route.request().url()).searchParams, view = query.get('view'); calls.push(view!);
    if (view === 'game-grid') return route.fulfill({ json: { version: 'goalie-grid-v1', boards: [{ gameId: 103, seasonId: 20262027, teamId: 1, opponentId: 2,
      startsAt: '2026-10-08T23:00:00Z', selectionRevision: 'issued-run', selectedPlayerId: 847001, candidateCoverage: 'unknown', candidates: [{
        playerId: 847001, name: 'Samuel Montembeault', surname: 'Montembeault', status: 'projected', start: null, winIfStarting: null,
        source: { source: 'FORGE candidate fixture', artifactId: 'issued-run', revision: 'issued-run', basis: 'model_issuance',
          observedAt: null, availableAt: null, cutoffAt: null, issuedAt: '2026-10-07T15:00:00Z', expiresAt: '2026-10-08T23:00:00Z' },
      }] }] } });
    const teamId = Number(query.get('teamId'));
    if (teamId === 2) await new Promise<void>(resolve => { releaseSecond = resolve; });
    if (teamId === 3) return route.fulfill({ status: 503, json: { error: 'fixture unavailable' } });
    await route.fulfill({ json: history(teamId) }).catch(() => {}); // An aborted old-team request may already be gone.
  });
  await page.goto('/?view=goalies&goalie-http');
  const cell = page.locator('[data-goalie-id="847001"]').first();
  await expect(cell).toContainText('Win —'); await expect(cell).toContainText('Start —');
  expect(calls).toEqual(['game-grid']);
  await page.getByLabel('Info about Game Grid metrics').click();
  const panel = page.getByRole('region', { name: 'Historical goalie workload' });
  await expect(panel).toContainText('1 resolved starts; 0 unresolved');
  await expect(panel).toContainText('Exact game completion times are unavailable');
  await panel.getByLabel('Team', { exact: true }).selectOption('F2');
  await expect(panel).toContainText('Loading historical goalie workload');
  await expect(panel).not.toContainText('1 resolved starts');
  await expect.poll(() => !!releaseSecond).toBe(true);
  await panel.getByLabel('Team', { exact: true }).selectOption('F3');
  await expect(panel).toContainText('Historical workload unavailable');
  releaseSecond!();
  await expect(panel).not.toContainText('1 resolved starts');
  await page.keyboard.press('Escape');
  const beforeMobile = calls.length;
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(page.locator('td [data-goalie-id="847001"]').first()).toContainText('Start —');
  expect(calls).toHaveLength(beforeMobile);
  calls.length = 0;
  await page.goto('/?view=goalies&goalie-http');
  await expect(page.locator('table[class*="mobileCompactTable"]')).toBeVisible();
  await expect(page.locator('td [data-goalie-id="847001"]').first()).toContainText('Win —');
  expect(calls).toEqual(['game-grid']);
});

test('24-team keyboard disclosures survive sorting, refresh, mode and orientation; a new week resets', async ({ page }, testInfo) => {
  await page.setViewportSize({ width: 1920, height: 1080 });
  await fixture(page);
  await expect(page.getByRole('button', { name: /Show Fixture Team .* (?:upcoming category forecasts|team preview)/ })).toHaveCount(24);
  await trigger(page).focus();
  await trigger(page).press('Enter');
  await expect(trigger(page)).toHaveAttribute('aria-expanded', 'true');
  await expect(panel(page)).toBeVisible();
  await expect(page.locator(':focus')).toHaveCSS('outline-style', 'solid');
  await trigger(page, 24).focus();
  await trigger(page, 24).press('Space');
  await expect(panel(page, 24)).toBeVisible();
  const firstOrder = await page.locator('tbody tr button[aria-expanded]').evaluateAll((nodes) => nodes.map((node) => node.getAttribute('aria-label')));
  // The table repeats its header below the rows; use the upper Team control.
  await page.getByRole('button', { name: /Sort by Team/ }).first().click();
  const sortedOrder = await page.locator('tbody tr button[aria-expanded]').evaluateAll((nodes) => nodes.map((node) => node.getAttribute('aria-label')));
  expect(sortedOrder).not.toEqual(firstOrder);
  await expect(panel(page)).toBeVisible();
  await expect(panel(page, 24)).toBeVisible();
  await page.getByRole('button', { name: 'Refresh schedule fixture' }).click();
  await expect(panel(page).getByText(/In progress/)).toHaveCount(0);
  await expect(panel(page).getByRole('listitem')).toHaveCount(1);
  await expect(trigger(page)).toHaveAttribute('aria-expanded', 'true');
  await expect(panel(page).getByRole('group', { name: 'Game 103 team forecast' })).toHaveCount(0);
  await page.getByRole('button', { name: '10-Day', exact: true }).click();
  await expect(panel(page).getByText('Next week')).toBeVisible();
  await page.screenshot({ path: testInfo.outputPath('desktop-24-team-expanded.png'), fullPage: false });
  await page.getByRole('button', { name: 'Open grid controls' }).click();
  await page.getByRole('button', { name: 'Toggle orientation' }).click();
  await expect(panel(page)).toBeVisible();
  await expect(panel(page, 24)).toBeVisible();
  await expect(panel(page).locator('..')).not.toHaveJSProperty('tagName', 'TD');
  await panel(page).getByRole('button', { name: /Close Fixture Team 01 game previews/ }).click();
  await expect(trigger(page)).toBeFocused();
  await expect(panel(page)).toHaveCount(0);
  await expect(panel(page, 24)).toBeVisible();
  await page.getByRole('button', { name: 'Next week', exact: true }).click();
  await expect(panel(page, 24)).toHaveCount(0);
});

test('desktop sticky dates stay below the measured site navbar through resize and height changes', async ({ page }, testInfo) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.clock.setFixedTime(new Date('2026-10-07T16:00:00Z'));
  await page.route('**/*', route => new URL(route.request().url()).hostname === '127.0.0.1' ? route.continue() : route.abort());
  await page.goto('/?sticky-header=1');
  await page.addStyleTag({ content: '#root { padding-bottom: 100vh; }' });
  const navbar = page.locator('[data-site-header]');
  const overlay = page.locator('[class*="masterStickyHeaderOverlay"]');
  const table = page.locator('[class*="masterTableScroll"] table');
  const header = table.locator('thead');
  // Activate while the real header is behind the navbar but still above viewport zero.
  await header.evaluate(node => window.scrollBy(0, node.getBoundingClientRect().top - 58));
  await expect(overlay).toBeVisible();
  const aligned = async () => {
    const bottom = await navbar.evaluate(node => node.getBoundingClientRect().bottom);
    await expect.poll(() => overlay.evaluate(node => node.getBoundingClientRect().top)).toBeCloseTo(bottom, 0);
    const cells = await overlay.locator('th').evaluateAll(nodes => nodes.map(node => node.getBoundingClientRect().top));
    expect(cells.every(top => top >= bottom)).toBe(true);
  };
  await aligned();
  // A font/account/header change must update the offset without another scroll.
  await navbar.evaluate(node => node.style.setProperty('--fixture-header-height', '96px'));
  await aligned();
  await page.screenshot({ path: testInfo.outputPath('sticky-header-96px.png'), fullPage: false });
  await page.setViewportSize({ width: 1040, height: 900 });
  await navbar.evaluate(node => node.style.setProperty('--fixture-header-height', '56px'));
  // Responsive control wrapping can move the real header back below the navbar.
  // Re-establish the sticky precondition before checking the new offset.
  await header.evaluate(node => window.scrollBy(0, node.getBoundingClientRect().top - 20));
  await aligned();
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(overlay).toHaveCount(0);
  await page.setViewportSize({ width: 1440, height: 900 });
  await header.evaluate(node => window.scrollBy(0, node.getBoundingClientRect().top - 20));
  await aligned();
  await table.evaluate(node => window.scrollBy(0, node.getBoundingClientRect().bottom - 60));
  await expect(overlay).toHaveCount(0);
});

for (const width of [320, 390, 430, 479]) test(`mobile grid fits all summary columns without preview controls at ${width}px`, async ({ page }, testInfo) => {
  await page.setViewportSize({ width, height: 844 });
  await fixture(page);
  const grid = page.locator('table').filter({ has: page.getByRole('button', { name: 'Sort by games played', exact: true }) });
  const teamLinks = grid.locator('tbody tr td:first-child a');
  await expect(teamLinks).toHaveCount(24);
  await expect(trigger(page)).toHaveCount(0);
  const expectClosedWeekScores = async (days: 7 | 10) => {
    const scoreTable = page.locator('table[data-schedule-state]').filter({
      has: page.locator('tbody tr td:first-child a[href="/stats/team/F1"]'),
    });
    await expect(scoreTable).toHaveCount(1);
    const closed = 'button[aria-expanded="false"]';
    await expect(scoreTable.locator(`tbody ${closed}`)).toHaveCount(24);
    // The default fixture has Thu and Sun for all teams, Sat for 13–24 and next Mon for all in 10 days.
    const gameCount = 24 * 2 + 12 + (days === 10 ? 24 : 0);
    await expect(scoreTable.locator('tbody [aria-expanded]')).toHaveCount(24 + gameCount);
    const dialogIds = new Set<string | null>();
    const teamName = (id: number) => `Fixture Team ${String(id).padStart(2, '0')}`;
    for (let id = 1; id <= 24; id++) {
      const team = page.locator(`td:first-child a[href="/stats/team/F${id}"]`);
      const row = scoreTable.locator('tbody tr').filter({ has: team });
      await expect(row).toHaveCount(1);
      const name = teamName(id);
      const score = days === 7 ? (id <= 12 ? '1.52' : '8.76') : (id <= 12 ? '2.83' : '9.82');
      await expect(row.locator(closed)).toHaveAccessibleName(
        `${name} Week Score v5 ${score}, rank ${id <= 12 ? 13 : 1}, scoring breakdown`,
      );

      const matchup = id % 2 ? `vs ${teamName(id + 1)}` : `at ${teamName(id - 1)}`;
      const gameDays = id <= 12 ? [4, 7] : [4, 6, 7];
      if (days === 10) gameDays.push(8);
      for (const day of gameDays) {
        // Team is cell zero. The date cells follow in Monday-first order, even after sorting.
        const game = row.locator(':scope > td').nth(day)
          .locator('div[role="button"][aria-haspopup="dialog"][aria-expanded="false"]');
        await expect(game).toHaveCount(1);
        await expect(game).toHaveAccessibleName(
          `${name} ${matchup}. Odds n/a: Model odds unavailable. Open game details.`,
        );
        const target = await game.getAttribute('aria-controls');
        expect(target).toMatch(/^\S+$/);
        dialogIds.add(target);
      }
    }
    expect(dialogIds.size).toBe(gameCount);
  };
  await expectClosedWeekScores(7);
  await expect(grid.getByText('HQ', { exact: true })).toHaveCount(0);
  await expect(page.locator('[id^="game-grid-team-details-"]')).toHaveCount(0);
  const bounds = await grid.evaluate((table) => {
    const box = table.getBoundingClientRect();
    const cells = Array.from(table.querySelectorAll('tbody tr:last-child td')).map(cell => {
      const rect = cell.getBoundingClientRect();
      return { left: rect.left, right: rect.right };
    });
    return { left: box.left, right: box.right, cells, scroll: table.parentElement!.scrollWidth, client: table.parentElement!.clientWidth };
  });
  expect(bounds.left).toBeGreaterThanOrEqual(-1);
  expect(bounds.right).toBeLessThanOrEqual(width + 1);
  expect(bounds.scroll).toBeLessThanOrEqual(bounds.client + 1);
  expect(bounds.cells).toHaveLength(11);
  for (const cell of bounds.cells.slice(-3)) {
    expect(cell.left).toBeGreaterThanOrEqual(0);
    expect(cell.right).toBeLessThanOrEqual(width + 1);
  }
  const beforeSort = await teamLinks.evaluateAll(links => links.map(link => link.getAttribute('href')));
  await page.getByRole('button', { name: 'Sort by games played', exact: true }).press('Enter');
  const afterSort = await teamLinks.evaluateAll(links => links.map(link => link.getAttribute('href')));
  expect(afterSort).not.toEqual(beforeSort);
  await expect(teamLinks.first()).toHaveAttribute('href', /\/stats\/team\/F\d+/);
  await page.screenshot({ path: testInfo.outputPath(`mobile-${width}-compact.png`), fullPage: false });
  // The current mobile mode selector is a radio group, not the retired toggle button.
  await page.getByRole('radio', { name: '10 days', exact: true }).check();
  await expect(page.getByRole('radio', { name: '10 days', exact: true })).toBeChecked();
  await expectClosedWeekScores(10);
  await expect(trigger(page)).toHaveCount(0);
  await expect(page.locator('[id^="game-grid-team-details-"]')).toHaveCount(0);
  await page.getByRole('radio', { name: '7 days', exact: true }).check();
  await expect(teamLinks).toHaveCount(24);
  await expectClosedWeekScores(7);
});

for (const [width, height, limit] of [[1440, 900, 300], [1280, 800, 340]]) {
  test(`compact forecast cards fit four games at ${width}px`, async ({ page }, testInfo) => {
    await page.setViewportSize({ width, height });
    await page.clock.install({ time: new Date('2026-10-07T16:00:00Z') });
    const reads: string[] = [];
    const errors: string[] = [];
    page.on('pageerror', error => errors.push(error.name));
    await page.route('**/*', route => {
      const url = new URL(route.request().url());
      if (url.hostname !== '127.0.0.1') return route.abort();
      if (/^\/teamLogos\/(COL|DAL|VGK|SEA|UTA)\.png$/.test(url.pathname)) {
        return route.fulfill({ path: 'public' + url.pathname, contentType: 'image/png' });
      }
      if (url.pathname.startsWith('/api/')) {
        reads.push(url.pathname + url.search);
        if (url.pathname === '/api/v1/forge/team-categories') return route.fulfill({ json: COMPACT_TOTALS });
      }
      return route.continue();
    });
    await page.goto('/?compact=1');
    await page.getByRole('button', { name: /Show Colorado Avalanche (?:upcoming category forecasts|team preview)/ }).press('Enter');
    const open = panel(page);
    const cards = open.getByRole('listitem');
    await expect(open.getByText('4 games left through Sun, Oct 11')).toBeVisible();
    await expect(cards).toHaveCount(4);
    for (const [i, text] of ['Wed 7 vs Dallas', 'Fri 9 at Utah', 'Sat 10 at Vegas', 'Sun 11 vs Seattle'].entries()) {
      await expect(cards.nth(i)).toContainText(text);
    }
    await expect(open.getByText('Compared with all teams', { exact: false })).toBeVisible();
    await expect(open.getByText('17/18', { exact: true })).toBeVisible();
    await expect(open.locator('[data-quarter]')).toHaveCount(14);
    await expect(open.getByText(/No forecast yet for this game/)).toBeVisible();
    await expect(open.getByText(/Later news is not included/)).toBeVisible();
    await open.locator('img').evaluateAll(images => Promise.all(images.map(image => (image as HTMLImageElement).decode())));
    const layout = await open.evaluate(element => {
      const rect = element.getBoundingClientRect();
      const visible = Array.from(element.querySelectorAll<HTMLElement>('*')).filter(n =>
        n.clientWidth > 1 && n.clientHeight > 1 && Array.from(n.childNodes).some(c => c.nodeType === 3 && c.textContent?.trim()));
      const contrast = Array.from(element.querySelectorAll('li h3')).map(header => {
        const channels = getComputedStyle(header).backgroundColor.match(/\d+/g)!.slice(0, 3).map(value => {
          const v = Number(value) / 255;
          return v <= .04045 ? v / 12.92 : ((v + .055) / 1.055) ** 2.4;
        });
        return 1.05 / (.05 + .2126 * channels[0] + .7152 * channels[1] + .0722 * channels[2]);
      });
      return { height: rect.height, panelWidth: rect.width, rows: new Set(Array.from(element.querySelectorAll('li')).map(x => x.offsetTop)).size,
        size: Math.min(...visible.map(n => parseFloat(getComputedStyle(n).fontSize))),
        clipped: visible.filter(n => n.scrollWidth > n.clientWidth + 1 || n.scrollHeight > n.clientHeight + 1).map(n => n.tagName),
        scroll: element.scrollWidth - element.clientWidth, contrast };
    });
    console.log(JSON.stringify({ width, ...layout, reads, errors }));
    await open.evaluate(element => element.scrollIntoView({ block: 'center' }));
    await open.screenshot({ path: testInfo.outputPath('cards-' + width + '.png') });
    await page.screenshot({ path: testInfo.outputPath('grid-' + width + '.png') });
    expect(layout.height).toBeLessThanOrEqual(limit);
    expect(layout.rows).toBe(1);
    const header = open.getByRole('button', { name: 'Refresh team forecasts' });
    const close = open.getByRole('button', { name: /Close preview|Close Colorado Avalanche/ });
    await expect(close).toBeVisible();
    const controls = await Promise.all([header, close].map(item => item.boundingBox()));
    expect(controls[0]!.x + controls[0]!.width).toBeLessThanOrEqual(controls[1]!.x);
    const hq = await open.getByRole('link', { name: 'Team HQ' }).boundingBox();
    expect(controls[0]!.x + controls[0]!.width + 4).toBeLessThanOrEqual(hq!.x);
    expect(layout.contrast).toHaveLength(4);
    expect(Math.min(...layout.contrast)).toBeGreaterThanOrEqual(4.5);
    expect(layout.clipped).toEqual([]);
    expect(layout.scroll).toBe(0);
    expect(layout.size).toBeGreaterThanOrEqual(14);
    expect(reads).toEqual(['/api/v1/forge/team-categories']);
    expect(errors).toEqual([]);
    await open.getByRole('button', { name: 'About team forecasts' }).press('Enter');
    await expect(open.getByText('Numbers read at Oct 7, 12:00 PM EDT.')).toBeVisible();
    await open.getByRole('button', { name: 'About team forecasts' }).press('Enter');
    await expect(open.getByText(/Numbers read at/)).toHaveCount(0);
    expect(reads).toHaveLength(1);
  });
}

test('team totals keep zero, partial, unavailable, missing and failed states apart', async ({ page }, testInfo) => {
  await page.setViewportSize({ width: 1180, height: 900 });
  await fixture(page, true);
  const section = page.getByRole('group', { name: 'Team forecasts' });
  const tonight = page.getByRole('group', { name: 'Game 103 team forecast' });
  const cell = (name: string) => tonight.locator('dl > div').filter({ has: page.getByText(name, { exact: true }) });
  await expect(cell('Goals')).toContainText('2.9');
  await expect(cell('Assists')).toContainText('0.0');
  await expect(cell('PIM†')).toContainText('9.0');
  await expect(section.getByText(/Forecast issued Oct 7, 10:00 AM EDT \(2 hours ago\)/)).toBeVisible();
  await expect(page.getByRole('group', { name: 'Game 106 team forecast' })).toHaveText('No forecast yet for this game.');
  await expect(section.getByText('2 games left through Sun, Oct 11')).toBeVisible();
  await expect(page.locator('dl')).toHaveCount(1);
  await expect(page.getByText(/Later news is not included\./)).toBeVisible();
  await expect(tonight).not.toContainText(/news read|ruled out|marked out|late scratch/i);
  await page.screenshot({ path: testInfo.outputPath('totals-ready.png'), fullPage: true });
  await page.getByLabel('Preview fixture').selectOption('partial');
  await expect(cell('Goals')).toContainText('Partial: 17 of 19 skaters.');
  await expect(cell('Assists')).toContainText('Unavailable');
  await expect(cell('Shots')).toContainText('No forecast yet');
  await expect(tonight.getByText("Ruled out by the forecast, not counted: Alexandre Gauthier-Desjardins, Ukko-Pekka Example.")).toBeVisible();
  await expect(page.getByText(/Later news is not included\./)).toBeVisible();
  await page.screenshot({ path: testInfo.outputPath('totals-partial.png'), fullPage: true });
  await page.getByLabel('Preview fixture').selectOption('unavailable');
  await expect(section.getByRole('status')).toHaveText('Team forecasts are unavailable right now. The schedule here is not affected.');
  await expect(page.getByText(/No forecast yet/)).toHaveCount(0);
  await page.screenshot({ path: testInfo.outputPath('totals-unavailable.png'), fullPage: true });
  await page.getByLabel('Preview fixture').selectOption('loading');
  await expect(section.getByRole('status')).toHaveText('Loading team forecasts…');
  await expect(page.getByText(/No forecast yet/)).toHaveCount(0);
  await page.getByLabel('Preview fixture').selectOption('bye');
  await expect(section.getByText(/0 games left through/)).toBeVisible();
});

test('same-week refresh preserves open panels through partial and covered empty schedules', async ({ page }) => {
  await page.setViewportSize({ width: 1920, height: 1080 });
  await fixture(page);
  await trigger(page).click();
  await page.getByRole('button', { name: 'Partial schedule fixture' }).click();
  // Corrected schedule semantics withhold rows during an incomplete read.
  await expect(trigger(page)).toHaveCount(0);
  await page.getByRole('button', { name: 'Refresh schedule fixture' }).click();
  await expect(panel(page)).toBeVisible();
  await expect(trigger(page)).toHaveAttribute('aria-expanded', 'true');
  await page.getByRole('button', { name: 'Empty schedule fixture' }).click();
  await expect(panel(page)).toBeVisible();
  await expect(panel(page).getByText(/0 games left through/)).toBeVisible();
});

// The page's own reader against the fixture address, with the states a visitor can meet.
async function liveGrid(page: Page, width: number, height: number, state: () => keyof typeof TEAM_TOTALS | 'error' | 'hold') {
  const reads: string[] = [];
  let release: (() => void) | undefined;
  await page.setViewportSize({ width, height });
  await page.clock.install({ time: new Date('2026-10-07T16:00:00Z') });
  await page.route('**/*', route => new URL(route.request().url()).hostname === '127.0.0.1' ? route.fallback() : route.abort());
  await page.route('**/api/v1/forge/team-categories*', async route => {
    reads.push(route.request().method() + ' ' + new URL(route.request().url()).pathname + new URL(route.request().url()).search);
    if (state() === 'hold') await new Promise<void>(resolve => { release = resolve; });
    const now = state();
    if (now === 'error') return route.fulfill({ status: 503, json: { error: 'Fixture unavailable' } });
    await route.fulfill({ json: TEAM_TOTALS[now === 'hold' ? 'ready' : now] });
  });
  await page.goto('/');
  return { reads, held: () => release !== undefined, release: () => { release?.(); release = undefined; } };
}
async function accessible(page: Page) {
  await page.addScriptTag({ content: axe.source });
  const results = await page.evaluate(async () => (window as unknown as { axe: { run: () => Promise<AxeResults> } }).axe.run());
  expect(results.violations.map(({ id, nodes }) => ({ id, targets: nodes.map(({ target }) => target) }))).toEqual([]);
}

for (const width of [1440, 1024]) test(`team totals open by keyboard from one read and fit at ${width}px`, async ({ page }, testInfo) => {
  const grid = await liveGrid(page, width, 900, () => 'ready');
  await expect(page.getByRole('button', { name: /Show Fixture Team .* (?:upcoming category forecasts|team preview)/ })).toHaveCount(24);
  await trigger(page).focus(); await trigger(page).press('Enter');
  const tonight = panel(page).getByRole('group', { name: 'Game 103 team forecast' });
  await expect(tonight.getByText('28.8', { exact: true })).toBeVisible();
  await trigger(page, 2).focus(); await trigger(page, 2).press('Enter');
  await expect(panel(page, 2).getByRole('group', { name: 'Game 103 team forecast' })).toHaveText('No forecast yet for this game.');
  await page.getByRole('button', { name: /Sort by Team/ }).first().click();
  await page.getByRole('button', { name: '10-Day', exact: true }).click();
  await expect(tonight).toBeVisible();
  await page.clock.runFor(3_600_000);
  expect(grid.reads).toEqual(['GET /api/v1/forge/team-categories']);
  await panel(page).scrollIntoViewIfNeeded();
  await fits(panel(page), width);
  expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(0);
  await page.screenshot({ path: testInfo.outputPath(`grid-${width}.png`) });
  await panel(page).screenshot({ path: testInfo.outputPath(`panel-${width}.png`) });
  await accessible(page);
});

for (const width of [390, 320]) test(`phones make no forecast read and stay unchanged at ${width}px`, async ({ page }, testInfo) => {
  const grid = await liveGrid(page, width, 844, () => 'ready');
  await expect(page.getByRole('button', { name: 'Sort by games played', exact: true })).toBeVisible();
  await expect(page.locator('[id^="game-grid-team-details-"]')).toHaveCount(0);
  await page.clock.runFor(60_000);
  expect(grid.reads).toEqual([]);
  expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(0);
  await page.screenshot({ path: testInfo.outputPath(`phone-${width}.png`) });
  await accessible(page);
});

test('a failed read says so, never as no forecast, and keyboard retry keeps focus', async ({ page }, testInfo) => {
  let mode: 'error' | 'hold' | 'unavailable' | 'partial' = 'error';
  const grid = await liveGrid(page, 1180, 900, () => mode);
  const initialUrl = page.url();
  await trigger(page).focus(); await trigger(page).press('Enter');
  const unavailable = panel(page).getByText('Team forecasts are unavailable right now. The schedule here is not affected.');
  await expect(unavailable).toBeVisible();
  await expect(panel(page).getByText(/No forecast yet/)).toHaveCount(0);
  await expect(panel(page).getByRole('listitem')).toHaveCount(2);
  const button = panel(page).getByRole('button', { name: 'Refresh team forecasts' });
  await button.focus();
  mode = 'hold';
  await button.press('Enter');
  await expect(button).toBeFocused();
  await expect(button).toHaveAttribute('aria-busy', 'true');
  await expect.poll(() => grid.held()).toBe(true);
  await button.press('Enter');
  expect(grid.reads).toHaveLength(2);
  grid.release();
  await expect(panel(page).getByRole('group', { name: 'Game 103 team forecast' })).toBeVisible();
  await expect(button).toBeFocused();
  await expect(button).not.toHaveAttribute('aria-disabled', 'true');
  mode = 'unavailable';
  await button.press('Enter');
  await expect(unavailable).toBeVisible();
  await expect(panel(page).getByText(/No forecast yet/)).toHaveCount(0);
  await expect(button).toBeFocused();
  mode = 'partial';
  await button.press('Enter');
  await expect(panel(page).getByText('Partial', { exact: true })).toBeVisible();
  await expect(panel(page).getByText('17/19', { exact: true })).toBeVisible();
  await expect(panel(page).locator('[data-category=G]')).toHaveAttribute('title', /Partial: 17 of 19 skaters/);
  await panel(page).scrollIntoViewIfNeeded();
  await panel(page).screenshot({ path: testInfo.outputPath('panel-partial.png') });
  expect(page.url()).toBe(initialUrl);
  await button.press('Shift+Tab');
  await expect(panel(page).getByRole('button', { name: 'About team forecasts' })).toBeFocused();
  await page.keyboard.press('Shift+Tab');
  await expect(panel(page).getByRole('button', { name: /Close preview|Close Fixture Team 01 game previews/ })).toBeFocused();
  await page.locator(':focus').press('Enter');
  await expect(trigger(page)).toBeFocused();
  await expect(trigger(page)).toHaveAttribute('aria-expanded', 'false');
});

// Real 2025-03-17 week replayed on the fixture week (see fixtures/game-grid-previews/README.md).
async function realWeek(page: Page) {
  // Before the fixture week, so no day is auto-excluded as already played.
  await page.clock.install({ time: new Date('2026-10-04T16:00:00Z') });
  await page.route('**/*', (route) => new URL(route.request().url()).hostname === '127.0.0.1' ? route.continue() : route.abort());
  await page.goto('/?teams=32');
}
const realRows = (page: Page, width: number) => width >= 1024
  ? page.locator('tbody tr:has([id^="game-grid-master-trigger-"])')
  : page.locator('table').filter({ has: page.getByRole('button', { name: 'Sort by games played', exact: true }) }).locator('tbody tr:has(td:first-child a)');
const column = (rows: Locator, index: number) => rows.evaluateAll((trs, i) => trs.map((tr) => tr.querySelectorAll('td')[i]?.textContent?.trim() ?? ''), index);
const gpSum = async (rows: Locator) => (await column(rows, await rows.first().locator('td').count() === 11 ? 8 : 10)).reduce((sum, value) => sum + Number(value), 0);

for (const width of [1920, 1180, 390, 320]) test(`32-team real week keeps rows, totals and rankings through day masks and schedule states at ${width}px`, async ({ page }, testInfo) => {
  await page.setViewportSize({ width, height: width >= 1024 ? 1000 : 844 });
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(String(error)));
  await realWeek(page);
  const rows = realRows(page, width);
  await expect(rows).toHaveCount(32);
  expect(await gpSum(rows)).toBe(104);
  if (width >= 1024) {
    const totals = page.locator('tr', { hasText: 'GP/Day' }).first().locator('td');
    expect((await totals.allTextContents()).slice(3, 11)).toEqual(['5', '9', '2', '14', '1', '14', '7', '52']);
    await page.getByRole('button', { name: 'Sort by Score descending' }).first().click();
    const scores = (await column(rows, width >= 1024 ? 12 : 10)).map(Number);
    expect(scores.every((score, i) => i === 0 || scores[i - 1] >= score)).toBe(true);
  } else {
    const fit = await rows.first().evaluate((tr) => ({ cells: tr.querySelectorAll('td').length,
      scroll: tr.closest('table')!.parentElement!.scrollWidth, client: tr.closest('table')!.parentElement!.clientWidth }));
    expect(fit.cells).toBe(11);
    expect(fit.scroll).toBeLessThanOrEqual(fit.client + 1);
  }
  await page.screenshot({ path: testInfo.outputPath(`real-week-32-${width}.png`), fullPage: false });
  // Excluding Thursday (14 games) leaves 2 × 38 team games; restoring it returns all 52.
  await page.getByRole('switch', { name: 'Include THU games' }).first().click();
  await expect.poll(() => gpSum(rows)).toBe(76);
  await page.getByRole('switch', { name: 'Include THU games' }).first().click();
  await expect.poll(() => gpSum(rows)).toBe(104);
  // A postponement removes one game from both teams and from Thursday's slate only.
  await page.getByRole('button', { name: 'Postponed schedule fixture' }).click();
  await expect.poll(() => gpSum(rows)).toBe(102);
  if (width >= 1024) expect((await page.locator('tr', { hasText: 'GP/Day' }).first().locator('td').allTextContents())[6]).toBe('13');
  await page.getByRole('button', { name: 'Partial schedule fixture' }).click();
  await expect(page.getByText(/Selected schedule incomplete: 6\/7 days covered/)).toBeVisible();
  await expect(rows).toHaveCount(0);
  await page.getByRole('button', { name: 'Empty schedule fixture' }).click();
  await expect(rows).toHaveCount(32);
  expect(await gpSum(rows)).toBe(0);
  expect(new Set(await column(rows, width >= 1024 ? 12 : 10))).toEqual(new Set(['-']));
  expect(errors).toEqual([]);
});

test('32-team stale schedule receipts are disclosed in previews and never become forecast totals', async ({ page }) => {
  await page.setViewportSize({ width: 1920, height: 1080 });
  await realWeek(page);
  await page.getByRole('button', { name: 'Stale schedule fixture' }).click();
  const bos = page.getByRole('button', { name: /Show Real Week BOS (?:upcoming category forecasts|team preview)/ });
  const id = await bos.getAttribute('aria-controls');
  await bos.click();
  const details = page.locator(`#${id}`);
  await expect(details.getByText(/This schedule was last loaded/)).toBeVisible();
  await details.getByRole('button', { name: 'About team forecasts' }).click();
  await expect(details.getByText(/Schedule retrieved: 2026-09-30T12:00:00Z\. Provider source freshness unavailable\./).first()).toBeVisible();
  await expect(details.locator('[data-category]')).toHaveCount(0);
});


for (const width of [1440, 520]) test(`Game Grid UI corrections keep info readable and controls unchanged at ${width}px`, async ({ page }, testInfo) => {
  await page.setViewportSize({ width, height: 900 });
  await fixture(page);
  if (width >= 1024) await page.goto('/?sticky-header=1');
  await expect(page.getByRole('button', { name: /^(Skaters|Goalies)$/ })).toHaveCount(0);
  const help = page.getByRole('button', { name: 'Week Score i', exact: true });
  const dialog = page.getByRole('dialog', { name: 'How Week Score works' });
  const grid = width >= 1024 ? page.locator('[class*="masterTableScroll"] table')
    : page.locator('table').filter({ has: page.getByRole('button', { name: 'Sort by games played', exact: true }) });
  const rowsBefore = await grid.locator('tbody').innerText();
  if (width >= 1024) {
    const legend = page.getByRole('group', { name: 'Game Grid legend' });
    const summary = legend.locator('summary[aria-label="Info about Game Grid metrics"]');
    await expect(summary).toHaveCount(1);
    await expect(page.locator('[class*="masterTableShell"] summary')).toHaveCount(0);
    await summary.press('Enter');
    await expect(legend.getByText(/all per game\. PTS% is points earned divided by twice the games played/)).toBeVisible();
    await expect(legend.getByText(/OPP% \(opponents’ points %; lower is easier\)/)).toBeVisible();
    await summary.press('Enter');
    await expect(summary.locator('..')).not.toHaveAttribute('open');
  }
  await page.screenshot({ path: testInfo.outputPath(`game-grid-legend-full-${width}.png`), fullPage: false });
  await help.focus();
  await help.press('Enter');
  await expect(dialog).toBeVisible();
  await expect(dialog).toBeFocused();
  await expect(dialog.getByText("Ranks teams by", { exact: true })).toBeVisible();
  const readable = async () => {
    const bounds = await dialog.evaluate(node => {
      const box = node.getBoundingClientRect();
      const points = [0.1, 0.5, 0.9].map(part => ({ x: box.left + box.width / 2, y: box.top + box.height * part }));
      return { left: box.left, right: box.right, top: box.top, bottom: box.bottom,
        portaled: node.parentElement === document.body,
        unobscured: points.every(({x, y}) => node.contains(document.elementFromPoint(x, y))) };
    });
    const viewport = page.viewportSize()!;
    const headerBottom = await page.locator('[data-site-header]').evaluateAll(nodes =>
      Math.max(0, ...nodes.map(node => node.getBoundingClientRect().bottom)));
    const drawerTop = await page.locator('#gg-bottom-drawer').evaluate(node => {
      const box = node.getBoundingClientRect();
      return box.height > 0 ? box.top : window.innerHeight;
    });
    expect(bounds.portaled).toBe(true);
    expect(bounds.left).toBeGreaterThanOrEqual(8);
    expect(bounds.right).toBeLessThanOrEqual(viewport.width - 7);
    expect(bounds.top).toBeGreaterThanOrEqual(headerBottom + 8);
    expect(bounds.bottom).toBeLessThanOrEqual(drawerTop - 7);
    expect(bounds.bottom).toBeLessThanOrEqual(viewport.height - 7);
    expect(bounds.unobscured).toBe(true);
  };
  await readable();
  await page.screenshot({ path: testInfo.outputPath(`game-grid-help-${width}.png`), fullPage: false });
  // Keep the anchor visible while scrolling; the body portal follows it.
  await page.evaluate(() => window.scrollBy(0, 20));
  await readable();
  // The Skater / Goalie control made the header taller, so a short window would put the button behind the drawer,
  // where the popover closes by design. Bring the button up first.
  await help.evaluate(node => window.scrollBy(0, node.getBoundingClientRect().top - 200));
  await readable();
  await page.setViewportSize({ width, height: 420 });
  await expect.poll(() => dialog.evaluate(node => node.getBoundingClientRect().bottom)).toBeLessThanOrEqual(413);
  await readable();
  if (width >= 1024) {
    await page.locator('[data-site-header]').evaluate(node => node.style.setProperty('--fixture-header-height', '96px'));
    await expect.poll(() => dialog.evaluate(node => node.getBoundingClientRect().top)).toBeGreaterThanOrEqual(104);
    await readable();
  }
  await page.screenshot({ path: testInfo.outputPath(`game-grid-help-short-${width}.png`), fullPage: false });
  const formula = dialog.locator('details');
  const calculation = formula.locator('summary');
  await expect(formula).toHaveJSProperty('open', false);
  await expect(dialog.getByText("This is a schedule guide, not a projection of player starts. Opponents and win odds don't count.",
    { exact: true })).toBeInViewport({ ratio: 1 });
  await expect(calculation).toHaveText("How it's calculated");
  await expect(calculation).toBeInViewport();
  await calculation.click();
  await expect(formula).toHaveJSProperty('open', true);
  await dialog.evaluate(node => { node.scrollTop = node.scrollHeight; });
  await expect(dialog.getByText("Each extra game costs more on a busy night. A busier average can still win. " +
    "In the week of November 23, 2026, Montréal (7, 13, 14) ranks ahead of Boston (2, 14, 15). " +
    "Both have three games and one off-night.", { exact: true })).toBeInViewport({ ratio: 1 });
  await dialog.press('Escape');
  await expect(dialog).toHaveCount(0);
  await expect(help).toBeFocused();
  await help.press('Enter');
  await page.getByRole('button', { name: 'Next week', exact: true }).focus();
  await expect(dialog).toHaveCount(0);
  await help.click();
  await expect(dialog).toBeVisible();
  await page.getByRole('button', { name: '7-Day', exact: true }).dispatchEvent('pointerdown', { pointerType: 'touch' });
  await expect(dialog).toHaveCount(0);
  expect(await grid.locator('tbody').innerText()).toEqual(rowsBefore);
  await page.screenshot({ path: testInfo.outputPath(`game-grid-legend-${width}.png`), fullPage: false });
  await help.click();
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(dialog).toHaveCount(0);
  await expect(page.getByRole('button', { name: /^(Skaters|Goalies)$/ })).toHaveCount(0);
});


for (const width of [1440, 1024, 520, 390, 320]) for (const warning of [true, false]) {
  test(`Game Grid legend and warning footer at ${width}px with warning ${warning ? 'present' : 'absent'}`, async ({ page }, testInfo) => {
    await page.setViewportSize({ width, height: 900 });
    await fixture(page);
    if (!warning) await page.goto('/?complete-schedule=1');
    // Match production's global box sizing without importing remote fonts/assets.
    await page.addStyleTag({ content: '* { box-sizing: border-box; }' });
    const footer = page.locator('[data-game-grid-warning-footer]');
    const message = 'Schedule incomplete. Affected totals are unavailable; check back after schedule updates.';
    await expect(footer).toHaveCount(1);
    if (warning) {
      await expect(footer.getByRole('status')).toHaveText(message);
      await expect(page.getByRole('status').filter({ hasText: message })).toHaveCount(1);
      const fit = await footer.evaluate(node => {
        const parent = node.parentElement!;
        const box = node.getBoundingClientRect(), controls = parent.getBoundingClientRect();
        const style = getComputedStyle(parent), text = node.querySelector('[role="status"]')!;
        const warning = text.getBoundingClientRect();
        return { left: box.left, right: box.right, bottom: box.bottom,
          warningLeft: warning.left, warningRight: warning.right, warningBottom: warning.bottom,
          expectedLeft: controls.left + parseFloat(style.borderLeftWidth),
          expectedRight: controls.right - parseFloat(style.borderRightWidth),
          expectedBottom: controls.bottom - parseFloat(style.borderBottomWidth),
          scroll: text.scrollWidth, client: text.clientWidth };
      });
      expect(fit.left).toBeCloseTo(fit.expectedLeft, 0);
      expect(fit.right).toBeCloseTo(fit.expectedRight, 0);
      expect(fit.bottom).toBeCloseTo(fit.expectedBottom, 0);
      expect(fit.warningLeft).toBeCloseTo(fit.left, 0);
      expect(fit.warningRight).toBeCloseTo(fit.right, 0);
      expect(fit.warningBottom).toBeCloseTo(fit.bottom, 0);
      expect(fit.left).toBeGreaterThanOrEqual(0);
      expect(fit.right).toBeLessThanOrEqual(width + 1);
      expect(fit.scroll).toBeLessThanOrEqual(fit.client + 1);
    } else {
      await expect(footer).toBeHidden();
      await expect(footer.getByRole('status')).toHaveCount(0);
      await expect(page.getByRole('status').filter({ hasText: message })).toHaveCount(0);
      expect(await footer.evaluate(node => node.getBoundingClientRect().height)).toBe(0);
    }
    if (width >= 1024) {
      const legend = page.getByRole('group', { name: 'Game Grid legend' });
      const summary = legend.locator('summary[aria-label="Info about Game Grid metrics"]');
      await expect(summary).toHaveCount(1);
      await expect(legend.getByRole('status')).toHaveCount(0);
      const swatches = await legend.locator('ul').boundingBox();
      const info = await summary.boundingBox();
      expect(info!.x).toBeGreaterThan(swatches!.x + swatches!.width);
      await summary.press('Enter');
      await expect(legend.getByText(/all per game\. PTS% is points earned divided by twice the games played/)).toBeVisible();
      await expect(legend.getByText(/OPP% \(opponents’ points %; lower is easier\)/)).toBeVisible();
      const contentFits = await summary.locator('..').evaluate(node => node.scrollWidth <= node.clientWidth + 1);
      expect(contentFits).toBe(true);
      await summary.press('Enter');
    }
    if (width >= 1024) {
      const sizes = await page.evaluate(() => ({
        header: document.querySelector('[class*="gameGridHeaderContent"]')!.getBoundingClientRect().height,
        controls: document.querySelector('[class*="controlsBar"]')!.getBoundingClientRect().height,
      }));
      expect(sizes.header).toBeCloseTo(sizes.controls, 0);
    }
    await expect(page.getByRole('button', { name: /^(Skaters|Goalies)$/ })).toHaveCount(0);
    await page.screenshot({ path: testInfo.outputPath(`legend-footer-${width}-${warning ? 'warning' : 'complete'}.png`), fullPage: false });
  });
}

for (const timezoneId of ['UTC', 'America/New_York', 'America/Los_Angeles', 'Asia/Tokyo', 'Pacific/Auckland']) {
  test(`four-week opportunity keeps future NHL Sunday starts across viewer midnight in ${timezoneId}`, async ({ browser }) => {
    const context = await browser.newContext({ timezoneId, viewport: { width: 1440, height: 900 } });
    try {
      const page = await context.newPage();
      await page.clock.install({ time: new Date('2026-11-01T23:00:00Z') });
      await page.clock.setFixedTime(new Date('2026-11-01T23:00:00Z'));
      await page.route('**/*', route => new URL(route.request().url()).hostname === '127.0.0.1' ? route.continue() : route.abort());
      await page.goto('/?teams=32&opportunity=1');
      const sparks = page.getByRole('button', { name: / 4-week opportunity / });
      await expect(sparks).toHaveCount(32);
      const values = await sparks.evaluateAll(nodes => nodes.map(node => node.getAttribute('aria-label')!.match(/4-week opportunity ([^,;]+)/)![1]));
      expect(values.filter(v => v === '1.3')).toHaveLength(14);
      expect(values.filter(v => v === '0.0')).toHaveLength(18);
      expect(new Set(await sparks.locator('svg').evaluateAll(nodes => nodes.map(n => n.getAttribute('data-shared-scale'))))).toEqual(new Set(['2']));
      const target = page.getByRole('button', { name: / 4-week opportunity 1\.3[,;]/ }).first();
      await target.focus();
      const card = page.getByRole('tooltip');
      await expect(card).toBeVisible();
      await expect(card.getByText('Oct 26', { exact: true })).toBeVisible();
      await expect(card.getByText('1 GP · 1 OFF', { exact: true })).toBeVisible();
      await target.press('Escape');
      await expect(card).toHaveCount(0);
      await expect(target).toBeFocused();
    } finally { await context.close(); }
  });
}

for (const width of [1920, 1440, 1024, 520, 390, 320]) for (const dayCount of width >= 1024 ? [7, 10] : [7]) test(`opponent ratings and four-week opportunity expand independently at ${width}px in ${dayCount}-day mode`, async ({ page }, testInfo) => {
  await page.setViewportSize({ width, height: 900 });
  await fixture(page);
  await page.goto('/?teams=32&opportunity=1');
  await page.addStyleTag({ content: '* { box-sizing: border-box; }' });
  if (dayCount === 10) await page.getByRole('button', { name: '10-Day', exact: true }).click();
  const opponent = page.getByRole('button', { name: 'Expand opponent details' }).first();
  const fourWeek = page.getByRole('button', { name: 'Expand four-week columns' }).first();
  await expect(opponent).toHaveAttribute('aria-expanded', 'false');
  await expect(fourWeek).toHaveAttribute('aria-expanded', 'false');
  const check = async (left: boolean, right: boolean) => {
    if (width >= 1024) {
      const table = page.locator('[class*="masterTableScroll"] table');
      const expected = 2 + (left ? 7 : 0) + 1 + dayCount + 3 + (right ? 5 : 2);
      await expect(table.locator('col')).toHaveCount(expected);
      const widths = await table.locator('col').evaluateAll(cols => cols.map(col => col.getBoundingClientRect().width));
      // The completion goal replaces pinned days with equal days and balanced side groups.
      const leftCount = left ? 9 : 2;
      const grid = widths.slice(leftCount, leftCount + 1 + dayCount);
      // Chromium distributes subpixel remainders at colspan boundaries (under 0.25 CSS px).
      grid.slice(1).forEach(dayWidth => expect(Math.abs(dayWidth - grid[1])).toBeLessThan(.25));
      const sum = (values: number[]) => values.reduce((a, b) => a + b, 0);
      expect(Math.abs(sum(widths.slice(0, leftCount)) - sum(widths.slice(leftCount + 1 + dayCount + 3)))).toBeLessThan(.25);
      const summary = widths.slice(leftCount + 1 + dayCount, leftCount + 1 + dayCount + 3);
      if (!left && !right) widths.filter((_, index) => index !== leftCount)
        .forEach(value => expect(Math.abs(value - widths[0])).toBeLessThan(.25));
      else {
        expect(summary[0]).toBeCloseTo(44, 0);
        expect(summary[1]).toBeCloseTo(44, 0);
        expect(summary[2]).toBeCloseTo(64, 0);
      }
      const geometry = await table.evaluate(node => ({ width: node.getBoundingClientRect().width, container: node.parentElement!.clientWidth, center: (node.getBoundingClientRect().left + node.getBoundingClientRect().right) / 2, parentCenter: (node.parentElement!.getBoundingClientRect().left + node.parentElement!.getBoundingClientRect().right) / 2 }));
      if (geometry.width <= geometry.container) expect(geometry.center).toBeCloseTo(geometry.parentCenter, 0);
      // Collapsed groups fit everywhere; fully expanded groups fit once the container holds their minimums.
      if (!left || width >= 1920) expect(geometry.width).toBeLessThanOrEqual(Math.max(geometry.container, 380 + 72 + dayCount * 80 + 248 + 288) + 1);
      if (width >= 1920) expect(geometry.width).toBeLessThanOrEqual(geometry.container + 1);
      const rows = table.locator('tbody tr').filter({ has: page.locator('[id^="game-grid-master-trigger-"]') });
      await expect(rows).toHaveCount(32);
      expect(await rows.evaluateAll(trs => new Set(trs.map(tr => tr.querySelectorAll('td').length)).size)).toBe(1);
      expect(await rows.first().locator('td').count()).toBe(expected);
    }
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1)).toBe(true);
  };
  await check(false, false);
  await opponent.click();
  await check(true, false);
  await fourWeek.click();
  await check(true, true);
  await page.getByRole('button', { name: 'Collapse opponent details' }).first().click();
  await check(false, true);
  await page.getByRole('button', { name: 'Collapse four-week columns' }).first().click();
  await check(false, false);
  await expect(page.getByRole('button', { name: /^(Skaters|Goalies)$/ })).toHaveCount(0);
  await page.screenshot({ path: testInfo.outputPath(`compact-opportunity-${width}-${dayCount}.png`), fullPage: false });
});

test('four-week opportunity preserves unknown gaps and exposes touch and keyboard context', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await fixture(page);
  await page.goto('/?opportunity=1&gap=1');
  const target = page.getByRole('button', { name: /^F1 4-week opportunity / });
  await expect(target).toHaveAccessibleName(/^F1 4-week opportunity —/);
  await expect(target.locator('circle')).toHaveCount(3);
  expect((await target.locator('path[stroke]:not([filter])').getAttribute('d'))!.match(/M/g)).toHaveLength(2);
  await target.click();
  const card = page.getByRole('tooltip');
  await expect(card).toBeVisible();
  await expect(card.getByText('Schedule pending')).toBeVisible();
  await page.addScriptTag({ content: axe.source });
  expect(await card.evaluate(async node => (await (window as any).axe.run(node, { runOnly: { type: 'tag', values: ['wcag2a', 'wcag2aa'] } })).violations.map((v: any) => v.id))).toEqual([]);
  await target.press('Escape');
  await expect(card).toHaveCount(0);
  await expect(target).toBeFocused();
  await target.press('Enter');
  await expect(card).toBeVisible();
  await page.getByRole('button', { name: 'Ready schedule fixture' }).click();
  await expect(card).toHaveCount(0);
});

test('sparkline gradient colors weeks by skater matchup and sticky headers stay aligned', async ({ page }, testInfo) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await fixture(page);
  await page.goto('/?teams=32&opportunity=1');
  await page.addStyleTag({ content: '* { box-sizing: border-box; } #root { padding-bottom: 100vh; }' });
  const table = page.locator('[class*="masterTableScroll"] table');
  const stopColors = await Promise.all(['easier', 'average', 'harder'].map(grade =>
    table.locator(`stop[data-matchup="${grade}"]`).first().evaluate(node => getComputedStyle(node).stopColor)));
  expect(new Set(stopColors).size).toBe(3);
  const trigger = table.locator('button:has(stop[data-matchup="harder"])').first();
  await trigger.hover();
  await expect(page.getByRole('tooltip').getByText('Hard', { exact: true }).first()).toBeVisible();
  await page.mouse.move(0, 0);
  await expect(page.getByRole('tooltip')).toHaveCount(0);
  await page.screenshot({ path: testInfo.outputPath('centered-grid-skater-markers.png'), fullPage: false });
  const overlay = page.locator('[class*="masterStickyHeaderOverlay"]');
  await table.locator('thead').evaluate(node => window.scrollBy(0, node.getBoundingClientRect().top + 10));
  await expect(overlay).toBeVisible();
  const actualHeader = table.locator('thead th').nth(2);
  const stickyHeader = overlay.locator('thead th').nth(2);
  await expect.poll(async () => {
    const a = await actualHeader.boundingBox(), b = await stickyHeader.boundingBox();
    return Math.abs(a!.x - b!.x);
  }).toBeLessThanOrEqual(1);
});

test('Game Grid stays responsive while the four-week reader is slow', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const errors: string[] = [];
  page.on('pageerror', error => errors.push(String(error)));
  page.on('console', message => { if (/Maximum update depth|Too many re-renders/i.test(message.text())) errors.push(message.text()); });
  await fixture(page);
  await page.goto('/?teams=32&opportunity=1&slow-four-week=1');
  const table = page.locator('[class*="masterTableScroll"] table');
  const spark = table.getByRole('button', { name: / 4-week opportunity / }).first();
  await expect(table.locator('[data-loading-placeholder][data-shape="trend"]')).toHaveCount(32);
  const daySwitch = page.getByRole('switch', { name: 'Include THU games', exact: true }).first();
  await daySwitch.click({ timeout: 1500 });
  await expect(daySwitch).toHaveAttribute('aria-checked', 'false', { timeout: 1000 });
  await daySwitch.click({ timeout: 1500 });
  await expect(daySwitch).toHaveAttribute('aria-checked', 'true', { timeout: 1000 });
  await expect(spark.locator('circle')).toHaveCount(4, { timeout: 6000 });
  await expect(table.locator('tbody tr:has([id^="game-grid-master-trigger-"])')).toHaveCount(32);
  expect(errors).toEqual([]);
});


test('sparkline keeps the original team card while the pointer crosses the gap and reads it', async ({ page }, testInfo) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await fixture(page);
  await page.goto('/?teams=32&opportunity=1');
  const target = page.getByRole('button', { name: / 4-week opportunity / }).first();
  await target.hover();
  const cardId = await page.getByRole('tooltip').getAttribute('id');
  const card = page.locator(`#${cardId}`);
  const originalText = await card.textContent();
  const box = (await card.boundingBox())!;
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2, { steps: 10 });
  await expect(card, 'The original team card must survive pointer transit').toBeVisible();
  await expect(page.getByRole('tooltip')).toHaveCount(1);
  await expect(card).toHaveText(originalText!);
  await expect(card.getByText(/GP ·/).first()).toBeVisible();
  await card.click();
  await expect(card).toBeVisible();
  await page.screenshot({ path: testInfo.outputPath('original-team-hover-card.png') });
  await target.hover();
  await expect(card).toBeVisible();
  await page.mouse.move(4, 4);
  await expect(card).toHaveCount(0);
});


test('sparkline card preserves keyboard focus and dismisses on Escape and focus away', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await fixture(page);
  await page.goto('/?teams=32&opportunity=1');
  const target = page.getByRole('button', { name: / 4-week opportunity / }).first();
  await target.focus();
  const cardId = await page.getByRole('tooltip').getAttribute('id');
  const card = page.locator(`#${cardId}`);
  await target.hover();
  await page.mouse.move(4, 4);
  await expect(card).toBeVisible();
  await target.press('Escape');
  await expect(card).toHaveCount(0);
  await expect(target).toBeFocused();
  await target.press('Enter');
  await expect(card).toBeVisible();
  await target.press('Tab');
  await expect(card).toHaveCount(0);
});

test('sparkline real touch supports card reading, second-tap and outside dismissal', async ({ browser, baseURL }) => {
  const context = await browser.newContext({ baseURL, viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });
  const page = await context.newPage();
  try {
    await fixture(page);
    await page.goto('/?opportunity=1&gap=1');
    const target = page.getByRole('button', { name: /^F1 4-week opportunity / });
    await target.tap();
    const cardId = await page.getByRole('tooltip').getAttribute('id');
    const card = page.locator(`#${cardId}`);
    await expect(card).toBeVisible();
    await card.tap();
    await expect(card).toBeVisible();
    await target.tap();
    await expect(card).toHaveCount(0);
    await target.tap();
    await expect(card).toBeVisible();
    await page.getByRole('button', { name: 'Ready schedule fixture' }).tap();
    await expect(card).toHaveCount(0);
  } finally { await context.close(); }
});


for (const width of [1440, 768, 390]) test(`loading shell keeps its footprint on cold, warm and hard refresh at ${width}px`, async ({ page }, testInfo) => {
  await page.setViewportSize({ width, height: 900 });
  await page.clock.setFixedTime(new Date('2026-10-07T16:00:00Z'));
  await page.route('**/*', route => new URL(route.request().url()).hostname === '127.0.0.1' ? route.continue() : route.abort());
  await page.goto('/?teams=32&opportunity=1&schedule-delay=1600&four-week-delay=3200&nst-delay=2400');
  const table = width >= 1024 ? page.locator('[class*="masterTableScroll"] table')
    : width < 480 ? page.locator('table[class*="mobileCompactTable"]') : page.locator('[class*="centerGrid"] table').first();
  await expect(table).toHaveAttribute('aria-busy', 'true');
  await expect(table.locator('[data-placeholder-row="team"]')).toHaveCount(32);
  await expect(table.locator('[data-placeholder-row]').first()).not.toHaveText(/\b0\b/);
  await expect(page.locator('[class*="overlaySpinner"]')).toHaveCount(0);
  if (width >= 1024) await expect(page.locator('[class*="desktopMasterSection"] [class*="titleText"]')).toHaveCount(0);
  const secondaryHeights = async () => page.locator('[data-opponent-state], [data-four-week-state]').evaluateAll(nodes => nodes.map(el => el.getBoundingClientRect().height));
  const secondaryBefore = await secondaryHeights();
  const before = await table.evaluate(node => ({ x: node.getBoundingClientRect().x, top: node.getBoundingClientRect().top, width: node.getBoundingClientRect().width, columns: [...node.querySelectorAll('col')].map(c => c.getBoundingClientRect().width) }));
  await page.screenshot({ path: testInfo.outputPath(`loading-${width}.png`) });
  await expect(table).toHaveAttribute('aria-busy', 'false');
  const selectedReadyAt = await page.evaluate(() => performance.now());
  await expect(table.locator('[data-placeholder-row]')).toHaveCount(0);
  await expect(table.locator('tbody tr')).toHaveCount(33);
  if (width >= 1024) {
    await expect(table.locator('[data-shape="trend"][data-loading-placeholder]')).toHaveCount(32);
    await page.getByRole('switch', { name: 'Include THU games', exact: true }).first().click();
  }
  const sparklines = page.getByRole('button', { name: / 4-week opportunity / });
  await expect(sparklines.first().locator('circle')).toHaveCount(4);
  const ready = await table.evaluate(node => ({ x: node.getBoundingClientRect().x, top: node.getBoundingClientRect().top, width: node.getBoundingClientRect().width, columns: [...node.querySelectorAll('col')].map(c => c.getBoundingClientRect().width), rowHeight: node.querySelector('tbody tr:nth-child(2)')!.getBoundingClientRect().height }));
  await writeFile(testInfo.outputPath(`geometry-${width}.json`), JSON.stringify({ before, ready, overflow: await page.evaluate(() => [...document.querySelectorAll('body *')].filter(el => el.getBoundingClientRect().right > innerWidth + 1).map(el => ({ tag: el.tagName, className: el.className, width: el.getBoundingClientRect().width, right: el.getBoundingClientRect().right })).slice(0, 25)) }, null, 2));
  (await secondaryHeights()).forEach((height, index) => expect(height).toBeCloseTo(secondaryBefore[index], 0));
  expect(ready.width).toBeCloseTo(before.width, 0);
  expect(ready.top).toBeCloseTo(before.top, 0);
  ready.columns.forEach((value, index) => expect(value).toBeCloseTo(before.columns[index], 0));
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1)).toBe(true);
  await page.screenshot({ path: testInfo.outputPath(`ready-${width}.png`) });
  const profile = await page.evaluate(() => ({ timeline: (window as any).__fixtureTimeline, paints: performance.getEntriesByType('paint').map(e => ({ name: e.name, at: e.startTime })), commits: (window as any).__gridProfile }));
  await writeFile(testInfo.outputPath(`profile-${width}.json`), JSON.stringify({ before, ready, selectedReadyAt, profile }, null, 2));
  await page.getByRole('button', { name: 'Remount grid fixture' }).click();
  await expect(table).toHaveAttribute('aria-busy', 'false');
  await expect(table.locator('[data-placeholder-row]')).toHaveCount(0);
  await page.reload();
  await expect(table).toHaveAttribute('aria-busy', 'true');
  await expect(table.locator('[data-placeholder-row="team"]')).toHaveCount(32);
});

test('loading shell does not move the 390px grid when the schedule arrives', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 900 });
  await page.clock.setFixedTime(new Date('2026-10-07T16:00:00Z'));
  await page.route('**/*', route => new URL(route.request().url()).hostname === '127.0.0.1' ? route.continue() : route.abort());
  await page.goto('/?teams=32&opportunity=1&schedule-delay=1600');
  const table = page.locator('table[class*="mobileCompactTable"]');
  const top = () => table.evaluate(node => node.getBoundingClientRect().top);
  await expect(table).toHaveAttribute('aria-busy', 'true');
  const before = await top();
  // Still announced to screen readers while the nav bar shows progress.
  await expect(page.locator('[data-grid-loading-status]')).toHaveText('Loading selected schedule…');
  await expect(table).toHaveAttribute('aria-busy', 'false');
  await expect(table.locator('tbody tr')).toHaveCount(33);
  const after = await top();
  expect(after).toBeCloseTo(before, 0);
});

test('loading failures settle without fake totals and reload can recover', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.clock.setFixedTime(new Date('2026-10-07T16:00:00Z'));
  await page.route('**/*', route => new URL(route.request().url()).hostname === '127.0.0.1' ? route.continue() : route.abort());
  await page.goto('/?teams=32&opportunity=1&schedule-error-once=1');
  await expect(page.getByText('Selected schedule unavailable.', { exact: false })).toBeVisible();
  const table = page.locator('[class*="masterTableScroll"] table');
  await expect(table).toHaveAttribute('aria-busy', 'false');
  await expect(table.locator('[data-loading-placeholder]')).toHaveCount(0);
  await expect(table.locator('[data-placeholder-row="team"]')).toHaveCount(32);
  await page.getByRole('button', { name: 'Reload to retry', exact: true }).click();
  await expect(table.locator('[data-placeholder-row]')).toHaveCount(0);
  await expect(table.locator('tbody tr')).toHaveCount(33);
  await page.getByRole('button', { name: 'Partial schedule fixture' }).click();
  await expect(page.locator('[data-grid-loading-status]')).toContainText('Selected schedule incomplete');
  await expect(table.locator('[data-loading-placeholder]')).toHaveCount(0);
  await page.getByRole('button', { name: 'Ready schedule fixture' }).click();
  await expect(table.locator('[data-placeholder-row]')).toHaveCount(0);
});

for (const source of ['four-week', 'nst']) test(`optional ${source} failure leaves the selected schedule usable`, async ({ page }, testInfo) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.clock.setFixedTime(new Date('2026-10-07T16:00:00Z'));
  await page.route('**/*', route => new URL(route.request().url()).hostname === '127.0.0.1' ? route.continue() : route.abort());
  await page.goto(`/?teams=32&opportunity=1&${source}-error=1`);
  const table = page.locator('[class*="masterTableScroll"] table');
  await expect(table).toHaveAttribute('aria-busy', 'false');
  await expect(table.locator('tbody tr')).toHaveCount(33);
  await expect(page.locator('[data-grid-loading-status]')).toContainText('unavailable');
  await expect(page.getByRole('button', { name: 'Reload to retry' })).toBeVisible();
  await expect(table.locator('[data-loading-placeholder]')).toHaveCount(0);
  await page.getByRole('switch', { name: 'Include THU games', exact: true }).first().click();
  await expect(page.getByRole('switch', { name: 'Include THU games', exact: true }).first()).toHaveAttribute('aria-checked', 'false');
  await page.screenshot({ path: testInfo.outputPath(`optional-${source}-error.png`) });
});

test('vertical pending grid preserves 32 unknown columns under reduced motion', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.clock.setFixedTime(new Date('2026-10-07T16:00:00Z'));
  await page.route('**/*', route => new URL(route.request().url()).hostname === '127.0.0.1' ? route.continue() : route.abort());
  await page.goto('/?teams=32&opportunity=1&schedule-delay=2400');
  await page.getByRole('button', { name: 'Open grid controls' }).click();
  await page.getByRole('button', { name: 'Toggle orientation' }).click();
  const table = page.locator('table[class*="transposedGrid"]');
  await expect(table).toHaveAttribute('aria-busy', 'true');
  await expect(table.locator('thead th')).toHaveCount(34);
  await expect(table.locator('tbody tr').first().locator('td')).toHaveCount(34);
  const cell = table.locator('[data-loading-placeholder]').first();
  expect(await cell.evaluate(el => getComputedStyle(el).animationName)).toBe('none');
  await expect(table).toHaveAttribute('aria-busy', 'false');
  await expect(table.locator('thead th')).toHaveCount(34);
  await expect(table.locator('[data-loading-placeholder]')).toHaveCount(0);
});

for (const width of [2048, 1440, 1024, 768, 520, 390]) test(`Game Grid visual footprint and semantic headers at ${width}px`, async ({ page }, testInfo) => {
  await page.setViewportSize({ width, height: 900 });
  await page.clock.setFixedTime(new Date('2026-10-07T16:00:00Z'));
  await page.route('**/*', route => new URL(route.request().url()).hostname === '127.0.0.1' ? route.continue() : route.abort());
  await page.goto('/?teams=32&opportunity=1');
  await expect(page.getByRole('button', { name: / 4-week opportunity / }).first()).toBeVisible();
  const geometry = await page.evaluate(() => {
    const rect = (selector: string) => { const r = document.querySelector(selector)?.getBoundingClientRect(); return r && { x:r.x,y:r.y,width:r.width,height:r.height,right:r.right,bottom:r.bottom }; };
    const header = document.querySelector('[class*="gameGridHeaderContent"]');
    return { header: rect('[class*="gameGridHeaderContent"]'),
      headerBorder: header && { width: getComputedStyle(header).borderBottomWidth, color: getComputedStyle(header).borderBottomColor },
      controls:rect('[class*="controlsBar"]'), badge:rect('[class*="badgeAndWeekNav"]'), nav:rect('[aria-label="Week navigation"]'),
      menu:rect('[class*="controlsMenuTrigger"]'), right:rect('[class*="rightControls"]'), forecast:rect('[class*="forecastControls"]'),
      mode:rect('[aria-label="Forecast span"]'), help:rect('[aria-controls="gg-week-score-help"]'),
      legend:rect('[aria-label="Game Grid legend"]'), info:rect('summary[aria-label="Info about Game Grid metrics"]'),
      panel:rect('[class*="desktopMasterSection"] [class*="scheduleGridContainer"]'), table:rect('[class*="masterTableScroll"] table'), viewport:innerWidth };

  });
  await writeFile(testInfo.outputPath(`visual-${width}.json`), JSON.stringify(geometry,null,2));
  await page.screenshot({ path: testInfo.outputPath(`visual-${width}.png`) });
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1)).toBe(true);
  if (width >= 480) {
    const centerX = (r: { x: number; width: number }) => r.x + r.width / 2;
    const centerY = (r: { y: number; height: number }) => r.y + r.height / 2;
    expect(geometry.controls!.y - geometry.header!.bottom).toBeCloseTo(6, 0);
    expect(geometry.headerBorder).toEqual({ width: '4px', color: 'rgba(7, 170, 226, 0.22)' });
    expect(centerX(geometry.badge!)).toBeCloseTo(centerX(geometry.controls!), 0);
    expect(centerX(geometry.nav!)).toBeCloseTo(centerX(geometry.controls!), 0);
    expect(centerY(geometry.menu!)).toBeCloseTo(centerY(geometry.badge!), 0);
    expect(geometry.forecast!.right).toBeCloseTo(geometry.right!.right, 0);
    if (width > 900) expect(centerY(geometry.right!)).toBeCloseTo(centerY(geometry.badge!), 0);
    if (Math.abs(centerY(geometry.mode!) - centerY(geometry.help!)) < 1) {
      expect(centerY(geometry.mode!)).toBeCloseTo(centerY(geometry.help!), 0);
    } else {
      expect(geometry.mode!.right).toBeCloseTo(geometry.forecast!.right, 0);
      expect(geometry.help!.right).toBeCloseTo(geometry.forecast!.right, 0);
    }
    for (const rect of [geometry.menu!, geometry.nav!, geometry.right!]) {
      expect(rect.x).toBeGreaterThanOrEqual(geometry.controls!.x);
      expect(rect.right).toBeLessThanOrEqual(geometry.controls!.right);
    }
    await page.screenshot({ path: testInfo.outputPath(`header-${width}.png`), clip: {
      x: geometry.header!.x, y: geometry.header!.y, width: geometry.header!.width,
      height: geometry.controls!.bottom - geometry.header!.y,
    } });
  } else {
    // PREV, the 7 / 10 day switch, DATE RANGE and NEXT.
    const row = page.locator('[class*="navButtonRow"]');
    const buttons = await row.getByRole('button').or(row.getByRole('radiogroup', { name: 'Forecast length' })).evaluateAll(nodes => nodes.map(node => {
      const r = node.getBoundingClientRect(); return { y:r.y, height:r.height };
    }));
    expect(buttons).toHaveLength(4);
    for (const button of buttons) expect(button.y + button.height / 2).toBeCloseTo(buttons[0].y + buttons[0].height / 2, 0);
  }
  if (width >= 1024) {
    expect(geometry.header!.height).toBeCloseTo(geometry.controls!.height, 0);
    const topSpace = geometry.forecast!.y - geometry.controls!.y;
    const bottomSpace = geometry.controls!.bottom - geometry.legend!.bottom;
    expect(topSpace).toBeCloseTo(bottomSpace, 0);
    expect(topSpace).toBeCloseTo(13, 0); // 12px padding plus border, above/below actual content.
    expect(geometry.info!.height).toBeGreaterThanOrEqual(24);
    // A tall viewport must not stretch the equal header rows into empty space.
    await page.setViewportSize({ width, height: 3200 });
    expect(await page.locator('[class*="gameGridHeaderContent"]').evaluate(el => el.getBoundingClientRect().height)).toBeCloseTo(geometry.header!.height, 0);
    await page.setViewportSize({ width, height: 900 });
    expect(geometry.table!.y - geometry.controls!.bottom).toBeLessThanOrEqual(28);
    expect(geometry.panel!.width).toBeLessThanOrEqual(width * .9 + 1);
    expect(await page.locator('[class*="desktopMasterSection"] [class*="scheduleGridContainer"]').evaluate(el => getComputedStyle(el).backgroundColor)).toBe('rgba(0, 0, 0, 0)');
    const table = page.locator('[class*="masterTableScroll"] table');
    await expect(table.getByRole('button', { name: /Sort by opponent attack strength/ })).toBeVisible();
    await expect(table.getByRole('button', { name: /Sort by opponent defense strength/ })).toBeVisible();
    await expect(table.getByText('↑ Stronger', { exact: true })).toHaveCount(2);
    await expect(table.getByText('4-Week Opportunity', { exact: true })).toBeVisible();
    await expect(table.getByLabel('Line color: easier to harder skater matchups')).toBeVisible();
  } else {
    await page.locator('[data-opponent-state]').evaluate(el => window.scrollBy(0, el.getBoundingClientRect().top - 150));
    await expect(page.getByRole('button', { name: /Sort by opponent attack strength/ })).toBeVisible();
    await page.screenshot({ path: testInfo.outputPath('mobile-opponent-panel.png') });
    await page.locator('[data-four-week-state]').evaluate(el => window.scrollBy(0, el.getBoundingClientRect().top - 150));
    await page.screenshot({ path: testInfo.outputPath('mobile-opportunity-panel.png') });
    const fourWeek = page.locator('[data-four-week-state]');
    const headerBottom = await fourWeek.locator('thead').evaluate(el => el.getBoundingClientRect().bottom);
    const averageTop = await fourWeek.locator('tbody tr').first().evaluate(el => el.getBoundingClientRect().top);
    expect(averageTop).toBeGreaterThanOrEqual(headerBottom - .5);
    await page.getByRole('button', { name: 'Expand four-week columns' }).click();
    expect(await fourWeek.locator('tbody tr').first().evaluate(el => el.getBoundingClientRect().top)).toBeGreaterThanOrEqual(await fourWeek.locator('thead').evaluate(el => el.getBoundingClientRect().bottom) - .5);

  }

});

for (const width of [1440, 390]) {
  test(`a grid opened midweek keeps games and day switches under their own dates at ${width}px`, async ({ page }) => {
    await page.setViewportSize({ width, height: 900 });
    await fixture(page); // The clock reads Wednesday, Oct 7.
    // Reads each game's column from where it is drawn, so a game under the wrong heading fails.
    const drawn = () => page.locator(width === 390 ? 'table[class*="mobileCompactTable"]' : '[class*="masterTableScroll"] table').first().evaluate(table => {
      const columns = [...table.querySelectorAll('thead th')].flatMap(th => {
        const label = th.querySelector('[role="switch"]')?.getAttribute('aria-label')?.match(/^Include (.+) games$/)?.[1];
        const box = th.getBoundingClientRect();
        return label ? [{ label, day: th.textContent?.match(/(\d+)\D*$/)?.[1] ?? null, // Phones show only the day of the month.
          on: th.querySelector('[role="switch"]')!.getAttribute('aria-checked') === 'true', left: box.left, right: box.right }] : [];
      });
      const rows = [...table.querySelectorAll('tbody tr')].map(tr => [...tr.querySelectorAll('td')].flatMap(td => {
        const box = td.getBoundingClientRect(), middle = (box.left + box.right) / 2;
        const column = columns.find(c => middle > c.left && middle < c.right);
        return column && td.querySelector('img') ? [column.label] : [];
      }).join(' ')).filter(Boolean);
      return { labels: columns.map(c => c.label), days: columns.map(c => c.day), off: columns.filter(c => !c.on).map(c => c.label), teams: rows.length, games: [...new Set(rows)].sort() };
    });
    // Every fixture team plays on the 4th and 7th dates; half also play on the 6th.
    await page.goto('/?start=2026-10-07');
    await expect.poll(drawn).toEqual({ labels: ['WED', 'THU', 'FRI', 'SAT', 'SUN', 'MON', 'TUE'], days: ['7', '8', '9', '10', '11', '12', '13'],
      off: [], teams: 24, games: ['SAT MON TUE', 'SAT TUE'] });
    // Opened on yesterday's date: only yesterday is switched off.
    await page.goto('/?start=2026-10-06');
    await expect.poll(drawn).toEqual({ labels: ['TUE', 'WED', 'THU', 'FRI', 'SAT', 'SUN', 'MON'], days: ['6', '7', '8', '9', '10', '11', '12'],
      off: ['TUE'], teams: 24, games: ['FRI MON', 'FRI SUN MON'] });
  });
}

for (const width of [1440, 390]) test(`Week Score v5 in the selected schedule at ${width}px`, async ({ browser }, testInfo) => {
  const page = await browser.newPage({ viewport: { width, height: 900 }, hasTouch: width === 390 });
  try {
    await fixture(page);
    await page.goto("/?complete-schedule=1");
    await expect(page.getByText("Week Score · Schedule guide", { exact: true }).first()).toBeVisible();
    const scores = page.getByRole("button", { name: /Week Score v5.*rank/i });
    const score = scores.first();
    const details = page.getByTestId("week-score-breakdown");
    await expect(score).toBeVisible();
    await expect(details).toHaveCount(0);
    await page.getByRole("heading", { name: /Game Grid/i }).first().evaluate(el =>
      window.scrollBy(0, el.getBoundingClientRect().top - 18));
    const shot = (state: string) => page.screenshot({ path: testInfo.outputPath(`week-score-${width}-${state}.png`) });
    await expect(page.getByText("Week Score · Schedule guide", { exact: true }).first()).toBeInViewport();
    await shot("closed");
    if (width === 390) {
      const box = await score.boundingBox();
      expect(box?.width).toBeGreaterThanOrEqual(44);
      expect(box?.height).toBeGreaterThanOrEqual(44);
      await score.tap();
      await expect(score).toHaveAttribute("aria-expanded", "true");
      await scores.nth(1).tap();
      await expect(score).toHaveAttribute("aria-expanded", "false");
      await expect(details).toHaveCount(1);
      await scores.nth(1).tap();
      await expect(details).toHaveCount(0);
      await score.tap();
    } else {
      await score.hover();
      await details.hover();
      await expect(details).toBeVisible();
      await page.keyboard.press("Escape");
      await expect(details).toHaveCount(0);
      await score.focus();
      await expect(score).toBeFocused();
    }
    await expect(details).toBeVisible();
    for (const term of ["Games", "Off-nights", "Quiet slates", "Score · 5 decimals"]) await expect(details).toContainText(term);
    await fits(details, width);
    await shot("open");
    await page.addScriptTag({ content: axe.source });
    const report: AxeResults = await page.evaluate(() => (window as any).axe.run({
      include: [["[data-testid='week-score-breakdown']"], ["button[aria-label*='Week Score v5']"]]
    }));
    expect(report.violations.map(v => [v.id, v.nodes[0].failureSummary])).toEqual([]);
    await page.keyboard.press("Escape");
    await expect(details).toHaveCount(0);
    await expect(score).toBeFocused();
    await expect(page.getByText(/schedule-v[45]-/)).toHaveCount(0);
    await page.mouse.move(0, 0);
    if (width === 390) await page.getByText("Week Score · Schedule guide", { exact: true }).first().tap();
    else await page.getByRole("button", { name: "Week Score i", exact: true }).click();
    const calculation = page.getByText("How it's calculated", { exact: true });
    await expect(calculation).toBeVisible();
    const version = page.getByText("Week Score v5", { exact: true });
    await expect(version).toBeHidden();
    if (width === 390) await calculation.tap();
    else {
      await page.keyboard.press("Tab");
      await expect(calculation).toBeFocused();
      await page.keyboard.press("Enter");
    }
    await expect(version).toBeVisible();
    await expect(page.getByText(/Montréal.*7, 13, 14.*Boston.*2, 14, 15/)).toBeVisible();
    await shot("method");
    if (width === 390) await calculation.tap();
    else await page.keyboard.press("Space");
    await expect(version).toBeHidden();
    if (width === 390) await page.getByText("Week Score · Schedule guide", { exact: true }).first().tap();
    else await page.keyboard.press("Escape");
    await (width === 390 ? page.getByRole("radio", { name: "10 days" }) :
      page.getByRole("button", { name: "10-Day", exact: true })).click();
    await expect(score).toBeVisible();
    const sort = page.getByRole("button", { name: /Sort by (week )?score descending/i }).first();
    await sort.click();
    await expect(score).toHaveAccessibleName(/rank 1,/);
    await page.getByRole("button", { name: /Sort by (week )?score ascending/i }).first().click();
    await expect(score).not.toHaveAccessibleName(/rank 1,/);
    await expect(score).toBeInViewport();
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
    if (width === 1440) {
      await expect(page.getByLabel("Selected week range")).toHaveText(/Oct 5\s*–\s*Oct 11/);
      await expect(page.getByText("Score window Oct 5 – 14", { exact: true })).toBeVisible();
    }
    await shot("ten");
    const intact = await score.evaluate(node => {
      const button = node.getBoundingClientRect(), cell = node.closest("td")!.getBoundingClientRect();
      return button.left >= cell.left - 1 && button.right <= cell.right + 1 && button.bottom <= cell.bottom + 1
        && node.contains(document.elementFromPoint(button.left + button.width / 2, button.top + button.height / 2));
    });
    expect(intact).toBe(true);
    if (width === 390) {
      await score.tap();
      await expect(details).toBeVisible();
      await fits(details, width);
      await page.getByRole("radio", { name: "7 days" }).click();
      await expect(details).toHaveCount(0);
      const weeklySort = page.getByRole("button", { name: "Sort by week score", exact: true });
      await expect(weeklySort.locator("..")).toHaveAttribute("aria-sort", "ascending");
      await weeklySort.tap();
      await expect(score).toHaveAccessibleName(/rank 1,/);
    } else {
      await page.getByRole("button", { name: "Open grid controls" }).click();
      await page.getByRole("button", { name: "Toggle orientation" }).click();
      await expect(page.getByText("Score window Oct 5 – 14", { exact: true })).toBeVisible();
      await page.getByRole("button", { name: "Sort by week score descending" }).click();
      await expect(score).toHaveAccessibleName(/rank 1,/);
      await page.getByRole("button", { name: "Sort by week score ascending" }).click();
      await expect(score).not.toHaveAccessibleName(/rank 1,/);
      await score.focus();
      await expect(details).toBeVisible();
      await fits(details, width);
      await shot("transposed");
      await page.keyboard.press("Escape");
    }
    await page.getByText("Partial schedule fixture", { exact: true }).click();
    await expect(scores).toHaveCount(0);
    await expect(page.getByText(/Totals and rankings are unavailable/)).toBeVisible();
  } finally {
    await page.close();
  }
});

test("Week Score v5 keeps one visible desktop breakdown and the same rank digits when transposed", async ({ page }, testInfo) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await fixture(page);
  await page.goto("/?complete-schedule=1");
  const scores = page.getByRole("button", { name: /Week Score v5.*rank/i });
  const [a, b] = [scores.first(), scores.nth(1)];
  const tip = page.locator('[role="tooltip"]:has([data-testid="week-score-breakdown"])');
  const single = async (owner: Locator, other: Locator) => {
    await expect(tip).toHaveCount(1);
    await expect(tip).toBeInViewport();
    await expect(owner).toHaveAttribute("aria-describedby", (await tip.getAttribute("id"))!);
    await expect(other).not.toHaveAttribute("aria-describedby", /.+/);
    await expect(b).toBeFocused();
  };
  const escape = async () => {
    await page.keyboard.press("Escape");
    await expect(tip).toHaveCount(0);
    await expect(b).toBeFocused();
  };
  const focusOutline = async (control: Locator) => {
    await control.focus();
    await expect(control).toBeFocused();
    await expect(control).toBeInViewport();
    await expect(control).toHaveCSS("outline-style", "solid");
    await expect(control).toHaveCSS("outline-width", "2px");
    await expect(control).toHaveCSS("outline-color", await control.evaluate(el => getComputedStyle(el).color));
  };
  const switchDay = (day: string) => page.getByRole("switch", { name: "Include " + day + " games", exact: true }).first().click();
  let master: string[] = [];
  for (const layout of ["master", "transposed"]) {
    if (layout === "transposed") {
      await page.getByRole("button", { name: "Open grid controls" }).click();
      await page.getByRole("button", { name: "Toggle orientation" }).click();
    }
    await expect(scores).toHaveCount(24);
    const colors = await scores.evaluateAll(buttons => buttons.map(el => getComputedStyle(el).color));
    expect(new Set(colors).size).toBe(2);
    expect(colors.slice(0, 12).every(c => c === colors[0])).toBe(true);
    expect(colors.slice(12).every(c => c === colors[12])).toBe(true);
    await expect(a).toHaveAccessibleName(/rank 13,/);
    await expect(scores.nth(12)).toHaveAccessibleName(/rank 1,/);
    if (layout === "master") master = colors;
    else expect(colors).toEqual(master);

    await page.mouse.move(0, 0);
    await a.evaluate(el => el.scrollIntoView({ block: "center", inline: "center" }));
    await b.focus();
    await a.hover();
    await single(a, b);
    await escape();
    await page.mouse.move(0, 0);
    await b.evaluate(el => (el as HTMLElement).blur());
    await a.hover();
    await b.focus();
    await single(b, a);
    await escape();

    await page.mouse.move(0, 0);
    await focusOutline(scores.nth(12));
    await focusOutline(b);
    await single(b, a);
    await page.screenshot({ path: testInfo.outputPath("week-score-1440-" + layout + "-focus.png") });
    const y = await page.evaluate(() => window.scrollY);
    if (layout === "master") {
      await b.evaluate(el => window.scrollBy(0, el.getBoundingClientRect().bottom + 60));
    } else {
      await b.evaluate(el => {
        const scroller = el.closest("table")!.parentElement!;
        scroller.scrollLeft = scroller.scrollWidth;
      });
    }
    await expect(b).not.toBeInViewport();
    await expect(b).toBeFocused();
    await expect(tip).toHaveCount(0);
    await expect(b).not.toHaveAttribute("aria-describedby", /.+/);
    if (layout === "master") await page.evaluate(top => window.scrollTo(0, top), y);
    else await b.evaluate(el => { el.closest("table")!.parentElement!.scrollLeft = 0; });
    await expect(b).toBeInViewport();
    await single(b, a);
    await escape();

    await switchDay("THU");
    await switchDay("SUN");
    const idle = page.locator('span[aria-label="No games"]');
    await expect(idle).toHaveCount(12);
    const idleCells = await idle.evaluateAll(nodes => nodes.map(el => ({
      ranked: el.closest("td")!.hasAttribute("data-rank"), color: getComputedStyle(el).color
    })));
    expect(idleCells.every(cell => !cell.ranked && !colors.includes(cell.color))).toBe(true);
    await switchDay("THU");
    await switchDay("SUN");
  }
});
