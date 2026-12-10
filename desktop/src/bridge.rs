//! Ponte com a página: o `<video>` (+ hls.js), o teclado e os gestos do player mandam
//! eventos para o Rust por um único canal (`dioxus.send`). O que muda a cada frame (barra
//! de progresso, tempo, buffer, velocidade, OSD de volume) é atualizado aqui mesmo no DOM,
//! sem passar pelo Rust; o Rust só recebe o que muda o estado (play/pausa, faixas, fim…).

use std::cell::RefCell;
use std::collections::HashMap;

use dioxus::prelude::*;
use serde_json::Value;
use tokio::sync::oneshot;

use crate::player;

const SCRIPT: &str = r#"
const send = (m) => { try { dioxus.send(m); } catch (e) {} };
const $ = (id) => document.getElementById(id);
const V = () => $('player');
const W = () => $('playerWrap');
const isOpen = () => { const o = $('modalOverlay'); return !!(o && o.classList.contains('open')); };

let hls = null, gen = 0, total = 0, startAt = 0, started = false, errorRetries = 0;
let stallTimer = null, ctrlTimer = null, ctrlHidden = false, osdTimer = null, lastTime = 0, scrubbing = false;
let speed = { end: 0, time: 0, label: '' };
let cfg = { color: '#e8c84a', size: 1.65, pos: 88 };
let blobs = [];

const fmt = (t) => {
  t = Math.floor(t || 0); const h = Math.floor(t / 3600), m = Math.floor((t % 3600) / 60), s = t % 60;
  const p = (n) => String(n).padStart(2, '0');
  return h > 0 ? `${p(h)}:${p(m)}:${p(s)}` : `${m}:${p(s)}`;
};

// ── legendas: estilo + posição dos cues ─────────────────────────────────────
let cueStyle = null;
function applyCueLines(track) {
  const list = track && (track.activeCues || track.cues);
  if (!list) return;
  for (let i = 0; i < list.length; i++) { try { list[i].snapToLines = false; list[i].line = cfg.pos; } catch (e) {} }
}
function applyCue() {
  if (!cueStyle) { cueStyle = document.createElement('style'); document.head.appendChild(cueStyle); }
  cueStyle.textContent = `.player-wrap video::cue { background: transparent !important; color: ${cfg.color} !important;
    font-size: ${cfg.size}rem !important; font-weight: 500 !important;
    text-shadow: 0 2px 6px #000, 0 0 14px #000, 2px 2px 0 #000, -2px -2px 0 #000, 1px -1px 0 #000, -1px 1px 0 #000 !important; }`;
  const v = V(); if (!v) return;
  for (const t of Array.from(v.textTracks)) { if (t.cues) { for (let i = 0; i < t.cues.length; i++) { try { t.cues[i].snapToLines = false; t.cues[i].line = cfg.pos; } catch (e) {} } } }
}

// ── OSD (volume) ─────────────────────────────────────────────────────────────
function osd(text) {
  const el = $('playerOSD'); if (!el) return;
  el.textContent = text; el.classList.add('visible');
  clearTimeout(osdTimer); osdTimer = setTimeout(() => el.classList.remove('visible'), 1200);
}
function volOsd(v) { osd(v.muted || v.volume === 0 ? '🔇 Mudo' : `${v.volume < 0.5 ? '🔉' : '🔊'} ${Math.round(v.volume * 100)}%`); }
function setVolume(vol) {
  const v = V(); if (!v) return;
  v.volume = Math.max(0, Math.min(1, +vol.toFixed(2)));
  v.muted = v.volume === 0;
  const s = $('volSlider'); if (s) s.value = String(v.volume);
  send({ t: 'muted', v: v.muted });
  volOsd(v);
}

// ── controles: some em 3s com o vídeo tocando ────────────────────────────────
function setCtrl(hidden) { if (ctrlHidden !== hidden) { ctrlHidden = hidden; send({ t: 'ctrl', hidden }); } }
function showControls() {
  setCtrl(false);
  clearTimeout(ctrlTimer);
  ctrlTimer = setTimeout(() => { const v = V(); if (v && !v.paused && isOpen()) setCtrl(true); }, 3000);
}

