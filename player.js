/* 包裝 EmulatorJS 版 mGBA (libretro) 核心，提供簡單的 window.Player API。
   每次玩一款遊戲都會建立全新的 iframe，所以這裡不用處理「換遊戲」。 */
(function () {
  'use strict';
  var M = null, FS = null, fn = {}, romPath = '/game.gba', savPath = '/data/saves/game.srm';
  var volume = 1, lastSpeed = 1;
  /* 速度控制：核心「正常模式」每個 requestAnimationFrame 只跑一幀，所以螢幕被降到 30Hz（省電模式、背景節流等）
     遊戲就會變半速，120Hz 螢幕則會變兩倍速。核心的「快轉模式」是以時間計速、不依賴螢幕更新率，
     所以這裡不管 1× 或 2× 一律走快轉模式（比例 1.0 / 2.0），速度才會跟螢幕更新率無關。
     另外每秒量一次實際幀率，微調比例（只往上補償 50% 以內），補足計時誤差。 */
  var TARGET_FPS = 59.7275;
  var gov = { mult: 1, factor: 1, comp: 1, last: null, token: 0, paused: false, limited: false, fps: 0, timer: null };
  function govTick() {
    if (gov.paused || document.hidden) { gov.last = null; return; }
    var now = performance.now(), fr = fn.frameNum();
    if (gov.last) {
      var dt = now - gov.last.t;
      if (dt < 700) return;
      var f = (fr - gov.last.f) / (dt / 1000);
      gov.fps = f;
      if (dt < 2500 && f > 3) {
        var D = TARGET_FPS * gov.mult, ratio = D / f;
        var maxF = gov.mult * 1.5;
        gov.limited = gov.factor >= maxF - 0.05 && f < D * 0.9;
        if (Math.abs(ratio - 1) > 0.06) {
          var nf = Math.min(maxF, Math.max(gov.mult, gov.factor * ratio));
          if (Math.abs(nf - gov.factor) > 0.03) {
            gov.comp = nf / gov.mult;
            window.Player.setFactor(nf);
            gov.last = null;
            return;
          }
        }
      }
    }
    gov.last = { t: now, f: fr };
  }

  function mkdirp(path) {
    var parts = path.split('/').filter(Boolean), cur = '';
    parts.forEach(function (p) { cur += '/' + p; try { FS.mkdir(cur); } catch (e) {} });
  }
  function writeFile(path, data) {
    mkdirp(path.split('/').slice(0, -1).join('/'));
    FS.writeFile(path, data);
  }

  function applyVolume() {
    try {
      var ctx = M.AL && M.AL.currentCtx;
      if (ctx && ctx.sources) ctx.sources.forEach(function (s) { if (s && s.gain) s.gain.gain.value = volume; });
    } catch (e) {}
  }

  window.Player = {
    async start(opts) {
      var canvas = document.getElementById('screen');
      var ext = (opts.ext || 'gba').toLowerCase();
      romPath = '/game.' + ext;
      M = await EJS_Runtime({
        noInitialRun: true,
        onRuntimeInitialized: null,
        arguments: [], preRun: [], postRun: [],
        canvas: canvas,
        callbacks: {},
        parent: document.body,
        print: function () {}, printErr: function () {},
        totalDependencies: 0,
        locateFile: function (f) { return 'core/' + f; },
        getSavExt: function () { return '.srm'; }
      });
      FS = M.FS;
      var cw = function (n, r, a) { return M.cwrap(n, r, a); };
      fn = {
        simulateInput: cw('simulate_input', 'null', ['number', 'number', 'number']),
        toggleMainLoop: cw('toggleMainLoop', 'null', ['number']),
        saveStateInfo: cw('save_state_info', 'string', []),
        loadState: cw('load_state', 'number', ['string', 'number']),
        screenshot: cw('cmd_take_screenshot', '', []),
        saveSaveFiles: cw('cmd_savefiles', '', []),
        getSaveFilePath: cw('save_file_path', 'string', []),
        toggleFF: cw('toggle_fastforward', 'null', ['number']),
        setFFRatio: cw('set_ff_ratio', 'null', ['number']),
        setKeyboard: cw('ejs_set_keyboard_enabled', 'null', ['number']),
        restart: cw('system_restart', '', []),
        frameNum: cw('get_current_frame_count', 'number', []),
        toggleSlow: cw('toggle_slow_motion', 'null', ['number']),
        setCheat: cw('set_cheat', 'null', ['number', 'number', 'string']),
        resetCheat: cw('reset_cheat', 'null', []),
        setSlowRatio: cw('set_sm_ratio', 'null', ['number'])
      };
      writeFile('/home/web_user/.config/retroarch/retroarch.cfg',
        'autosave_interval = 10\n' +
        'screenshot_directory = "/"\n' +
        'block_sram_overwrite = false\n' +
        'video_gpu_screenshot = false\n' +
        'audio_latency = 64\n' +
        'video_top_portrait_viewport = true\n' +
        'video_vsync = true\n' +
        'video_smooth = ' + (opts.scale === 'smooth' ? '"true"' : '"false"') + '\n' +
        'video_scale_integer = ' + (opts.scale === 'integer' ? '"true"' : '"false"') + '\n' +
        'fastforward_ratio = 3.0\n' +
        'savefile_directory = "/data/saves"\n' +
        'video_font_enable = "false"\n' +
        'notification_show_fast_forward = "false"\n' +
        'notification_show_screenshot = "false"\n' +
        'notification_show_save_state = "false"\n' +
        'notification_show_refresh_rate = "false"\n' +
        'menu_enable_widgets = "false"\n');
      M.callbacks.setupCoreSettingFile = function (p) { try { writeFile(p, ''); } catch (e) {} };
      mkdirp('/data/saves');
      savPath = '/data/saves/game.srm';
      if (opts.sram && opts.sram.length) writeFile(savPath, opts.sram);
      writeFile(romPath, opts.rom);
      M.callMain([romPath]);
      M.resumeMainLoop();
      try { fn.setKeyboard(0); } catch (e) {}
      volume = typeof opts.volume === 'number' ? opts.volume : 1;
      gov.comp = (typeof opts.comp === 'number' && opts.comp >= 1 && opts.comp <= 1.5) ? opts.comp : 1;
      this.setSpeed(1);
      setTimeout(govTick, 700);
      gov.timer = setInterval(govTick, 1000);
      setTimeout(applyVolume, 50);
      setTimeout(applyVolume, 600);
      return true;
    },
    press: function (idx, v) { fn.simulateInput(0, idx, v ? 1 : 0); },
    pause: function () { gov.paused = true; gov.last = null; fn.toggleMainLoop(0); },
    resume: function () { gov.paused = false; gov.last = null; fn.toggleMainLoop(1); this.resumeAudio(); },
    /* 一律使用核心的快轉模式（以時間計速）；改比例時要先關再開，核心才會重新讀取 */
    setFactor: async function (factor) {
      lastSpeed = factor; gov.factor = factor;
      var token = ++gov.token;
      fn.toggleFF(0);
      await new Promise(function (r) { setTimeout(r, 40); });
      if (token !== gov.token) return;
      fn.setFFRatio(factor); fn.toggleFF(1);
    },
    /* mult：使用者想要的速度（1 或 2 倍）。實際每次執行幾幀由校正自動決定。 */
    setSpeed: function (mult) {
      gov.mult = mult; gov.last = null; gov.limited = false;
      var f = Math.min(mult * 1.5, Math.max(mult, mult * gov.comp));
      this.setFactor(f);
    },
    /* 作弊碼：list = [{code, on}]，一律整批重設再套用 */
    setCheats: function (list) {
      try { fn.resetCheat(); } catch (e) {}
      list.forEach(function (c, i) { try { fn.setCheat(i, c.on ? 1 : 0, c.code); } catch (e) {} });
    },
    getComp: function () { return gov.comp; },
    perf: function () { return { fps: gov.fps, factor: gov.factor, limited: gov.limited }; },
    setVolume: function (v) { volume = v; applyVolume(); },
    resumeAudio: function () {
      (window.__ctxs || []).forEach(function (c) {
        if (c.state !== 'running' && c.state !== 'closed') { try { c.resume(); } catch (e) {} }
      });
      applyVolume();
    },
    audioState: function () {
      var l = window.__ctxs || [];
      return l.length ? l.map(function (c) { return c.state; }).join(',') : 'none';
    },
    getSram: function () {
      try {
        fn.saveSaveFiles();
        var p = fn.getSaveFilePath() || savPath;
        if (FS.analyzePath(p).exists) return new Uint8Array(FS.readFile(p));
        if (FS.analyzePath(savPath).exists) return new Uint8Array(FS.readFile(savPath));
      } catch (e) {}
      return null;
    },
    getState: function () {
      var info = fn.saveStateInfo().split('|');
      if (info[2] !== '1') throw new Error(info[0]);
      var size = parseInt(info[0], 10), start = parseInt(info[1], 10);
      return new Uint8Array(M.HEAPU8.subarray(start, start + size));
    },
    loadState: function (data) {
      try { FS.unlink('/game.state'); } catch (e) {}
      FS.writeFile('/game.state', data);
      fn.loadState('game.state', 0);
      setTimeout(function () { try { FS.unlink('/game.state'); } catch (e) {} }, 3000);
    },
    screenshot: async function () {
      try { FS.unlink('/screenshot.png'); } catch (e) {}
      fn.screenshot();
      for (var i = 0; i < 40; i++) {
        await new Promise(function (r) { setTimeout(r, 40); });
        try {
          if (FS.analyzePath('/screenshot.png').exists) {
            await new Promise(function (r) { setTimeout(r, 30); });
            return new Uint8Array(FS.readFile('/screenshot.png'));
          }
        } catch (e) {}
      }
      return null;
    },
    frameNum: function () { return fn.frameNum(); },
    reset: function () { fn.restart(); },
    destroy: function () {
      clearInterval(gov.timer);
      try { fn.toggleMainLoop(0); } catch (e) {}
      (window.__ctxs || []).forEach(function (c) { try { c.close(); } catch (e) {} });
    }
  };
  window.parent && window.parent !== window && window.parent.postMessage({ type: 'player-ready' }, '*');
})();
