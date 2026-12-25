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
  let pendingSeek;
  document.addEventListener('keydown', event => {
    const key = event.key || '';
    const offset = key === 'ArrowLeft' || event.keyCode === 37 ? -10
      : key === 'ArrowRight' || event.keyCode === 39 ? 10 : 0;
    if (!offset) return;
    event.preventDefault();
    if (event.repeat) return;
    const state = player.getPlayerState();
    const media = player.getMediaInformation();
    if ((state !== 'PLAYING' && state !== 'PAUSED') || !media ||
        !(player.getCurrentSupportedMediaCommands() & cmd.SEEK)) {
      pendingSeek = undefined;
      return;
    }
    const position = player.getCurrentTimeSec();
    const duration = player.getDurationSec();
    if (!Number.isFinite(position) || position < 0 || !Number.isFinite(duration) || duration <= 0) {
      pendingSeek = undefined;
      return;
    }
    const now = Date.now();
    // Discrete presses can arrive before CAF updates its position. Only build on the
    // last target briefly, and only while the same item still reports the old time.
    const delayed = pendingSeek && media.contentId && pendingSeek.id === media.contentId &&
      pendingSeek.duration === duration && now - pendingSeek.time < 750 &&
      Math.abs(position - pendingSeek.position) < 0.75 && Math.abs(position - pendingSeek.target) >= 0.75;
    const base = delayed ? pendingSeek.target : position;
    // Do not jump to the exact end: CAF might treat it as a finished queue item.
    const end = Math.max(0, duration - 0.25);
    const target = Math.max(0, Math.min(end, base + offset));
    // A forward press near the end must not seek backward.
    if (target === base || (offset > 0 && target < base)) return;
    try {
      player.seek(target);
      pendingSeek = { id: media.contentId, position, duration, target, time: now };
    } catch (_) {
      // Playback may have changed state just before the seek.
      pendingSeek = undefined;
    }
  });
  context.start(options);
  setInterval(refresh, 400);
}
if (window.cast && cast.framework && window.navigator.userAgent.includes('CrKey')) start();
else if (window.cast && cast.framework && cast.framework.CastReceiverContext) {
  try { start(); } catch (_) { el('state').textContent = 'Unmute TV'; }
}
