'use strict';
const el = id => document.getElementById(id);
const clock = seconds => Math.floor(seconds/60) + ':' + String(Math.floor(seconds%60)).padStart(2,'0');
function start() {
  const caf = cast.framework;
  const context = caf.CastReceiverContext.getInstance();
  const player = context.getPlayerManager();
  const namespace = 'urn:x-cast:app.unmute.remote';
  const options = new caf.CastReceiverOptions();
  options.customNamespaces = { [namespace]: caf.system.MessageType.STRING };
  const cmd = caf.messages.Command;
  player.setSupportedMediaCommands(cmd.PAUSE | cmd.SEEK | cmd.QUEUE_NEXT | cmd.QUEUE_PREV, true);
  let current;
  function refresh() {
    const media = player.getMediaInformation();
    if (!media) return;
    if (media.contentId !== current) {
      current = media.contentId;
      const tags = media.metadata || {};
      el('title').textContent = tags.title || 'Unmute';
      el('artist').textContent = tags.artist || tags.albumName || '';
      const image = tags.images && tags.images[0];
      for (const id of ['art','haze']) {
        if (image && image.url) el(id).src = image.url;
        else el(id).removeAttribute('src');
      }
    }
    const position = Math.max(0,player.getCurrentTimeSec() || 0);
    const total = player.getDurationSec() || media.duration;
    const valid = isFinite(total) && total > 0;
    el('state').textContent = ({PLAYING:'Сейчас играет',PAUSED:'Пауза',BUFFERING:'Загрузка',IDLE:'Ожидание'})[player.getPlayerState()] || 'Google Cast';
    el('time').textContent = clock(position);
    el('duration').textContent = valid ? clock(total) : '–:––';
    el('progress').style.width = (valid ? Math.min(100,position*100/total) : 0) + '%';
  }
  document.addEventListener('keydown', event => {
    const key = event.key || '';
    const action = key === 'ArrowLeft' || event.keyCode === 37 ? 'previous'
      : key === 'ArrowRight' || event.keyCode === 39 ? 'next' : null;
    if (!action || event.repeat) return;
    event.preventDefault();
    context.sendCustomMessage(namespace, undefined, action);
  });
  context.start(options);
  setInterval(refresh, 400);
}
if (window.cast && cast.framework && window.navigator.userAgent.includes('CrKey')) start();
else if (window.cast && cast.framework && cast.framework.CastReceiverContext) {
  try { start(); } catch (_) { el('state').textContent = 'Unmute TV'; }
}
