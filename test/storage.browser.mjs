import assert from 'node:assert/strict';
import { writeFile } from 'node:fs/promises';
import { gzipSync } from 'node:zlib';
import { original, messageZip } from './storage-fixtures.mjs';

export async function storageFixture(path, data, response, send) {
  const rows = Array.from({length: 103}, (_, index) => ({
    id: 'm' + index, receivedAt: '2026-12-20T10:00:00Z', from: 'Sender <sender@example.net>',
    subject: index ? 'Project update ' + index : '<img src=x onerror=alert(1)>',
    size: 1000000, folderIds: ['inbox'], hasAttachment: index % 2 === 0,
  }));
  if (data.username === 'navigation') rows[1] = {...rows[0], id: 'm1'};
  if (path === 'status' && data.username === 'unlimited') return send({usedBytes: null, limitBytes: 0, folders: [{id:'inbox', name:'Inbox'}]});
  if (path === 'status' && data.username === 'empty') return send({usedBytes:0,limitBytes:1000000,folders:[]});
  if (path === 'messages' && data.username === 'empty') return send({messages:[],total:0,offset:0});
  if (path === 'status') return send({usedBytes: 103000000, limitBytes: 200000000, folders: [{id:'inbox', name:'Inbox'}]});
  if (path === 'messages') return send({messages:rows.slice(data.offset, data.offset+50), total:rows.length, offset:data.offset});
  if (path === 'preview') return send(data.id==='m0' ? {text:'<img src="https://example.invalid">\nPlain text',truncated:true} : {text:'',truncated:false});
  if (path === 'delete/preview') return send({token:data.username==='edited' ? 'selection-'+data.ids.join('-') : 'preview',
    bytes:data.ids.length*1000000, count:data.ids.length, messages:rows.filter(m=>data.ids.includes(m.id)).reverse()});
  if (path === 'delete/confirm') {
    if (data.username === 'edited') return send({deleted:['m0'],failed:[]});
    if (data.username === 'interrupted') return response.destroy();
    if (data.username === 'truncated') {
      response.writeHead(200, {'Content-Length': 100});
      response.write('{"deleted":', () => response.destroy());
      return;
    }
    if (data.username === 'stale') return send({error:'stale'},409);
    return send({deleted:['m0'],failed:['m1']});
  }
  if (path === 'export' && data.username === 'oversized') return send({error:'export_too_large'},413);
  if (path === 'export' && !data.token) {
    const count = data.ids?.length ?? rows.length;
    const parts = data.username === 'incomplete' ? 1 : Math.min(count,2);
    return send({token:'archive-'+count, count, bytes:count*1000000, parts});
  }
  if (path === 'download') {
    response.setHeader('Content-Type','message/rfc822');
    if (data.username === 'short') {
      response.setHeader('Content-Length', original.length + 100);
      response.write(original, () => response.destroy());
      return;
    }
    const compressed = gzipSync(original);
    response.setHeader('Content-Encoding','gzip');
    response.setHeader('Content-Length', compressed.length);
    response.end(compressed);
    return;
  }
  if (path === 'export') {
    if (data.username === 'expired' && data.token === 'archive-103') return send({error:'stale'},409);
    response.setHeader('Content-Type','application/zip');
    const count = Number(data.token.split('-')[1]);
    const partSize = data.part === 1 ? Math.ceil(count/2) : Math.floor(count/2);
    response.end(data.username === 'badarchive' ? 'Synthetic content' : await messageZip(partSize, data.username === 'repeated' ? 1 : data.part));
    return;
  }
  send({error:'invalid_request'},400);
}

