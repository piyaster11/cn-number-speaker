/* Chinese Number Speaker - fully self-contained, no external requests beyond this site. */
(function () {
  "use strict";

  var DIGITS = {
    "0": { zh: "零", py: "líng" },
    "1": { zh: "一", py: "yī" },
    "2": { zh: "二", py: "èr" },
    "3": { zh: "三", py: "sān" },
    "4": { zh: "四", py: "sì" },
    "5": { zh: "五", py: "wǔ" },
    "6": { zh: "六", py: "liù" },
    "7": { zh: "七", py: "qī" },
    "8": { zh: "八", py: "bā" },
    "9": { zh: "九", py: "jiǔ" }
  };
  var YAO = { zh: "幺", py: "yāo" };
  var CLIPS = ["0", "1", "2", "3", "4", "5", "6", "7", "8", "9", "1_yao", "prefix_didi"];
  var MAX_LEN = 16;
  var STORE = {
    yao: "cns.yao",
    slow: "cns.slow",
    presets: "cns.presets",
    digits: "cns.digits"
  };

  function $(id) { return document.getElementById(id); }
  function load(key, fallback) {
    try { var v = localStorage.getItem(key); return v === null ? fallback : JSON.parse(v); } catch (e) { return fallback; }
  }
  function save(key, value) {
    try { localStorage.setItem(key, JSON.stringify(value)); } catch (e) {}
  }

  var state = {
    digits: String(load(STORE.digits, "")).replace(/\D/g, "").slice(0, MAX_LEN),
    yao: load(STORE.yao, true) !== false,
    slow: load(STORE.slow, false) === true,
    presets: null
  };
  var presets = load(STORE.presets, null);
  if (!Array.isArray(presets)) presets = ["9556"];
  presets = presets.map(String).filter(function (p) { return /^\d{1,16}$/.test(p); });
  state.presets = presets;

  /* ---------------- Audio engine ---------------- */
  var AC = window.AudioContext || window.webkitAudioContext;
  var ctx = null;
  var buffers = {};
  var rawData = {};
  var decoded = false;
  var decoding = null;
  var active = []; // currently playing sources
  var seqToken = 0;
  var htmlAudio = {};
  var mode = "loading"; // webaudio | html | speech

  function ensureCtx() {
    if (!AC) return null;
    if (!ctx) {
      try { ctx = new AC(); } catch (e) { ctx = null; }
    }
    return ctx;
  }

  function unlock() {
    var c = ensureCtx();
    if (c && c.state !== "running") {
      try { c.resume(); } catch (e) {}
    }
    // iOS: playing a silent buffer inside the gesture fully unlocks audio
    if (c && !c.__unlocked) {
      try {
        var b = c.createBuffer(1, 1, 22050);
        var s = c.createBufferSource();
        s.buffer = b; s.connect(c.destination); s.start(0);
        c.__unlocked = true;
      } catch (e) {}
    }
  }

  function fetchClips() {
    return Promise.all(CLIPS.map(function (name) {
      return fetch("audio/" + name + ".mp3")
        .then(function (r) { if (!r.ok) throw new Error("HTTP " + r.status); return r.arrayBuffer(); })
        .then(function (buf) { rawData[name] = buf; })
        .catch(function () {});
    }));
  }

  function decodeAll() {
    var c = ensureCtx();
    if (!c || decoded) return Promise.resolve(decoded);
    if (decoding) return decoding;
    var jobs = CLIPS.filter(function (n) { return rawData[n] && !buffers[n]; }).map(function (name) {
      var data = rawData[name].slice(0);
      return new Promise(function (resolve) {
        var ok = function (b) { buffers[name] = b; resolve(); };
        var bad = function () { resolve(); };
        try {
          var p = c.decodeAudioData(data, ok, bad);
          if (p && p.then) p.then(ok, bad);
        } catch (e) { bad(); }
      });
    });
    decoding = Promise.all(jobs).then(function () {
      decoding = null;
      decoded = CLIPS.every(function (n) { return !!buffers[n]; });
      updateStatus();
      return decoded;
    });
    return decoding;
  }

  function updateStatus() {
    var el = $("audioStatus");
    var have = CLIPS.filter(function (n) { return rawData[n]; }).length;
    if (decoded) { mode = "webaudio"; el.textContent = "Voice ready ✓"; }
    else if (have === CLIPS.length) { mode = "html"; el.textContent = "Voice ready"; }
    else if (have > 0) { mode = "html"; el.textContent = "Voice partly loaded"; }
    else if ("speechSynthesis" in window) { mode = "speech"; el.textContent = "Using device voice"; }
    else { el.textContent = "Audio unavailable"; }
  }

  function stopAll() {
    seqToken++;
    active.forEach(function (s) { try { s.stop(0); } catch (e) {} });
    active = [];
    Object.keys(htmlAudio).forEach(function (k) {
      try { htmlAudio[k].pause(); htmlAudio[k].currentTime = 0; } catch (e) {}
    });
    if ("speechSynthesis" in window) { try { speechSynthesis.cancel(); } catch (e) {} }
    setPlaying(null);
  }

  function clipForDigit(d) {
    return d === "1" && state.yao ? "1_yao" : d;
  }
  function textForDigit(d) {
    return d === "1" && state.yao ? YAO.zh : DIGITS[d].zh;
  }

  function speakText(text, rate) {
    if (!("speechSynthesis" in window)) return;
    try {
      var u = new SpeechSynthesisUtterance(text);
      u.lang = "zh-CN";
      u.rate = rate || 1;
      var voices = speechSynthesis.getVoices() || [];
      for (var i = 0; i < voices.length; i++) {
        if (/^zh/i.test(voices[i].lang)) { u.voice = voices[i]; break; }
      }
      speechSynthesis.speak(u);
    } catch (e) {}
  }

  function playHtml(name) {
    var a = htmlAudio[name];
    if (!a) {
      a = new Audio("audio/" + name + ".mp3");
      a.preload = "auto";
      htmlAudio[name] = a;
    }
    try { a.pause(); a.currentTime = 0; } catch (e) {}
    var p = a.play();
    if (p && p.catch) p.catch(function () {});
    return a;
  }

  /* Play one clip now (interrupts whatever is playing). */
  function playNow(name, fallbackText) {
    stopAll();
    var c = ensureCtx();
    if (c && buffers[name] && c.state === "running") {
      var s = c.createBufferSource();
      s.buffer = buffers[name];
      s.connect(c.destination);
      s.onended = function () { active = active.filter(function (x) { return x !== s; }); };
      s.start(0);
      active.push(s);
      return;
    }
    if (mode !== "speech" && rawData[name]) {
      playHtml(name);
      if (c && !decoded) decodeAll();
      return;
    }
    speakText(fallbackText);
  }

  /* Play a list of clips one after another. gap in seconds between clips. */
  function playSequence(items, gap, label) {
    stopAll();
    var token = seqToken;
    setPlaying(label);
    var c = ensureCtx();
    if (c && c.state === "running" && items.every(function (it) { return !!buffers[it.name]; })) {
      var t = c.currentTime + 0.02;
      items.forEach(function (it, i) {
        var s = c.createBufferSource();
        s.buffer = buffers[it.name];
        s.connect(c.destination);
        s.start(t);
        active.push(s);
        t += s.buffer.duration + (it.gapAfter != null ? it.gapAfter : gap);
        if (i === items.length - 1) {
          s.onended = function () { if (token === seqToken) setPlaying(null); };
        }
      });
      return;
    }
    // Fallback: chain HTML audio via 'ended', or speech synthesis
    var idx = 0;
    var useSpeech = mode === "speech";
    function next() {
      if (token !== seqToken) return;
      if (idx >= items.length) { setPlaying(null); return; }
      var it = items[idx++];
      var wait = ((it.gapAfter != null ? it.gapAfter : gap) * 1000);
      if (useSpeech) {
        speakText(it.text, state.slow ? 0.7 : 1);
        setTimeout(next, 650 + wait);
        return;
      }
      var a = playHtml(it.name);
      var done = false;
      var finish = function () { if (done) return; done = true; setTimeout(next, wait); };
      a.onended = finish;
      a.onerror = finish;
      setTimeout(finish, 4000); // safety
    }
    next();
  }

  function setPlaying(label) {
    ["btnSpeakAll", "btnDidi"].forEach(function (id) { $(id).classList.remove("playing"); });
    document.querySelectorAll(".preset.playing").forEach(function (el) { el.classList.remove("playing"); });
    if (label) { var el = $(label) || document.querySelector(label); if (el) el.classList.add("playing"); }
  }

  function gapNormal() { return state.slow ? 0.45 : 0.14; }

  function digitItems(str) {
    return str.split("").map(function (d) { return { name: clipForDigit(d), text: textForDigit(d) }; });
  }

  /* ---------------- UI ---------------- */
  var toastTimer = null;
  function toast(msg) {
    var t = $("toast");
    t.textContent = msg;
    t.classList.add("show");
    clearTimeout(toastTimer);
    toastTimer = setTimeout(function () { t.classList.remove("show"); }, 1400);
  }

  function hanziFor(str) {
    return str.split("").map(textForDigit).join("");
  }

  function render() {
    var d = $("digits");
    if (state.digits) {
      d.textContent = state.digits;
      d.classList.remove("placeholder");
    } else {
      d.textContent = "Tap a number";
      d.classList.add("placeholder");
    }
    $("hanzi").textContent = hanziFor(state.digits);
    $("bigDigits").textContent = state.digits || "—";
    $("bigDigits").classList.toggle("long", state.digits.length > 6);
    $("bigHanzi").textContent = hanziFor(state.digits);
    save(STORE.digits, state.digits);
  }

  function renderYao() {
    var b = $("btnYao");
    b.classList.toggle("on", state.yao);
    b.setAttribute("aria-pressed", state.yao ? "true" : "false");
    b.innerHTML = state.yao
      ? '1 = <b>幺</b> yāo <span class="state">ON</span>'
      : '1 = <b>一</b> yī <span class="state">OFF</span>';
    var k1 = document.querySelector('.key[data-d="1"]');
    if (k1) {
      k1.querySelector(".zh").textContent = state.yao ? YAO.zh : DIGITS["1"].zh;
      k1.querySelector(".py").textContent = state.yao ? YAO.py : DIGITS["1"].py;
    }
    render();
  }

  function renderSpeed() {
    $("speedLabel").textContent = state.slow ? "Slow 慢" : "Normal";
  }

  function renderPresets() {
    var list = $("presetList");
    list.innerHTML = "";
    state.presets.forEach(function (p, i) {
      var b = document.createElement("button");
      b.type = "button";
      b.className = "preset";
      b.dataset.preset = p;
      var span = document.createElement("span");
      span.textContent = p;
      b.appendChild(span);
      var del = document.createElement("span");
      del.className = "del";
      del.textContent = "✕";
      del.setAttribute("aria-label", "Delete preset " + p);
      del.addEventListener("click", function (e) {
        e.stopPropagation();
        if (confirm("Delete saved number " + p + "?")) {
          state.presets.splice(i, 1);
          save(STORE.presets, state.presets);
          renderPresets();
        }
      });
      b.appendChild(del);
      b.addEventListener("click", function () {
        unlock();
        state.digits = p;
        render();
        speakDidi(p, '.preset[data-preset="' + p + '"]');
      });
      list.appendChild(b);
    });
  }

  function buildPad() {
    var pad = $("pad");
    ["1", "2", "3", "4", "5", "6", "7", "8", "9"].forEach(function (d) { pad.appendChild(makeKey(d)); });
    var s1 = document.createElement("div"); s1.className = "key spacer"; pad.appendChild(s1);
    var z = makeKey("0"); z.classList.add("zero"); pad.appendChild(z);
  }
  function makeKey(d) {
    var b = document.createElement("button");
    b.type = "button";
    b.className = "key";
    b.dataset.d = d;
    b.setAttribute("aria-label", d + " " + DIGITS[d].zh);
    b.innerHTML = '<span class="num">' + d + '</span><span class="zh">' + DIGITS[d].zh + '</span><span class="py">' + DIGITS[d].py + "</span>";
    // pointerdown fires before click: lowest latency on touch screens
    b.addEventListener("pointerdown", function (e) {
      if (e.button != null && e.button !== 0) return;
      e.preventDefault();
      pressDigit(d);
      b.classList.add("down");
    });
    var up = function () { b.classList.remove("down"); };
    b.addEventListener("pointerup", up);
    b.addEventListener("pointercancel", up);
    b.addEventListener("pointerleave", up);
    // keyboard / assistive activation (no pointerdown)
    b.addEventListener("click", function (e) {
      if (e.detail === 0) pressDigit(d);
    });
    return b;
  }

  function pressDigit(d) {
    unlock();
    playNow(clipForDigit(d), textForDigit(d));
    if (state.digits.length < MAX_LEN) state.digits += d;
    render();
  }

  function speakAll() {
    unlock();
    if (!state.digits) { toast("Type a number first"); return; }
    playSequence(digitItems(state.digits), gapNormal(), "btnSpeakAll");
  }

  function speakDidi(str, label) {
    unlock();
    str = str || state.digits;
    if (!str) { toast("Type a number first"); return; }
    var items = [{ name: "prefix_didi", text: "手机尾号是", gapAfter: state.slow ? 0.5 : 0.22 }].concat(digitItems(str));
    playSequence(items, gapNormal(), label || "btnDidi");
  }

  function copyDigits() {
    if (!state.digits) { toast("Nothing to copy"); return; }
    var text = state.digits;
    var done = function () { toast("Copied " + text); };
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(text).then(done, function () { fallbackCopy(text); done(); });
    } else { fallbackCopy(text); done(); }
  }
  function fallbackCopy(text) {
    var ta = document.createElement("textarea");
    ta.value = text; ta.style.position = "fixed"; ta.style.opacity = "0";
    document.body.appendChild(ta); ta.select();
    try { document.execCommand("copy"); } catch (e) {}
    document.body.removeChild(ta);
  }

  /* ---------------- Wiring ---------------- */
  buildPad();

  $("btnBack").addEventListener("click", function () {
    unlock(); stopAll();
    state.digits = state.digits.slice(0, -1);
    render();
  });
  $("btnClear").addEventListener("click", function () {
    unlock(); stopAll();
    state.digits = "";
    render();
  });
  $("btnCopy").addEventListener("click", copyDigits);
  $("btnSpeakAll").addEventListener("click", speakAll);
  $("btnDidi").addEventListener("click", function () { speakDidi(); });
  $("btnSpeed").addEventListener("click", function () {
    state.slow = !state.slow;
    save(STORE.slow, state.slow);
    renderSpeed();
    toast(state.slow ? "Slow speed" : "Normal speed");
  });
  $("btnYao").addEventListener("click", function () {
    unlock();
    state.yao = !state.yao;
    save(STORE.yao, state.yao);
    renderYao();
    playNow(state.yao ? "1_yao" : "1", state.yao ? YAO.zh : DIGITS["1"].zh);
  });
  $("btnAddPreset").addEventListener("click", function () {
    var v = state.digits;
    if (!v) {
      v = prompt("Type the number to save:", "");
      if (v === null) return;
      v = v.replace(/\D/g, "");
    }
    if (!v) { toast("Type a number first"); return; }
    if (state.presets.indexOf(v) >= 0) { toast(v + " already saved"); return; }
    state.presets.push(v);
    save(STORE.presets, state.presets);
    renderPresets();
    toast("Saved " + v);
  });

  $("btnBig").addEventListener("click", function () {
    unlock();
    render();
    $("big").classList.remove("hidden");
  });
  $("bigClose").addEventListener("click", function () { $("big").classList.add("hidden"); });
  $("bigFlip").addEventListener("click", function () { $("bigInner").classList.toggle("flipped"); });
  $("bigSpeak").addEventListener("click", function () { speakDidi(); });

  // Unlock audio on any first touch
  ["touchend", "pointerdown", "mousedown", "keydown"].forEach(function (ev) {
    document.addEventListener(ev, unlock, { passive: true, capture: true });
  });
  document.addEventListener("visibilitychange", function () {
    if (!document.hidden) { unlock(); if (!decoded) decodeAll(); }
  });

  // Physical keyboard support
  document.addEventListener("keydown", function (e) {
    if (/^[0-9]$/.test(e.key)) pressDigit(e.key);
    else if (e.key === "Backspace") { stopAll(); state.digits = state.digits.slice(0, -1); render(); }
    else if (e.key === "Enter") speakAll();
    else if (e.key === "Escape") $("big").classList.add("hidden");
  });

  // Prevent iOS gesture zoom
  document.addEventListener("gesturestart", function (e) { e.preventDefault(); });

  renderYao();
  renderSpeed();
  renderPresets();
  render();

  ensureCtx();
  fetchClips().then(function () {
    updateStatus();
    return decodeAll();
  }).then(updateStatus);

  if ("serviceWorker" in navigator) {
    window.addEventListener("load", function () {
      navigator.serviceWorker.register("sw.js").catch(function () {});
    });
  }
})();
