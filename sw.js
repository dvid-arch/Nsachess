const C="chess-84db7524",A=["./","index.html","manifest.json","icon-192.png","icon-512.png","sf/sf.js","sf/sf.wasm","sf/README.txt","sf/Copying.txt"];
const clean=async r=>r.redirected?new Response(await r.blob(),{status:r.status,headers:r.headers}):r;
const save=async(c,u)=>{const r=await fetch(u,{cache:"reload"});if(r.ok)await c.put(u,await clean(r));else throw new Error(u+" "+r.status)};
self.addEventListener("install",e=>e.waitUntil(caches.open(C).then(async c=>{await save(c,"./");await Promise.allSettled(A.slice(1).map(u=>save(c,u)));await skipWaiting()})));
self.addEventListener("activate",e=>e.waitUntil(caches.keys().then(k=>Promise.all(k.filter(x=>x.startsWith("chess-")&&x!==C).map(x=>caches.delete(x)))).then(()=>clients.claim())));
self.addEventListener("fetch",e=>{const q=e.request;if(q.method!=="GET"||new URL(q.url).origin!==location.origin)return;e.respondWith((async()=>{const c=await caches.open(C),hit=await c.match(q,{ignoreSearch:true});if(hit)return hit;try{const r=await fetch(q);if(r.ok&&r.status===200)c.put(q,await clean(r.clone()));return r}catch(err){const home=q.mode==="navigate"&&await c.match("./");if(home)return home;throw err}})())});