export async function checkStorage({ cdp, evaluate, wait, go, fill, click, assertPage, fixtures, credentials }) {
  const calls = (name) => fixtures.calls.filter(c=>c.path === '/api/account/'+(name==='login' || name==='logout' ? name : 'storage/'+name));
  const ready = () => wait('document.querySelector("#workspace").getAttribute("aria-busy") !== "true"');
  const enter = async selector => {
    await evaluate(`document.querySelector(${JSON.stringify(selector)}).focus()`);
    await cdp('Input.dispatchKeyEvent',{type:'keyDown',key:'Enter',code:'Enter',windowsVirtualKeyCode:13,text:'\r'});
    await cdp('Input.dispatchKeyEvent',{type:'keyUp',key:'Enter',code:'Enter',windowsVirtualKeyCode:13});
    await ready();
  };
  const startExport = async selector => {
    const before = calls('export').length;
    const downloads = await evaluate('files.length');
    await enter(selector);
    const requests = calls('export').slice(before);
    assert.equal(requests.length, 2);
    assert.equal(requests[0].data.part, undefined);
    assert.equal(requests[1].data.part, 1);
    await assertPage(`files.length===${downloads+1} && files.at(-1)==="email-part-1.zip" &&
      document.querySelector("#parts button").textContent.endsWith("again")`);
    return requests[0].data;
  };
  const reviewPair = async () => {
    await click('#messages input');
    await click('#messages tr:nth-child(2) input');
    await enter('#review');
  };
  const signIn = async name => {
    await credentials(name,'account');
    await click('#login-form button[type=submit]');
    await wait('!document.querySelector("#mailbox").hidden');
    await ready();
  };
  const shot = async name => {
    await assertPage('document.documentElement.scrollWidth <= innerWidth');
    if (process.env.AXI_STORAGE_SHOTS) {
      await evaluate('Promise.allSettled(document.getAnimations().filter(a=>a instanceof CSSTransition).map(a=>a.finished)).then(()=>true)');
      const image = await cdp('Page.captureScreenshot',{format:'png'});
      await writeFile('.ui-review/storage-'+name+'.png',Buffer.from(image.data,'base64'));
    }
  };
  const counter = await cdp('Page.addScriptToEvaluateOnNewDocument', { source: `
    const originalFetch = window.fetch;
    window.confirmRequests = 0;
    window.fetch = (url, init) => {
      if (String(url).endsWith('/api/account/storage/delete/confirm')) window.confirmRequests++;
      if (window.hold && String(url).endsWith('/api/account/' + (window.hold === 'login' ? 'login' : 'storage/' + window.hold))
          && (!window.holdPart || JSON.parse(init.body).part === 1)) {
        window.hold = '';
        window.holdPart = false;
        window.heldSignal = init.signal;
        return new Promise((_, reject) => init.signal.addEventListener('abort', () => reject(init.signal.reason), {once:true}));
      }
      return originalFetch(url, init);
    };
  ` });
  await go('/account/storage/');
  await cdp('Page.removeScriptToEvaluateOnNewDocument', counter);
  await assertPage('window.AXI_CONFIG.backendBaseUrl.startsWith("http://127.0.0.1:")');
  await credentials('unsupported','account');
  await click('#login-form button[type=submit]'); await wait('!document.querySelector("#login-form button[type=submit]").disabled');
  await assertPage('document.querySelector("#mailbox").hidden && !document.querySelector("#account-password").value && document.querySelector("#login-status").textContent.includes("unavailable")');
  assert.equal(calls('login').length,1);
  assert.equal(calls('status').length,0);
  await signIn('revoked');
  await assertPage('![location.href, JSON.stringify(history.state), document.body.textContent, JSON.stringify(localStorage), JSON.stringify(sessionStorage),document.cookie].some(value=>value.includes("fixture-session-"))');
  fixtures.revokeStorageSessions();
  await click('#refresh'); await ready();
  await assertPage('document.querySelector("#mailbox").hidden && !document.querySelector("#messages").children.length && document.querySelector("#login-status").textContent.includes("session ended")');
  assert.equal(calls('login').length,2);
  await evaluate("window.hold='login'");
  await credentials('slow','account');
  await click('#login-form button[type=submit]');
  await wait('!window.hold && document.querySelector("#cancel-login:enabled")?.offsetHeight');
  await enter('#cancel-login');
  await assertPage('window.heldSignal.aborted && document.querySelector("#mailbox").hidden && !document.querySelector("#account-password").value && document.activeElement.id==="account-username"');
  await evaluate("window.hold='messages'");
  await credentials('slow','account');
  await click('#login-form button[type=submit]');
  await wait('!window.hold && document.querySelector("#cancel-request:enabled")?.offsetHeight');
  await enter('#cancel-request');
  await assertPage('window.heldSignal.aborted && document.querySelector("#retry-refresh").offsetHeight');
  await click('#sign-out');
  await signIn('pendinglogin');
  await evaluate('window.hold="messages"');
  await click('#refresh');
  await wait('!window.hold');
  await click('#sign-out');
  await assertPage('window.heldSignal.aborted && document.querySelector("#mailbox").hidden && !document.querySelector("#messages").children.length');
  await evaluate(`window.files=[];const followLink=HTMLAnchorElement.prototype.click;HTMLAnchorElement.prototype.click=function(){
    if (!this.download) return followLink.call(this);
    window.files.push(this.download);
    if (this.download.endsWith(".eml")) window.originalText = fetch(this.href).then(response => response.text());
  }`);
  for(const width of [320,390,768,1440]) for(const theme of ['dark','light']) {
    await cdp('Emulation.setDeviceMetricsOverride',{width,height:950,deviceScaleFactor:1,mobile:width<600});
    if(await evaluate('document.documentElement.dataset.theme')!==theme)await click('[data-theme-toggle]');
    await evaluate('scrollTo({top:0,behavior:"instant"})');
    await shot('login-'+width+theme);
    await signIn('unlimited');
    await assertPage('document.querySelector("#capacity").textContent === "No configured limit" && document.querySelector("#usage").hidden && !document.querySelector("#usage").hasAttribute("value")');
    await shot('unlimited-'+width+theme);
    await click('#sign-out');
    await signIn('+001alice@axi.im');
    await assertPage('!document.querySelector("#usage").hidden && document.querySelector("#usage").value === 103000000');
    await assertPage('document.querySelector("#account-password").value==="" && !document.querySelector("#messages img") && document.querySelector("#messages").children.length===50');
    await assertPage('document.querySelector("#messages tr small").textContent === "Attachment" && document.querySelector("#messages tr td:nth-child(3)").textContent === "Inbox"');
    await assertPage('!document.querySelector("#messages tr:nth-child(2) strong small")');
    await assertPage('document.querySelector("#messages td:nth-child(5) small").textContent === "1,000,000 bytes"');
    await assertPage('document.querySelector("#review").disabled && document.querySelector("#export-selected").disabled');
    await shot('list-'+width+theme);
    await assertPage(`["previous","next"].every(id => {
      const top = document.querySelector("#top-"+id), bottom = document.querySelector("#"+id);
      return top.textContent===bottom.textContent && top.disabled===bottom.disabled &&
        top.offsetWidth===bottom.offsetWidth && top.offsetHeight===bottom.offsetHeight && top.offsetHeight>=44;
    })`);
    await click('#options summary');
    await evaluate('document.querySelector("#options").scrollIntoView({block:"center",behavior:"instant"})');
    await shot('filters-'+width+theme);
    await click('#options summary');
    await click('#messages tr:nth-child(25) input');
    await assertPage('!document.querySelector("#results").hidden && document.querySelector("#results").textContent.includes("103 messages")');
    await evaluate('document.querySelector("#messages tr:nth-child(25)").scrollIntoView({block:"center",behavior:"instant"})');
    await assertPage('document.querySelector("#selection").getBoundingClientRect().top >= document.querySelector(".site-header").getBoundingClientRect().bottom-1 && document.querySelector("#selection").getBoundingClientRect().bottom < innerHeight/3');
    await shot('selected-'+width+theme);
    await enter('#review');
    await assertPage('document.activeElement.id === "review-title" && document.activeElement.getAttribute("aria-describedby") === "summary deletion-warning"');
    await shot('preview-'+width+theme);
    await evaluate('document.querySelector("#skip-review").focus()');
    await assertPage(`(() => {
      const link = document.activeElement, box = link.getBoundingClientRect();
      return link.id === 'skip-review' && document.elementFromPoint(box.x + box.width/2, box.y + box.height/2) === link;
    })()`);
    await enter('#cancel');
    await assertPage('document.activeElement.id === "review"');
    await startExport('#export-selected');
    await assertPage('document.querySelector("#parts button").textContent==="Download ZIP again" && document.querySelector("#export-progress").textContent.includes("ZIP requested")');
    await shot('archive-'+width+theme);
    await enter('#close');
    await assertPage('document.activeElement.id==="export-selected" && document.querySelector("#messages input:checked")');
    await click('#sign-out');
    await assertPage('!document.querySelector("#messages").childElementCount && !document.querySelector("#account-username").value');
  }
  await assertPage('document.querySelectorAll("#login-form input").length===2 && document.querySelector("#account-password").labels[0].textContent==="Password"');
  await signIn('mailbox');
  await assertPage('document.querySelector("#account-password").value==="" && document.querySelector("#capacity").textContent.includes("98.23 MiB used")');
  const traverse = async (direction, range) => {
    await evaluate(`history.${direction}()`);
    await wait(`document.querySelector('#results').textContent.startsWith('${range}')`);
    await ready();
  };
  const logins = calls('login').length;
  await click('#messages input');
  await enter('#top-next');
  await assertPage('!document.querySelector("#top-previous").disabled && document.querySelector("#results").textContent.startsWith("51–100")');
  await traverse('back','1–50');
  await assertPage('document.querySelector("#messages input").checked && document.querySelector("#top-previous").disabled');
  await traverse('forward','51–100');
  await evaluate('window.hold="messages"; history.back()');
  await wait('!window.hold && !window.heldSignal.aborted');
  await evaluate('history.forward()');
  await wait('window.heldSignal.aborted');
  await assertPage('document.querySelector("#results").textContent.startsWith("51–100") && !document.querySelector("#mailbox").hidden');
  await enter('#review'); await evaluate('history.back()');
  await wait('!location.hash && !document.querySelector("#browse").hidden');
  await assertPage('document.querySelector("#results").textContent.startsWith("51–100") && document.activeElement.id==="review"');
  await enter('#top-previous');
  await assertPage('document.querySelector("#messages input").checked');
  assert.equal(calls('login').length, logins);
  await click('#clear');
  await click('#select-page'); await click('#next'); await ready(); await click('#select-page');
  await click('#next'); await ready();
  await assertPage('document.querySelector("#messages input").disabled && document.querySelector("#selected").textContent.startsWith("100 ")');
  await click('#previous');await ready();await click('#messages input');await click('#next');await ready();
  await click('#select-page');
  await assertPage('document.querySelector("#select-page").indeterminate && document.querySelector("#selected").textContent.startsWith("100 ")');
  await click('#select-page');
  await assertPage('!document.querySelector("#messages input:checked") && document.querySelector("#selected").textContent.startsWith("99 ")');
  await click('#select-page');
  await evaluate(`window.timeouts = []; window.nativeTimeout = window.setTimeout;
    window.setTimeout = (fn, delay, ...args) => {
      if (delay === 45000 || delay === 180000) window.timeouts.push(delay);
      return window.nativeTimeout(fn, delay, ...args);
    };`);
  assert.equal((await startExport('#export-selected')).ids.length,100);
  await assertPage('document.querySelector("#parts button:nth-child(2)").textContent==="Download part 2"');
  await click('#parts button:nth-child(2)');await ready();
  assert.equal(calls('export').at(-1).data.part,2);
  assert.deepEqual(await evaluate('window.timeouts.splice(0)'), [180000,180000,180000]);
  await click('#close');
  await click("#options summary");
  await assertPage('!document.querySelector("#attachments")');
  await assertPage('document.querySelector("#reset-filters").hidden && document.querySelector("#discard-filters").hidden');
  await fill('#folder','inbox');await fill('#after','2026-12-01');await fill('#before','2027-01-01');
  await fill('#minimum','0.5');await fill('#sort','oldest');
  await click('#filters button[type=submit]');await ready();
  assert.deepEqual(await evaluate('window.timeouts.splice(0)'), [45000]);
  await evaluate('window.setTimeout = window.nativeTimeout');
  assert.equal(calls('messages').at(-1).data.sort,'oldest');
  const filter = {folderId:'inbox',after:'2026-12-01T00:00:00.000Z',before:'2027-01-01T00:00:00.000Z',minBytes:524288};
  assert.deepEqual(calls('messages').at(-1).data.filter,filter);
  await assertPage('document.querySelector("#review").disabled && !document.querySelector("#selected").textContent');
  assert.deepEqual((await startExport('#export-filter')).filter,filter);
  await click('#close');
  await click('#messages input');await click('#options summary');await fill('#minimum','1.5');
  await click('#next');await ready();
  await assertPage('document.querySelector("#export-filter").disabled && document.querySelector("#filter-hint").innerText.includes("Apply") && document.querySelector("#selected").textContent.startsWith("1 ")');
  const beforeDiscard = fixtures.calls.length;
  await fill('#minimum','0.5');
  await assertPage('!document.querySelector("#export-filter").disabled && document.querySelector("#discard-filters").hidden');
  await fill('#minimum','1.5'); await enter('#discard-filters');
  await assertPage('document.querySelector("#minimum").value==="0.5" && !document.querySelector("#export-filter").disabled && document.querySelector("#selected").textContent.startsWith("1 ") && document.querySelector("#results").textContent.startsWith("51–100")');
  assert.equal(fixtures.calls.length, beforeDiscard);
  for (const [endpoint, selector] of [['status','#refresh'],['messages','#refresh'],['messages','#next'],
    ['messages','#filters button[type=submit]'],['messages','#reset-filters']]) {
    if (selector.startsWith('#filters')) {
      await click('#options summary');
      await fill('#minimum','1.5');
    }
    await evaluate('window.hold='+JSON.stringify(endpoint));
    await click(selector);
    await wait('!window.hold && document.querySelector("#cancel-request:enabled")?.offsetHeight');
    await enter('#cancel-request');
    await assertPage('window.heldSignal.aborted && document.querySelector("#selected").textContent.startsWith("1 ") && document.querySelector("#results").textContent.startsWith("51–100")');
  }
  await enter('#discard-filters');
  await click('#options summary');
  await click('#reset-filters');await ready();
  await traverse('back','51–100');
  await assertPage('document.querySelector("#minimum").value==="0.5" && document.querySelector("#sort").value==="oldest" && !document.querySelector("#export-filter").disabled');
  assert.deepEqual(calls('messages').at(-1).data.filter, filter);
  await assertPage('!JSON.stringify(history.state).includes("inbox") && !location.search');
  await click('#account-nav a[href="/account/security/"]');
  await wait('document.querySelector("#recovery-status").offsetHeight');
  await click('#account-nav a[href="/account/storage/"]');
  await enter('#refresh');
  await assertPage('document.querySelector("#export-filter").hidden');
  await evaluate('history.back()');
  await wait('document.querySelector("#recovery-status").offsetHeight');
  await traverse('back','51–100');
  assert.deepEqual(calls('messages').at(-1).data.filter, filter);
  await assertPage('document.querySelector("#sort").value==="oldest" && document.querySelector("#minimum").value==="0.5"');
  await evaluate('history.forward()');
  await wait('document.querySelector("#recovery-status").offsetHeight');
  await traverse('forward','1–50');
  await assertPage('document.querySelector("#export-filter").hidden && !document.querySelector("#filter-hint").textContent && document.querySelector("#export-selected").disabled');
  assert.deepEqual(await startExport('#export-all'),{});
  await click('#close');await click('#messages td:last-child button');await ready();
  await assertPage('files.at(-1)==="message-1.eml"');
  assert.equal(await evaluate('window.originalText'), original);
  await click('#messages input');await click('#messages tr:nth-child(2) input');await click('#review');await ready();
  await startExport('#backup');await enter('#close');
  await assertPage('document.activeElement.id==="review" && document.querySelector("#review-panel").hidden');
  await enter('#review');
  await fill('#count','02');await assertPage('document.querySelector("#delete").disabled');
  await fill('#count','2');await click('#delete');await ready();
  assert.equal(calls('delete/confirm').length,1);
  await assertPage('document.querySelector("#feedback").textContent.includes("1 failed")');
  await assertPage('document.querySelector("#failed").open && document.querySelector("#failed-list").children.length===1 && document.querySelector("#failed-list").textContent.startsWith("#2 · Project update 1")');
  const operations = fixtures.calls.filter(c=>c.account==='mailbox');
  assert.deepEqual(new Set(operations.map(c=>c.path.slice('/api/account/storage/'.length))),new Set(['status','messages','export','download','delete/preview','delete/confirm']));
  assert(operations.some(c=>c.data.part) && operations.some(c=>c.path.endsWith('/export') && !c.data.part));
  await click('#sign-out');
  const beforeFailures = await evaluate('files.length');
  await signIn('badarchive');await click('#export-all');await ready();
  await assertPage(`files.length===${beforeFailures} && document.querySelector("#feedback").textContent.includes("verify this ZIP")`);
  await click('#close');await click('#sign-out');
  await signIn('short');await click('#messages td:last-child button');await ready();
  await assertPage(`files.length===${beforeFailures} && document.querySelector("#feedback").textContent.includes("try again")`);
  await click('#sign-out');
  await signIn('oversized');await click('#export-all');await ready();
  await assertPage('document.querySelector("#feedback").textContent.includes("shorter date range") && document.querySelector("#archive").hidden');
  await click('#sign-out');await signIn('stale');await click('#messages input');await click('#review');await ready();
  await fill('#count','1');await click('#delete');await ready();
  assert.equal(calls('delete/confirm').length,2);
  await assertPage('document.querySelector("#review-panel").hidden && document.querySelector("#feedback").textContent.includes("Refresh")');
  const locked = () => assertPage(`document.querySelector("#browse").hidden &&
    document.querySelector("#export-all").matches(":disabled") &&
    !document.querySelector("#messages").childElementCount &&
    !document.querySelector("#retry-refresh").hidden &&
    !document.querySelector("#retry-refresh").matches(":disabled")`);
  await locked();
  await evaluate('window.dispatchEvent(new Event("pagehide"))');
  await assertPage('!document.querySelector("#messages").childElementCount && !document.querySelector("#preview").childElementCount');
  await signIn('truncated');
  await click('#messages input');await click('#review');await ready();
  await fill('#count','1');await click('#delete');await ready();
  await assertPage('document.querySelector("#review-panel").hidden && document.querySelector("#feedback").textContent.includes("could not be confirmed")');
  await locked();
  await cdp('Network.setBlockedURLs',{urls:['*/api/account/storage/messages']});
  try {
    await click('#retry-refresh');await ready();
    await locked();
  } finally {
    await cdp('Network.setBlockedURLs',{urls:[]});
  }
  await click('#retry-refresh');await ready();
  await assertPage('!document.querySelector("#browse").hidden && !document.querySelector("#export-all").matches(":disabled") && document.querySelector("#messages").childElementCount===50 && document.querySelector("#retry-refresh").hidden');
  assert.equal(calls('delete/confirm').length,3);
  await click('#sign-out');await signIn('interrupted');
  await click('#messages input');await click('#review');await ready();
  await fill('#count','1');await click('#delete');await ready();
  await assertPage('window.confirmRequests === 4 && document.querySelector("#review-panel").hidden && document.querySelector("#feedback").textContent.includes("could not be confirmed")');
  await locked();
  for (const width of [320,1440]) for (const theme of ['dark','light']) {
    await cdp('Emulation.setDeviceMetricsOverride',{width,height:950,deviceScaleFactor:1,mobile:width<600});
    if (await evaluate('document.documentElement.dataset.theme') !== theme) await click('[data-theme-toggle]');
    await evaluate('scrollTo({top:0,behavior:"instant"})');
    await shot('refresh-'+width+theme);
  }
  const interrupted = calls('delete/confirm').slice(3);
  assert(interrupted.length >= 1 && interrupted.every(call => call.data.token === 'preview' && call.data.count === 1));
  console.log('Pre-header disconnect: one application request, server receipts:', interrupted.length);
  await click('#sign-out');await signIn('expired');
  const staleStart = calls('export').length;
  await click('#export-all');await ready();
  await assertPage('document.querySelector("#archive").hidden && !document.querySelector("#parts").childElementCount && document.querySelector("#feedback").textContent.includes("expired")');
  assert.equal(calls('export').length,staleStart+2);
  await click('#messages input');
  await startExport('#export-selected');
  await enter('#close');
  await click('#sign-out');
  for (const hidden of [true, false]) {
    await signIn("expiry");
    await evaluate(`{const now = Date.now; Object.defineProperty(document,"hidden",{configurable:true,value:${hidden}});document.dispatchEvent(new Event("visibilitychange")); Date.now = () => now() + 600001;delete document.hidden;document.dispatchEvent(new Event("visibilitychange"));Date.now=now;}`);
    await assertPage('document.querySelector("#mailbox").hidden && document.querySelector("#login-status").textContent.includes("Session cleared")');
  }
  await assertPage('window.confirmRequests === 4');
  await signIn('incomplete');
  const beforeIncomplete = await evaluate('files.length');
  await evaluate(`window.setTimeout = (fn, delay, ...args) => {
    if (delay === 300000 || delay === 1800000) window.panelDeadline = delay;
    return window.nativeTimeout(fn, delay, ...args);
  }`);
  await reviewPair();
  await assertPage('window.panelDeadline === 300000');
  await fill('#count','2');
  await click('#backup');await ready();
  await assertPage('window.panelDeadline === 1800000');
  await evaluate('window.setTimeout = window.nativeTimeout');
  await assertPage(`files.length===${beforeIncomplete} && document.querySelector("#feedback").textContent.includes("message count")`);
  await enter('#close');
  await assertPage('document.querySelector("#review-panel").hidden && !document.querySelector("#count").value && document.querySelector("#delete").disabled && document.querySelector("#feedback").textContent.includes("message count")');
  await enter('#review');
  await assertPage('document.querySelector("#backup-warning").offsetHeight && document.querySelector("#backup-warning").textContent.includes("could not be verified")');
  await enter('#back');
  await assertPage('document.activeElement.id === "review"');
  await click('#sign-out');
  await signIn('multipart');
  await reviewPair();
  await startExport('#backup');
  for (const part of [2,2,1]) {
    await click('#parts button:nth-child('+part+')');await ready();
  }
  await assertPage('files.slice(-4).join(",")==="email-part-1.zip,email-part-2.zip,email-part-2.zip,email-part-1.zip"');
  await assertPage('document.querySelector("#export-progress").textContent.includes("2 of 2")');
  await enter('#close');await click('#sign-out');
  await signIn('repeated');await reviewPair();
  await startExport('#backup');
  await click('#parts button:nth-child(2)');await ready();
  await assertPage('document.querySelector("#export-progress").textContent.includes("same messages")');
  await enter('#close');await enter('#review');
  await fill('#count','2');
  await assertPage('document.querySelector("#backup-warning").offsetHeight && document.querySelector("#backup-warning").textContent.includes("same messages")');
  await enter('#preview td:last-child button:last-child');
  await assertPage('document.querySelector("#backup-warning").hidden && !document.querySelector("#count").value');
  await click('#sign-out');
  for (const [endpoint, status] of [['status',401],['messages',503]]) {
    await signIn('postdelete');
    await reviewPair();
    fixtures.failNextStorageRequest(endpoint,status);
    await fill('#count','2');await enter('#delete');
    const report = () => assertPage('["feedback","login-status"].includes(document.activeElement.id) && document.activeElement.textContent.includes("1 deleted · 1 failed")');
    await report();
    if (status === 401) {
      await assertPage('document.querySelector("#mailbox").hidden && !document.querySelector("#account-password").value && !document.querySelector("#address").textContent && document.activeElement.textContent.includes("sign in again")');
      await signIn('fresh');
      await assertPage('!document.querySelector("#feedback").textContent');
    } else {
      await locked();
      fixtures.failNextStorageRequest('status',503);
      await enter('#retry-refresh');await locked();await report();
      await enter('#retry-refresh');await report();
      await assertPage('!document.querySelector("#browse").hidden && document.querySelector("#retry-refresh").hidden');
    }
    await click('#sign-out');
  }
  await assertPage('window.confirmRequests === 6');
  await signIn('empty');
  await assertPage('document.querySelector("#export-all").disabled && document.querySelector("#mail-table").hidden && document.querySelector("#results").innerText.includes("empty")');
  await click('#sign-out');
  await signIn('navigation');
  await assertPage('!document.querySelector("#failed-list").children.length');
  const downloads = calls('download').length;
  assert.equal(calls('preview').length,0);
  await enter('#messages .mail-tools button');
  await assertPage('!document.querySelector("#mail-text img") && document.querySelector("#mail-text").textContent.includes("<img") && document.querySelector("#mail-text").textContent.includes("shortened")');
  await enter('#messages .mail-tools button');
  await assertPage('!document.querySelector("#mail-text")');
  assert.equal(calls('preview').length,1);
  assert.equal(calls('download').length,downloads);
  await reviewPair();
  await assertPage('location.hash==="#review" && document.querySelectorAll("#preview tr").length===2');
  await assertPage('document.querySelector("#messages .mail-tools").textContent.startsWith("#1") && document.querySelector("#preview .mail-tools").textContent.startsWith("#2")');
  await enter('#preview .mail-tools button');
  await assertPage('document.querySelector("#mail-text").innerText.includes("No plain-text")');
  assert.equal(calls('preview').at(-1).data.id,'m1');
  await enter('#preview .mail-tools button');
  await enter('#preview tr:first-child td:last-child button');
  assert.equal(calls('download').at(-1).data.id,'m1');
  await enter('#preview tr:nth-child(2) td:last-child button');
  assert.equal(calls('download').at(-1).data.id,'m0');
  await assertPage('files.slice(-2).join(",")==="message-2.eml,message-1.eml"');
  await assertPage('document.querySelector("#delete").disabled && document.querySelector("#preview td:nth-child(5) small").textContent==="1,000,000 bytes"');
  await fill('#count','2');
  await click('[data-theme-toggle]');
  await evaluate('history.back()');
  await wait('!location.hash && !document.querySelector("#browse").hidden');
  await assertPage('document.querySelectorAll("#messages input:checked").length===2 && !document.querySelector("#count").value && document.querySelector("#delete").disabled');
  await enter('#export-selected');
  await assertPage('location.hash==="#export"');
  await enter('#parts button');
  await assertPage('document.activeElement===document.querySelector("#parts button")');
  await cdp('Input.dispatchKeyEvent',{type:'keyDown',key:'Tab',code:'Tab',windowsVirtualKeyCode:9});
  await cdp('Input.dispatchKeyEvent',{type:'keyUp',key:'Tab',code:'Tab',windowsVirtualKeyCode:9});
  await assertPage('document.activeElement===document.querySelector("#parts button:nth-child(2)")');
  await evaluate('history.back()');
  await wait('!location.hash && !document.querySelector("#browse").hidden');
  await assertPage('!document.querySelector("#parts").childElementCount && window.confirmRequests === 6');
  await enter('#review');await fill('#count','2');
  await enter('#preview td:last-child button:last-child');
  assert.deepEqual(calls('delete/preview').at(-1).data.ids,['m0']);
  await assertPage('!document.querySelector("#count").value && document.querySelector("#delete").disabled && document.querySelector("#preview").rows.length===1 && document.querySelector("#preview .mail-tools").textContent.startsWith("#1")');
  await enter('#preview td:last-child button:last-child');
  await wait('!location.hash && !document.querySelector("#browse").hidden');
  await assertPage('!document.querySelector("#messages input:checked")');
  await click('#select-page');await enter('#next');await click('#select-page');await enter('#review');
  await assertPage('document.querySelector("#preview").rows.length===100');
  await enter('#skip-review');
  await assertPage('document.activeElement.id==="count" && location.hash==="#review"');
  await fill('#count','100');
  fixtures.failNextStorageRequest('delete/preview',409);
  await enter('#preview td:last-child button:last-child');
  await wait('!location.hash');
  await assertPage('document.querySelector("#review-panel").hidden && !document.querySelector("#count").value && document.querySelector("#delete").disabled && document.querySelector("#selected").textContent.startsWith("99 ") && window.confirmRequests===6');
  await enter('#messages .mail-tools button');
  await click('#sign-out');
  await assertPage('!document.querySelector("#mail-text")');
  const reads = calls('messages').length;
  await evaluate('history.back()');
  await wait('!document.querySelector("#login").hidden');
  await assertPage('!document.querySelector("#messages").children.length && !document.querySelector("#selected").textContent');
  assert.equal(calls('messages').length, reads);
  await signIn('pending');
  for (const reviewing of [false,true]) for (const endpoint of ['preview','download']) {
    if (reviewing) { await click('#messages input'); await enter('#review'); }
    const row = reviewing ? '#preview' : '#messages';
    const source = row + (endpoint === 'preview' ? ' .mail-tools button' : ' td:last-child button');
    await evaluate(`window.hold='${endpoint}'`);
    await click(source);
    await wait('!window.hold && document.querySelector("#cancel-request:enabled")?.offsetHeight');
    if (reviewing) await assertPage('document.querySelector("#cancel:enabled") && document.querySelector("#back:enabled") && !document.querySelector("#preview button:enabled") && document.querySelector("#delete").disabled');
    if (reviewing && endpoint === 'download') await enter('#cancel');
    else {
      await enter('#cancel-request');
      await assertPage(`document.activeElement===document.querySelector('${source}')`);
      if (reviewing) await enter('#back');
    }
    await wait('!location.hash');
    await assertPage('window.heldSignal.aborted && !document.querySelector("#mail-text") && document.querySelector("#pending").hidden');
    if (reviewing) await click('#clear');
  }
  for (const rebuilding of [false,true]) for (const back of [false,true]) {
    if (rebuilding) {
      await reviewPair();
      await fill('#count','2');
    } else await click('#messages input');
    await evaluate('window.hold = "delete/preview"');
    await click(rebuilding ? '#preview td:last-child button:last-child' : '#review');
    await assertPage(`!window.hold && !window.heldSignal.aborted &&
      document.querySelector('#cancel:enabled').getClientRects().length &&
      !document.querySelector('#confirm').getClientRects().length && !document.querySelector('#count').value`);
    if (back) await evaluate('history.back()');
    else await enter('#cancel');
    await wait('!location.hash && !document.querySelector("#browse").hidden');
    await ready();
    await assertPage(`window.heldSignal.aborted && document.activeElement.id==='review' &&
      document.querySelectorAll('#messages input:checked').length===1 &&
      document.querySelector('#delete').disabled && !document.querySelector('#preview').children.length`);
    await click('#clear');
  }
  await click('#messages input');
  const saved = await evaluate('files.length');
  for (const part of [false,true]) for (const back of [false,true]) {
    await evaluate(`window.hold = "export"; window.holdPart = ${part}`);
    await click('#export-selected');
    await wait('!window.hold');
    await assertPage(`!window.hold && !window.heldSignal.aborted && document.querySelector('#close:enabled').getClientRects().length &&
      !document.querySelector('#parts button:enabled') && document.querySelector('#archive').innerText.includes('${part ? 'Downloading' : 'Preparing'}')`);
    if (back) await evaluate('history.back()');
    else await enter('#close');
    await wait('!location.hash && !document.querySelector("#browse").hidden');
    await assertPage(`window.heldSignal.aborted && document.activeElement.id==='export-selected' && files.length===${saved} &&
      !document.querySelector('#parts').children.length && document.querySelector('#messages input').checked`);
  }
  await click('#clear');
  for (const [endpoint, selector] of [['preview','.mail-tools button'],['download','td:last-child button']]) {
    fixtures.failNextStorageRequest(endpoint,429);
    const before = calls(endpoint).length;
    await enter('#messages tr:nth-child(25) '+selector);
    await assertPage(`document.querySelector('#messages tr:nth-child(25) #feedback') === document.activeElement &&
      document.activeElement.innerText.includes('busy') && files.length===${saved}`);
    assert.equal(calls(endpoint).length, before+1);
  }
  await reviewPair();
  await assertPage('document.querySelector("#deletion-warning").textContent.includes("use Save .eml to check each original")');
  await fill('#count','2');
  await assertPage('!document.querySelector("#delete").disabled');
  fixtures.failNextStorageRequest('preview',409);
  await enter('#preview .mail-tools button');
  await wait('!location.hash && !document.querySelector("#browse").hidden');
  await assertPage(`document.querySelector('#feedback').textContent.includes('Refresh') &&
    !document.querySelector('#count').value && document.querySelector('#delete').disabled &&
    !document.querySelector('#preview').children.length && window.confirmRequests===6`);
  await click('#sign-out');
  await signIn('edited');
  await reviewPair();await fill('#count','2');
  await enter('#preview td:last-child button:last-child');
  await assertPage('document.querySelector("#delete").disabled && !document.querySelector("#count").value');
  await fill('#count','1');await enter('#delete');
  assert.equal(calls('delete/confirm').at(-1).data.token,'selection-m0');
  await assertPage('window.confirmRequests===7 && document.querySelector("#feedback").textContent.includes("1 deleted")');
  await click('#sign-out');
  for (const mode of ['review', 'archive']) {
    await signIn('retired');
    if (mode === 'review') {
      await reviewPair();
      await fill('#count','2');
      await assertPage('!document.querySelector("#delete").disabled');
    } else {
      await enter('#export-all');
      await assertPage('document.querySelector("#parts button:enabled") !== null');
    }
    const saved = await evaluate('files.length');
    fixtures.revokeStorageSessions();
    const before = fixtures.calls.length;
    await enter(mode === 'review' ? '#preview td:last-child button' : '#parts button');
    await assertPage(`document.querySelector("#mailbox").hidden && !document.querySelector("#login").hidden &&
      document.querySelector("#login-status").textContent.includes("session ended") && !location.hash &&
      !document.querySelector("#messages").children.length && !document.querySelector("#preview").children.length &&
      !document.querySelector("#parts").children.length && !document.querySelector("#count").value &&
      document.querySelector("#delete").disabled && !document.querySelector("#account-password").value &&
      files.length===${saved} && window.confirmRequests===7`);
    assert.deepEqual(fixtures.calls.slice(before).map(c=>c.path), ['/api/account/storage/' + (mode === 'review' ? 'download' : 'export')]);
  }
  assert([...calls('messages'), ...calls('export')].every(({data}) => !('hasAttachment' in (data.filter ?? {}))));
  assert(calls('login').every(({data}) => data.password===fixtures.fixturePassword && Object.keys(data).sort().join() === 'password,username'));
  assert(calls('logout').some(c=>c.account==='mailbox'));
  assert(fixtures.calls.filter(c=>c.path.startsWith('/api/account/storage/') && !c.path.endsWith('/login'))
    .every(({data})=>!('username' in data || 'password' in data || 'xmpp_password' in data)));
  console.log('Storage fixture checks passed.');
}
