'use strict';
const el = id => document.getElementById(id);
const clock = seconds => Math.floor(seconds/60) + ':' + String(Math.floor(seconds%60)).padStart(2,'0');
const lyricsNS = 'urn:x-cast:app.unmute.lyrics';
const LYRIC_BYTES = 32768;

// Installed before CAF loads. Capture both phases of pressed buttons, so a held or
// duplicated physical key cannot scroll the page or fall through to a CAF listener.
const held = new Map();
let controlKey = () => {};
let lyricsEnter = () => false;
let enterCaptured = false;
function keyName(event) {
  const aliases = {ArrowLeft:'Left',ArrowRight:'Right',ArrowUp:'Up',ArrowDown:'Down',
    Left:'Left',Right:'Right',Up:'Up',Down:'Down',Enter:'Enter',Accept:'Enter'};
  return aliases[event.key] || ({37:'Left',38:'Up',39:'Right',40:'Down',13:'Enter',23:'Enter'})[event.keyCode];
}
function consume(event) {
  event.preventDefault();
  if (event.stopImmediatePropagation) event.stopImmediatePropagation();
  if (event.stopPropagation) event.stopPropagation();
}
function handleKeyDown(event) {
  const key = keyName(event);
  if (!key || (key === 'Enter' && !lyricsEnter())) return;
  if (key === 'Enter') enterCaptured = true;
  consume(event);
  if (event.repeat) return;
  const now = Date.now(), previous = held.get(key);
  // Some TVs omit keyup. Permit a later deliberate press, but reject adjacent
  // duplicate keydown events when the matching key is still held.
  if (previous !== undefined && now - previous < 220) return;
  held.set(key, now);
  controlKey(key);
}
function handleKeyUp(event) {
  const key = keyName(event);
  if (!key || (key === 'Enter' && !enterCaptured && !lyricsEnter())) return;
  consume(event);
  held.delete(key);
  if (key === 'Enter') enterCaptured = false;
}
function handleKeyPress(event) {
  const key = keyName(event);
  if (key && (key !== 'Enter' || enterCaptured || lyricsEnter())) consume(event);
}
window.addEventListener('keydown', handleKeyDown, true);
window.addEventListener('keyup', handleKeyUp, true);
window.addEventListener('keypress', handleKeyPress, true);

function utf8Size(value) {
  let total=0;
  for (const char of value) {
    const n=char.codePointAt(0);
    total += n<128 ? 1 : n<2048 ? 2 : n<65536 ? 3 : 4;
    if (total>LYRIC_BYTES) break;
  }
  return total;
}
const tidy = text => text.replace(/\r\n?/g,'\n').replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g,'').trim();
function lyricsPayload(raw, id) {
  if (typeof raw !== 'string' || raw.length>LYRIC_BYTES || utf8Size(raw)>LYRIC_BYTES || !id) return;
  let value;
  try { value=JSON.parse(raw); } catch (_) { return; }
  if (!value || value.v!==1 || value.type!=='lyrics' || value.contentId!==id) return;
  if (value.mode==='none') return {mode:'none'};
  if (value.mode==='plain' && typeof value.text==='string') {
    const text=tidy(value.text);
    return text ? {mode:'plain',text} : {mode:'none'};
  }
  if (value.mode!=='timed' || !Array.isArray(value.lines)) return;
  const lines=[];
  for (const item of value.lines) {
    if (!item || !Number.isSafeInteger(item.timeMs) || item.timeMs<0 || typeof item.text!=='string') return;
    const text=tidy(item.text);
    lines.push({timeMs:item.timeMs,text});
  }
  lines.sort((a,b)=>a.timeMs-b.timeMs);
  const merged=[];
  for (const line of lines) {
    const last=merged[merged.length-1];
    if (last && last.timeMs===line.timeMs) {
      if(line.text) last.text=last.text?last.text+'\n'+line.text:line.text;
    } else merged.push(line);
  }
  // A blank timed cue marks a deliberate gap. Retain it when the track has any lyrics.
  return merged.some(line=>line.text) ? {mode:'timed',lines:merged} : {mode:'none'};
}
function plainPages(text) {
  // Explicit bounded rows, not a document scroll or focus-induced viewport jump.
  // Leave room for wide Cyrillic and CJK glyphs in the 53vw panel.
  const rows=[];
  for (const input of text.split('\n')) {
    let chars=Array.from(input);
    while (chars.length>28) {
      let i=28;
      while (i>12 && !/\s/.test(chars[i])) i--;
      if (i<=12) i=28;
      rows.push(chars.slice(0,i).join('').trimEnd());
      chars=chars.slice(i);
      while (chars.length && /^\s$/.test(chars[0])) chars.shift();
    }
    rows.push(chars.join(''));
  }
  const pages=[];
  for (let i=0;i<rows.length;i+=6) pages.push(rows.slice(i,i+6).join('\n'));
  return pages;
}
function focusWithoutScroll(element) {
  if (!element || !element.focus) return;
  try { element.focus({preventScroll:true}); } catch (_) { element.focus(); }
}
function write(id, text) {
  const node=el(id);
  if (node && node.textContent!==text) node.textContent=text;
}
function hidden(id, value) { const node=el(id); if (node) node.hidden=value; }