// ── progresso / buffer / velocidade (direto no DOM) ──────────────────────────
function ahead(v) {
  for (let i = 0; i < v.buffered.length; i++) {
    if (v.buffered.start(i) <= v.currentTime + 0.5 && v.buffered.end(i) > v.currentTime) return [v.buffered.end(i) - v.currentTime, v.buffered.end(i)];
  }
  return [0, 0];
}
function updateBuffer(v) {
  const dot = $('playerBufInfo'), bar = $('progBuffered');
  if (!v.duration || !v.buffered.length) { if (dot) dot.className = 'player-buf-dot'; if (bar) bar.style.transform = 'scaleX(0)'; return; }
  const [sec, end] = ahead(v);
  if (dot) dot.className = 'player-buf-dot' + (sec >= 2 ? ' buf-green' : sec >= 1 ? ' buf-yellow' : ' buf-red');
  if (bar) bar.style.transform = `scaleX(${end / v.duration})`;
}
function updateSpeed(v) {
  const el = $('playerDlSpeed'); if (!el) return;
  const sec = v.duration ? ahead(v)[0] : 0;
  const aheadText = sec > 0 ? ` · ${sec.toFixed(1)}s` : '';
  if (!total || !v.duration || !v.buffered.length) { el.textContent = (speed.label + aheadText).replace(/^ · /, ''); return; }
  const last = v.buffered.end(v.buffered.length - 1), now = Date.now();
  if (speed.time > 0) {
    const dt = (now - speed.time) / 1000, db = last - speed.end;
    if (dt > 0 && db > 0) {
      const bps = (total / v.duration) * (db / dt), mbs = bps / (1024 * 1024);
      speed.label = mbs >= 1 ? `${mbs.toFixed(1)} MB/s` : `${(bps / 1024).toFixed(0)} KB/s`;
    }
  }
  el.textContent = (speed.label + aheadText).replace(/^ · /, '');
  speed.end = last; speed.time = now;
}
function resetUi() {
  const p = $('progPlayed'), b = $('progBuffered'), s = $('playerSeek'), t = $('playerTime'), d = $('playerDlSpeed');
  if (p) p.style.transform = 'scaleX(0)'; if (b) b.style.transform = 'scaleX(0)';
  if (s) s.value = '0'; if (t) t.textContent = '0:00 / 0:00'; if (d) d.textContent = '';
  speed = { end: 0, time: 0, label: '' };
}

