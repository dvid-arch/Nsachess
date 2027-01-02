const C="chess-2e0a2fd1";
const APP=["./", "app.js", "app.css", "page-play.html", "page-puzzles.html", "page-drill.html", "page-guess.html", "page-watch.html", "page-ladder.html", "manifest.json", "icon-192.png", "icon-512.png"],ENGINE=["sf/sf.js", "sf/sf.wasm", "sf/README.txt", "sf/Copying.txt"];
const clean=async r=>r.redirected?new Response(await r.blob(),{status:r.status,headers:r.headers}):r;
const save=async(c,u)=>{const r=await fetch(u,{cache:"reload"});if(!r.ok)throw new Error(u+" "+r.status);await c.put(u,await clean(r))};
// The app's own files must all be saved together; the engine is optional.
self.addEventListener("install",e=>e.waitUntil(caches.open(C).then(async c=>{await Promise.all(APP.map(u=>save(c,u)));await Promise.allSettled(ENGINE.map(u=>save(c,u)));await skipWaiting()})));
self.addEventListener("activate",e=>e.waitUntil(caches.keys().then(k=>Promise.all(k.filter(x=>x.startsWith("chess-")&&x!==C).map(x=>caches.delete(x)))).then(()=>clients.claim())));
// App files: network first, so an update never mixes old and new. Engine files: saved copy first.
self.addEventListener("fetch",e=>{const q=e.request,u=new URL(q.url);if(q.method!=="GET"||u.origin!==location.origin||u.pathname.startsWith("/api/"))return;
e.respondWith((async()=>{const c=await caches.open(C),key=q.mode==="navigate"?"./":q,saved=()=>c.match(key,{ignoreSearch:true});
if(u.pathname.includes("/sf/")){const hit=await saved();if(hit)return hit}
try{const r=await fetch(q.url,{cache:"no-cache",signal:AbortSignal.timeout(u.pathname.includes("/sf/")?60000:4000)});if(r.ok){const x=await clean(r);await c.put(key,x.clone());return x}return (await saved())||r}
catch(err){const hit=await saved();if(hit)return hit;return fetch(q)}})())});
