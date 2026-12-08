import assert from 'node:assert/strict';
import { mkdir } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';
import { createRequire } from 'node:module';
import { fixture, user } from './responsive-fixtures.mjs';
import { monthCalendarDates } from '../src/utils/trainerCalendarDates.js';

const { chromium } = await import(process.env.PLAYWRIGHT_MODULE_PATH ? pathToFileURL(process.env.PLAYWRIGHT_MODULE_PATH).href : 'playwright');
const base = process.env.RESPONSIVE_BASE_URL || 'http://127.0.0.1:5178';
assert.match(base, /^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/, 'Only a local test server is allowed');
const browser = await chromium.launch({ headless: true, ...(process.env.CHROME_PATH ? { executablePath: process.env.CHROME_PATH } : {}) });
const output = process.env.RESPONSIVE_OUTPUT || '.tmp/afh-discrepancies';
await mkdir(output, { recursive: true });
let checks = 0;
try {
  for (const width of [390, 1366]) {
    const context = await browser.newContext({ viewport: { width, height: 844 } });
    const version = createRequire(import.meta.url)('../package.json').version;
    await context.addInitScript(({ user, version }) => {
      localStorage.setItem('toms_user', JSON.stringify(user));
      localStorage.setItem(`toms_device_setup:${user._id}:${version}`, 'done');
    }, { user, version });
    const page = await context.newPage();
    await page.clock.install({ time: new Date('2026-12-08T10:00:00Z') });
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    let releaseDays, releaseSnapshot;
    const dayGate = new Promise(resolve => { releaseDays = resolve; });
    const snapshotGate = new Promise(resolve => { releaseSnapshot = resolve; });
    let holdSnapshot = false, failToms = false, failDays = false, corrected = false;
    const trainer = { employeeId: '123456', name: 'AFH Test Trainer' };
    const dates = month => monthCalendarDates(month).filter(date => date <= '2026-12-08');
    const record = date => ({ associate_id: trainer.employeeId, name: trainer.name, date,
      status: date === '2026-12-08' && !corrected ? 'Absent' : 'Present', punch_in: '09:00', punch_out: '17:00', comments: '' });
    await context.route('**/api/**', async route => {
      const url = new URL(route.request().url()), path = url.pathname.replace(/^\/api/, '');
      if (path.startsWith('/afh-attendance') || path === '/attendance/trainer-grid') assert.equal(route.request().method(), 'GET');
      if (path === '/afh-attendance/snapshot') {
        if (holdSnapshot) await snapshotGate;
        const month = url.searchParams.get('month'), days = dates(month);
        return route.fulfill({ json: { month, trainers: [trainer], records: days.map(record), loadedDates: days, loadedDays: days.length,
          daySyncedAt: Object.fromEntries(days.map(day => [day, '2026-12-08T09:00:00Z'])), latestSyncedAt: '2026-12-08T09:00:00Z' } });
      }
      if (path === '/attendance/trainer-grid') {
        if (failToms) return route.fulfill({ status: 500, json: { message: 'Synthetic TOMS failure' } });
        const month = url.searchParams.get('month');
        return route.fulfill({ json: { month, rows: [{ trainer, days: Object.fromEntries(dates(month).map(day => [day, { attendanceType: 'oif', oifNumber: 'IT' }])) }] } });
      }
      if (path === '/afh-attendance') {
        await dayGate;
        if (failDays) return route.fulfill({ status: 503, json: { message: 'Synthetic HRMS failure' } });
        const start = url.searchParams.get('start');
        return route.fulfill({ json: { start, end: start, trainers: [trainer], records: [record(start)], syncedAt: '2026-12-08T10:00:00Z' } });
      }
      return route.fulfill({ json: fixture(path, url.searchParams) });
    });
    await page.goto(`${base}/afh-attendance`);
    await page.getByRole('button', { name: 'Discrepancies', exact: true }).click();
    const details = page.getByRole('region', { name: 'Trainer attendance discrepancy details' });
    await details.getByRole('cell', { name: 'TOMS working, AFH not qualifying', exact: true }).waitFor();
    assert.match(await details.innerText(), /Absent/);
    checks++;
    // Leave and return while both snapshot and HRMS are slow: memory renders immediately.
    await page.locator('a[href="/dashboard"]').first().evaluate(link => link.click());
    holdSnapshot = true;
    await page.locator('a[href="/afh-attendance"]').first().evaluate(link => link.click());
    await page.getByRole('button', { name: 'Discrepancies', exact: true }).click();
    await details.getByRole('cell', { name: 'TOMS working, AFH not qualifying', exact: true }).waitFor();
    checks++;
    corrected = true;
    releaseSnapshot();
    releaseDays();
    await page.getByRole('button', { name: 'Refresh from HRMS', exact: true }).waitFor();
    await details.getByText('No comparisons match the selected filters.').waitFor();
    checks++;
    failToms = true;
    failDays = true;
    await page.getByRole('button', { name: 'Refresh from HRMS', exact: true }).click();
    await page.getByText(/TOMS comparison could not refresh/).waitFor();
    await page.getByText(/HRMS sync failed for 8 dates/).waitFor();
    await details.getByText('No comparisons match the selected filters.').waitFor();
    assert.doesNotMatch(await page.locator('main').innerText(), /TOMS last checked: Not synced/);
    checks++;
    failToms = false;
    failDays = false;
    holdSnapshot = false;
    await page.getByLabel('Month', { exact: true }).selectOption('2026-11');
    await page.getByRole('button', { name: 'Refresh from HRMS', exact: true }).waitFor();
    await page.getByLabel('Comparison details', { exact: true }).selectOption('all');
    await details.getByRole('cell', { name: '2026-11-01', exact: true }).waitFor();
    assert.doesNotMatch(await details.innerText(), /2026-12-08/);
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth > innerWidth + 2);
    assert.equal(overflow, false, `${width}px page must not overflow outside scrollable tables`);
    assert.deepEqual(errors, []);
    await page.screenshot({ path: `${output}/${width}-discrepancies.png`, fullPage: true });
    checks++;
    await context.close();
  }
} finally {
  await browser.close();
}
console.log(`${checks} AFH discrepancy browser checks passed`);
