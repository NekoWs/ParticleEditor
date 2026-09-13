// dev server 包装：先把前端模块图预热一遍再打印地址。
//
// 直接用 `vite` 时模块转译是在浏览器请求时逐个进行的：本机实测「启动后立刻打开页面」7.9-9.4s，
// 「预热完成后再打开」1.2-1.6s。这里用普通 HTTP 把浏览器会请求的资源抓一遍（等价于先访问一次页面，
// 只走公开接口、不碰服务端内部状态），抓完再 printUrls：启动会多等几秒，但页面每次都是热的。
// 想回到原来的行为用 `npm run dev:plain`。

import { createServer } from 'vite';

const argv = process.argv.slice(2);
const flag = (name) => argv.includes('--' + name);
const value = (name) => {
  const hit = argv.find((a) => a.startsWith('--' + name + '='));
  if (hit) return hit.split('=')[1];
  const i = argv.indexOf('--' + name);
  return i >= 0 && argv[i + 1] && !argv[i + 1].startsWith('--') ? argv[i + 1] : undefined;
};

const port = value('port') ? Number(value('port')) : 5173;
const server = await createServer({
  server: {
    port,
    host: value('host') === undefined ? undefined : (value('host') === 'true' ? true : value('host')),
    strictPort: flag('strictPort'),
    open: flag('open'),
  },
});

await server.listen();

// 像浏览器一样把模块图抓一遍：入口 HTML → 其中的 script/link → 递归 import / @import。
// Vite 转译后的 JS 里 import 路径已经是可直接请求的 URL，所以直接抓即可。
const MODULE_RE = /["'](\/[^"'\s]+\.(?:js|mjs|css))(?:\?[^"'\s]*)?["']/g;
const IMPORT_RE = /@import\s+(?:url\()?\s*["']?([^"')\s]+)/g;
const ATTR_RE = /(?:src|href)=["']([^"']+)["']/g;

async function crawl(base, onOne) {
  const seen = new Set();
  const queue = ['/'];
  const workers = Array.from({ length: 6 }, async () => {
    while (queue.length) {
      const path = queue.shift();
      if (!path || seen.has(path)) continue;
      seen.add(path);
      if (onOne) onOne();
      try {
        const res = await fetch(base + path);
        const type = res.headers.get('content-type') || '';
        const text = await res.text();
        const add = (p) => {
          if (!p || !p.startsWith('/') || p.startsWith('//')) return;
          const clean = p.split('?')[0];
          // 只预热需要「转译」的资源：第三方依赖已经是预打包好的静态文件，抓它们只是白搬几 MB
          if (clean.includes('/node_modules/')) return;
          if (!/\.(js|mjs|css|html)$/.test(clean) || seen.has(clean)) return;
          queue.push(clean);
        };
        if (type.includes('html')) {
          for (const m of text.matchAll(ATTR_RE)) add(m[1]);
        } else if (type.includes('css')) {
          for (const m of text.matchAll(IMPORT_RE)) add(m[1]);
          for (const m of text.matchAll(MODULE_RE)) add(m[1]);
        } else {
          for (const m of text.matchAll(MODULE_RE)) add(m[1]);
        }
      } catch (e) { /* 单个资源失败不影响预热 */ }
    }
  });
  await Promise.all(workers);
  return seen.size;
}

const t0 = Date.now();
let done = 0;
try {
  // 预热期间给个进度，否则终端会静默近十秒
  const ticker = setInterval(() => {
    server.config.logger.info('[dev] 预热中… 已完成 ' + done + ' 个，已用 ' + (Date.now() - t0) + ' ms');
  }, 2500);
  const n = await crawl('http://localhost:' + port, () => { done++; });
  clearInterval(ticker);
  server.config.logger.info('[dev] 预热完成：' + n + ' 个资源，用时 ' + (Date.now() - t0) + ' ms');
} catch (e) {
  server.config.logger.warn('[dev] 预热失败，继续启动：' + (e && e.message));
}

server.printUrls();
server.bindCLIShortcuts({ print: true });