// ── faixas (hls.js e nativas) ────────────────────────────────────────────────
function sendSubs() {
  if (!hls) return;
  send({ t: 'subs', g: gen, tracks: (hls.subtitleTracks || []).map((t) => ({ lang: t.lang || '', name: t.name || '' })) });
}
// Versões: um master pode ter vários vídeos (legendado, dublado...), cada um com o próprio
// grupo de áudio (AUDIO="..."). Lista as faixas de todas as versões; escolher uma de outra
// versão troca o vídeo junto e o fixa (o ABR não pode pular de versão sozinho).
let audioSwitching = false; // troca de versão em andamento: não manda a lista intermediária
function hasVersions() { return !!hls && new Set((hls.allAudioTracks || []).map((t) => t.groupId)).size > 1; }
function levelForGroup(g) { return (hls.levels || []).findIndex((l) => (l.audioGroups || []).includes(g)); }
function curAudio() { return hls ? (hls.audioTracks || [])[hls.audioTrack] || null : null; }
function selectHlsAudio(t) {
  if (!hasVersions()) { const i = (hls.audioTracks || []).indexOf(t); if (i >= 0 && hls.audioTrack !== i) hls.audioTrack = i; return; }
  const l = levelForGroup(t.groupId);
  // ao mudar de grupo o hls.js pega sozinho a faixa do idioma anterior (logo após
  // AUDIO_TRACKS_UPDATED, que dispara dentro do setAudioOption): reaplica a pedida
  if (!curAudio() || curAudio().groupId !== t.groupId) {
    audioSwitching = true;
    const h = hls;
    h.once(Hls.Events.AUDIO_TRACKS_UPDATED, () => queueMicrotask(() => {
      if (h !== hls) return;
      audioSwitching = false;
      const i = (h.audioTracks || []).indexOf(t); if (i >= 0 && h.audioTrack !== i) h.audioTrack = i;
      sendAudios();
    }));
  }
  hls.setAudioOption(t);
  if (l >= 0 && hls.currentLevel !== l) hls.currentLevel = l;
}
function startOnMainVersion() {
  if (!hasVersions()) return;
  const t = hls.allAudioTracks[0], l = levelForGroup(t.groupId);
  if (l < 0) return;
  hls.startLevel = l; hls.loadLevel = l; hls.setAudioOption(t);
}
function sendAudios() {
  const v = V();
  if (hls && audioSwitching) return;
  if (hls) {
    const cur = curAudio();
    send({ t: 'audios', g: gen, tracks: (hls.allAudioTracks || []).map((t) => ({ lang: t.lang || '', name: t.name || '', active: t === cur })) });
  } else if (v && v.audioTracks) {
    send({ t: 'audios', g: gen, tracks: Array.from(v.audioTracks).map((t) => ({ lang: t.language || '', name: t.label || '', active: t.enabled })) });
  }
}
function sendLevels() {
  if (!hls) return;
  send({ t: 'levels', g: gen, auto: hls.autoLevelEnabled, current: hls.currentLevel,
    levels: (hls.levels || []).map((l, i) => ({ index: i, label: l.height ? `${l.height}p` : `Faixa ${i + 1}`, l }))
      // com versões, a qualidade só lista os vídeos da versão que está tocando
      .filter((x) => !hasVersions() || !curAudio() || (x.l.audioGroups || []).includes(curAudio().groupId))
      .map(({ index, label }) => ({ index, label })) });
}

function hook() {
  const v = V(); if (!v || v.__hooked) return v;
  v.__hooked = true;
  v.addEventListener('timeupdate', () => {
    if (!v.duration) return;
    if (!started && !v.paused && v.currentTime > startAt + 0.15) { started = true; send({ t: 'started', g: gen }); }
    if (!scrubbing) {
      const r = v.currentTime / v.duration;
      const p = $('progPlayed'); if (p) p.style.transform = `scaleX(${r})`;
      const s = $('playerSeek'); if (s) s.value = String(Math.floor(r * 1000));
      const t = $('playerTime'); if (t) t.textContent = `${fmt(v.currentTime)} / ${fmt(v.duration)}`;
    }
    updateBuffer(v); updateSpeed(v);
    const now = performance.now();
    if (now - lastTime >= 1000) { lastTime = now; send({ t: 'time', g: gen, pos: v.currentTime, dur: v.duration, playing: !v.paused }); }
  });
  v.addEventListener('progress', () => { updateBuffer(v); updateSpeed(v); });
  v.addEventListener('waiting', () => {
    send({ t: 'loader', v: true });
    clearTimeout(stallTimer);
    // travou com o buffer vazio → um "seek" no mesmo ponto força um novo pedido
    stallTimer = setTimeout(() => {
      if (v.paused) return;
      const b = v.buffered, drained = !b.length || b.end(b.length - 1) < v.currentTime + 1;
      if (drained && v.readyState < 3) v.currentTime = v.currentTime;
    }, 2000);
  });
  v.addEventListener('stalled', () => send({ t: 'loader', v: true }));
  v.addEventListener('playing', () => { clearTimeout(stallTimer); errorRetries = 0; send({ t: 'loader', v: false }); });
  v.addEventListener('canplay', () => send({ t: 'loader', v: false }));
  v.addEventListener('seeked', () => { send({ t: 'loader', v: false }); send({ t: 'time', g: gen, pos: v.currentTime, dur: v.duration || 0, playing: !v.paused }); });
  v.addEventListener('play', () => send({ t: 'play', g: gen, pos: v.currentTime, dur: v.duration || 0 }));
  v.addEventListener('pause', () => { send({ t: 'pause', g: gen, pos: v.currentTime, dur: v.duration || 0 }); setCtrl(false); });
  v.addEventListener('ended', () => send({ t: 'ended', g: gen, dur: v.duration || 0 }));
  v.addEventListener('loadedmetadata', () => { if (!hls) sendAudios(); send({ t: 'time', g: gen, pos: v.currentTime, dur: v.duration || 0, playing: !v.paused }); });
  v.addEventListener('error', () => {
    // retry curto em erro de mídia (máx. 2), no mesmo endereço
    if (hls || !v.currentSrc || errorRetries >= 2) return;
    errorRetries++;
    const pos = v.currentTime, src = v.currentSrc, g = gen;
    setTimeout(() => {
      if (g !== gen) return;
      v.src = src;
      v.addEventListener('loadedmetadata', () => { if (pos > 0) v.currentTime = pos; v.play().catch(() => {}); }, { once: true });
    }, 800 * errorRetries);
  });
  v.textTracks.addEventListener('addtrack', (e) => {
    const t = e.track; if (!t) return;
    t.addEventListener('cuechange', () => applyCueLines(t));
  });
  // barra de seek: arrastar mostra o tempo; soltar pula
  const seek = $('playerSeek');
  if (seek) {
    seek.addEventListener('pointerdown', () => { scrubbing = true; });
    seek.addEventListener('input', () => {
      const r = Number(seek.value) / 1000;
      const p = $('progPlayed'); if (p) p.style.transform = `scaleX(${r})`;
      const t = $('playerTime'); if (v.duration && t) t.textContent = `${fmt(r * v.duration)} / ${fmt(v.duration)}`;
    });
    seek.addEventListener('change', () => { scrubbing = false; if (v.duration) v.currentTime = (Number(seek.value) / 1000) * v.duration; });
  }
  const vol = $('volSlider');
  if (vol) vol.addEventListener('input', () => { v.volume = parseFloat(vol.value); v.muted = v.volume === 0; send({ t: 'muted', v: v.muted }); });
  return v;
}