let bootAttempted=false, coreStarted=false, startupStage='SDK';
function errorClass(error) {
  const name=error&&error.name;
  return typeof name==='string'&&/^[A-Za-z][A-Za-z0-9_]{0,31}$/.test(name)?name:'Error';
}
const reportedOptional=new Set();
function optional(label,fn) {
  try {fn();return true;}
  catch(error) {
    if(!reportedOptional.has(label)) {
      reportedOptional.add(label);
      if(typeof console!=='undefined'&&console.warn)console.warn('Unmute TV optional '+label+' '+errorClass(error));
    }
    return false;
  }
}
function startupFailure(error) {
  const detail=startupStage+' / '+errorClass(error);
  write('state','Ошибка запуска Google Cast · '+detail);
  write('title','Не удалось подключиться');
  if(typeof console!=='undefined'&&console.error)console.error('Unmute TV startup '+detail);
}
function start() {
  startupStage='CONTEXT';
  const caf=window.cast.framework;
  const context=caf.CastReceiverContext.getInstance();
  const player=context.getPlayerManager();
  startupStage='OPTIONS';
  const namespace='urn:x-cast:app.unmute.remote';
  const options=new caf.CastReceiverOptions();
  options.customNamespaces={ [namespace]:caf.system.MessageType.STRING, [lyricsNS]:caf.system.MessageType.STRING };
  let current, snapshot, snapshotKey, pages=[], page=0, showLyrics=true;
  let requestAttempts=0, requestAfter=0, disconnected=false;
  let lyricsListenerInstalled=false, connectedInstalled=false, disconnectedInstalled=false;
  let hookAttempts=0, hooksAfter=0;
  const eventType=caf.system.EventType;
  // READY is best-effort: a synchronous READY while start() is on the stack
  // is handled by the post-start installation. No extension may stop the core.
  if(eventType&&eventType.READY&&typeof context.addEventListener==='function') {
    optional('ready-listener',()=>context.addEventListener(eventType.READY,()=>{
      if(coreStarted) {hookAttempts=0;hooksAfter=0;ensureLyricsHooks(true);}
    }));
  }
  startupStage='START';
  context.start(options);
  coreStarted=true;

  const cmd=caf.messages&&caf.messages.Command||{};
  optional('media-commands',()=>player.setSupportedMediaCommands(cmd.PAUSE|cmd.SEEK|cmd.QUEUE_NEXT|cmd.QUEUE_PREV,true));
  const activeId=()=>{
    const media=player.getMediaInformation();
    return player.getPlayerState()!=='IDLE' && media && typeof media.contentId==='string' &&
      media.contentId.length>0 && media.contentId.length<=1024 ? media.contentId : undefined;
  };
  function renderPanel() {
    const available=!!snapshot && snapshot.mode!=='none';
    const visible=available && showLyrics;
    hidden('lyricsToggle',!available);
    hidden('lyricsPanel',!visible);
    hidden('lyricsTimed',!visible || snapshot.mode!=='timed');
    hidden('lyricsPlain',!visible || snapshot.mode!=='plain');
    const main=el('player');
    if (main) main.classList.toggle('with-lyrics',visible);
    const toggle=el('lyricsToggle');
    if (toggle) {
      toggle.setAttribute('aria-pressed',String(visible));
      write('lyricsToggleLabel',visible?'Скрыть текст · OK':'Текст · OK');
    }
    if (!available) {
      const focused=document.activeElement;
      if ((focused===toggle || focused===el('lyricsPlain')) && focused && focused.blur) focused.blur();
      write('lyricsCurrent',''); write('lyricsNext','');
      write('lyricsPage',''); write('lyricsPageCounter',''); write('lyricsHelp','');
    } else {
      write('lyricsHelp',snapshot.mode==='plain'?'↓ / ↑ — страницы · OK — к кнопке':'↑ / ↓ — к кнопке текста');
    }
  }
  function renderPage() {
    page=Math.max(0,Math.min(pages.length-1,page));
    write('lyricsPage',pages[page]||'');
    write('lyricsPageCounter',pages.length?(page+1)+' / '+pages.length:'');
  }
  function syncTimed() {
    if (!snapshot || snapshot.mode!=='timed') return;
    const pos=player.getCurrentTimeSec();
    if (!Number.isFinite(pos)) return;
    const ms=Math.max(0,pos)*1000, lines=snapshot.lines;
    let lo=0,hi=lines.length;
    while(lo<hi) {
      const mid=(lo+hi)>>1;
      if(lines[mid].timeMs<=ms) lo=mid+1; else hi=mid;
    }
    write('lyricsCurrent',lo>0?lines[lo-1].text:'');
    write('lyricsNext',lo<lines.length?lines[lo].text:'');
  }
  function clearLyrics() {
    snapshot=undefined; snapshotKey=undefined; pages=[]; page=0;
    requestAttempts=0; requestAfter=0;
    renderPanel();
  }
  function requestLyrics(force=false) {
    const id=activeId(), now=Date.now();
    if (!lyricsListenerInstalled || !id || id!==current || disconnected || (!force && (snapshot || requestAttempts>=4 || now<requestAfter))) return;
    requestAttempts++;
    requestAfter=now+2000;
    try { context.sendCustomMessage(lyricsNS,undefined,JSON.stringify({v:1,type:'request',contentId:id})); }
    catch (_) { /* sender may not have connected yet; retry is bounded */ }
  }
  function syncTrack() {
    const id=activeId();
    if (id===current) return;
    current=id;
    clearLyrics();
    if (id) {
      const media=player.getMediaInformation(), tags=media.metadata||{};
      write('title',tags.title||'Unmute');
      write('artist',tags.artist||tags.albumName||'');
      const image=tags.images&&tags.images[0];
      for(const imageId of ['art','haze']) {
        const node=el(imageId);
        if (!node) continue;
        if(image&&image.url) node.src=image.url; else node.removeAttribute('src');
      }
      requestLyrics();
    } else {
      write('title','Готов к трансляции');
      write('artist','Выберите трек на телефоне');
      for(const imageId of ['art','haze']) {
        const node=el(imageId); if(node) node.removeAttribute('src');
      }
    }
  }
  function acceptLyrics(event) {
    syncTrack();
    if(disconnected) return;
    const value=lyricsPayload(event.data,current);
    if(!value) return;
    const signature=JSON.stringify(value);
    if(signature===snapshotKey) return;
    const first=!snapshot||snapshot.mode==='none';
    snapshot=value; snapshotKey=signature;
    pages=value.mode==='plain'?plainPages(value.text):[];
    page=0; renderPanel();
    if (value.mode==='plain') {write('lyricsCurrent','');write('lyricsNext','');renderPage();}
    else if (value.mode==='timed') {write('lyricsPage','');write('lyricsPageCounter','');syncTimed();}
    if (value.mode!=='none' && first) focusWithoutScroll(el('lyricsToggle'));
  }
  function ensureLyricsHooks(force=false) {
    if(!coreStarted)return;
    const now=Date.now();
    const hasEvents=eventType&&typeof context.addEventListener==='function';
    const needsMessage=!lyricsListenerInstalled&&typeof context.addCustomMessageListener==='function';
    const needsConnected=hasEvents&&eventType.SENDER_CONNECTED&&!connectedInstalled;
    const needsDisconnected=hasEvents&&eventType.SENDER_DISCONNECTED&&!disconnectedInstalled;
    if(!needsMessage&&!needsConnected&&!needsDisconnected)return;
    if(!force&&(hookAttempts>=10||now<hooksAfter))return;
    hookAttempts++;hooksAfter=now+1000;
    // Both namespaces were declared in explicit start options. Some CAF versions
    // reject addCustomMessageListener until READY; retry only this optional hook.
    if(needsMessage) {
      lyricsListenerInstalled=optional('lyrics-listener',()=>context.addCustomMessageListener(lyricsNS,event=>
        optional('lyrics-message',()=>acceptLyrics(event))));
      if(lyricsListenerInstalled) {
        requestAttempts=0;requestAfter=0;
        if(current)optional('lyrics-request',()=>requestLyrics(true));
      }
    }
    if(needsConnected)connectedInstalled=optional('sender-connected-listener',()=>context.addEventListener(eventType.SENDER_CONNECTED,()=>
      optional('sender-connected',()=>{
        disconnected=false;syncTrack();requestAttempts=0;requestAfter=0;requestLyrics(true);
      })));
    if(needsDisconnected)disconnectedInstalled=optional('sender-disconnected-listener',()=>context.addEventListener(eventType.SENDER_DISCONNECTED,event=>
      optional('sender-disconnected',()=>{
        // No previous text survives a sender disconnect. Other connected senders can refresh it.
        const senders=typeof context.getSenders==='function'?context.getSenders():[];
        disconnected=!Array.isArray(senders)||!senders.some(s=>s.id!==event.senderId);
        clearLyrics();if(!disconnected)requestLyrics(true);
      })));
  }
  ensureLyricsHooks(true);
  function toggleLyrics() {
    if(!snapshot||snapshot.mode==='none') return;
    showLyrics=!showLyrics; renderPanel();
    if(snapshot.mode==='timed') syncTimed(); else if(snapshot.mode==='plain') renderPage();
    focusWithoutScroll(el('lyricsToggle'));
  }
  optional('lyrics-toggle',()=>{
    const toggle=el('lyricsToggle');
    if(toggle)toggle.addEventListener('click',toggleLyrics);
  });
  lyricsEnter=()=>!!snapshot&&snapshot.mode!=='none'&&
    (document.activeElement===el('lyricsToggle') ||
      (showLyrics&&snapshot.mode==='plain'&&document.activeElement===el('lyricsPlain')));
  function lyricsControl(key) {
    if(!snapshot||snapshot.mode==='none') return;
    const plain=el('lyricsPlain'), toggle=el('lyricsToggle');
    if(key==='Enter') {
      if(document.activeElement===plain) focusWithoutScroll(toggle);
      else if(document.activeElement===toggle) toggleLyrics();
      return;
    }
    if(key==='Up'||key==='Down') {
      if(showLyrics&&snapshot.mode==='plain') {
        if(document.activeElement===plain) {
          if(key==='Up'&&page===0) focusWithoutScroll(toggle);
          else {page+=key==='Up'?-1:1;renderPage();}
        } else if(key==='Down'&&document.activeElement===toggle) focusWithoutScroll(plain);
        else focusWithoutScroll(toggle);
      } else focusWithoutScroll(toggle);
    }
  }
  function refresh() {
    ensureLyricsHooks();
    syncTrack();
    if(!current) {
      write('state','Ожидание');write('time','0:00');write('duration','–:––');
      const progress=el('progress');if(progress)progress.style.width='0%';
      return;
    }
    const media=player.getMediaInformation();
    const raw=player.getCurrentTimeSec();
    const position=Number.isFinite(raw)?Math.max(0,raw):0;
    const total=player.getDurationSec()||media.duration, valid=Number.isFinite(total)&&total>0;
    write('state',({PLAYING:'Сейчас играет',PAUSED:'Пауза',BUFFERING:'Загрузка',IDLE:'Ожидание'})[player.getPlayerState()]||'Google Cast');
    write('time',clock(position)); write('duration',valid?clock(total):'–:––');
    const progress=el('progress');if(progress)progress.style.width=(valid?Math.min(100,position*100/total):0)+'%';
    requestLyrics();
    if(showLyrics) syncTimed();
  }

  let pendingSeek, issuingSeek=false, ownSeek;
  const waiting=[], nativeRecent=[];
  const SEEK_DELAY=150, SEEK_TOLERANCE=1.25;
  const seekEvent=caf.events&&caf.events.EventType&&caf.events.EventType.REQUEST_SEEK;
  let observeNative=false;
  function seekState() {
    const state=player.getPlayerState(), media=player.getMediaInformation();
    const position=player.getCurrentTimeSec(),duration=player.getDurationSec();
    return (state==='PLAYING'||state==='PAUSED')&&media&&
      (player.getCurrentSupportedMediaCommands()&cmd.SEEK)&&
      Number.isFinite(position)&&position>=0&&Number.isFinite(duration)&&duration>0
      ? {id:media.contentId,position,duration} : undefined;
  }
  const clip=(position,duration)=>Math.max(0,Math.min(Math.max(0,duration-.25),position));
  function seekBy(offset,id) {
    const s=seekState();
    if(!s||s.id!==id) {pendingSeek=undefined;return;}
    const {position,duration}=s,now=Date.now();
    const delayed=pendingSeek&&id&&pendingSeek.id===id&&pendingSeek.duration===duration&&
      now-pendingSeek.time<750&&Math.abs(position-pendingSeek.position)<.75&&Math.abs(position-pendingSeek.target)>=.75;
    const base=delayed?pendingSeek.target:position, target=clip(base+offset,duration);
    if(target===base||(offset>0&&target<base))return;
    try {
      issuingSeek=true; ownSeek={id,target,time:now};
      player.seek(target);
      pendingSeek={id,position,duration,target,time:now};
    } catch (_) { pendingSeek=undefined;ownSeek=undefined; }
    finally {issuingSeek=false;}
  }
  function directionFor(request,s) {
    const relative=request.relativeTime;
    if(Number.isFinite(relative)) return Math.abs(Math.abs(relative)-10)<=SEEK_TOLERANCE ? (relative<0?-10:10) : 0;
    const absolute=request.currentTime;
    if(!Number.isFinite(absolute))return 0;
    const delta=absolute-s.position;
    if(Math.abs(Math.abs(delta)-10)<=SEEK_TOLERANCE)return delta<0?-10:10;
    return 0;
  }
  function matchesNative(request,ticket) {
    const relative=request.relativeTime;
    if(Number.isFinite(relative))return Math.abs(relative-ticket.offset)<=SEEK_TOLERANCE;
    const absolute=request.currentTime;
    if(!Number.isFinite(absolute)) return false;
    const expected=Math.max(0,Math.min(ticket.duration,ticket.position+ticket.offset));
    return Math.abs(expected-ticket.position)>.25&&Math.abs(absolute-expected)<=SEEK_TOLERANCE;
  }
  function isPhoneSender(event,request) {
    const id=event.senderId||request.senderId;
    if(!id)return false;
    if(typeof context.getSenders!=='function')return true;
    const senders=context.getSenders();
    return !Array.isArray(senders)||senders.some(s=>s.id===id);
  }
  function nativeSeek(event) {
    const request=event.requestData, s=seekState(), now=Date.now();
    if(!request||!s||issuingSeek||isPhoneSender(event,request))return;
    if(ownSeek&&ownSeek.id===s.id&&now-ownSeek.time<SEEK_DELAY&&
        !Number.isFinite(request.relativeTime)&&Number.isFinite(request.currentTime)&&Math.abs(request.currentTime-ownSeek.target)<.25)return;
    const i=waiting.findIndex(t=>t.id===s.id&&now-t.time<=SEEK_DELAY&&matchesNative(request,t));
    if(i>=0) {
      const t=waiting.splice(i,1)[0];clearTimeout(t.timer);
      pendingSeek=undefined;
      return;
    }
    const offset=directionFor(request,s);
    if(offset) {
      while(nativeRecent.length&&now-nativeRecent[0].time>SEEK_DELAY)nativeRecent.shift();
      if(nativeRecent.length>=8)nativeRecent.shift();
      nativeRecent.push({id:s.id,offset,time:now});
    }
  }
  if(seekEvent&&typeof player.addEventListener==='function'&&typeof setTimeout==='function'&&typeof clearTimeout==='function') {
    observeNative=optional('native-seek-listener',()=>player.addEventListener(seekEvent,event=>
      optional('native-seek-event',()=>nativeSeek(event))));
  }
  function seekControl(offset) {
    const s=seekState();
    if(!s){pendingSeek=undefined;return;}
    if(!observeNative) {seekBy(offset,s.id);return;}
    const now=Date.now();
    const observed=nativeRecent.findIndex(n=>n.id===s.id&&n.offset===offset&&now-n.time<=SEEK_DELAY);
    if(observed>=0) {nativeRecent.splice(observed,1);pendingSeek=undefined;return;}
    // Observe native Cast SEEK without changing it. Only delay/cancel our own DOM
    // fallback, and only for one matching remote request on the current media.
    const ticket={...s,offset,time:now};
    ticket.timer=setTimeout(()=>{
      const i=waiting.indexOf(ticket);
      if(i<0)return;
      waiting.splice(i,1);seekBy(offset,s.id);
    },SEEK_DELAY);
    waiting.push(ticket);
  }
  controlKey=key=>optional('remote-control',()=>{
    if(key==='Left'||key==='Right')seekControl(key==='Left'?-10:10);
    else lyricsControl(key);
  });
  setInterval(()=>optional('refresh',refresh),400);
}
function boot(final=false) {
  if(bootAttempted)return;
  if(!window.cast||!window.cast.framework||!window.cast.framework.CastReceiverContext) {
    if(final) {bootAttempted=true;startupStage='SDK';startupFailure(new Error('SDK unavailable'));}
    return;
  }
  bootAttempted=true;
  try {start();}
  catch(error) {
    if(coreStarted)optional('post-start',()=>{throw error;});
    else startupFailure(error);
  }
}
// SDK script onload boots immediately; window load is a fallback only.
if(window.cast&&window.cast.framework&&window.cast.framework.CastReceiverContext)boot();
window.addEventListener('load',()=>boot(true),{once:true});
