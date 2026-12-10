// CyberWatch 網頁的 service worker：只做一件事 —— 分享進來時，不要重新載入已經開著的網頁。
//
// Android 的已安裝網頁（WebAPK）開著的時候收到分享，Chrome 會把那個視窗導到分享的網址（manifest 的
// launch_handler focus-existing 在 Android 上沒有用），網頁重新載入，藍牙連線就斷了。重新載入後要自己連上，
// 得靠 navigator.bluetooth.getDevices()，Android 的 Chrome 沒有（要開實驗功能），所以使用者每次分享都要再按連線、
// 選手錶（2026-12-10 使用者說太麻煩）。
//
// 做法：要打開分享的網址（有 title / text / url 參數）時，如果已經有一個已安裝網頁的視窗，就把分享的參數
// postMessage 給它，回 204：瀏覽器收到 204 不會換頁，原本的網頁留著，用它的連線送出（斷線了也能用原本的手錶
// 直接重連，不用再選）。沒有開著的視窗就照常載入。其他請求都不管（沒有快取、不做離線）。
//
// 哪些視窗是已安裝網頁的：網頁打開時自己送 {type:'app'} 過來（只有網頁知道自己是不是 display-mode standalone），
// 記在 Cache Storage（service worker 閒置會被停掉，全域變數會不見）。Client.url 是視窗打開時的網址，
// history.replaceState 改了也不會變，所以不能用網址做記號（2026-12-10 在 Chromium 試過，#app、?app 都看不到）。
//
// 限制：Chrome 沒有 FetchEvent.replacesClientId，分不出這次換頁是「開著的那個視窗」還是另開的新視窗。
// WebAPK 只有一個視窗（分享進來就是導那個視窗），所以照上面做；萬一是新視窗，新視窗會停在空白頁，
// 但分享照樣由開著的那個網頁送出。
const REG = 'cw-app-windows';
const regKey = id => new Request(self.registration.scope + '__app_window/' + encodeURIComponent(id));
const SHARE_KEYS = ['title', 'text', 'url'];

self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', e => e.waitUntil(self.clients.claim()));

self.addEventListener('message', e => {
  const d = e.data;
  if (!d || !e.source) return;
  if (d.type === 'app') {  // 這個視窗是已安裝網頁的
    e.waitUntil(caches.open(REG).then(c => c.put(regKey(e.source.id), new Response('1'))));
  } else if (d.type === 'clients') {  // 除錯：回傳看到的視窗
    e.waitUntil(windows().then(({ all, apps }) => e.source.postMessage({
      type: 'clients',
      list: all.map(c => ({ id: c.id, url: c.url, app: apps.includes(c), vis: c.visibilityState, focused: c.focused }))
    })));
  }
});

// 現在開著的視窗、其中哪些是已安裝網頁的（順便清掉已經關掉的視窗的記錄）
async function windows() {
  const all = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
  const cache = await caches.open(REG);
  const live = new Set(all.map(c => regKey(c.id).url));
  const marked = new Set();
  for (const k of await cache.keys()) {
    if (live.has(k.url)) marked.add(k.url);
    else cache.delete(k);
  }
  return { all, apps: all.filter(c => marked.has(regKey(c.id).url)) };
}

self.addEventListener('fetch', e => {
  const req = e.request;
  if (req.mode !== 'navigate' || req.method !== 'GET') return;
  const u = new URL(req.url);
  if (!SHARE_KEYS.some(k => u.searchParams.has(k))) return;
  e.respondWith(handOver(e, u));
});

async function handOver(e, u) {
  try {
    const apps = (await windows()).apps.filter(c => c.id !== e.resultingClientId);
    if (apps.length) {
      const c = apps.find(x => x.focused) || apps[0];
      c.postMessage({ type: 'share', query: u.search });
      return new Response(null, { status: 204 });
    }
  } catch (err) {
    // 出了什麼錯都照常載入（最壞就是跟以前一樣要重新連線）
  }
  return fetch(e.request);
}
