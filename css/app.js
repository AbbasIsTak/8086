/**
 * 8086 Studio — Interactive IDE & Hardware Lab Controller
 */
(function () {
  'use strict';

  const { Data, Assembler, Disassembler, CPU, Examples } = window.Emu8086;
  const { CPU8086, phys, BIOS_SEG } = CPU;

  const $ = (id) => document.getElementById(id);
  const hex = (v, n = 2) => ((v >>> 0).toString(16).toUpperCase().padStart(n, '0'));
  const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

  const cpu = new CPU8086();
  let lastAsm = null;
  let regFmt = 'hex'; // 'hex' | 'udec' | 'sdec' | 'bin'
  let showBytes = true;
  let memSeg = 0x0700;
  let memOff = 0x0100;
  let runTimer = null;
  let runRAF = null;
  let isRunning = false;
  let cursorBlink = true;
  let refTab = 'isa';
  let activeDock = 'screen';
  let activeInsp = 'memory';
  let toastTimer = null;
  let crtMode = 0x03;

  // Sets for syntax highlighting
  const INSTR_SET = new Set(Data.INSTRUCTIONS.map(i => i.m));
  const REG_SET = new Set(['AX','BX','CX','DX','AH','AL','BH','BL','CH','CL','DH','DL','SP','BP','SI','DI','CS','DS','SS','ES','IP','FLAGS']);
  const DIR_SET = new Set(['ORG','DB','DW','DD','DQ','DT','EQU','DUP','OFFSET','SEG','PTR','BYTE','WORD','DWORD','SHORT','NEAR','FAR','PROC','ENDP','SEGMENT','ENDS','ASSUME','END','MACRO','ENDM','LOCAL','PUBLIC','EXTRN','EVEN','ALIGN','MODEL','DATA','CODE','STACK','STARTUP','EXIT','LOW','HIGH','TYPE','LENGTH','SIZE','MOD']);

  const SPEED_STEPS = [
    { label: '1 Hz', hz: 1 },
    { label: '2 Hz', hz: 2 },
    { label: '5 Hz', hz: 5 },
    { label: '12 Hz', hz: 12 },
    { label: '30 Hz', hz: 30 },
    { label: '100 Hz', hz: 100 },
    { label: '500 Hz', hz: 500 },
    { label: 'MAX', hz: 0 },
    { label: 'MAX', hz: 0 },
    { label: 'MAX', hz: 0 }
  ];

  // 7-segment SVG bit map (a,b,c,d,e,f,g) for hex digits 0..F
  const SEG7 = [
    0x3F, 0x06, 0x5B, 0x4F, 0x66, 0x6D, 0x7D, 0x07,
    0x7F, 0x6F, 0x77, 0x7C, 0x39, 0x5E, 0x79, 0x71
  ];

  function toast(msg) {
    const el = $('toast');
    el.textContent = msg;
    el.classList.add('show');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => el.classList.remove('show'), 2200);
  }

  // ---------- Theme ----------
  function initTheme() {
    const saved = localStorage.getItem('emu8086_theme');
    if (saved === 'light') document.documentElement.setAttribute('data-theme', 'light');
    $('btnTheme').addEventListener('click', () => {
      const cur = document.documentElement.getAttribute('data-theme');
      if (cur === 'light') {
        document.documentElement.removeAttribute('data-theme');
        localStorage.setItem('emu8086_theme', 'dark');
      } else {
        document.documentElement.setAttribute('data-theme', 'light');
        localStorage.setItem('emu8086_theme', 'light');
      }
    });
  }

  // ---------- Syntax Highlighter ----------
  function highlightLine(raw) {
    let out = '';
    let i = 0;
    while (i < raw.length) {
      const ch = raw[i];
      if (ch === ';') {
        out += `<span class="tok-cmt">${esc(raw.slice(i))}</span>`;
        break;
      }
      if (ch === "'" || ch === '"') {
        const q = ch;
        let j = i + 1;
        while (j < raw.length) {
          if (raw[j] === q) {
            if (raw[j + 1] === q) { j += 2; continue; }
            j++; break;
          }
          j++;
        }
        out += `<span class="tok-str">${esc(raw.slice(i, j))}</span>`;
        i = j;
        continue;
      }
      if (/[0-9]/.test(ch)) {
        let j = i;
        while (j < raw.length && /[0-9A-Fa-fXxBbOoQqDdHh]/.test(raw[j])) j++;
        out += `<span class="tok-num">${esc(raw.slice(i, j))}</span>`;
        i = j;
        continue;
      }
      if (/[A-Za-z._@$?]/.test(ch)) {
        let j = i;
        while (j < raw.length && /[A-Za-z0-9._@$?]/.test(raw[j])) j++;
        const word = raw.slice(i, j);
        const up = word.toUpperCase();
        const afterColon = raw[j] === ':';
        if (afterColon && !REG_SET.has(up)) {
          out += `<span class="tok-lbl">${esc(word)}:</span>`;
          i = j + 1;
          continue;
        }
        const stripped = up.startsWith('.') ? up.slice(1) : up;
        if (INSTR_SET.has(up)) out += `<span class="tok-instr">${esc(word)}</span>`;
        else if (REG_SET.has(up)) out += `<span class="tok-reg">${esc(word)}</span>`;
        else if (DIR_SET.has(up) || (up.startsWith('.') && DIR_SET.has(stripped))) out += `<span class="tok-dir">${esc(word)}</span>`;
        else out += esc(word);
        i = j;
        continue;
      }
      out += esc(ch);
      i++;
    }
    return out || ' ';
  }

  function renderEditor() {
    const ta = $('editorTextarea');
    const hl = $('editorHighlight');
    const gutter = $('editorGutter');
    const lines = ta.value.split('\n');
    const curLine = cpu.getCurrentLine();
    const errSet = new Set(lastAsm ? lastAsm.errors.map(e => e.line) : []);

    // Expand textarea height to fit full content inside scrolling wrapper
    const h = Math.max(lines.length * 20 + 24, $('editorCodeWrap').clientHeight);
    ta.style.height = h + 'px';
    hl.style.height = h + 'px';
    const maxLen = lines.reduce((m, l) => Math.max(m, l.length), 60);
    ta.style.width = Math.max(maxLen * 8.2 + 40, $('editorCodeWrap').clientWidth) + 'px';

    let hlHtml = '';
    let gHtml = '';
    for (let idx = 0; idx < lines.length; idx++) {
      const ln = idx + 1;
      const isAct = curLine === ln && cpu.status !== 'halted';
      const isErr = errSet.has(ln);
      const hasBp = cpu.breakpoints.has(ln);
      const cls = `${isAct ? ' active-line' : ''}${isErr ? ' error-line' : ''}`;
      hlHtml += `<span class="hl-line${cls}">${highlightLine(lines[idx])}</span>`;

      let byteStr = '';
      if (showBytes && lastAsm && lastAsm.addrByLine && lastAsm.addrByLine.has(ln)) {
        const ab = lastAsm.addrByLine.get(ln);
        byteStr = ab.bytes.slice(0, 3).map(b => hex(b, 2)).join(' ');
        if (ab.bytes.length > 3) byteStr += '…';
      }
      gHtml += `<div class="gutter-line${cls}${hasBp ? ' has-bp' : ''}" data-line="${ln}" title="Click to toggle breakpoint">` +
        `<span class="bp-dot"></span>` +
        `<span class="ip-arrow">${isAct ? '▸' : ''}</span>` +
        `<span class="gutter-num">${ln}</span>` +
        (showBytes ? `<span class="gutter-bytes">${byteStr}</span>` : '') +
        `</div>`;
    }
    hl.innerHTML = hlHtml;
    gutter.innerHTML = gHtml;
    gutter.classList.toggle('with-bytes', showBytes);
    gutter.scrollTop = $('editorCodeWrap').scrollTop;
  }

  function syncGutterScroll() {
    $('editorGutter').scrollTop = $('editorCodeWrap').scrollTop;
  }

  function scrollToSourceLine(ln) {
    const wrap = $('editorCodeWrap');
    const targetTop = Math.max(0, (ln - 4) * 20);
    wrap.scrollTop = targetTop;
    syncGutterScroll();
  }

  // ---------- Assemble & Control ----------
  function doAssemble(autoSwitchOnError = true) {
    stopRun();
    const src = $('editorTextarea').value;
    lastAsm = Assembler.assemble(src);

    const errCount = lastAsm.errors.length;
    const warnCount = lastAsm.warnings.length;
    $('probCount').textContent = String(errCount + warnCount);
    $('probCount').classList.toggle('has-err', errCount > 0);

    if (lastAsm.success) {
      cpu.loadProgram(lastAsm);
      memSeg = lastAsm.segments.cs;
      memOff = lastAsm.segments.ip;
      $('codeStats').textContent = `· ${lastAsm.segments.codeSize}B code, ${lastAsm.segments.dataSize}B data`;
      toast(`Assembled OK (${lastAsm.segments.codeSize} bytes code)`);
    } else {
      cpu.status = 'error';
      cpu.errorMsg = lastAsm.errors[0].msg;
      if (autoSwitchOnError) switchDock('problems');
      toast(`${errCount} error${errCount > 1 ? 's' : ''} found`);
    }
    renderAll();
  }

  function stopRun() {
    isRunning = false;
    if (runTimer) { clearTimeout(runTimer); runTimer = null; }
    if (runRAF) { cancelAnimationFrame(runRAF); runRAF = null; }
    if (cpu.status === 'running') cpu.status = 'paused';
    $('btnRun').textContent = 'Run';
  }

  function startRun() {
    if (!lastAsm || !lastAsm.success) {
      doAssemble(true);
      if (!lastAsm || !lastAsm.success) return;
    }
    if (cpu.status === 'halted' || cpu.status === 'error') {
      cpu.loadProgram(lastAsm);
      renderAll();
    }
    if (cpu.status === 'waiting_key') {
      switchDock('screen');
      $('keyInput').focus();
      toast('Program is waiting for keyboard input!');
      return;
    }

    isRunning = true;
    cpu.status = 'running';
    $('btnRun').textContent = 'Pause';
    renderStatus();

    const tick = () => {
      if (!isRunning) return;
      const spdIdx = parseInt($('speedSlider').value, 10) - 1;
      const hz = SPEED_STEPS[spdIdx].hz;

      if (hz === 0) {
        // High-speed batch execution (~15k instructions per frame for silky 60fps VGA)
        const budget = 15000;
        let hitBp = false;
        for (let i = 0; i < budget; i++) {
          if (i > 0 && cpu.breakpoints.has(cpu.getCurrentLine())) {
            hitBp = true;
            break;
          }
          if (!cpu.step(false)) break;
          if (cpu.status === 'halted' || cpu.status === 'error' || cpu.status === 'waiting_key') break;
        }
        renderAllLight();
        if (hitBp) {
          stopRun();
          cpu.status = 'paused';
          renderAll();
          toast(`Paused at breakpoint (line ${cpu.getCurrentLine()})`);
          return;
        }
        if (cpu.status === 'halted' || cpu.status === 'error' || cpu.status === 'waiting_key') {
          stopRun();
          renderAll();
          if (cpu.status === 'waiting_key') {
            switchDock('screen');
            $('keyInput').focus();
          } else if (cpu.status === 'halted') {
            toast(`Halted (${cpu.instructionsExecuted.toLocaleString()} instructions)`);
          }
          return;
        }
        runRAF = requestAnimationFrame(tick);
      } else {
        if (!cpu.step(true) || cpu.status === 'halted' || cpu.status === 'error' || cpu.status === 'waiting_key') {
          stopRun();
          renderAll();
          if (cpu.status === 'waiting_key') {
            switchDock('screen');
            $('keyInput').focus();
          }
          return;
        }
        if (cpu.breakpoints.has(cpu.getCurrentLine())) {
          stopRun();
          cpu.status = 'paused';
          renderAll();
          toast(`Paused at breakpoint (line ${cpu.getCurrentLine()})`);
          return;
        }
        renderAll();
        runTimer = setTimeout(tick, Math.max(1, Math.round(1000 / hz)));
      }
    };
    tick();
  }

  function doStep() {
    stopRun();
    if (!lastAsm || !lastAsm.success) { doAssemble(true); return; }
    if (cpu.status === 'waiting_key') {
      switchDock('screen');
      $('keyInput').focus();
      toast('Waiting for keyboard input — type in Screen box');
      return;
    }
    cpu.step(true);
    if (cpu.status !== 'halted' && cpu.status !== 'error' && cpu.status !== 'waiting_key') {
      cpu.status = 'paused';
    }
    const ln = cpu.getCurrentLine();
    if (ln) scrollToSourceLine(ln);
    renderAll();
  }

  function doStepOver() {
    stopRun();
    if (!lastAsm || !lastAsm.success) { doAssemble(true); return; }
    const cur = cpu.peekCurrent();
    if (['CALL', 'INT', 'LOOP', 'LOOPE', 'LOOPNE'].includes(cur.mnemonic) || cur.repPrefix) {
      const targetCS = cpu.sregs[1];
      const targetIP = cur.nextIP;
      let guard = 0;
      cpu.step(true);
      while (guard++ < 50000 && cpu.status !== 'halted' && cpu.status !== 'error' && cpu.status !== 'waiting_key') {
        if (cpu.sregs[1] === targetCS && cpu.ip === targetIP) break;
        if (cpu.breakpoints.has(cpu.getCurrentLine())) break;
        cpu.step(false);
      }
      if (cpu.status !== 'halted' && cpu.status !== 'error' && cpu.status !== 'waiting_key') {
        cpu.status = 'paused';
      }
      renderAll();
    } else {
      doStep();
    }
  }

  function doStepBack() {
    stopRun();
    if (cpu.stepBack()) {
      const ln = cpu.getCurrentLine();
      if (ln) scrollToSourceLine(ln);
      renderAll();
    }
  }

  function doReset() {
    stopRun();
    if (lastAsm && lastAsm.success) {
      cpu.loadProgram(lastAsm);
      memSeg = lastAsm.segments.cs;
      memOff = lastAsm.segments.ip;
    } else {
      cpu.reset();
    }
    renderAll();
    toast('CPU reset');
  }

  // ---------- Registers Formatting & Rendering ----------
  function fmtVal(val, isByte = false) {
    const bits = isByte ? 8 : 16;
    const mask = isByte ? 0xFF : 0xFFFF;
    const v = val & mask;
    if (regFmt === 'hex') return hex(v, isByte ? 2 : 4);
    if (regFmt === 'udec') return String(v);
    if (regFmt === 'sdec') {
      const signed = isByte ? ((v << 24) >> 24) : ((v << 16) >> 16);
      return String(signed);
    }
    if (regFmt === 'bin') {
      const b = v.toString(2).padStart(bits, '0');
      return isByte ? `${b.slice(0, 4)}_${b.slice(4)}` : `${b.slice(0, 4)} ${b.slice(4, 8)} ${b.slice(8, 12)} ${b.slice(12)}`;
    }
    return hex(v, isByte ? 2 : 4);
  }

  function renderRegisters() {
    const gpNames = [
      ['AX', 'AH', 'AL', 0],
      ['BX', 'BH', 'BL', 3],
      ['CX', 'CH', 'CL', 1],
      ['DX', 'DH', 'DL', 2]
    ];
    $('regsGP').innerHTML = gpNames.map(([name, hiN, loN, idx]) => {
      const v = cpu.regs[idx];
      const hi = (v >> 8) & 0xFF;
      const lo = v & 0xFF;
      const chg = cpu.lastChangedRegs.has(name) ? ' changed' : '';
      return `<div class="reg-cell-gp${chg}" data-reg="${name}" title="Click to edit ${name}">` +
        `<div class="reg-top-row"><span class="reg-name">${name}</span><span class="reg-val">${fmtVal(v)}</span></div>` +
        `<div class="reg-sub"><span>${hiN} <b>${hex(hi, 2)}</b></span><span>${loN} <b>${hex(lo, 2)}</b></span></div>` +
        `</div>`;
    }).join('');

    const ptrs = [['SP', 4], ['BP', 5], ['SI', 6], ['DI', 7]];
    $('regsPtr').innerHTML = ptrs.map(([name, idx]) => {
      const chg = cpu.lastChangedRegs.has(name) ? ' changed' : '';
      return `<div class="reg-cell${chg}" data-reg="${name}" title="Click to edit ${name}">` +
        `<span class="reg-name">${name}</span><span class="reg-val">${fmtVal(cpu.regs[idx])}</span></div>`;
    }).join('');

    const segs = [
      ['CS', cpu.sregs[1], 'seg'],
      ['DS', cpu.sregs[3], 'seg'],
      ['SS', cpu.sregs[2], 'seg'],
      ['ES', cpu.sregs[0], 'seg'],
      ['IP', cpu.ip, 'ip']
    ];
    $('regsSeg').innerHTML = segs.map(([name, val, cls]) => {
      const chg = cpu.lastChangedRegs.has(name) ? ' changed' : '';
      return `<div class="reg-cell${chg}" data-reg="${name}" title="Click to edit ${name}">` +
        `<span class="reg-name ${cls}">${name}</span><span class="reg-val">${hex(val, 4)}</span></div>`;
    }).join('');

    $('physAddr').textContent = hex(phys(cpu.sregs[1], cpu.ip), 5) + 'h';
    $('instCount').textContent = cpu.instructionsExecuted.toLocaleString();
    $('cycleCount').textContent = cpu.cycles.toLocaleString();
    $('btnBack').disabled = cpu.undoStack.length === 0;
  }

  function startRegEdit(el) {
    const regName = el.dataset.reg;
    if (!regName || el.querySelector('input')) return;
    const valSpan = el.querySelector('.reg-val');
    const curHex = hex(cpu.getRegByName(regName), 4);
    const inp = document.createElement('input');
    inp.className = 'reg-inline-edit';
    inp.value = curHex;
    valSpan.replaceWith(inp);
    inp.focus();
    inp.select();
    const commit = () => {
      const raw = inp.value.trim();
      let parsed = NaN;
      if (/^0x/i.test(raw)) parsed = parseInt(raw.slice(2), 16);
      else if (/h$/i.test(raw)) parsed = parseInt(raw.slice(0, -1), 16);
      else if (/^0b/i.test(raw)) parsed = parseInt(raw.slice(2), 2);
      else parsed = parseInt(raw, regFmt === 'hex' ? 16 : 10);
      if (!Number.isNaN(parsed)) {
        cpu.setRegByName(regName, parsed & 0xFFFF);
        toast(`Set ${regName} = ${hex(parsed & 0xFFFF, 4)}h`);
      }
      renderAll();
    };
    inp.addEventListener('blur', commit, { once: true });
    inp.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') inp.blur();
      if (e.key === 'Escape') { renderRegisters(); }
    });
  }

  // ---------- Flags ----------
  function renderFlags() {
    $('flagsHex').textContent = hex(cpu.flags, 4) + 'h';
    const b = cpu.flags.toString(2).padStart(16, '0');
    $('flagsBin').textContent = `${b.slice(0,4)} ${b.slice(4,8)} ${b.slice(8,12)} ${b.slice(12)}`;

    $('flagsGrid').innerHTML = Data.FLAGS_DEF.map(f => {
      const v = cpu.getFlag(f.bit);
      const chg = cpu.lastChangedFlags.has(f.name) ? ' changed' : '';
      return `<button class="flag-btn ${f.group}${v ? ' set' : ''}${chg}" data-bit="${f.bit}" title="${f.label} Flag (${f.name}, bit ${f.bit})\n${f.desc}">` +
        `<span class="fn">${f.name}</span>` +
        `<span class="fv">${v}</span>` +
        `<span class="fb">b${f.bit}</span>` +
        `</button>`;
    }).join('');
  }

  // ---------- Live Instruction Explainer ----------
  function renderExplainer() {
    if (cpu.status === 'halted') {
      $('expBadge').textContent = `HALTED${cpu.exitCode !== null ? ' · EXIT ' + cpu.exitCode : ''}`;
      $('expAsm').textContent = `${cpu.instructionsExecuted.toLocaleString()} instructions executed`;
      $('expBytes').textContent = `${cpu.cycles.toLocaleString()} clk`;
      $('expModRM').textContent = '';
      $('expFlags').innerHTML = '';
      $('expText').textContent = 'Program terminated cleanly. Press Reset (Ctrl+R) or Run (F5) to execute again.';
      $('expEA').textContent = '';
      return;
    }
    const dis = Disassembler.decodeAt(cpu.mem, cpu.sregs[1], cpu.ip);
    $('expBadge').textContent = cpu.status === 'halted' ? 'HALTED' : `CS:IP ${hex(cpu.sregs[1], 4)}:${hex(cpu.ip, 4)}`;
    $('expAsm').textContent = dis.text;
    $('expBytes').textContent = dis.hexBytes;

    if (dis.modrm) {
      const mr = dis.modrm;
      const mb = mr.byte.toString(2).padStart(8, '0');
      $('expModRM').innerHTML = `ModR/M <b>${hex(mr.byte, 2)}h</b> (${mb.slice(0,2)}|${mb.slice(2,5)}|${mb.slice(5)})`;
    } else {
      $('expModRM').textContent = '';
    }

    const info = dis.info;
    $('expText').textContent = info ? info.d : `Raw opcode 0x${hex(dis.opcode, 2)} at physical ${hex(phys(cpu.sregs[1], cpu.ip), 5)}h.`;

    if (info && info.flags) {
      $('expFlags').innerHTML = Data.FLAG_NAMES_ORDER.map(fn => {
        const st = info.flags[fn];
        return `<span class="fi-chip fi-${st}" title="${fn}: ${st === 'M' ? 'Modified' : st === '0' ? 'Cleared' : st === '1' ? 'Set' : st === 'R' ? 'Read' : st === 'U' ? 'Undefined' : 'Unchanged'}">${fn}</span>`;
      }).join('');
    } else {
      $('expFlags').innerHTML = '';
    }

    // Show live effective address preview when ModR/M references memory
    let eaText = '';
    if (dis.modrm && dis.modrm.mod !== 3) {
      const rm = dis.modrm.rm;
      const [ax, cx, dx, bx, sp, bp, si, di] = cpu.regs;
      const segName = dis.segOverride || Data.RM16_DEFAULT_SEG[rm];
      const segVal = cpu.getRegByName(segName);
      if (dis.modrm.mod === 0 && rm === 6) {
        const d16 = dis.bytes[dis.bytes.length - 2] | (dis.bytes[dis.bytes.length - 1] << 8);
        eaText = `${segName}:${hex(d16, 4)} → ${hex(phys(segVal, d16), 5)}h`;
      } else {
        let base = [bx+si, bx+di, bp+si, bp+di, si, di, bp, bx][rm];
        if (dis.modrm.mod === 1) base += (dis.bytes[dis.bytes.length - 1] << 24) >> 24;
        else if (dis.modrm.mod === 2) {
          const w = dis.bytes[dis.bytes.length - 2] | (dis.bytes[dis.bytes.length - 1] << 8);
          base += (w << 16) >> 16;
        }
        base &= 0xFFFF;
        eaText = `EA ${segName}:${hex(base, 4)} → ${hex(phys(segVal, base), 5)}h`;
      }
    }
    $('expEA').textContent = eaText;
  }

  // ---------- CRT / VGA Video Renderer ----------
  function renderScreen() {
    const canvas = $('crtCanvas');
    const ctx = canvas.getContext('2d');
    if (cpu.videoMode === 0x13) {
      if (crtMode !== 0x13) {
        canvas.width = 320;
        canvas.height = 200;
        crtMode = 0x13;
      }
      const img = ctx.createImageData(320, 200);
      const buf32 = new Uint32Array(img.data.buffer);
      const pal = Data.VGA_PALETTE;
      const base = 0xA0000;
      for (let i = 0; i < 64000; i++) {
        buf32[i] = pal[cpu.mem[base + i]];
      }
      ctx.putImageData(img, 0, 0);
      $('videoModeTag').textContent = '320×200';
      $('screenInfo').textContent = 'VGA Mode 13h · A000:0000 · 256 colors';
    } else {
      if (crtMode !== 0x03) {
        canvas.width = 640;
        canvas.height = 400;
        crtMode = 0x03;
      }
      const cw = 8, ch = 16;
      ctx.fillStyle = '#000000';
      ctx.fillRect(0, 0, 640, 400);
      ctx.font = 'bold 13px ui-monospace, "Cascadia Mono", Consolas, monospace';
      ctx.textBaseline = 'top';

      for (let r = 0; r < 25; r++) {
        for (let c = 0; c < 80; c++) {
          const p = 0xB8000 + (r * 80 + c) * 2;
          const code = cpu.mem[p];
          const attr = cpu.mem[p + 1];
          const fg = Data.CGA_PALETTE[attr & 0x0F];
          const bg = Data.CGA_PALETTE[(attr >> 4) & 0x07];
          const x = c * cw, y = r * ch;
          if (bg !== '#000000') {
            ctx.fillStyle = bg;
            ctx.fillRect(x, y, cw, ch);
          }
          if (code === 0xDB) {
            ctx.fillStyle = fg;
            ctx.fillRect(x, y, cw, ch);
          } else if (code === 0xDC) {
            ctx.fillStyle = fg;
            ctx.fillRect(x, y + 8, cw, 8);
          } else if (code === 0xDF) {
            ctx.fillStyle = fg;
            ctx.fillRect(x, y, cw, 8);
          } else if (code >= 0x21 && code <= 0x7E) {
            ctx.fillStyle = fg;
            ctx.fillText(String.fromCharCode(code), x, y + 2);
          } else if (code > 0x7E) {
            ctx.fillStyle = fg;
            ctx.fillText(code === 0xB0 ? '░' : code === 0xB1 ? '▒' : code === 0xB2 ? '▓' : '·', x, y + 2);
          }
        }
      }
      if (cursorBlink) {
        ctx.fillStyle = '#e5a00d';
        ctx.fillRect(cpu.cursorCol * cw, cpu.cursorRow * ch + 13, cw, 2);
      }
      $('videoModeTag').textContent = '80×25';
      $('screenInfo').textContent = `Text Mode 03h · B800:0000 · Cursor (${cpu.cursorRow},${cpu.cursorCol})`;
    }
    cpu.videoDirty = false;
  }

  // ---------- Memory Hex Dump ----------
  function parseSegOffInput(raw) {
    const s = raw.trim().toUpperCase();
    if (s === 'CS:IP') return [cpu.sregs[1], cpu.ip];
    if (s === 'SS:SP') return [cpu.sregs[2], cpu.regs[4] & 0xFFF0];
    if (s === 'ES:DI') return [cpu.sregs[0], cpu.regs[7] & 0xFFF0];
    if (s === 'DS:SI') return [cpu.sregs[3], cpu.regs[6] & 0xFFF0];
    if (s.includes(':')) {
      const [a, b] = s.split(':');
      const resolvePart = (p) => {
        if (['CS','DS','SS','ES','AX','BX','CX','DX','SP','BP','SI','DI','IP'].includes(p)) return cpu.getRegByName(p);
        return parseInt(p.replace(/^0X|H$/gi, ''), 16) || 0;
      };
      return [resolvePart(a) & 0xFFFF, resolvePart(b) & 0xFFFF];
    }
    const v = parseInt(s.replace(/^0X|H$/gi, ''), 16) || 0;
    return [cpu.sregs[3], v & 0xFFFF];
  }

  function renderMemory() {
    if (activeInsp !== 'memory') return;
    const rows = 24;
    const ipPhys = phys(cpu.sregs[1], cpu.ip);
    const spPhys = phys(cpu.sregs[2], cpu.regs[4]);
    const rPhys = cpu.lastAccess.read ? cpu.lastAccess.read.addr : -1;
    const wPhys = cpu.lastAccess.write ? cpu.lastAccess.write.addr : -1;

    let html = '';
    for (let r = 0; r < rows; r++) {
      const rowOff = (memOff + r * 8) & 0xFFFF;
      let bytesHtml = '';
      let ascii = '';
      for (let c = 0; c < 8; c++) {
        const off = (rowOff + c) & 0xFFFF;
        const p = phys(memSeg, off);
        const b = cpu.mem[p];
        const cls = ['mem-byte'];
        if (b !== 0) cls.push('nonzero');
        if (p === ipPhys) cls.push('is-ip');
        else if (p === spPhys || p === spPhys + 1) cls.push('is-sp');
        if (p === wPhys) cls.push('is-write');
        else if (p === rPhys) cls.push('is-read');
        bytesHtml += `<span class="${cls.join(' ')}" data-seg="${memSeg}" data-off="${off}" title="${hex(memSeg,4)}:${hex(off,4)} (phys ${hex(p,5)}h) — double-click to edit">${hex(b, 2)}</span>`;
        ascii += (b >= 32 && b <= 126) ? esc(String.fromCharCode(b)) : '.';
      }
      html += `<div class="mem-row"><span class="mem-row-addr">${hex(memSeg, 4)}:${hex(rowOff, 4)}</span><div class="mem-bytes-grid">${bytesHtml}</div><span class="mem-ascii">${ascii}</span></div>`;
    }
    $('memDump').innerHTML = html;
  }

  // ---------- Stack / Symbols / Disasm / IVT ----------
  function renderStack() {
    if (activeInsp !== 'stack') return;
    const ss = cpu.sregs[2], sp = cpu.regs[4], bp = cpu.regs[5];
    let html = '';
    const startOff = (sp - 4) & 0xFFFF;
    for (let i = 0; i < 20; i++) {
      const off = (startOff + i * 2) & 0xFFFF;
      const w = cpu.mem[phys(ss, off)] | (cpu.mem[phys(ss, (off + 1) & 0xFFFF)] << 8);
      const markers = [];
      if (off === sp) markers.push('<span style="color:var(--accent-bright);font-weight:700;">← SP</span>');
      if (off === bp) markers.push('<span style="color:var(--teal);font-weight:700;">← BP</span>');
      html += `<tr class="${off === sp ? 'row-active' : ''}">` +
        `<td>${hex(ss,4)}:${hex(off,4)}</td>` +
        `<td>${hex(w,4)}h</td>` +
        `<td>${(w << 16) >> 16}</td>` +
        `<td>${markers.join(' ')}</td></tr>`;
    }
    $('stackBody').innerHTML = html;
  }

  function renderSymbols() {
    if (activeInsp !== 'symbols') return;
    if (!lastAsm || lastAsm.symbols.length === 0) {
      $('symbolsBody').innerHTML = '<tr><td colspan="4" style="color:var(--text-dim);">No symbols defined.</td></tr>';
      return;
    }
    $('symbolsBody').innerHTML = lastAsm.symbols.map(s => {
      const valStr = s.kind === 'equ' ? `${hex(s.value & 0xFFFF, 4)}h` : `${hex(s.seg, 4)}:${hex(s.offset, 4)}`;
      return `<tr class="clickable" data-sym-kind="${s.kind}" data-sym-seg="${s.seg}" data-sym-off="${s.offset}" data-sym-line="${s.line}">` +
        `<td style="color:var(--syn-lbl);font-weight:600;">${esc(s.name)}</td>` +
        `<td style="color:var(--text-dim);">${s.kind}</td>` +
        `<td style="color:var(--teal);">${valStr}</td>` +
        `<td>${s.size || '—'}</td></tr>`;
    }).join('');
  }

  function renderDisasm() {
    if (activeInsp !== 'disasm') return;
    const rows = Disassembler.disassembleRange(cpu.mem, cpu.sregs[1], cpu.ip, 22);
    $('disasmBody').innerHTML = rows.map((r, i) =>
      `<tr class="${i === 0 ? 'row-active' : ''}">` +
      `<td style="color:${i === 0 ? 'var(--accent-bright)' : 'var(--text-dim)'};">${hex(r.seg,4)}:${hex(r.offset,4)}</td>` +
      `<td style="color:var(--teal);">${r.hexBytes}</td>` +
      `<td>${esc(r.text)}</td></tr>`
    ).join('');
  }

  function renderIVT() {
    if (activeInsp !== 'ivt') return;
    const notable = [0x00,0x01,0x03,0x04,0x08,0x09,0x10,0x11,0x12,0x16,0x1A,0x20,0x21];
    const all = [...new Set([...notable, ...cpu.customIVTs])].sort((a, b) => a - b);
    const names = {
      0x00: 'Divide Error', 0x01: 'Single Step (TF)', 0x03: 'Breakpoint', 0x04: 'Overflow (INTO)',
      0x08: 'System Timer IRQ0', 0x09: 'Keyboard IRQ1', 0x10: 'BIOS Video', 0x11: 'Equipment List',
      0x12: 'Memory Size', 0x16: 'BIOS Keyboard', 0x1A: 'BIOS Clock', 0x20: 'DOS Terminate', 0x21: 'DOS Services'
    };
    $('ivtBody').innerHTML = all.map(n => {
      const off = cpu.mem[n * 4] | (cpu.mem[n * 4 + 1] << 8);
      const sg = cpu.mem[n * 4 + 2] | (cpu.mem[n * 4 + 3] << 8);
      const isCustom = sg !== BIOS_SEG;
      return `<tr class="${isCustom ? 'row-active' : ''}">` +
        `<td>${hex(n,2)}h</td>` +
        `<td style="color:${isCustom ? 'var(--accent-bright)' : 'var(--teal)'};">${hex(sg,4)}:${hex(off,4)}</td>` +
        `<td>${isCustom ? '<b style="color:var(--accent-bright);">Custom ISR</b>' : (names[n] || 'BIOS Handler')}</td></tr>`;
    }).join('');
  }

  // ---------- Bottom Dock Tabs ----------
  function renderProblems() {
    if (!lastAsm) {
      $('problemsBody').innerHTML = '<tr><td colspan="3" style="color:var(--text-dim);">Ready to assemble.</td></tr>';
      return;
    }
    const items = [
      ...lastAsm.errors.map(e => ({ type: 'ERROR', line: e.line, msg: e.msg, cls: 'msg-error' })),
      ...lastAsm.warnings.map(w => ({ type: 'WARN', line: w.line, msg: w.msg, cls: 'msg-warn' }))
    ];
    if (items.length === 0) {
      $('problemsBody').innerHTML = `<tr><td class="msg-ok">OK</td><td>—</td><td>Clean build: ${lastAsm.segments.codeSize} bytes code, ${lastAsm.segments.dataSize} bytes data, ${lastAsm.symbols.length} symbols.</td></tr>`;
      return;
    }
    $('problemsBody').innerHTML = items.map(it =>
      `<tr class="clickable" data-jump-line="${it.line}"><td class="${it.cls}" style="font-weight:700;">${it.type}</td><td>${it.line}</td><td>${esc(it.msg)}</td></tr>`
    ).join('');
  }

  function renderListing() {
    if (activeDock !== 'listing' || !lastAsm) return;
    $('listingBody').innerHTML = lastAsm.listing.map(l => {
      const bStr = l.bytes.map(b => hex(b, 2)).join(' ') + (l.totalBytes > l.bytes.length ? ' …' : '');
      return `<tr class="clickable" data-jump-line="${l.line}">` +
        `<td style="color:var(--text-dim);">${hex(l.seg,4)}:${hex(l.offset,4)}</td>` +
        `<td style="color:var(--teal);">${bStr}</td>` +
        `<td>${l.line}</td>` +
        `<td>${esc(l.text)}</td></tr>`;
    }).join('');
  }

  function renderTrace() {
    $('traceCount').textContent = String(cpu.trace.length);
    if (activeDock !== 'trace') return;
    const rows = cpu.trace.slice(-80).reverse();
    $('traceBody').innerHTML = rows.length === 0
      ? '<tr><td colspan="5" style="color:var(--text-dim);">Step or run to record execution trace.</td></tr>'
      : rows.map(t =>
        `<tr><td style="color:var(--text-dim);">${t.n}</td>` +
        `<td>${hex(t.seg,4)}:${hex(t.off,4)}</td>` +
        `<td style="color:var(--teal);">${t.bytes}</td>` +
        `<td>${esc(t.text)}</td>` +
        `<td style="color:var(--accent-bright);">${esc(t.changes)}</td></tr>`
      ).join('');
  }

  function buildSegSvg(hexDigit) {
    const mask = SEG7[hexDigit & 0xF];
    const on = '#f5b832', off = '#1e2430';
    const c = (bit) => (mask & (1 << bit)) ? on : off;
    return `<svg width="32" height="54" viewBox="0 0 32 54">` +
      `<rect x="6" y="2" width="20" height="4" rx="2" fill="${c(0)}"/>` +
      `<rect x="26" y="6" width="4" height="19" rx="2" fill="${c(1)}"/>` +
      `<rect x="26" y="29" width="4" height="19" rx="2" fill="${c(2)}"/>` +
      `<rect x="6" y="48" width="20" height="4" rx="2" fill="${c(3)}"/>` +
      `<rect x="2" y="29" width="4" height="19" rx="2" fill="${c(4)}"/>` +
      `<rect x="2" y="6" width="4" height="19" rx="2" fill="${c(5)}"/>` +
      `<rect x="6" y="25" width="20" height="4" rx="2" fill="${c(6)}"/>` +
      `</svg>`;
  }

  function renderHardware() {
    const led = cpu.ports[0x10];
    $('ledVal').textContent = hex(led, 2) + 'h';
    let lHtml = '';
    for (let b = 7; b >= 0; b--) {
      const isOn = (led >> b) & 1;
      lHtml += `<div class="led-item"><div class="led-bulb${isOn ? ' on' : ''}"></div><span>${b}</span></div>`;
    }
    $('ledBar').innerHTML = lHtml;

    const segv = cpu.ports[0x12];
    $('segHex').textContent = hex(segv, 2) + 'h';
    $('segDec').textContent = String(segv);
    $('segDisplay').innerHTML = buildSegSvg((segv >> 4) & 0xF) + buildSegSvg(segv & 0xF);

    $('swVal').textContent = hex(cpu.switches, 2) + 'h';
    let sHtml = '';
    for (let b = 7; b >= 0; b--) {
      const isOn = (cpu.switches >> b) & 1;
      sHtml += `<button class="dip-btn${isOn ? ' on' : ''}" data-sw-bit="${b}"><span>${isOn ? '1' : '0'}</span><span style="opacity:0.6;">b${b}</span></button>`;
    }
    $('dipSwitches').innerHTML = sHtml;

    if (activeDock === 'hardware') {
      const log = cpu.ioLog.slice(-40).reverse();
      $('ioLogBody').innerHTML = log.length === 0
        ? '<tr><td colspan="4" style="color:var(--text-dim);">No IN/OUT port activity yet.</td></tr>'
        : log.map(e =>
          `<tr><td>${e.step}</td><td style="color:${e.dir==='OUT'?'var(--accent-bright)':'var(--teal)'};font-weight:700;">${e.dir}</td><td>${hex(e.port,2)}h</td><td>${hex(e.val, e.isWord?4:2)}h</td></tr>`
        ).join('');
    }
  }

  function renderStatus() {
    const pill = $('cpuStatusPill');
    const txt = $('cpuStatusText');
    pill.setAttribute('data-status', cpu.status);
    const map = {
      ready: 'READY', running: 'RUNNING', paused: 'PAUSED',
      waiting_key: 'WAIT KEY', halted: `HALTED${cpu.exitCode !== null ? ' (' + cpu.exitCode + ')' : ''}`,
      error: 'ERROR'
    };
    txt.textContent = map[cpu.status] || cpu.status.toUpperCase();
  }

  function renderAllLight() {
    renderStatus();
    renderScreen();
    $('instCount').textContent = cpu.instructionsExecuted.toLocaleString();
    $('cycleCount').textContent = cpu.cycles.toLocaleString();
    renderHardware();
  }

  function renderAll() {
    renderStatus();
    renderEditor();
    renderRegisters();
    renderFlags();
    renderExplainer();
    renderScreen();
    renderProblems();
    renderListing();
    renderTrace();
    renderHardware();
    renderMemory();
    renderStack();
    renderSymbols();
    renderDisasm();
    renderIVT();
  }

  // ---------- Tab Switching ----------
  function switchDock(name) {
    activeDock = name;
    document.querySelectorAll('[data-dock]').forEach(b => b.classList.toggle('active', b.dataset.dock === name));
    document.querySelectorAll('.dock-pane').forEach(p => p.classList.toggle('active', p.id === `dock-${name}`));
    if (name === 'screen') renderScreen();
    if (name === 'listing') renderListing();
    if (name === 'trace') renderTrace();
    if (name === 'hardware') renderHardware();
  }

  function switchInsp(name) {
    activeInsp = name;
    document.querySelectorAll('[data-insp]').forEach(b => b.classList.toggle('active', b.dataset.insp === name));
    document.querySelectorAll('.insp-pane').forEach(p => p.classList.toggle('active', p.id === `insp-${name}`));
    if (name === 'memory') renderMemory();
    if (name === 'stack') renderStack();
    if (name === 'symbols') renderSymbols();
    if (name === 'disasm') renderDisasm();
    if (name === 'ivt') renderIVT();
  }

  // ---------- Reference Drawer ----------
  function openRef(open) {
    $('refDrawer').classList.toggle('open', open);
    $('drawerBackdrop').classList.toggle('open', open);
    if (open) renderRef();
  }

  function renderRef() {
    const q = $('refSearch').value.trim().toUpperCase();
    const body = $('refBody');
    if (refTab === 'isa') {
      const list = Data.INSTRUCTIONS.filter(i =>
        !q || i.m.includes(q) || i.d.toUpperCase().includes(q) || i.g.toUpperCase().includes(q) || i.s.toUpperCase().includes(q)
      );
      body.innerHTML = list.map(i =>
        `<div class="ref-item">` +
        `<div class="ref-item-head"><span class="ref-mnem">${esc(i.s)}</span><span class="ref-group">${esc(i.g)}</span></div>` +
        `<div class="ref-desc">${esc(i.d)}</div>` +
        `<div class="ref-foot"><span class="ref-ex">${esc(i.ex)}</span>` +
        `<button class="btn btn-sm btn-ghost" data-insert="${esc(i.ex)}">Insert</button></div></div>`
      ).join('') || '<div style="color:var(--text-dim);">No matching instructions.</div>';
    } else if (refTab === 'int') {
      const list = Data.INTERRUPT_REF.filter(i => !q || i.vec.toUpperCase().includes(q) || i.fn.toUpperCase().includes(q) || i.desc.toUpperCase().includes(q));
      body.innerHTML = list.map(i =>
        `<div class="ref-item"><div class="ref-item-head"><span class="ref-mnem">${esc(i.vec)} · ${esc(i.fn)}</span></div>` +
        `<div class="ref-desc">${esc(i.desc)}</div></div>`
      ).join('');
    } else if (refTab === 'addr') {
      body.innerHTML = Data.ADDRESSING_MODES.map(a =>
        `<div class="ref-item"><div class="ref-item-head"><span class="ref-mnem">${esc(a.name)}</span><span class="ref-group">SEG: ${esc(a.seg)}</span></div>` +
        `<div class="ref-desc">Effective address: <b class="mono">${esc(a.eff)}</b></div>` +
        `<div class="ref-ex">${esc(a.syntax)}</div></div>`
      ).join('');
    } else {
      const keys = [
        ['Ctrl + Enter / F9', 'Assemble source code'],
        ['F5', 'Run / Pause execution'],
        ['F7', 'Step Into (single instruction)'],
        ['Shift + F7', 'Step Back (undo last instruction)'],
        ['F8', 'Step Over CALL / INT / LOOP / REP'],
        ['Ctrl + R', 'Reset CPU & reload program'],
        ['F1', 'Toggle 8086 Reference Manual'],
        ['Tab (in editor)', 'Insert 4 spaces'],
        ['Click gutter number', 'Toggle breakpoint on line'],
        ['Click any register', 'Edit register value live'],
        ['Click any flag', 'Toggle flag bit live'],
        ['Double-click memory byte', 'Edit RAM byte live']
      ];
      body.innerHTML = keys.map(([k, d]) =>
        `<div class="ref-item" style="display:flex;justify-content:space-between;align-items:center;">` +
        `<span class="ref-desc" style="margin:0;">${d}</span><span class="explainer-bytes">${k}</span></div>`
      ).join('');
    }
  }

  // ---------- Event Wiring ----------
  function init() {
    initTheme();

    // Populate examples dropdown
    const sel = $('exampleSelect');
    sel.innerHTML = Examples.map(ex => `<option value="${ex.id}">${esc(ex.name)}</option>`).join('');
    sel.addEventListener('change', () => {
      const ex = Examples.find(e => e.id === sel.value);
      if (ex) {
        $('editorTextarea').value = ex.code;
        cpu.breakpoints.clear();
        doAssemble(true);
        if (ex.id === 'hardware_io') switchDock('hardware');
        else switchDock('screen');
      }
    });

    // Transport buttons
    $('btnAssemble').addEventListener('click', () => doAssemble(true));
    $('btnRun').addEventListener('click', () => isRunning ? stopRun() : startRun());
    $('btnStep').addEventListener('click', doStep);
    $('btnStepOver').addEventListener('click', doStepOver);
    $('btnBack').addEventListener('click', doStepBack);
    $('btnReset').addEventListener('click', doReset);

    // Speed slider
    const updateSpeedLabel = () => {
      const idx = parseInt($('speedSlider').value, 10) - 1;
      $('speedLabel').textContent = SPEED_STEPS[idx].label;
    };
    $('speedSlider').addEventListener('input', updateSpeedLabel);
    updateSpeedLabel();

    // Editor interactions
    const ta = $('editorTextarea');
    ta.addEventListener('input', () => renderEditor());
    ta.addEventListener('keydown', (e) => {
      if (e.key === 'Tab') {
        e.preventDefault();
        const s = ta.selectionStart, end = ta.selectionEnd;
        ta.value = ta.value.slice(0, s) + '    ' + ta.value.slice(end);
        ta.selectionStart = ta.selectionEnd = s + 4;
        renderEditor();
      }
    });
    $('editorCodeWrap').addEventListener('scroll', syncGutterScroll);

    $('editorGutter').addEventListener('click', (e) => {
      const lineEl = e.target.closest('.gutter-line');
      if (!lineEl) return;
      const ln = parseInt(lineEl.dataset.line, 10);
      if (cpu.breakpoints.has(ln)) cpu.breakpoints.delete(ln);
      else cpu.breakpoints.add(ln);
      renderEditor();
    });

    $('btnToggleBytes').addEventListener('click', () => {
      showBytes = !showBytes;
      renderEditor();
    });
    $('btnClearBp').addEventListener('click', () => {
      cpu.breakpoints.clear();
      renderEditor();
      toast('Breakpoints cleared');
    });
    $('btnNew').addEventListener('click', () => {
      stopRun();
      ta.value = `; New 8086 Program\nORG 100h\n\nstart:\n    MOV AX, 0000h\n    HLT\n`;
      cpu.breakpoints.clear();
      doAssemble(false);
    });

    // Download & Open .asm
    $('btnDownload').addEventListener('click', () => {
      const blob = new Blob([ta.value], { type: 'text/plain;charset=utf-8' });
      const a = document.createElement('a');
      a.href = URL.createObjectURL(blob);
      a.download = 'program.asm';
      a.click();
      URL.revokeObjectURL(a.href);
    });
    $('btnLoadFile').addEventListener('click', () => $('fileInput').click());
    $('fileInput').addEventListener('change', (e) => {
      const f = e.target.files[0];
      if (!f) return;
      const r = new FileReader();
      r.onload = () => {
        ta.value = String(r.result);
        doAssemble(true);
        toast(`Loaded ${f.name}`);
      };
      r.readAsText(f);
      e.target.value = '';
    });

    // Register format buttons
    document.querySelectorAll('[data-fmt]').forEach(btn => {
      btn.addEventListener('click', () => {
        regFmt = btn.dataset.fmt;
        document.querySelectorAll('[data-fmt]').forEach(b => b.classList.toggle('active', b === btn));
        renderRegisters();
      });
    });

    // Live edit registers
    ['regsGP', 'regsPtr', 'regsSeg'].forEach(id => {
      $(id).addEventListener('click', (e) => {
        const cell = e.target.closest('[data-reg]');
        if (cell) startRegEdit(cell);
      });
    });

    // Toggle flags live
    $('flagsGrid').addEventListener('click', (e) => {
      const btn = e.target.closest('[data-bit]');
      if (!btn) return;
      const bit = parseInt(btn.dataset.bit, 10);
      cpu.setFlag(bit, cpu.getFlag(bit) ^ 1);
      renderFlags();
      renderRegisters();
    });

    // Dock & Inspector Tabs
    document.querySelectorAll('[data-dock]').forEach(b => b.addEventListener('click', () => switchDock(b.dataset.dock)));
    document.querySelectorAll('[data-insp]').forEach(b => b.addEventListener('click', () => switchInsp(b.dataset.insp)));

    // Problems / Listing click to jump to line
    ['problemsBody', 'listingBody'].forEach(id => {
      $(id).addEventListener('click', (e) => {
        const tr = e.target.closest('[data-jump-line]');
        if (!tr) return;
        const ln = parseInt(tr.dataset.jumpLine, 10);
        scrollToSourceLine(ln);
        toast(`Line ${ln}`);
      });
    });

    // Symbols click
    $('symbolsBody').addEventListener('click', (e) => {
      const tr = e.target.closest('[data-sym-kind]');
      if (!tr) return;
      if (tr.dataset.symKind === 'var') {
        memSeg = parseInt(tr.dataset.symSeg, 10);
        memOff = parseInt(tr.dataset.symOff, 10);
        $('memAddrInput').value = `${hex(memSeg, 4)}:${hex(memOff, 4)}`;
        switchInsp('memory');
      } else {
        scrollToSourceLine(parseInt(tr.dataset.symLine, 10));
      }
    });

    // Memory viewer jump & live byte edit
    const goMem = () => {
      [memSeg, memOff] = parseSegOffInput($('memAddrInput').value);
      renderMemory();
    };
    $('btnMemGo').addEventListener('click', goMem);
    $('memAddrInput').addEventListener('keydown', (e) => { if (e.key === 'Enter') goMem(); });
    document.querySelectorAll('.mem-jump').forEach(b => {
      b.addEventListener('click', () => {
        $('memAddrInput').value = b.dataset.jump;
        goMem();
      });
    });
    $('memDump').addEventListener('dblclick', (e) => {
      const cell = e.target.closest('.mem-byte');
      if (!cell) return;
      const sg = parseInt(cell.dataset.seg, 10);
      const of = parseInt(cell.dataset.off, 10);
      const cur = hex(cpu.mem[phys(sg, of)], 2);
      const val = prompt(`Edit byte at ${hex(sg,4)}:${hex(of,4)} (hex):`, cur);
      if (val === null) return;
      const parsed = parseInt(val.replace(/^0x|h$/gi, ''), 16);
      if (!Number.isNaN(parsed)) {
        cpu.writeU8(sg, of, parsed & 0xFF);
        renderMemory();
        renderScreen();
        renderExplainer();
      }
    });

    // Screen keyboard input
    $('crtCanvas').addEventListener('keydown', (e) => {
      if (cpu.status !== 'waiting_key' && cpu.keyQueue.length > 32) return;
      if (e.key === 'Enter') { e.preventDefault(); cpu.feedKey(0x0D, 0x1C); }
      else if (e.key === 'Backspace') { e.preventDefault(); cpu.feedKey(0x08, 0x0E); }
      else if (e.key === 'Escape') { e.preventDefault(); cpu.feedKey(0x1B, 0x01); }
      else if (e.key.length === 1 && !e.ctrlKey && !e.metaKey) {
        e.preventDefault();
        cpu.feedKey(e.key.charCodeAt(0), Data.SCAN_CODES[e.key] || 0);
      } else return;
      renderScreen();
      if (cpu.status === 'paused') startRun();
    });

    const sendInputBar = () => {
      const inp = $('keyInput');
      for (const ch of inp.value) cpu.feedKey(ch.charCodeAt(0), 0);
      cpu.feedKey(0x0D, 0x1C);
      inp.value = '';
      renderScreen();
      if (cpu.status === 'paused') startRun();
    };
    $('btnSendKey').addEventListener('click', sendInputBar);
    $('keyInput').addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); sendInputBar(); } });
    $('btnClearScreen').addEventListener('click', () => { cpu.clearTextScreen(); renderScreen(); });

    // Hardware DIP switches
    $('dipSwitches').addEventListener('click', (e) => {
      const btn = e.target.closest('[data-sw-bit]');
      if (!btn) return;
      const bit = parseInt(btn.dataset.swBit, 10);
      cpu.switches ^= (1 << bit);
      cpu.ports[0x14] = cpu.switches;
      renderHardware();
    });

    // Reference Drawer
    $('btnRef').addEventListener('click', () => openRef(true));
    $('btnCloseRef').addEventListener('click', () => openRef(false));
    $('drawerBackdrop').addEventListener('click', () => openRef(false));
    $('refSearch').addEventListener('input', renderRef);
    document.querySelectorAll('[data-ref]').forEach(b => {
      b.addEventListener('click', () => {
        refTab = b.dataset.ref;
        document.querySelectorAll('[data-ref]').forEach(x => x.classList.toggle('active', x === b));
        renderRef();
      });
    });
    $('refBody').addEventListener('click', (e) => {
      const btn = e.target.closest('[data-insert]');
      if (!btn) return;
      const snippet = btn.dataset.insert;
      const s = ta.selectionStart;
      ta.value = ta.value.slice(0, s) + snippet + '\n' + ta.value.slice(ta.selectionEnd);
      renderEditor();
      openRef(false);
      ta.focus();
      toast(`Inserted: ${snippet}`);
    });

    // Global keyboard shortcuts
    window.addEventListener('keydown', (e) => {
      if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') { e.preventDefault(); doAssemble(true); }
      else if (e.key === 'F9') { e.preventDefault(); doAssemble(true); }
      else if (e.key === 'F5') { e.preventDefault(); isRunning ? stopRun() : startRun(); }
      else if (e.key === 'F7' && e.shiftKey) { e.preventDefault(); doStepBack(); }
      else if (e.key === 'F7') { e.preventDefault(); doStep(); }
      else if (e.key === 'F8') { e.preventDefault(); doStepOver(); }
      else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'r') { e.preventDefault(); doReset(); }
      else if (e.key === 'F1') { e.preventDefault(); openRef(!$('refDrawer').classList.contains('open')); }
      else if (e.key === 'Escape' && $('refDrawer').classList.contains('open')) openRef(false);
    });

    // Cursor blink timer
    setInterval(() => {
      cursorBlink = !cursorBlink;
      if (cpu.videoMode === 0x03 && activeDock === 'screen') renderScreen();
    }, 530);

    // Load first example (Hello World) and assemble cleanly
    ta.value = Examples[0].code;
    doAssemble(false);
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
  else init();
})();
