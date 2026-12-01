'use strict';

window.createCloudShelfPlayer = function (video, dialog) {
  const element = (tag, className) => {
    const node = document.createElement(tag);
    if (className) node.className = className;
    return node;
  };
  const player = element('div', 'video-player');
  const surface = element('div', 'video-surface');
  surface.tabIndex = 0;
  surface.setAttribute('aria-label', 'Video playback');
  const feedback = element('output', 'video-feedback');
  surface.append(video, feedback);
  const controls = element('div', 'video-controls');
  const seekbar = element('input', 'video-seek');
  seekbar.type = 'range';
  seekbar.min = 0;
  seekbar.step = '0.1';
  seekbar.disabled = true;
  seekbar.setAttribute('aria-label', 'Seek');
  const timeline = element('div', 'video-timeline');
  const buffered = element('progress', 'video-buffered');
  buffered.setAttribute('aria-label', 'Buffered video');
  timeline.append(buffered, seekbar);
  const time = element('span', 'video-time');
  const volumeSlider = element('input', 'video-volume');
  volumeSlider.type = 'range';
  volumeSlider.min = 0;
  volumeSlider.max = 1;
  volumeSlider.step = '0.01';
  volumeSlider.setAttribute('aria-label', 'Volume');
  volumeSlider.oninput = () => volume(Number(volumeSlider.value));
  const speed = element('select');
  speed.setAttribute('aria-label', 'Playback speed');
  for (const rate of [0.25, 0.5, 0.75, 1, 1.25, 1.5, 1.75, 2]) {
    speed.add(new Option(rate + '×', rate, rate === 1, rate === 1));
  }
  speed.onchange = () => { video.playbackRate = Number(speed.value); };
  const hints = element('details', 'video-help');
  const summary = element('summary');
  summary.textContent = 'Keyboard and touch controls';
  const help = element('p');
  help.textContent = 'Space or K plays or pauses. Left and right seek 5s. J and L seek 10s. Up and down adjust volume. M mutes, F toggles fullscreen, and 0–9 jump through the video. On touch screens, double-tap the sides to skip 10s, swipe sideways to seek, or swipe vertically for brightness on the left and volume on the right.';
  hints.append(summary, help);

  function control(label, action) {
    const button = element('button');
    button.textContent = label;
    button.onclick = action;
    return button;
  }

  let feedbackTimer;
  function announce(message) {
    feedback.textContent = message;
    clearTimeout(feedbackTimer);
    feedbackTimer = setTimeout(() => { feedback.textContent = ''; }, 900);
  }

  function togglePlayback() {
    if (video.paused) video.play().catch(() => {});
    else video.pause();
  }

  function seek(position) {
    if (!Number.isFinite(video.duration) || video.duration <= 0) return;
    video.currentTime = Math.min(video.duration, Math.max(0, position));
  }

  function skip(seconds) {
    seek(video.currentTime + seconds);
    announce((seconds < 0 ? '−' : '+') + Math.abs(seconds) + 's');
  }

  function volume(level) {
    video.muted = false;
    video.volume = Math.min(1, Math.max(0, level));
    announce('Volume ' + Math.round(video.volume * 100) + '%');
  }

  async function fullscreen() {
    try {
      if (document.fullscreenElement) await document.exitFullscreen();
      else if (player.requestFullscreen) await player.requestFullscreen();
      else if (video.webkitEnterFullscreen) video.webkitEnterFullscreen();
    } catch { announce('Fullscreen unavailable'); }
  }

  const play = control('Play', togglePlayback);
  const centerPlay = control('Play video', togglePlayback);
  centerPlay.className = 'video-center-play';
  surface.append(centerPlay);
  const mute = control('Mute', () => { video.muted = !video.muted; });
  controls.append(play, control('−10s', () => skip(-10)), control('+10s', () => skip(10)), mute, volumeSlider, time);
  const settings = element('details', 'video-settings');
  const settingsLabel = element('summary');
  settingsLabel.textContent = 'Settings';
  const menu = element('div', 'video-menu');
  const captions = element('input');
  captions.type = 'file';
  captions.accept = '.vtt,text/vtt';
  captions.hidden = true;
  let captionUrl;
  let captionTrack;
  captions.onchange = () => {
    if (!captions.files[0]) return;
    const file = captions.files[0];
    if (file.size > 5 * 1024 ** 2) return announce('Choose a WebVTT file under 5 MB');
    captionTrack?.remove();
    if (captionUrl) URL.revokeObjectURL(captionUrl);
    captionUrl = URL.createObjectURL(new Blob([file], {type:'text/vtt'}));
    captionTrack = element('track');
    captionTrack.kind = 'subtitles';
    captionTrack.label = file.name;
    captionTrack.src = captionUrl;
    video.append(captionTrack);
    captionTrack.track.mode = 'showing';
    captions.value = '';
  };
  function toggleCaptions() {
    const tracks = Array.from(video.textTracks).filter(track => ['captions','subtitles'].includes(track.kind));
    if (!tracks.length) return captions.click();
    const showing = tracks.some(track => track.mode === 'showing');
    tracks.forEach((track, index) => { track.mode = !showing && index === 0 ? 'showing' : 'disabled'; });
  }
  const loop = control('Loop off', () => {
    video.loop = !video.loop;
    loop.textContent = video.loop ? 'Loop on' : 'Loop off';
    loop.setAttribute('aria-pressed', String(video.loop));
  });
  loop.setAttribute('aria-pressed', 'false');
  menu.append(speed, control('Load subtitles (.vtt)', () => captions.click()), loop);
  settings.append(settingsLabel, menu);
  const theater = control('Theater', () => {
    const wide = dialog.classList.toggle('video-theater');
    theater.setAttribute('aria-pressed', String(wide));
  });
  theater.setAttribute('aria-pressed', 'false');
  controls.append(control('Captions', toggleCaptions), settings, theater);
  if (document.pictureInPictureEnabled && video.requestPictureInPicture) {
    controls.append(control('Picture in picture', async () => {
      try {
        if (document.pictureInPictureElement === video) await document.exitPictureInPicture();
        else await video.requestPictureInPicture();
      } catch { announce('Picture in picture unavailable'); }
    }));
  }
  controls.append(control('Fullscreen', fullscreen));
  const overlay = element('div', 'video-overlay');
  overlay.append(timeline, controls);
  player.append(surface, overlay, hints, captions);
  player.onpointermove = () => {
    player.classList.remove('video-idle');
    clearTimeout(idleTimer);
    if (!video.paused) idleTimer = setTimeout(() => player.classList.add('video-idle'), 2400);
  };
  let idleTimer;
  seekbar.oninput = () => seek(Number(seekbar.value));

  function timeLabel(seconds) {
    const value = Math.floor(seconds || 0);
    const minutes = Math.floor(value / 60);
    return minutes + ':' + String(value % 60).padStart(2, '0');
  }

  function update() {
    const duration = Number.isFinite(video.duration) ? video.duration : 0;
    seekbar.disabled = !duration;
    seekbar.max = duration;
    seekbar.value = video.currentTime;
    seekbar.setAttribute('aria-valuetext', timeLabel(video.currentTime));
    buffered.max = duration || 1;
    buffered.value = video.buffered?.length ? video.buffered.end(video.buffered.length - 1) : 0;
    volumeSlider.value = video.muted ? 0 : video.volume;
    centerPlay.hidden = !video.paused;
    player.classList.toggle('video-playing', !video.paused);
    if (video.paused) player.classList.remove('video-idle');
    time.textContent = timeLabel(video.currentTime) + ' / ' + timeLabel(duration);
    play.textContent = video.paused ? 'Play' : 'Pause';
    mute.textContent = video.muted || !video.volume ? 'Unmute' : 'Mute';
  }

  for (const event of ['durationchange', 'timeupdate', 'play', 'pause', 'ended', 'volumechange', 'progress']) {
    video.addEventListener(event, update);
  }
  update();

  const listeners = new AbortController();
  const options = {signal:listeners.signal};
  let tapTimer;
  dialog.addEventListener('close', () => {
    listeners.abort();
    clearTimeout(tapTimer);
    clearTimeout(feedbackTimer);
    clearTimeout(idleTimer);
    dialog.classList.remove('video-theater');
    if (captionUrl) URL.revokeObjectURL(captionUrl);
  }, {once:true});

  dialog.addEventListener('keydown', event => {
    if (event.altKey || event.ctrlKey || event.metaKey || event.target.closest('input, select, textarea, summary')) return;
    const key = event.key.toLowerCase();
    if (key === ' ' && event.target.closest('button')) return;
    if (key === ' ' || key === 'k') togglePlayback();
    else if (key === 'arrowleft' || key === 'j') skip(key === 'j' ? -10 : -5);
    else if (key === 'arrowright' || key === 'l') skip(key === 'l' ? 10 : 5);
    else if (key === 'arrowup' || key === 'arrowdown') volume(video.volume + (key === 'arrowup' ? 0.05 : -0.05));
    else if (key === 'm') video.muted = !video.muted;
    else if (key === 'f') fullscreen();
    else if (key === 'c') toggleCaptions();
    else if (key === 't') theater.click();
    else if (/^[0-9]$/.test(key)) seek(video.duration * Number(key) / 10);
    else return;
    event.preventDefault();
  }, options);

  let gesture;
  let brightness = 1;
  let previousTap = 0;
  surface.addEventListener('pointerdown', event => {
    if (!event.isPrimary || event.button !== 0 || event.target.closest('button')) return;
    const bounds = surface.getBoundingClientRect();
    gesture = {id:event.pointerId, x:event.clientX, y:event.clientY,
      left:event.clientX < bounds.left + bounds.width / 2,
      time:video.currentTime, volume:video.volume, brightness};
    surface.setPointerCapture(event.pointerId);
  });
  surface.addEventListener('pointercancel', () => { gesture = null; });
  surface.addEventListener('pointerup', event => {
    if (!gesture || event.pointerId !== gesture.id) return;
    const start = gesture;
    gesture = null;
    const dx = event.clientX - start.x;
    const dy = start.y - event.clientY;
    if (event.pointerType === 'mouse') {
      if (Math.hypot(dx, dy) < 10) togglePlayback();
      return;
    }
    if (Math.hypot(dx, dy) >= 22) {
      clearTimeout(tapTimer);
      previousTap = 0;
      if (Math.abs(dx) > Math.abs(dy)) {
        const seconds = Math.round(dx / 4);
        seek(start.time + seconds);
        announce((seconds < 0 ? '−' : '+') + Math.abs(seconds) + 's');
      } else if (start.left) {
        brightness = Math.min(1.5, Math.max(0.25, start.brightness + dy / 200));
        video.style.filter = 'brightness(' + brightness + ')';
        announce('Brightness ' + Math.round(brightness * 100) + '%');
      } else volume(start.volume + dy / 200);
    } else if (performance.now() - previousTap < 310 && previousTap) {
      clearTimeout(tapTimer);
      previousTap = 0;
      skip(start.left ? -10 : 10);
    } else {
      previousTap = performance.now();
      tapTimer = setTimeout(() => { previousTap = 0; togglePlayback(); }, 310);
    }
  });
  surface.addEventListener('dblclick', event => {
    if (event.pointerType === 'mouse' || matchMedia('(pointer:fine)').matches) fullscreen();
  });
  return player;
};