function destroyHls() { audioSwitching = false; if (hls) { try { hls.destroy(); } catch (e) {} hls = null; } }
function clearTracks(v) {
  for (const t of Array.from(v.textTracks)) t.mode = 'disabled';
  for (const el of Array.from(v.querySelectorAll('track'))) el.remove();
  for (const b of blobs) URL.revokeObjectURL(b);
  blobs = [];
}

// legenda externa (sidecar): baixa pelo proxy e vira blob (mesma origem, sem CORS no <track>)
async function addSidecar(g, subs, wanted) {
  const v = V(); if (!v) return;
  for (const s of subs) {
    try {
      const r = await fetch(s.url);
      if (!r.ok || g !== gen) continue;
      let text = await r.text();
      if (!/^\uFEFF?WEBVTT/.test(text)) text = 'WEBVTT\n\n' + text.replace(/\r/g, '').replace(/(\d\d:\d\d:\d\d),(\d\d\d)/g, '$1.$2');
      const url = URL.createObjectURL(new Blob([text], { type: 'text/vtt' }));
      blobs.push(url);
      const el = document.createElement('track');
      el.kind = 'subtitles'; el.label = s.label; el.srclang = s.lang; el.src = url;
      el.addEventListener('load', function () { applyCueLines(this.track); });
      v.appendChild(el);
      el.track.mode = wanted === s.lang ? 'showing' : 'disabled';
    } catch (e) {}
  }
}

const HLS_CFG = {
  subtitleDisplay: false, maxBufferLength: 30, maxMaxBufferLength: 120, maxBufferSize: 40 * 1024 * 1024, backBufferLength: 10,
  highBufferWatchdogPeriod: 2, fragLoadingTimeOut: 60000, fragLoadingMaxRetry: 6, fragLoadingRetryDelay: 500,
  fragLoadingMaxRetryTimeout: 8000, levelLoadingTimeOut: 20000, levelLoadingMaxRetry: 4, manifestLoadingTimeOut: 20000, manifestLoadingMaxRetry: 4,
};

