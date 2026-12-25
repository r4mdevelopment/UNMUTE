'use strict';
const el = id => document.getElementById(id);
const clock = seconds => Math.floor(seconds/60) + ':' + String(Math.floor(seconds%60)).padStart(2,'0');
const lyricsNS = 'urn:x-cast:app.unmute.lyrics';
const LYRIC_BYTES = 32768;
const DEFAULT_ACCENT='#92ffb5';

// Installed before CAF loads. Capture both phases of pressed buttons, so a held or
// duplicated physical key cannot scroll the page or fall through to a CAF listener.
const held = new Map();
let controlKey = () => {};
let repeatedControlKey = () => {};
let lyricsEnter = () => false;
let lyricsBack = () => false;
let enterCaptured = false, backCaptured = false;
let continueCapturedEnter = () => {};
function keyName(event) {
  const aliases = {ArrowLeft:'Left',ArrowRight:'Right',ArrowUp:'Up',ArrowDown:'Down',
    Left:'Left',Right:'Right',Up:'Up',Down:'Down',Enter:'Enter',Accept:'Enter',
    Escape:'Back',Esc:'Back',Back:'Back',BrowserBack:'Back',GoBack:'Back'};
  return aliases[event.key] || ({37:'Left',38:'Up',39:'Right',40:'Down',13:'Enter',23:'Enter',27:'Back',461:'Back'})[event.keyCode];
}
function consume(event) {
  event.preventDefault();
  if (event.stopImmediatePropagation) event.stopImmediatePropagation();
  if (event.stopPropagation) event.stopPropagation();
}
function handleKeyDown(event) {
  const key = keyName(event);
  if (!key) return;
  const now = Date.now(), previous = held.get(key);
  if(key==='Enter'&&enterCaptured&&(event.repeat||(previous!==undefined&&now-previous<220))) {
    // A skip may remove or disable the focused button before OK is released.
    // The remaining phases of that gesture must never escape to CAF playback.
    consume(event);held.set(key,now);continueCapturedEnter();return;
  }
  if(key==='Enter'&&!lyricsEnter()) {
    enterCaptured=false;held.delete(key);continueCapturedEnter=()=>{};return;
  }
  if(key==='Enter')continueCapturedEnter=()=>{};
  if(key==='Back'&&!lyricsBack()) {
    // Consume a duplicate/repeat of the same closing press, not another real Back.
    if(backCaptured&&(event.repeat||(previous!==undefined&&now-previous<220))) {consume(event);return;}
    backCaptured=false;held.delete(key);return;
  }
  if (key === 'Enter') enterCaptured = true;
  if (key === 'Back') backCaptured = true;
  consume(event);
  if (event.repeat) {repeatedControlKey(key);return;}
  // Some TVs omit keyup. Permit a later deliberate press, but reject adjacent
  // duplicate keydown events when the matching key is still held.
  if (previous !== undefined && now - previous < 220) {repeatedControlKey(key);return;}
  held.set(key, now);
  controlKey(key);
}
function handleKeyUp(event) {
  const key = keyName(event);
  if (!key || (key === 'Enter' && !enterCaptured && !lyricsEnter()) ||
      (key==='Back'&&!backCaptured&&!lyricsBack())) return;
  consume(event);
  held.delete(key);
  if (key === 'Enter') {if(enterCaptured)continueCapturedEnter();enterCaptured=false;continueCapturedEnter=()=>{};}
  if (key === 'Back') backCaptured = false;
}
function handleKeyPress(event) {
  const key = keyName(event);
  if (key && (key !== 'Enter' || enterCaptured || lyricsEnter()) &&
      (key!=='Back'||backCaptured||lyricsBack())) consume(event);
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
function decodeMessage(raw) {
  if(typeof raw!=='string'||raw.length>LYRIC_BYTES)return;
  const bytes=utf8Size(raw);
  if(bytes>LYRIC_BYTES)return;
  try {const value=JSON.parse(raw);if(value&&typeof value==='object'&&!Array.isArray(value))return {value,bytes,length:raw.length};}
  catch(_) {}
}
function themePayload(message) {
  const {value,bytes,length}=message;
  if(length>2048||bytes>4096||value.v!==1||value.type!=='theme'||Object.keys(value).length!==4||
      typeof value.contentId!=='string'||!value.contentId||value.contentId.length>1024||
      typeof value.accent!=='string'||value.accent.length!==7||!/^#[0-9a-f]{6}$/i.test(value.accent))return;
  return value.accent.toLowerCase();
}
function lyricsPayload(value, id) {
  if (!id || !value || value.v!==1 || value.type!=='lyrics' || value.contentId!==id) return;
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
    const chars=Array.from(input);
    let at=0;
    while (chars.length-at>28) {
      let end=at+28;
      while (end>at+12 && !/\s/.test(chars[end])) end--;
      if (end<=at+12) end=at+28;
      rows.push(chars.slice(at,end).join('').trimEnd());
      at=end;
      while (at<chars.length && /^\s$/.test(chars[at])) at++;
    }
    rows.push(chars.slice(at).join(''));
  }
  const pages=[];
  for (let i=0;i<rows.length;i+=6) pages.push(rows.slice(i,i+6).join('\n'));
  return pages;
}
function updateSeekFocus() {
  // Focus decoration is cosmetic, never a prerequisite for media metadata.
  try {
    const timeline=el('seekTarget'),body=document.body;
    if(body&&body.classList&&typeof body.classList.toggle==='function')
      body.classList.toggle('seek-focused',!!timeline&&document.activeElement===timeline);
  }catch(_){}
}
function focusWithoutScroll(element) {
  try {
    if(element&&typeof element.focus==='function') {
      try {element.focus({preventScroll:true});}catch(_){try{element.focus();}catch(_){}}
    }
  }catch(_){}
  updateSeekFocus();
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
function startupSignal(method,value) {
  try {
    const diagnostic=window.unmuteStartup;
    if(diagnostic&&typeof diagnostic[method]==='function')diagnostic[method](value);
  }catch(_){}
}
function startupFailureVisible() {
  try {
    const diagnostic=window.unmuteStartup;
    return !!(diagnostic&&typeof diagnostic.isFailure==='function'&&diagnostic.isFailure());
  }catch(_){return false;}
}
function startupFailure(error) {
  startupSignal('failed');
  const detail=startupStage+' / '+errorClass(error);
  write('state','Ошибка запуска Google Cast — '+detail);
  write('title','Не удалось подключиться');
  if(typeof console!=='undefined'&&console.error)console.error('Unmute TV startup '+detail);
}
function start() {
  startupStage='CONTEXT';startupSignal('stage',startupStage);
  const caf=window.cast.framework;
  const context=caf.CastReceiverContext.getInstance();
  const player=context.getPlayerManager();
  startupStage='OPTIONS';startupSignal('stage',startupStage);
  const namespace='urn:x-cast:app.unmute.remote';
  const options=new caf.CastReceiverOptions();
  options.customNamespaces={ [namespace]:caf.system.MessageType.STRING, [lyricsNS]:caf.system.MessageType.STRING };
  let current, snapshot, snapshotKey, pages=[], page=0, showLyrics=true;
  let appliedAccent=DEFAULT_ACCENT,themeSender;
  let fullOpen=false, fullRows=[], fullSelection=-1, fullRenderKey='', fullPlayingIndex=-2;
  let lastHeaderId='lyricsToggle';
  let rollingIndex, rollingPosition, rollingAt=0, rollingEffects=[], rollingGhost;
  const ROLL_MS=240, ROLL_EASING='cubic-bezier(0.4, 0, 0.2, 1)';
  const rollIds=['lyricsPrevious','lyricsCurrent','lyricsNext'];
  let requestAttempts=0, requestAfter=0, disconnected=false;
  let lyricsListenerInstalled=false, connectedInstalled=false, disconnectedInstalled=false;
  let hookAttempts=0, hooksAfter=0;
  let eventType;
  optional('system-event-type',()=>{eventType=caf.system.EventType;});
  // READY is best-effort: a synchronous READY while start() is on the stack
  // is handled by the post-start installation. No extension may stop the core.
  optional('ready-listener',()=>{
    if(eventType&&eventType.READY&&typeof context.addEventListener==='function') {
      context.addEventListener(eventType.READY,()=>{
        startupSignal('ready');
        if(coreStarted){hookAttempts=0;hooksAfter=0;optional('lyrics-hooks',()=>ensureLyricsHooks(true));}
      });
      startupSignal('readyExpected');
    }
  });
  startupStage='START';startupSignal('stage',startupStage);
  context.start(options);
  coreStarted=true;
  startupSignal('core');
  optional('startup-state',()=>write('state','Ожидание'));

  let cmd={};
  optional('media-command-enum',()=>{cmd=caf.messages&&caf.messages.Command||{};});
  optional('media-commands',()=>{
    const flags=[cmd.PAUSE,cmd.SEEK,cmd.QUEUE_NEXT,cmd.QUEUE_PREV];
    // Leave CAF's default commands intact if the optional enum is unavailable.
    if(flags.every(Number.isFinite)&&typeof player.setSupportedMediaCommands==='function')
      player.setSupportedMediaCommands(flags.reduce((mask,flag)=>mask|flag,0),true);
  });
  const activeId=()=>{
    const media=player.getMediaInformation();
    return player.getPlayerState()!=='IDLE' && media && typeof media.contentId==='string' &&
      media.contentId.length>0 && media.contentId.length<=1024 ? media.contentId : undefined;
  };
  function renderPlaybackState() {
    const state=player.getPlayerState();
    if(showLyrics&&snapshot&&snapshot.mode!=='none') {
      const label=fullOpen&&snapshot.mode==='timed'?'Полный текст':'Текст песни';
      const suffix=state==='PAUSED'?' — Пауза':(state==='BUFFERING'||state==='LOADING')?' — Загрузка':'';
      write('state',label+suffix);
    } else write('state',({PLAYING:'Сейчас играет',PAUSED:'Пауза',BUFFERING:'Загрузка',IDLE:'Ожидание'})[state]||'Google Cast');
  }
  function visibleHeaders() {
    return ['lyricsFullToggle','lyricsToggle'].map(el).filter(button=>button&&!button.hidden);
  }
  function focusHeader(button) {
    const headers=visibleHeaders();
    const target=headers.includes(button)?button:headers.find(b=>b.id===lastHeaderId)||headers[headers.length-1];
    if(target){lastHeaderId=target.id||'lyricsToggle';focusWithoutScroll(target);}
    else focusTimeline();
  }
  function focusTimeline() {focusWithoutScroll(el('seekTarget'));}
  const trackButtons=()=>[el('previousTrack'),el('nextTrack')];
  const trackFocused=()=>!!document.activeElement&&trackButtons().includes(document.activeElement);
  let lastTrackDirection=-1, lastKeySkip;
  function canSkip(direction) {
    if(!current||activeId()!==current||typeof player.sendLocalMediaRequest!=='function'||
        !caf.messages||typeof caf.messages.QueueUpdateRequestData!=='function'||
        typeof player.getCurrentSupportedMediaCommands!=='function')return false;
    const flag=direction<0?cmd.QUEUE_PREV:cmd.QUEUE_NEXT;
    return Number.isFinite(flag)&&!!(player.getCurrentSupportedMediaCommands()&flag);
  }
  function focusTracks(preferred=lastTrackDirection) {
    const buttons=trackButtons(),order=preferred<0?[0,1]:[1,0];
    const index=order.find(i=>buttons[i]&&canSkip(i?1:-1));
    if(index===undefined){focusTimeline();return;}
    lastTrackDirection=index?1:-1;
    focusWithoutScroll(buttons[index]);
  }
  function refreshTracks() {
    const active=document.activeElement,buttons=trackButtons();
    const wasFocused=!!active&&buttons.includes(active);
    buttons.forEach((button,i)=>{if(button)button.disabled=!canSkip(i?1:-1);});
    hidden('trackControls',!current);
    if(wasFocused&&active.disabled)focusTracks();
  }
  function skipTrack(direction,keyboard,event) {
    if(!canSkip(direction))return;
    const now=Date.now();
    // Some remotes also synthesize a click after the captured OK key. A
    // standalone assistive click still works; a real pointer click always works.
    if(!keyboard&&event&&event.detail===0&&lastKeySkip&&lastKeySkip.dir===direction&&now-lastKeySkip.at<300)return;
    if(keyboard){lastKeySkip={dir:direction,at:now};continueCapturedEnter=()=>{lastKeySkip.at=Date.now();};}
    clearRelativeSeek();
    const request=new caf.messages.QueueUpdateRequestData();
    request.jump=direction;
    // One local queue operation: CAF owns item IDs, repeat rules and status
    // delivery to all connected senders. Never send a second skip via phone.
    player.sendLocalMediaRequest(request);
  }
  function timelineFocused() {
    const target=el('seekTarget');
    return !trackFocused()&&(!snapshot||snapshot.mode==='none'||!!target&&document.activeElement===target);
  }
  function renderPanel() {
    const available=!!snapshot && snapshot.mode!=='none';
    const visible=available && showLyrics;
    const timed=visible&&snapshot.mode==='timed', fullVisible=timed&&fullOpen;
    if(!timed||fullVisible)resetRolling();
    hidden('lyricsToggle',!available);
    hidden('lyricsPanel',!visible);
    hidden('title',visible);hidden('artist',visible);
    hidden('lyricsTimed',!timed||fullVisible);
    hidden('lyricsPlain',!visible || snapshot.mode!=='plain');
    hidden('lyricsFullToggle',!timed);
    hidden('lyricsFullPanel',!fullVisible);
    hidden('lyricsHelp',!visible||(!fullVisible&&snapshot.mode!=='plain'));
    const fullToggle=el('lyricsFullToggle');
    if(fullToggle) {
      fullToggle.setAttribute('aria-expanded',String(!!fullVisible));
      write('lyricsFullLabel',fullVisible?'Свернуть':'Весь текст');
    }
    const main=el('player');
    if (main) main.classList.toggle('with-lyrics',visible);
    const toggle=el('lyricsToggle');
    if (toggle) {
      toggle.setAttribute('aria-pressed',String(visible));
      write('lyricsToggleLabel',visible?'Скрыть текст':'Текст');
    }
    if (!available) {
      const focused=document.activeElement;
      if ((focused===toggle || focused===el('lyricsPlain') || focused===el('lyricsFullToggle') ||
          focused===el('lyricsFullPanel')) && focused && focused.blur) focused.blur();
      write('lyricsPrevious','');write('lyricsCurrent','');write('lyricsNext','');
      write('lyricsPage',''); write('lyricsPageCounter',''); write('lyricsHelp','');
      if(!trackFocused())focusTimeline();
    } else {
      write('lyricsHelp',snapshot.mode==='plain'?'↓ / ↑ — страницы, OK — к кнопке':
        fullVisible?'↑ / ↓ — строка, OK — перейти, Назад — свернуть':'');
      const focused=document.activeElement;
      if(focused&&focused.hidden&&[toggle,fullToggle,el('lyricsPlain'),el('lyricsFullPanel')].includes(focused))focusHeader(toggle);
    }
    updateSeekFocus();
    renderPlaybackState();
  }
  function renderPage() {
    page=Math.max(0,Math.min(pages.length-1,page));
    write('lyricsPage',pages[page]||'');
    write('lyricsPageCounter',pages.length?(page+1)+' / '+pages.length:'');
  }
  function timedIndex(pos=player.getCurrentTimeSec()) {
    if(!snapshot||snapshot.mode!=='timed')return -1;
    if(!Number.isFinite(pos))return -1;
    const ms=Math.max(0,pos)*1000,lines=snapshot.lines;
    let lo=0,hi=lines.length;
    while(lo<hi) {
      const mid=(lo+hi)>>1;
      if(lines[mid].timeMs<=ms)lo=mid+1;else hi=mid;
    }
    return lo-1;
  }
  function emptyFullRows() {
    const rows=el('lyricsRows'),panel=el('lyricsFullPanel');
    if(rows)while(rows.firstChild)rows.removeChild(rows.firstChild);
    if(panel)panel.removeAttribute('aria-activedescendant');
    write('lyricsFullCounter','');fullRenderKey='';fullPlayingIndex=-2;
  }
  function resetFull() {
    fullOpen=false;fullRows=[];fullSelection=-1;emptyFullRows();
  }
  function renderFull(playingIndex=timedIndex()) {
    if(!fullOpen||!fullRows.length)return;
    const rows=el('lyricsRows'),panel=el('lyricsFullPanel');
    if(!rows||!panel)return;
    fullSelection=Math.max(0,Math.min(fullRows.length-1,fullSelection));
    const playing=playingIndex>=0?snapshot.lines[playingIndex]:undefined;
    const start=Math.max(0,Math.min(fullRows.length-5,fullSelection-2));
    const end=Math.min(fullRows.length,start+5);
    const key=[start,fullSelection].join(':');
    function styleRow(row,i) {
      const selected=i===fullSelection,isCurrent=fullRows[i]===playing;
      row.className='lyric-row'+(selected?' selected':'')+(isCurrent?' current':'');
      row.setAttribute('aria-selected',String(selected));
      if(isCurrent)row.setAttribute('aria-current','true');else row.removeAttribute('aria-current');
    }
    if(key===fullRenderKey) {
      // Retain row nodes so CSS softly changes the playing cue's color without
      // stealing the user's selected timestamp or moving the selected window.
      if(playingIndex!==fullPlayingIndex) {
        for(let i=0;i<rows.children.length;i++)styleRow(rows.children[i],start+i);
        fullPlayingIndex=playingIndex;
      }
      return;
    }
    emptyFullRows();
    fullRenderKey=key;fullPlayingIndex=playingIndex;
    for(let i=start;i<end;i++) {
      const line=fullRows[i];
      const row=document.createElement('div'), stamp=document.createElement('span'), text=document.createElement('span');
      row.id='lyric-row-'+i;
      row.setAttribute('role','option');styleRow(row,i);
      stamp.className='lyric-stamp';stamp.textContent=clock(line.timeMs/1000);
      text.className='lyric-line';text.textContent=line.text;
      row.appendChild(stamp);row.appendChild(text);rows.appendChild(row);
    }
    panel.setAttribute('aria-activedescendant','lyric-row-'+fullSelection);
    write('lyricsFullCounter',(fullSelection+1)+' / '+fullRows.length);
  }
  function removeRollingGhost(ghost=rollingGhost) {
    if(ghost&&ghost.parentNode)ghost.parentNode.removeChild(ghost);
    if(rollingGhost===ghost)rollingGhost=undefined;
  }
  function stopRollingEffects() {
    const effects=rollingEffects;rollingEffects=[];
    for(const animation of effects)try{animation.cancel();}catch(_){}
    removeRollingGhost();
  }
  function resetRolling() {
    stopRollingEffects();rollingIndex=undefined;rollingPosition=undefined;rollingAt=0;
  }
  function reducedMotion() {
    try{return typeof window.matchMedia==='function'&&window.matchMedia('(prefers-reduced-motion: reduce)').matches;}
    catch(_){return true;}
  }
  function measured(node) {
    const rect=node.getBoundingClientRect();
    if(![rect.top,rect.left,rect.width,rect.height].every(Number.isFinite)||rect.width<=0||rect.height<=0)throw new Error('Empty lyrics geometry');
    const style=typeof window.getComputedStyle==='function'?window.getComputedStyle(node):null;
    return {top:rect.top,left:rect.left,width:rect.width,height:rect.height,color:style&&style.color,
      opacity:style&&Number.isFinite(Number(style.opacity))?Number(style.opacity):1};
  }
  function runRoll(node,frames,ghost) {
    const animation=node.animate(frames,{duration:ROLL_MS,easing:ROLL_EASING,fill:'none'});
    rollingEffects.push(animation);
    animation.onfinish=()=>{
      const index=rollingEffects.indexOf(animation);
      if(index>=0)rollingEffects.splice(index,1);
      if(ghost)removeRollingGhost(ghost);
    };
  }
  function rollCompact(index,lines,position) {
    const now=Date.now(),elapsed=Math.max(0,now-rollingAt)/1000;
    const same=index===rollingIndex;
    const delta=position-rollingPosition;
    // As on Android, animate only the next natural cue, keyed by its index
    // (even duplicate text). A seek/jump or newly opened view snaps immediately.
    const natural=!same&&rollingIndex!==undefined&&index===rollingIndex+1&&
      Number.isFinite(delta)&&delta>=0&&delta<=Math.max(.9,elapsed+.6)&&player.getPlayerState()==='PLAYING';
    rollingPosition=position;rollingAt=now;
    if(same) {
      if((rollingEffects.length||rollingGhost)&&(reducedMotion()||player.getPlayerState()!=='PLAYING'))stopRollingEffects();
      return;
    }
    const panel=el('lyricsTimed'),nodes=rollIds.map(el);
    const canRoll=natural&&!reducedMotion()&&panel&&!panel.hidden&&
      typeof panel.getBoundingClientRect==='function'&&
      nodes.every(node=>node&&typeof node.animate==='function'&&typeof node.getBoundingClientRect==='function');
    let before,area,oldPast;
    if(canRoll)try {
      area=measured(panel);before=nodes.map(measured);oldPast=nodes[0].textContent;
    } catch(_){before=undefined;}
    stopRollingEffects();
    rollingIndex=index;
    // Keep an empty active cue empty; no protected text is retrieved or inferred.
    write('lyricsPrevious',index>0?lines[index-1].text:'');
    write('lyricsCurrent',index>=0?lines[index].text:'');
    write('lyricsNext',index+1<lines.length?lines[index+1].text:'');
    if(!before)return;
    try {
      const after=nodes.map(measured),pastOffset=before[1].top-after[0].top,
        activeOffset=before[2].top-after[1].top;
      // The arriving cue starts at its exact old preview position, including
      // wrapped-line geometry. Roles use identical font metrics, no scale.
      const move=(node,from,prior,target)=>runRoll(node,[
        {transform:'translateY('+from+'px)',color:prior.color||target.color,opacity:prior.opacity},
        {transform:'translateY(0px)',color:target.color,opacity:1}
      ]);
      if(oldPast) {
        const ghost=document.createElement('div');
        ghost.className='lyricsRollingGhost';ghost.textContent=oldPast;
        ghost.setAttribute('aria-hidden','true');
        Object.assign(ghost.style,{top:(before[0].top-area.top)+'px',left:(before[0].left-area.left)+'px',
          width:before[0].width+'px',height:before[0].height+'px'});
        panel.appendChild(ghost);rollingGhost=ghost;
        if(typeof ghost.animate==='function')runRoll(ghost,[
          {transform:'translateY(0px)',opacity:before[0].opacity,color:before[0].color||'rgba(255,255,255,.42)'},
          {transform:'translateY('+(-Math.max(before[0].height,Math.abs(pastOffset)))+'px)',opacity:0}
        ],ghost);
        else removeRollingGhost(ghost);
      }
      move(nodes[0],pastOffset,before[1],after[0]);
      move(nodes[1],activeOffset,before[2],after[1]);
      runRoll(nodes[2],[
        {transform:'translateY('+activeOffset+'px)',opacity:0},
        {transform:'translateY(0px)',opacity:1}
      ]);
    }catch(_){stopRollingEffects();}
  }
  function syncTimed() {
    if(!showLyrics||!snapshot||snapshot.mode!=='timed')return;
    const pos=player.getCurrentTimeSec(),i=timedIndex(pos);
    if(fullOpen){renderFull(i);return;}
    rollCompact(i,snapshot.lines,Number.isFinite(pos)?Math.max(0,pos):0);
  }
  function toggleFull() {
    if(!showLyrics||!snapshot||snapshot.mode!=='timed'||!fullRows.length)return;
    if(activeId()!==current){syncTrack();return;}
    const button=el('lyricsFullToggle'),panel=el('lyricsFullPanel');
    fullOpen=!fullOpen;
    if(fullOpen) {
      // Select the nearest nonblank cue at/before playback; before the first
      // timestamp select the first row. Later ticks update current, not selection.
      const pos=player.getCurrentTimeSec(),ms=Number.isFinite(pos)?Math.max(0,pos)*1000:0;
      fullSelection=0;
      while(fullSelection+1<fullRows.length&&fullRows[fullSelection+1].timeMs<=ms)fullSelection++;
      lastHeaderId='lyricsFullToggle';
      fullRenderKey='';renderPanel();renderFull();focusWithoutScroll(panel);
    } else {
      renderPanel();emptyFullRows();syncTimed();focusHeader(button);
    }
  }
  function clearLyrics() {
    snapshot=undefined; snapshotKey=undefined; pages=[]; page=0;resetFull();resetRolling();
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
      startupSignal('media');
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
    // A lyric callback can synchronize new artwork before the next refresh.
    // Hide an undecoded or failed cover here too, never animate a stale frame.
    optional('ambient-motion',refreshAmbient);
  }
  function setThemeAccent(accent,senderId) {
    if(accent!==appliedAccent) {
      const root=document.documentElement,style=root&&root.style;
      if(style&&typeof style.setProperty==='function') {
        const rgb=[1,3,5].map(i=>parseInt(accent.slice(i,i+2),16));
        const glint=accent===DEFAULT_ACCENT?'#e1ffed':'#'+rgb.map(c=>Math.round(c+(255-c)*.72).toString(16).padStart(2,'0')).join('');
        style.setProperty('--accent',accent);
        style.setProperty('--accent-rgb',rgb.join(','));
        style.setProperty('--accent-glint',glint);
        appliedAccent=accent;
      }
    }
    themeSender=typeof senderId==='string'&&senderId?senderId:undefined;
  }
  function acceptTheme(message,event) {
    const accent=themePayload(message);
    if(!accent||disconnected||message.value.contentId!==activeId())return;
    if(typeof event.senderId==='string'&&event.senderId) {
      // A nonempty sender list can reject an obsolete sender. Older CAF may
      // temporarily report an empty list or not expose lookup at all; the
      // authenticated namespace, disconnection state and exact ID still apply.
      try {
        const senders=typeof context.getSenders==='function'?context.getSenders():undefined;
        if(Array.isArray(senders)&&senders.length>0&&!senders.some(sender=>sender&&sender.id===event.senderId))return;
      }catch(_){}
    }
    // A theme is a UI-only message. It neither clears lyrics nor requests media.
    optional('theme-render',()=>setThemeAccent(accent,event.senderId));
  }
  function resetThemeIfSessionEnded() {
    if((appliedAccent===DEFAULT_ACCENT&&!themeSender)||current||typeof context.getSenders!=='function')return;
    const senders=context.getSenders();
    if(Array.isArray(senders)&&senders.length===0)setThemeAccent(DEFAULT_ACCENT);
  }
  function acceptLyrics(event) {
    const message=decodeMessage(event.data);
    if(!message)return;
    if(message.value.type==='theme'){acceptTheme(message,event);return;}
    if(message.value.type!=='lyrics')return;
    syncTrack();
    if(disconnected) return;
    const value=lyricsPayload(message.value,current);
    if(!value) return;
    const signature=JSON.stringify(value);
    if(signature===snapshotKey) return;
    const first=!snapshot||snapshot.mode==='none';
    const oldFull=fullOpen;
    resetFull();resetRolling();
    snapshot=value; snapshotKey=signature;
    pages=value.mode==='plain'?plainPages(value.text):[];
    fullRows=value.mode==='timed'?value.lines.filter(line=>!!line.text):[];
    page=0; renderPanel();
    if(oldFull&&value.mode!=='none'&&!trackFocused())focusHeader(el('lyricsToggle'));
    if (value.mode==='plain') {write('lyricsPrevious','');write('lyricsCurrent','');write('lyricsNext','');renderPage();}
    else if (value.mode==='timed') {write('lyricsPage','');write('lyricsPageCounter','');syncTimed();}
    if (value.mode!=='none' && first && !trackFocused()) focusHeader(el('lyricsToggle'));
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
        if(disconnected||(themeSender&&themeSender===event.senderId))optional('theme-reset',()=>setThemeAccent(DEFAULT_ACCENT));
        clearLyrics();if(!disconnected)requestLyrics(true);
      })));
  }
  optional('lyrics-hooks',()=>ensureLyricsHooks(true));
  function toggleLyrics() {
    if(!snapshot||snapshot.mode==='none') return;
    if(activeId()!==current){syncTrack();return;}
    showLyrics=!showLyrics;
    if(!showLyrics) {fullOpen=false;fullSelection=-1;emptyFullRows();}
    renderPanel();
    if(snapshot.mode==='timed') syncTimed(); else if(snapshot.mode==='plain') renderPage();
    focusHeader(el('lyricsToggle'));
  }
  optional('lyrics-toggle',()=>{
    const toggle=el('lyricsToggle');
    if(toggle)toggle.addEventListener('click',toggleLyrics);
    const fullToggle=el('lyricsFullToggle');
    if(fullToggle)fullToggle.addEventListener('click',toggleFull);
    if(typeof document.addEventListener==='function')document.addEventListener('focusin',()=>{
      const active=document.activeElement;
      if(visibleHeaders().includes(active))lastHeaderId=active.id;
      updateSeekFocus();
    });
  });
  optional('track-buttons',()=>trackButtons().forEach((button,i)=>{
    if(button)button.addEventListener('click',event=>optional('track-skip',()=>skipTrack(i?1:-1,false,event)));
  }));
  lyricsEnter=()=>trackFocused()||!!snapshot&&snapshot.mode!=='none'&&
    (document.activeElement===el('lyricsToggle') ||
      (showLyrics&&snapshot.mode==='plain'&&document.activeElement===el('lyricsPlain')) ||
      (showLyrics&&snapshot.mode==='timed'&&
        (document.activeElement===el('lyricsFullToggle')||(fullOpen&&document.activeElement===el('lyricsFullPanel')))));
  lyricsBack=()=>!!snapshot&&snapshot.mode==='timed'&&showLyrics&&fullOpen;
  function lyricsControl(key) {
    const horizontal=key==='Left'||key==='Right',offset=key==='Left'?-10:10;
    if(trackFocused()&&key!=='Back') {
      const currentButton=document.activeElement===el('previousTrack')?-1:1;
      if(horizontal){rememberNavigation(offset);focusTracks(key==='Left'?-1:1);}
      else if(key==='Up')focusTimeline();
      else if(key==='Enter')skipTrack(currentButton,true);
      return;
    }
    if(!snapshot||snapshot.mode==='none') {
      if(key==='Down')focusTracks();
      else {focusTimeline();if(horizontal&&timelineFocused())seekControl(offset);}
      return;
    }
    if(activeId()!==current){syncTrack();return;}
    const plain=el('lyricsPlain'),toggle=el('lyricsToggle'),fullToggle=el('lyricsFullToggle'),
      fullPanel=el('lyricsFullPanel'),focused=document.activeElement,headers=visibleHeaders();
    const headerIndex=headers.indexOf(focused);
    if(headerIndex>=0)lastHeaderId=focused.id||lastHeaderId;
    if(key==='Back') {
      if(fullOpen)toggleFull();
      return;
    }
    if(horizontal) {
      if(timelineFocused())seekControl(offset);
      else {
        // A horizontal button/panel navigation event must not become a media seek.
        rememberNavigation(offset);
        if(headerIndex>=0)focusHeader(headers[Math.max(0,Math.min(headers.length-1,headerIndex+(key==='Left'?-1:1)))]);
        else if(focused!==plain&&focused!==fullPanel)focusHeader();
      }
      return;
    }
    if(key==='Enter') {
      if(focused===plain)focusHeader(toggle);
      else if(focused===toggle)toggleLyrics();
      else if(showLyrics&&snapshot.mode==='timed'&&focused===fullToggle)toggleFull();
      else if(showLyrics&&fullOpen&&focused===fullPanel)seekSelectedLyric();
      return;
    }
    if(key!=='Up'&&key!=='Down')return;
    if(timelineFocused()) {
      if(key==='Up')focusHeader();
      else focusTracks();
      return;
    }
    if(headerIndex>=0) {
      if(key==='Down') {
        if(showLyrics&&snapshot.mode==='plain')focusWithoutScroll(plain);
        else if(showLyrics&&fullOpen&&focused===fullToggle)focusWithoutScroll(fullPanel);
        else focusTimeline();
      }
      return;
    }
    if(showLyrics&&snapshot.mode==='plain'&&focused===plain) {
      if(key==='Up'&&page===0)focusHeader(toggle);
      else if(key==='Down'&&page>=pages.length-1)focusTimeline();
      else {page+=key==='Up'?-1:1;renderPage();}
      return;
    }
    if(showLyrics&&fullOpen&&focused===fullPanel) {
      if(key==='Up'&&fullSelection===0)focusHeader(fullToggle);
      else if(key==='Down'&&fullSelection>=fullRows.length-1)focusTimeline();
      else {fullSelection=Math.max(0,Math.min(fullRows.length-1,fullSelection+(key==='Up'?-1:1)));renderFull();}
      return;
    }
    focusHeader();
  }
  function refreshAmbient() {
    const layer=el('ambientLayer'),haze=el('haze');
    if(!layer||!haze||!layer.classList||typeof layer.classList.toggle!=='function')return;
    const ready=!!current&&!disconnected&&haze.complete===true&&haze.naturalWidth>0;
    layer.classList.toggle('ambient-ready',ready);
    layer.classList.toggle('ambient-running',ready&&!document.hidden&&player.getPlayerState()==='PLAYING');
  }
  function refresh() {
    optional('lyrics-hooks',()=>ensureLyricsHooks());
    syncTrack();
    optional('track-availability',refreshTracks);
    optional('ambient-motion',refreshAmbient);
    if(!current) {
      optional('theme-session-end',resetThemeIfSessionEnded);
      if(!startupFailureVisible())write('state','Ожидание');
      write('time','0:00');write('duration','–:––');
      const progress=el('progress');if(progress)progress.style.width='0%';
      return;
    }
    const media=player.getMediaInformation();
    const raw=player.getCurrentTimeSec();
    const position=Number.isFinite(raw)?Math.max(0,raw):0;
    const total=player.getDurationSec()||media.duration, valid=Number.isFinite(total)&&total>0;
    renderPlaybackState();
    write('time',clock(position)); write('duration',valid?clock(total):'–:––');
    const progress=el('progress');if(progress)progress.style.width=(valid?Math.min(100,position*100/total):0)+'%';
    requestLyrics();
    if(showLyrics) syncTimed();
    ensureNavigationGuard();
  }

  let pendingSeek, issuingSeek=false, ownSeek;
  const waiting=[],nativeRecent=[],navigationRecent=[];
  let seekOrigins,navigationGuard=false,navigationGuardAttempted=false;
  optional('navigation-origin-map',()=>{
    if(typeof WeakMap==='function')seekOrigins=new WeakMap();
  });
  const SEEK_DELAY=150, SEEK_TOLERANCE=1.25;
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
  function clearRelativeSeek() {
    for(const ticket of waiting.splice(0))clearTimeout(ticket.timer);
    nativeRecent.length=0;pendingSeek=undefined;ownSeek=undefined;
  }
  function seekSelectedLyric() {
    const line=fullRows[fullSelection],s=seekState();
    if(!fullOpen||!line||!s||s.id!==current||activeId()!==current)return;
    const seconds=line.timeMs/1000;
    // Reject invalid/out-of-track timestamps; valid cues at the very end are
    // clipped just before completion so they cannot advance the queue.
    if(!Number.isFinite(seconds)||seconds<0||seconds>=s.duration)return;
    const target=clip(seconds,s.duration);
    // An explicit absolute seek supersedes pending relative DOM fallback even
    // if the selected cue is already at the current position.
    clearRelativeSeek();
    if(target===s.position)return;
    try {
      const now=Date.now();
      issuingSeek=true;ownSeek={id:s.id,target,time:now};
      resetRolling();
      player.seek(target); // CAF preserves PLAYING/PAUSED; never call play/skip.
      pendingSeek={id:s.id,position:s.position,duration:s.duration,target,time:now};
    } catch(_) {ownSeek=undefined;pendingSeek=undefined;}
    finally {issuingSeek=false;}
    syncTimed();
  }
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
      resetRolling();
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
  function ownSeekRequest(request,s,now) {
    return issuingSeek||(ownSeek&&ownSeek.id===s.id&&now-ownSeek.time<SEEK_DELAY&&
      !Number.isFinite(request.relativeTime)&&Number.isFinite(request.currentTime)&&Math.abs(request.currentTime-ownSeek.target)<.25);
  }
  function waitingTimeline(request,s,now) {
    return waiting.findIndex(t=>t.id===s.id&&now-t.time<=SEEK_DELAY&&matchesNative(request,t));
  }
  function rememberNavigation(offset) {
    ensureNavigationGuard();
    if(!navigationGuard)return;
    const s=seekState(),now=Date.now();
    if(!s)return;
    while(navigationRecent.length&&now-navigationRecent[0].time>SEEK_DELAY)navigationRecent.shift();
    if(navigationRecent.length>=8)navigationRecent.shift();
    navigationRecent.push({...s,offset,time:now});
  }
  function localSource(senderId) {
    // CAF reserves its local sender ID (default "local"). An absent or unknown
    // sender ID is never proof of a remote navigation gesture.
    if(senderId!==(options.localSenderId||'local'))return false;
    try {
      if(typeof context.getSenders!=='function')return true;
      const senders=context.getSenders();
      return Array.isArray(senders)&&!senders.some(sender=>sender.id===senderId);
    }catch(_){return false;}
  }
  function navigationMatch(request,s,now) {
    if(waitingTimeline(request,s,now)>=0)return -1;
    return navigationRecent.findIndex(t=>t.id===s.id&&Math.abs(now-t.time)<=SEEK_DELAY&&matchesNative(request,t));
  }
  function couldBeNavigation(request,s) {
    return matchesNative(request,{...s,offset:-10})||matchesNative(request,{...s,offset:10});
  }
  function blockNavigation(request,origin,s,now) {
    if(origin.state.id!==s.id)return false;
    if(origin.blocked)return true;
    if(origin.timeline||!localSource(origin.senderId)||ownSeekRequest(request,s,now))return false;
    const i=navigationMatch(request,origin.state,now);
    if(i<0)return false;
    navigationRecent.splice(i,1);origin.blocked=true;
    return true;
  }
  function observeNativeRequest(event,request,s,now) {
    resetRolling();
    if(isPhoneSender(event,request)||ownSeekRequest(request,s,now))return;
    const i=waitingTimeline(request,s,now);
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
  function nativeSeek(event) {
    const request=event.requestData,s=seekState(),now=Date.now();
    if(!request||typeof request!=='object'||!s||issuingSeek)return;
    if(!seekOrigins){observeNativeRequest(event,request,s,now);return;}
    const origin=seekOrigins.get(request)||{state:s,time:now};
    origin.senderId=event.senderId||request.senderId;origin.event=event;
    // A real timeline press awaiting CAF always wins over a nearby navigation
    // key. Mark it before observation removes the DOM fallback ticket.
    origin.timeline=origin.timeline||waitingTimeline(request,s,now)>=0;
    seekOrigins.set(request,origin);
    if(navigationGuard&&(origin.blocked||blockNavigation(request,origin,s,now)))return;
    if(navigationGuard&&!origin.timeline&&!timelineFocused()&&couldBeNavigation(request,s)&&
        (!origin.senderId||localSource(origin.senderId))) {
      // The native message may precede the DOM key. The interceptor handles
      // this bounded correlation; don't record it as a later timeline seek.
      origin.deferred=true;return;
    }
    observeNativeRequest(event,request,s,now);
  }
  function interceptSeek(request) {
    if(!request||typeof request!=='object')return request;
    const s=seekState(),now=Date.now();
    if(!s||ownSeekRequest(request,s,now))return request;
    const origin=seekOrigins.get(request)||{state:s,time:now,senderId:request.senderId};
    origin.timeline=origin.timeline||waitingTimeline(request,s,now)>=0;
    seekOrigins.set(request,origin);
    if(origin.timeline)return request;
    if(blockNavigation(request,origin,s,now))return null;
    // Known connected/other senders are authoritative. For unknown provenance,
    // a short wait permits REQUEST_SEEK to supply the identity; otherwise pass.
    if(origin.senderId&&!localSource(origin.senderId))return request;
    const candidate=navigationMatch(request,origin.state,now)>=0||
      (!timelineFocused()&&couldBeNavigation(request,origin.state));
    if(!candidate||typeof setTimeout!=='function')return request;
    return new Promise(resolve=>setTimeout(()=>{
      try {
        const live=seekState(),known=seekOrigins.get(request)||origin;
        if(live&&live.id===origin.state.id&&blockNavigation(request,known,live,Date.now())){resolve(null);return;}
      }catch(_){}
      resolve(request);
    },SEEK_DELAY));
  }
  optional('native-seek-listener',()=>{
    const seekEvent=caf.events&&caf.events.EventType&&caf.events.EventType.REQUEST_SEEK;
    if(seekEvent&&typeof player.addEventListener==='function'&&typeof setTimeout==='function'&&typeof clearTimeout==='function') {
      player.addEventListener(seekEvent,event=>optional('native-seek-event',()=>nativeSeek(event)));
      observeNative=true;
    }
  });
  function ensureNavigationGuard() {
    if(navigationGuardAttempted||!seekOrigins||!current)return;
    // The local navigation guard is only useful for a loaded, seekable item.
    // Do not register new optional CAF interceptors while the phone connects.
    optional('navigation-seek-interceptor',()=>{
      const active=seekState();
      if(!active||active.id!==current)return;
      navigationGuardAttempted=true;
      const seekMessage=caf.messages&&caf.messages.MessageType&&caf.messages.MessageType.SEEK;
      if(seekMessage&&typeof player.setMessageInterceptor==='function') {
        player.setMessageInterceptor(seekMessage,request=>{
          try{return interceptSeek(request);}catch(_){return request;}
        });
        navigationGuard=true;
      }
    });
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
  optional('initial-focus',focusTimeline);
  repeatedControlKey=key=>optional('navigation-repeat',()=>{
    if((key==='Left'||key==='Right')&&activeId()===current&&!timelineFocused())rememberNavigation(key==='Left'?-10:10);
  });
  controlKey=key=>optional('remote-control',()=>lyricsControl(key));
  // One scheduler: keep the original 400ms metadata/connection refresh, and
  // only sample compact timed text more often for accurate cue transitions.
  let refreshAfter=0;
  setInterval(()=>{
    const now=Date.now();
    if(now>=refreshAfter) {
      refreshAfter=now+400;optional('refresh',refresh);
    } else if(showLyrics&&!fullOpen&&snapshot&&snapshot.mode==='timed') {
      optional('timed-tick',()=>{
        if(activeId()!==current)syncTrack();else syncTimed();
      });
    }
  },100);
  startupSignal('setup');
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
// A window load event may occur while the replacement SDK fetch is pending.
// The independent loader alone decides whether that fetch has finished.
window.addEventListener('load',()=>boot(!window.unmuteStartup),{once:true});
startupSignal('receiverParsed');
