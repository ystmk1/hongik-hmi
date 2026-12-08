// Browser check for switching language in place: KO, EN, ZH, KO, EN, ZH on /experiment and /navigation.
// After each switch: <html lang> follows, no visible Hangul in EN or ZH, and no visible line is still in the
// previous language (an English or Chinese pack value shown under another language).
// Needs Playwright, which this repo does not install:
//   npm i --no-save playwright && npx playwright install chromium
//   npm run check:language            (CHROME=<path to chrome.exe> to use another browser)
import {spawn} from 'node:child_process';
import {readFileSync} from 'node:fs';
import {fileURLToPath} from 'node:url';

let chromium;
try { ({chromium} = await import('playwright')); }
catch { console.error('Playwright is not installed: npm i --no-save playwright && npx playwright install chromium'); process.exit(2); }

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const PORT = Number(process.env.PORT || 5397), BASE = `http://localhost:${PORT}`;
const pack = lang => JSON.parse(readFileSync(new URL(`../demo/data/language-${lang}.json`, import.meta.url), 'utf8')).strings;
const values = (strings, test) => [...new Set(Object.values(strings).filter(v => typeof v === 'string' && test(v)))];
const EN = values(pack('en'), v => v.length > 3 && /[A-Za-z]{3}/.test(v));
const ZH = values(pack('zh'), v => /[一-鿿]/.test(v));

const server = spawn(process.execPath, ['scripts/dev-server.mjs', String(PORT)], {cwd: ROOT, stdio: 'ignore'});
for (let i = 0; i < 50; i++) { try { await fetch(BASE + '/'); break; } catch { await new Promise(r => setTimeout(r, 100)); } }

const browser = await chromium.launch(process.env.CHROME ? {executablePath: process.env.CHROME} : {});
const pages = [
  ['experiment', '/experiment?lang=ko', page => lang => page.selectOption('#passenger-language', lang)],
  ['navigation', '/navigation?state=alert&profile=congestion&experiment=2&demobar=0&lang=ko',
    page => lang => page.evaluate(l => window.HongikLocale.setLanguage(l), lang)],
];
let failed = 0;
try {
  for (const [name, url, switcher] of pages) {
    const context = await browser.newContext({viewport: {width: 1600, height: 1000}});
    const page = await context.newPage(), errors = [];
    page.on('pageerror', e => errors.push(e.message));
    await page.goto(BASE + url);
    await page.waitForTimeout(2500);
    const select = switcher(page);
    for (const lang of ['en', 'zh', 'ko', 'en', 'zh']) {
      await select(lang);
      await page.waitForTimeout(1200);
      const r = await page.evaluate(({lang, EN, ZH}) => {
        const norm = s => s.replace(/\s+/g, ' ').trim();
        const en = new Set(EN.map(norm)), zh = new Set(ZH.map(norm)), hangul = new Set(), stale = new Set();
        const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
        while (walker.nextNode()) {
          const el = walker.currentNode.parentElement, text = norm(walker.currentNode.data);
          if (!text || !el || el.closest('script,style,select,option,textarea,[data-no-translate]')) continue;
          const box = el.getBoundingClientRect();
          if (!box.width || !box.height || !el.checkVisibility({checkOpacity: true, checkVisibilityCSS: true})) continue;
          if (lang !== 'ko' && /[가-힣]/.test(text)) hangul.add(text);
          if (lang !== 'en' && en.has(text) && !(lang === 'zh' && zh.has(text))) stale.add('EN ' + text);
          if (lang !== 'zh' && zh.has(text)) stale.add('ZH ' + text);
        }
        return {html: document.documentElement.lang, hangul: [...hangul], stale: [...stale]};
      }, {lang, EN, ZH});
      const ok = r.html === lang && !r.hangul.length && !r.stale.length;
      if (!ok) failed++;
      console.log(`${ok ? 'ok  ' : 'FAIL'} ${name} ${lang}` + (ok ? '' : ' ' + JSON.stringify({html: r.html, hangul: r.hangul.slice(0, 5), stale: r.stale.slice(0, 5)})));
    }
    if (errors.length) { failed++; console.log(`FAIL ${name} page errors: ${errors.slice(0, 3).join(' | ')}`); }
    await context.close();
  }
} finally {
  await browser.close();
  server.kill();
}
console.log(failed ? `${failed} failed` : 'language switching ok');
process.exit(failed ? 1 : 0);