window.__v = {
  load(o) {
    const v = hook(); if (!v) return;
    destroyHls(); v.pause(); clearTracks(v);
    gen = o.g; total = o.total || 0; startAt = o.start > 5 ? o.start : 0; started = false; errorRetries = 0;
    resetUi();
    if (o.kind === 'hls' && window.Hls && Hls.isSupported()) {
      const h = new Hls(Object.assign({}, HLS_CFG, { startPosition: startAt > 0 ? startAt : -1 }));
      hls = h;
      h.on(Hls.Events.AUDIO_TRACKS_UPDATED, sendAudios);
      h.on(Hls.Events.AUDIO_TRACK_SWITCHED, sendAudios);
      h.on(Hls.Events.SUBTITLE_TRACKS_UPDATED, sendSubs);
      h.on(Hls.Events.MANIFEST_PARSED, () => { startOnMainVersion(); sendLevels(); v.play().catch(() => {}); });
      h.on(Hls.Events.LEVEL_SWITCHED, sendLevels);
      h.on(Hls.Events.ERROR, (_e, d) => {
        if (!d.fatal) return;
        if (d.type === Hls.ErrorTypes.NETWORK_ERROR) h.startLoad();
        else if (d.type === Hls.ErrorTypes.MEDIA_ERROR) h.recoverMediaError();
        else send({ t: 'fatal', g: gen });
      });
      h.loadSource(o.url);
      h.attachMedia(v);
    } else {
      v.src = o.url;
      if (startAt > 0) {
        const resume = () => { v.currentTime = startAt; v.play().catch(() => {}); };
        if (v.readyState >= 1) resume(); else v.addEventListener('loadedmetadata', resume, { once: true });
      } else {
        v.play().catch(() => {});
      }
    }
    if (o.subs && o.subs.length) addSidecar(gen, o.subs, o.sub);
    showControls();
  },
  total(g, n) { if (g === gen) total = n; },
  stop() {
    const v = V(); if (!v) return;
    gen++; destroyHls(); v.pause(); v.removeAttribute('src'); clearTracks(v); v.load();
    clearTimeout(stallTimer); clearTimeout(ctrlTimer); ctrlHidden = false; resetUi();
  },
  sub(lang) {
    const v = V(); if (!v) return;
    if (hls && !v.querySelector('track')) {
      if (lang === 'off') { hls.subtitleDisplay = false; hls.subtitleTrack = -1; for (const t of Array.from(v.textTracks)) t.mode = 'disabled'; }
      else { hls.subtitleDisplay = true; hls.subtitleTrack = (hls.subtitleTracks || []).findIndex((t) => t.lang === lang); }
    } else {
      for (const t of Array.from(v.textTracks)) t.mode = lang !== 'off' && t.language === lang ? 'showing' : 'disabled';
    }
  },
  audio(i) {
    const v = V(); if (!v) return;
    if (hls) { const t = (hls.allAudioTracks || [])[i]; if (t) selectHlsAudio(t); }
    else if (v.audioTracks) { Array.from(v.audioTracks).forEach((t, k) => { t.enabled = k === i; }); sendAudios(); }
  },
  level(i) { if (hls) { hls.currentLevel = i; sendLevels(); } },
  cue(color, size, pos) { cfg = { color, size, pos }; applyCue(); },
  play() { const v = V(); if (v) v.play().catch(() => {}); },
  pause() { const v = V(); if (v) v.pause(); },
  toggle() { const v = V(); if (!v) return; if (v.paused) v.play().catch(() => {}); else v.pause(); showControls(); },
  seek(s) { const v = V(); if (v && isFinite(s)) v.currentTime = Math.max(0, s); },
  seekBy(d) { const v = V(); if (v) { v.currentTime = Math.max(0, Math.min(v.duration || 0, v.currentTime + d)); showControls(); } },
  volume(x) { setVolume(x); },
  mute() { const v = V(); if (!v) return; v.muted = !v.muted; send({ t: 'muted', v: v.muted }); },
  show() { showControls(); },
  lock(on) { document.documentElement.style.overflow = on ? 'hidden' : ''; },
  probe(id, url) {
    const v = document.createElement('video');
    let done = false;
    const finish = (d) => { if (done) return; done = true; v.removeAttribute('src'); v.load(); send({ t: 'probe', id, dur: d }); };
    const timer = setTimeout(() => finish(null), 8000);
    v.preload = 'metadata'; v.muted = true;
    v.onloadedmetadata = () => { clearTimeout(timer); finish(isFinite(v.duration) && v.duration > 0 ? v.duration : null); };
    v.onerror = () => { clearTimeout(timer); finish(null); };
    v.src = url;
  },
  focus(id, select) { requestAnimationFrame(() => { const el = $(id); if (el) { el.focus(); if (select) el.select(); } }); },
  scrollRow(id, dir) { const el = $(id); if (el) el.scrollBy({ left: dir * el.clientWidth * 0.8, behavior: 'smooth' }); },
};

// ── gestos no player ─────────────────────────────────────────────────────────
const EXCLUDE = '.player-controls, .player-close-btn, .player-fit-btn, .player-top-btns, .player-placeholder, .sub-wrap, .pbtn, .ep-end, .mobile-center-ctrl';
document.addEventListener('mousemove', (e) => { if (isOpen() && e.target.closest && e.target.closest('#playerWrap')) showControls(); }, true);
document.addEventListener('click', (e) => {
  const w = W(); if (!isOpen() || !w || !e.target.closest || !e.target.closest('#playerWrap')) return;
  if (w.dataset.menu === '1') { if (!e.target.closest('.sub-wrap')) send({ t: 'closemenus' }); return; }
  if (e.target.closest(EXCLUDE)) return;
  if (w.dataset.block === '1') return;
  __v.toggle();
});
document.addEventListener('dblclick', (e) => {
  const w = W(); if (!isOpen() || !w || !e.target.closest || !e.target.closest('#playerWrap')) return;
  if (e.target.closest(EXCLUDE) || w.dataset.end === '1') return;
  send({ t: 'fs_toggle' });
});
document.addEventListener('wheel', (e) => {
  const w = W(); if (!isOpen() || !w || !e.target.closest || !e.target.closest('#playerWrap') || e.target.closest(EXCLUDE)) return;
  e.preventDefault();
  const v = V(); if (v) setVolume(v.volume + (e.deltaY < 0 ? 0.1 : -0.1));
}, { passive: false });

// ── teclado ──────────────────────────────────────────────────────────────────
document.addEventListener('keydown', (e) => {
  const typing = /^(INPUT|TEXTAREA|SELECT)$/.test(e.target.tagName) && e.target.type !== 'range';
  if (e.key === 'F5' || (e.ctrlKey && (e.key === 'r' || e.key === 'R'))) { e.preventDefault(); send({ t: 'key', key: 'refresh' }); return; }
  if ((e.ctrlKey && (e.key === 'p' || e.key === 'P' || e.key === 'f' || e.key === 'F')) || e.key === 'F3') { e.preventDefault(); }
  if (e.key === 'Escape') { if (typing) e.target.blur(); e.preventDefault(); send({ t: 'key', key: 'back' }); return; }
  if (e.altKey && e.key === 'ArrowLeft') { e.preventDefault(); send({ t: 'key', key: 'back' }); return; }
  if (typing) return;
  if (!isOpen()) return;
  const v = V(); if (!v) return;
  if (e.key === ' ' || e.key === 'k' || e.key === 'K' || e.key === 'MediaPlayPause') { e.preventDefault(); if (W().dataset.block !== '1') __v.toggle(); return; }
  if (e.key === 'f' || e.key === 'F' || e.key === 'F11') { e.preventDefault(); send({ t: 'fs_toggle' }); return; }
  if (e.key === 'm' || e.key === 'M') { __v.mute(); volOsd(v); return; }
  if (e.key === 'ArrowLeft') { e.preventDefault(); __v.seekBy(-10); osd('-10s'); return; }
  if (e.key === 'ArrowRight') { e.preventDefault(); __v.seekBy(10); osd('+10s'); return; }
  if (e.key === 'ArrowUp') { e.preventDefault(); setVolume(v.volume + 0.1); showControls(); return; }
  if (e.key === 'ArrowDown') { e.preventDefault(); setVolume(v.volume - 0.1); showControls(); return; }
}, true);
document.addEventListener('mouseup', (e) => { if (e.button === 3) { e.preventDefault(); send({ t: 'key', key: 'back' }); } });
document.addEventListener('contextmenu', (e) => { if (!/^(INPUT|TEXTAREA)$/.test(e.target.tagName)) e.preventDefault(); });

// fileira do Continuar Assistindo: a roda do mouse rola para o lado
document.addEventListener('wheel', (e) => {
  const el = e.target.closest && e.target.closest('.cw-row');
  if (!el || e.shiftKey || Math.abs(e.deltaX) > Math.abs(e.deltaY)) return;
  const max = el.scrollWidth - el.clientWidth;
  if (max <= 0) return;
  if ((e.deltaY > 0 && el.scrollLeft >= max - 1) || (e.deltaY < 0 && el.scrollLeft <= 0)) return;
  e.preventDefault();
  el.scrollLeft += e.deltaY;
}, { passive: false });

// cards: zoom "para dentro" nas bordas (como na Netflix)
document.addEventListener('mouseover', (e) => {
  const card = e.target.closest && e.target.closest('.card');
  if (!card || card.__origin) return;
  card.__origin = true;
  setTimeout(() => { card.__origin = false; }, 400);
  const r = card.getBoundingClientRect(), m = r.width * 0.3;
  card.style.transformOrigin = r.left < m ? 'left center' : r.right > window.innerWidth - m ? 'right center' : '';
});

window.addEventListener('online', () => send({ t: 'online' }));
document.addEventListener('visibilitychange', () => send({ t: 'visible', v: !document.hidden }));
send({ t: 'ready' });
await new Promise(() => {});
"#;

/// Liga a ponte (uma vez, na raiz do app) e trata os eventos para sempre.
pub fn start() {
    spawn_forever(async {
        let mut eval = document::eval(SCRIPT);
        while let Ok(msg) = eval.recv::<Value>().await {
            handle(&msg);
        }
    });
}

fn handle(msg: &Value) {
    let kind = msg.get("t").and_then(Value::as_str).unwrap_or("");
    match kind {
        "key" => match msg.get("key").and_then(Value::as_str) {
            Some("back") => crate::ui::back(),
            Some("refresh") => crate::model::refresh_all(),
            _ => {}
        },
        "probe" => {
            let id = msg.get("id").and_then(Value::as_u64).unwrap_or(0);
            let dur = msg.get("dur").and_then(Value::as_f64);
            if let Some(tx) = PROBES.with(|p| p.borrow_mut().remove(&id)) {
                let _ = tx.send(dur);
            }
        }
        "online" | "visible" => crate::remote::reconnect_now(),
        "ready" => player::apply_cue_style(),
        _ => player::on_event(kind, msg),
    }
}

/// Chama uma função da ponte (`__v.nome(args…)`).
pub fn call(js: &str) {
    let _ = document::eval(&format!("window.__v && window.__v.{js}"));
}

pub fn js_str(s: &str) -> String {
    Value::String(s.to_string()).to_string()
}

pub fn focus(id: &str, select: bool) {
    call(&format!("focus({}, {select})", js_str(id)));
}

pub fn lock_scroll(on: bool) {
    call(&format!("lock({on})"));
}

thread_local! {
    static PROBES: RefCell<HashMap<u64, oneshot::Sender<Option<f64>>>> = RefCell::new(HashMap::new());
}

/// Duração de um MP4/MKV pelos metadados (o servidor não informa).
pub async fn probe_duration(url: String) -> Option<f64> {
    // cabe num número do JS sem perder precisão
    let id = fastrand::u64(1..(1 << 50));
    let (tx, rx) = oneshot::channel();
    PROBES.with(|p| p.borrow_mut().insert(id, tx));
    call(&format!("probe({id}, {})", js_str(&url)));
    rx.await.ok().flatten()
}
