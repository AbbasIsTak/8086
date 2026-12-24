/**
 * Complete Intel 8086 CPU Emulator.
 * Features:
 * - Full 1 MB segmented memory with 20-bit wrap-around
 * - All 14 16-bit registers + 8-bit high/low views
 * - Exact 8086 FLAGS register (CF, PF, AF, ZF, SF, TF, IF, DF, OF + reserved bits)
 * - Real machine-code decode & execute directly from CS:IP memory
 * - Full real-mode Interrupt Vector Table (IVT) + DOS INT 21h, BIOS INT 10h/16h/1Ah/12h/20h
 * - Custom user ISRs installed in IVT (0000:INT*4) with real IRET
 * - Memory-mapped CGA text mode (B800:0000) & VGA Mode 13h graphics (A000:0000)
 * - Virtual I/O port bus (0x0000..0xFFFF) with LEDs (10h), 7-Seg (12h), DIP switches (14h)
 * - Execution trace history + Step Back snapshot undo stack
 */
(function (root) {
  'use strict';

  const Data = (typeof module !== 'undefined' && module.exports)
    ? require('./isa-data.js')
    : root.Emu8086.Data;
  const Disasm = (typeof module !== 'undefined' && module.exports)
    ? require('./disassembler.js')
    : root.Emu8086.Disassembler;

  const { REG8, REG16, SEGREG, RM16_DEFAULT_SEG, FLAGS_FIXED_ONE, FLAGS_FIXED_ZERO, evenParity } = Data;

  const MEM_SIZE = 1024 * 1024; // 1 MB
  const MAX_UNDO = 80;
  const MAX_TRACE = 300;
  const MAX_IO_LOG = 100;

  const s8 = (b) => (b << 24) >> 24;
  const s16 = (w) => (w << 16) >> 16;
  const phys = (seg, off) => (((seg & 0xFFFF) << 4) + (off & 0xFFFF)) & 0xFFFFF;

  // BIOS / DOS stub sentinel segment: if an IVT entry points to F000:xx, our emulator intercepts it
  const BIOS_SEG = 0xF000;

  class CPU8086 {
    constructor() {
      this.mem = new Uint8Array(MEM_SIZE);
      this.ports = new Uint8Array(65536);
      this.regs = new Uint16Array(8); // AX, CX, DX, BX, SP, BP, SI, DI
      this.sregs = new Uint16Array(4); // ES, CS, SS, DS
      this.ip = 0x0100;
      this.flags = 0xF202; // Real 8086 reset-ish with IF=1

      this.status = 'ready'; // 'ready' | 'running' | 'paused' | 'waiting_key' | 'halted' | 'error'
      this.exitCode = null;
      this.errorMsg = null;
      this.instructionsExecuted = 0;
      this.cycles = 0;

      // Video state
      this.videoMode = 0x03; // 03h text 80x25, 13h graphics 320x200
      this.cursorRow = 0;
      this.cursorCol = 0;
      this.videoDirty = true;

      // Keyboard buffer (items: { ascii, scan })
      this.keyQueue = [];
      this.waitingFor = null; // { type: 'int21_01' | 'int21_08' | 'int21_0a' | 'int16_00', bufAddr, maxLen, curLen, echo }

      // Virtual hardware state
      this.switches = 0x00; // Port 14h
      this.ioLog = [];

      // Debugging & inspection metadata
      this.breakpoints = new Set(); // line numbers or phys addresses
      this.lineMap = new Map(); // phys -> source line
      this.trace = [];
      this.undoStack = [];
      this.lastAccess = { read: null, write: null }; // { addr, size }
      this.lastChangedRegs = new Set();
      this.lastChangedFlags = new Set();
      this.prevRegs = new Uint16Array(8);
      this.prevSregs = new Uint16Array(4);
      this.prevFlags = this.flags;
      this.prevIP = this.ip;
      this.customIVTs = new Set();
      this.timerTick = 0;
      this.onScreenChange = null;
      this.onHardwareChange = null;

      this.reset();
    }

    reset() {
      this.mem.fill(0);
      this.ports.fill(0);
      this.ports[0x14] = this.switches;
      this.regs.fill(0);
      this.sregs.set([0x0700, 0x0700, 0x0700, 0x0700]); // ES, CS, SS, DS
      this.ip = 0x0100;
      this.regs[4] = 0xFFFE; // SP
      this.flags = (FLAGS_FIXED_ONE | 0x0200) & ~FLAGS_FIXED_ZERO; // IF=1

      this.status = 'ready';
      this.exitCode = null;
      this.errorMsg = null;
      this.instructionsExecuted = 0;
      this.cycles = 0;

      this.videoMode = 0x03;
      this.cursorRow = 0;
      this.cursorCol = 0;
      this.clearTextScreen();
      this.videoDirty = true;

      this.keyQueue = [];
      this.waitingFor = null;
      this.ioLog = [];
      this.trace = [];
      this.undoStack = [];
      this.lastAccess = { read: null, write: null };
      this.lastChangedRegs.clear();
      this.lastChangedFlags.clear();
      this.customIVTs.clear();

      // Populate default IVT (pointing to BIOS_SEG:intNum)
      for (let i = 0; i < 256; i++) {
        this.mem[i * 4] = i;
        this.mem[i * 4 + 1] = 0x00;
        this.mem[i * 4 + 2] = BIOS_SEG & 0xFF;
        this.mem[i * 4 + 3] = (BIOS_SEG >> 8) & 0xFF;
      }

      // Initialize basic BDA (BIOS Data Area) at 0040:0000
      this.writeU16(0x0040, 0x0010, 0x0021); // equipment
      this.writeU16(0x0040, 0x0013, 640);    // 640 KB base RAM
      this.writeU8(0x0040, 0x0049, 0x03);    // video mode
      this.writeU16(0x0040, 0x004A, 80);     // columns

      this.syncPrev();
    }

    loadProgram(asmResult) {
      this.reset();
      const s = asmResult.segments;
      this.sregs[1] = s.cs & 0xFFFF; // CS
      this.sregs[3] = s.ds & 0xFFFF; // DS
      this.sregs[0] = s.es & 0xFFFF; // ES
      this.sregs[2] = s.ss & 0xFFFF; // SS
      this.ip = s.ip & 0xFFFF;
      this.regs[4] = s.sp & 0xFFFF;  // SP
      this.lineMap = asmResult.lineMap || new Map();

      for (const blob of asmResult.blobs) {
        for (let i = 0; i < blob.bytes.length; i++) {
          const p = phys(blob.seg, blob.offset + i);
          this.mem[p] = blob.bytes[i] & 0xFF;
        }
      }
      this.syncPrev();
      this.status = 'ready';
    }

    // ---- Registers helpers ----
    getReg16(idx) { return this.regs[idx]; }
    setReg16(idx, val) { this.regs[idx] = val & 0xFFFF; }

    getReg8(idx) {
      // 0:AL,1:CL,2:DL,3:BL,4:AH,5:CH,6:DH,7:BH
      return idx < 4 ? (this.regs[idx] & 0xFF) : ((this.regs[idx - 4] >> 8) & 0xFF);
    }
    setReg8(idx, val) {
      const b = val & 0xFF;
      if (idx < 4) this.regs[idx] = (this.regs[idx] & 0xFF00) | b;
      else this.regs[idx - 4] = (this.regs[idx - 4] & 0x00FF) | (b << 8);
    }

    getSeg(idx) { return this.sregs[idx]; }
    setSeg(idx, val) { this.sregs[idx] = val & 0xFFFF; }

    getRegByName(name) {
      const up = name.toUpperCase();
      if (up === 'IP') return this.ip;
      if (up === 'FLAGS') return this.flags;
      const i16 = REG16.indexOf(up);
      if (i16 >= 0) return this.regs[i16];
      const iS = SEGREG.indexOf(up);
      if (iS >= 0) return this.sregs[iS];
      const i8 = REG8.indexOf(up);
      if (i8 >= 0) return this.getReg8(i8);
      return 0;
    }

    setRegByName(name, val) {
      const up = name.toUpperCase();
      if (up === 'IP') { this.ip = val & 0xFFFF; return; }
      if (up === 'FLAGS') { this.setFlagsWord(val); return; }
      const i16 = REG16.indexOf(up);
      if (i16 >= 0) { this.regs[i16] = val & 0xFFFF; return; }
      const iS = SEGREG.indexOf(up);
      if (iS >= 0) { this.sregs[iS] = val & 0xFFFF; return; }
      const i8 = REG8.indexOf(up);
      if (i8 >= 0) { this.setReg8(i8, val); }
    }

    // ---- Flags ----
    getFlag(bit) { return (this.flags >> bit) & 1; }
    setFlag(bit, v) {
      if (v) this.flags |= (1 << bit);
      else this.flags &= ~(1 << bit);
      this.flags = (this.flags | FLAGS_FIXED_ONE) & ~FLAGS_FIXED_ZERO;
    }
    setFlagsWord(w) {
      this.flags = ((w & 0xFFFF) | FLAGS_FIXED_ONE) & ~FLAGS_FIXED_ZERO;
    }
    get CF() { return this.getFlag(0); }
    get PF() { return this.getFlag(2); }
    get AF() { return this.getFlag(4); }
    get ZF() { return this.getFlag(6); }
    get SF() { return this.getFlag(7); }
    get TF() { return this.getFlag(8); }
    get IF() { return this.getFlag(9); }
    get DF() { return this.getFlag(10); }
    get OF() { return this.getFlag(11); }

    updateZSP(val, isWord) {
      const masked = isWord ? (val & 0xFFFF) : (val & 0xFF);
      this.setFlag(6, masked === 0 ? 1 : 0);
      this.setFlag(7, (isWord ? (masked & 0x8000) : (masked & 0x80)) ? 1 : 0);
      this.setFlag(2, evenParity(masked));
    }

    // ---- Memory ----
    readU8(seg, off) {
      const p = phys(seg, off);
      this.lastAccess.read = { addr: p, size: 1 };
      return this.mem[p];
    }
    readU16(seg, off) {
      const p0 = phys(seg, off);
      const p1 = phys(seg, (off + 1) & 0xFFFF);
      this.lastAccess.read = { addr: p0, size: 2 };
      return this.mem[p0] | (this.mem[p1] << 8);
    }
    writeU8(seg, off, val) {
      const p = phys(seg, off);
      const b = val & 0xFF;
      this.mem[p] = b;
      this.lastAccess.write = { addr: p, size: 1 };
      if (p < 0x0400) {
        this.customIVTs.add(p >> 2);
      }
      if ((p >= 0xB8000 && p < 0xB8FA0) || (p >= 0xA0000 && p < 0xAFA00)) {
        this.videoDirty = true;
      }
    }
    writeU16(seg, off, val) {
      this.writeU8(seg, off, val & 0xFF);
      this.writeU8(seg, (off + 1) & 0xFFFF, (val >> 8) & 0xFF);
    }

    push16(val) {
      this.regs[4] = (this.regs[4] - 2) & 0xFFFF;
      this.writeU16(this.sregs[2], this.regs[4], val);
    }
    pop16() {
      const v = this.readU16(this.sregs[2], this.regs[4]);
      this.regs[4] = (this.regs[4] + 2) & 0xFFFF;
      return v;
    }

    // ---- Text Video helpers (B800:0000, 80x25) ----
    clearTextScreen(attr = 0x07) {
      for (let i = 0; i < 80 * 25; i++) {
        this.mem[0xB8000 + i * 2] = 0x20;
        this.mem[0xB8000 + i * 2 + 1] = attr;
      }
      this.cursorRow = 0;
      this.cursorCol = 0;
      this.videoDirty = true;
    }

    scrollUp(lines = 1, attr = 0x07, r1 = 0, c1 = 0, r2 = 24, c2 = 79) {
      if (lines === 0) {
        for (let r = r1; r <= r2; r++) {
          for (let c = c1; c <= c2; c++) {
            const p = 0xB8000 + (r * 80 + c) * 2;
            this.mem[p] = 0x20;
            this.mem[p + 1] = attr;
          }
        }
      } else {
        for (let r = r1; r <= r2; r++) {
          const srcR = r + lines;
          for (let c = c1; c <= c2; c++) {
            const dst = 0xB8000 + (r * 80 + c) * 2;
            if (srcR <= r2) {
              const src = 0xB8000 + (srcR * 80 + c) * 2;
              this.mem[dst] = this.mem[src];
              this.mem[dst + 1] = this.mem[src + 1];
            } else {
              this.mem[dst] = 0x20;
              this.mem[dst + 1] = attr;
            }
          }
        }
      }
      this.videoDirty = true;
    }

    scrollDown(lines = 1, attr = 0x07, r1 = 0, c1 = 0, r2 = 24, c2 = 79) {
      if (lines === 0) { this.scrollUp(0, attr, r1, c1, r2, c2); return; }
      for (let r = r2; r >= r1; r--) {
        const srcR = r - lines;
        for (let c = c1; c <= c2; c++) {
          const dst = 0xB8000 + (r * 80 + c) * 2;
          if (srcR >= r1) {
            const src = 0xB8000 + (srcR * 80 + c) * 2;
            this.mem[dst] = this.mem[src];
            this.mem[dst + 1] = this.mem[src + 1];
          } else {
            this.mem[dst] = 0x20;
            this.mem[dst + 1] = attr;
          }
        }
      }
      this.videoDirty = true;
    }

    putTeletypeChar(chByte, attr = 0x07) {
      const ch = chByte & 0xFF;
      if (ch === 0x0D) { // CR
        this.cursorCol = 0;
      } else if (ch === 0x0A) { // LF
        this.cursorRow++;
      } else if (ch === 0x08) { // BS
        if (this.cursorCol > 0) this.cursorCol--;
        const p = 0xB8000 + (this.cursorRow * 80 + this.cursorCol) * 2;
        this.mem[p] = 0x20;
      } else if (ch === 0x09) { // TAB
        this.cursorCol = Math.min(79, (this.cursorCol + 8) & ~7);
      } else if (ch === 0x07) {
        // BEL (no-op)
      } else {
        const p = 0xB8000 + (this.cursorRow * 80 + this.cursorCol) * 2;
        this.mem[p] = ch;
        this.mem[p + 1] = attr;
        this.cursorCol++;
        if (this.cursorCol >= 80) {
          this.cursorCol = 0;
          this.cursorRow++;
        }
      }
      if (this.cursorRow >= 25) {
        this.scrollUp(1, 0x07);
        this.cursorRow = 24;
      }
      this.videoDirty = true;
    }

    // ---- Keyboard input ----
    feedKey(ascii, scan = 0) {
      this.keyQueue.push({ ascii: ascii & 0xFF, scan: scan & 0xFF });
      if (this.status === 'waiting_key' && this.waitingFor) {
        this.processWaitingInput();
      }
    }

    processWaitingInput() {
      const w = this.waitingFor;
      if (!w) return false;

      if (w.type === 'int21_01' || w.type === 'int21_08') {
        if (this.keyQueue.length === 0) return false;
        const k = this.keyQueue.shift();
        this.setReg8(0, k.ascii); // AL
        if (w.type === 'int21_01') this.putTeletypeChar(k.ascii, 0x07);
        this.waitingFor = null;
        this.status = 'paused';
        return true;
      }

      if (w.type === 'int16_00') {
        if (this.keyQueue.length === 0) return false;
        const k = this.keyQueue.shift();
        this.setReg8(0, k.ascii); // AL
        this.setReg8(4, k.scan);  // AH
        this.waitingFor = null;
        this.status = 'paused';
        return true;
      }

      if (w.type === 'int21_0a') {
        while (this.keyQueue.length > 0) {
          const k = this.keyQueue.shift();
          const ch = k.ascii;
          if (ch === 0x0D || ch === 0x0A) { // Enter finishes line
            this.writeU8(w.seg, (w.off + 1) & 0xFFFF, w.curLen);
            this.writeU8(w.seg, (w.off + 2 + w.curLen) & 0xFFFF, 0x0D);
            this.putTeletypeChar(0x0D, 0x07);
            this.waitingFor = null;
            this.status = 'paused';
            return true;
          } else if (ch === 0x08) { // Backspace
            if (w.curLen > 0) {
              w.curLen--;
              this.putTeletypeChar(0x08, 0x07);
            }
          } else if (ch >= 0x20 && w.curLen < w.maxLen - 1) {
            this.writeU8(w.seg, (w.off + 2 + w.curLen) & 0xFFFF, ch);
            w.curLen++;
            this.putTeletypeChar(ch, 0x07);
          }
        }
        return false;
      }
      return false;
    }

    // ---- Interrupt Dispatch ----
    triggerInterrupt(intNum) {
      const n = intNum & 0xFF;
      const vecOff = this.readU16(0x0000, n * 4);
      const vecSeg = this.readU16(0x0000, n * 4 + 2);

      // If custom user ISR installed in IVT, push FLAGS, CS, IP and jump to it!
      if (vecSeg !== BIOS_SEG) {
        this.push16(this.flags);
        this.push16(this.sregs[1]); // CS
        this.push16(this.ip);
        this.setFlag(9, 0); // IF=0
        this.setFlag(8, 0); // TF=0
        this.sregs[1] = vecSeg;
        this.ip = vecOff;
        return;
      }

      // Built-in BIOS / DOS interrupt handlers
      const ah = this.getReg8(4);
      const al = this.getReg8(0);

      if (n === 0x00) {
        this.status = 'error';
        this.errorMsg = 'Division Error (INT 00h): Divide by zero or quotient overflow.';
        return;
      }
      if (n === 0x03) {
        this.status = 'paused';
        return;
      }
      if (n === 0x04) {
        this.status = 'paused';
        return;
      }
      if (n === 0x20) {
        this.status = 'halted';
        this.exitCode = 0;
        return;
      }
      if (n === 0x11) {
        this.regs[0] = 0x0021;
        return;
      }
      if (n === 0x12) {
        this.regs[0] = 640; // 640 KB
        return;
      }
      if (n === 0x1A) {
        if (ah === 0x00) {
          this.timerTick = (this.timerTick + 1) & 0xFFFFFFFF;
          this.regs[1] = (this.timerTick >>> 16) & 0xFFFF; // CX
          this.regs[2] = this.timerTick & 0xFFFF;          // DX
          this.setReg8(0, 0);
        }
        return;
      }
      if (n === 0x16) {
        if (ah === 0x00) {
          if (this.keyQueue.length > 0) {
            const k = this.keyQueue.shift();
            this.setReg8(0, k.ascii);
            this.setReg8(4, k.scan);
          } else {
            this.waitingFor = { type: 'int16_00' };
            this.status = 'waiting_key';
          }
        } else if (ah === 0x01) {
          if (this.keyQueue.length > 0) {
            const k = this.keyQueue[0];
            this.setReg8(0, k.ascii);
            this.setReg8(4, k.scan);
            this.setFlag(6, 0); // ZF=0: key available
          } else {
            this.setFlag(6, 1); // ZF=1: no key
          }
        } else if (ah === 0x02) {
          this.setReg8(0, 0);
        }
        return;
      }
      if (n === 0x10) {
        if (ah === 0x00) {
          this.videoMode = al;
          this.writeU8(0x0040, 0x0049, al);
          if (al === 0x13) {
            this.mem.fill(0, 0xA0000, 0xAFA00);
          } else {
            this.clearTextScreen(0x07);
          }
          this.videoDirty = true;
        } else if (ah === 0x02) {
          this.cursorRow = Math.min(24, this.getReg8(6)); // DH
          this.cursorCol = Math.min(79, this.getReg8(2)); // DL
          this.videoDirty = true;
        } else if (ah === 0x03) {
          this.setReg8(6, this.cursorRow);
          this.setReg8(2, this.cursorCol);
          this.regs[1] = 0x0607;
        } else if (ah === 0x06) {
          this.scrollUp(al, this.getReg8(7), this.getReg8(5), this.getReg8(1), this.getReg8(6), this.getReg8(2));
        } else if (ah === 0x07) {
          this.scrollDown(al, this.getReg8(7), this.getReg8(5), this.getReg8(1), this.getReg8(6), this.getReg8(2));
        } else if (ah === 0x08) {
          const p = 0xB8000 + (this.cursorRow * 80 + this.cursorCol) * 2;
          this.setReg8(0, this.mem[p]);
          this.setReg8(4, this.mem[p + 1]);
        } else if (ah === 0x09 || ah === 0x0A) {
          const count = this.regs[1]; // CX
          const attr = ah === 0x09 ? this.getReg8(3) : null; // BL
          let r = this.cursorRow, c = this.cursorCol;
          for (let i = 0; i < count; i++) {
            const p = 0xB8000 + (r * 80 + c) * 2;
            this.mem[p] = al;
            if (attr !== null) this.mem[p + 1] = attr;
            c++;
            if (c >= 80) { c = 0; r = Math.min(24, r + 1); }
          }
          this.videoDirty = true;
        } else if (ah === 0x0C) { // Write pixel (mode 13h)
          const x = this.regs[1], y = this.regs[2];
          if (x < 320 && y < 200) {
            this.mem[0xA0000 + y * 320 + x] = al;
            this.videoDirty = true;
          }
        } else if (ah === 0x0D) { // Read pixel
          const x = this.regs[1], y = this.regs[2];
          this.setReg8(0, (x < 320 && y < 200) ? this.mem[0xA0000 + y * 320 + x] : 0);
        } else if (ah === 0x0E) {
          this.putTeletypeChar(al, this.getReg8(3) || 0x07);
        } else if (ah === 0x0F) {
          this.setReg8(0, this.videoMode);
          this.setReg8(4, 80);
          this.setReg8(7, 0);
        } else if (ah === 0x13) {
          const len = this.regs[1];
          const attr = this.getReg8(3);
          const es = this.sregs[0];
          let bp = this.regs[5];
          this.cursorRow = Math.min(24, this.getReg8(6));
          this.cursorCol = Math.min(79, this.getReg8(2));
          for (let i = 0; i < len; i++) {
            this.putTeletypeChar(this.readU8(es, (bp + i) & 0xFFFF), attr);
          }
        }
        return;
      }
      if (n === 0x21) {
        if (ah === 0x00 || ah === 0x4C) {
          this.exitCode = ah === 0x4C ? al : 0;
          this.status = 'halted';
        } else if (ah === 0x01) {
          if (this.keyQueue.length > 0) {
            const k = this.keyQueue.shift();
            this.setReg8(0, k.ascii);
            this.putTeletypeChar(k.ascii, 0x07);
          } else {
            this.waitingFor = { type: 'int21_01' };
            this.status = 'waiting_key';
          }
        } else if (ah === 0x02) {
          this.putTeletypeChar(this.getReg8(2), 0x07); // DL
        } else if (ah === 0x06) {
          const dl = this.getReg8(2);
          if (dl === 0xFF) {
            if (this.keyQueue.length > 0) {
              this.setReg8(0, this.keyQueue.shift().ascii);
              this.setFlag(6, 0);
            } else {
              this.setReg8(0, 0);
              this.setFlag(6, 1);
            }
          } else {
            this.putTeletypeChar(dl, 0x07);
          }
        } else if (ah === 0x07 || ah === 0x08) {
          if (this.keyQueue.length > 0) {
            this.setReg8(0, this.keyQueue.shift().ascii);
          } else {
            this.waitingFor = { type: 'int21_08' };
            this.status = 'waiting_key';
          }
        } else if (ah === 0x09) {
          const ds = this.sregs[3];
          let off = this.regs[2]; // DX
          for (let guard = 0; guard < 4096; guard++) {
            const b = this.readU8(ds, off);
            if (b === 0x24) break; // '$'
            this.putTeletypeChar(b, 0x07);
            off = (off + 1) & 0xFFFF;
          }
        } else if (ah === 0x0A) {
          const ds = this.sregs[3];
          const off = this.regs[2];
          const maxLen = this.readU8(ds, off) || 1;
          this.waitingFor = { type: 'int21_0a', seg: ds, off, maxLen, curLen: 0 };
          this.status = 'waiting_key';
          this.processWaitingInput();
        } else if (ah === 0x0B) {
          this.setReg8(0, this.keyQueue.length > 0 ? 0xFF : 0x00);
        } else if (ah === 0x0C) {
          this.keyQueue = [];
          if ([0x01, 0x06, 0x07, 0x08, 0x0A].includes(al)) {
            this.setReg8(4, al);
            this.triggerInterrupt(0x21);
          }
        } else if (ah === 0x2A) {
          const d = new Date();
          this.regs[1] = d.getFullYear();
          this.setReg8(6, d.getMonth() + 1);
          this.setReg8(2, d.getDate());
          this.setReg8(0, d.getDay());
        } else if (ah === 0x2C) {
          const d = new Date();
          this.setReg8(5, d.getHours());
          this.setReg8(1, d.getMinutes());
          this.setReg8(6, d.getSeconds());
          this.setReg8(2, Math.floor(d.getMilliseconds() / 10));
        } else if (ah === 0x40) {
          const handle = this.regs[3]; // BX
          const count = this.regs[1];  // CX
          const ds = this.sregs[3];
          const dx = this.regs[2];
          if (handle === 1 || handle === 2) {
            for (let i = 0; i < count; i++) {
              this.putTeletypeChar(this.readU8(ds, (dx + i) & 0xFFFF), 0x07);
            }
            this.regs[0] = count;
            this.setFlag(0, 0);
          } else {
            this.regs[0] = 6; // invalid handle
            this.setFlag(0, 1);
          }
        } else if (ah === 0x30) {
          this.regs[0] = 0x0005; // DOS 5.0
        }
      }
    }

    // ---- I/O Ports ----
    inPort(port, isWord) {
      const p = port & 0xFFFF;
      let val;
      if (p === 0x14) val = this.switches & 0xFF;
      else if (p === 0x16) { this.timerTick = (this.timerTick + 1) & 0xFF; val = this.timerTick; }
      else val = isWord ? (this.ports[p] | (this.ports[(p + 1) & 0xFFFF] << 8)) : this.ports[p];
      this.ioLog.push({ dir: 'IN', port: p, val, isWord, step: this.instructionsExecuted });
      if (this.ioLog.length > MAX_IO_LOG) this.ioLog.shift();
      return val;
    }
    outPort(port, val, isWord) {
      const p = port & 0xFFFF;
      if (isWord) {
        this.ports[p] = val & 0xFF;
        this.ports[(p + 1) & 0xFFFF] = (val >> 8) & 0xFF;
      } else {
        this.ports[p] = val & 0xFF;
      }
      this.ioLog.push({ dir: 'OUT', port: p, val: isWord ? (val & 0xFFFF) : (val & 0xFF), isWord, step: this.instructionsExecuted });
      if (this.ioLog.length > MAX_IO_LOG) this.ioLog.shift();
      if (this.onHardwareChange) this.onHardwareChange(p, val);
    }

    // ---- ALU & Shift Flag helpers ----
    execALU(op, dst, src, isWord) {
      const mask = isWord ? 0xFFFF : 0xFF;
      const signBit = isWord ? 0x8000 : 0x80;
      const a = dst & mask, b = src & mask;
      let res = 0;

      if (op === 0 || op === 2) { // ADD / ADC
        const c = (op === 2 && this.CF) ? 1 : 0;
        const full = a + b + c;
        res = full & mask;
        this.setFlag(0, full > mask ? 1 : 0); // CF
        this.setFlag(4, (((a & 0xF) + (b & 0xF) + c) > 0xF) ? 1 : 0); // AF
        this.setFlag(11, (((a ^ res) & (b ^ res) & signBit) !== 0) ? 1 : 0); // OF
        this.updateZSP(res, isWord);
      } else if (op === 1) { // OR
        res = (a | b) & mask;
        this.setFlag(0, 0); this.setFlag(11, 0);
        this.updateZSP(res, isWord);
      } else if (op === 4) { // AND
        res = (a & b) & mask;
        this.setFlag(0, 0); this.setFlag(11, 0);
        this.updateZSP(res, isWord);
      } else if (op === 6) { // XOR
        res = (a ^ b) & mask;
        this.setFlag(0, 0); this.setFlag(11, 0);
        this.updateZSP(res, isWord);
      } else if (op === 3 || op === 5 || op === 7) { // SBB / SUB / CMP
        const c = (op === 3 && this.CF) ? 1 : 0;
        const full = a - b - c;
        res = full & mask;
        this.setFlag(0, full < 0 ? 1 : 0); // CF borrow
        this.setFlag(4, (((a & 0xF) - (b & 0xF) - c) < 0) ? 1 : 0); // AF borrow
        this.setFlag(11, (((a ^ b) & (a ^ res) & signBit) !== 0) ? 1 : 0); // OF
        this.updateZSP(res, isWord);
        if (op === 7) return a; // CMP discards result
      }
      return res;
    }

    execShift(op, val, count, isWord) {
      const bits = isWord ? 16 : 8;
      const mask = isWord ? 0xFFFF : 0xFF;
      const msb = isWord ? 0x8000 : 0x80;
      let v = val & mask;
      const cnt = count & 0x1F;
      if (cnt === 0) return v;

      let cf = this.CF;
      for (let i = 0; i < cnt; i++) {
        if (op === 0) { // ROL
          cf = (v & msb) ? 1 : 0;
          v = ((v << 1) | cf) & mask;
        } else if (op === 1) { // ROR
          cf = v & 1;
          v = ((v >>> 1) | (cf << (bits - 1))) & mask;
        } else if (op === 2) { // RCL
          const newCf = (v & msb) ? 1 : 0;
          v = ((v << 1) | cf) & mask;
          cf = newCf;
        } else if (op === 3) { // RCR
          const newCf = v & 1;
          v = ((v >>> 1) | (cf << (bits - 1))) & mask;
          cf = newCf;
        } else if (op === 4 || op === 6) { // SHL / SAL
          cf = (v & msb) ? 1 : 0;
          v = (v << 1) & mask;
        } else if (op === 5) { // SHR
          cf = v & 1;
          v = (v >>> 1) & mask;
        } else if (op === 7) { // SAR
          const s = v & msb;
          cf = v & 1;
          v = ((v >>> 1) | s) & mask;
        }
      }
      this.setFlag(0, cf);
      if (op >= 4) {
        this.updateZSP(v, isWord);
      }
      if (cnt === 1) {
        if (op === 0 || op === 2 || op === 4 || op === 6) {
          this.setFlag(11, ((v & msb) ? 1 : 0) ^ cf);
        } else if (op === 1 || op === 3) {
          const bTop = (v & msb) ? 1 : 0;
          const bNext = (v & (msb >>> 1)) ? 1 : 0;
          this.setFlag(11, bTop ^ bNext);
        } else if (op === 5) {
          this.setFlag(11, (val & msb) ? 1 : 0);
        } else if (op === 7) {
          this.setFlag(11, 0);
        }
      }
      return v;
    }

    // ---- Snapshot for Step Back ----
    saveSnapshot() {
      this.undoStack.push({
        regs: new Uint16Array(this.regs),
        sregs: new Uint16Array(this.sregs),
        ip: this.ip,
        flags: this.flags,
        memDelta: null, // lightweight; for small snapshots clone active regions only if needed
        mem: this.mem.slice(0),
        ports: this.ports.slice(0),
        cursorRow: this.cursorRow,
        cursorCol: this.cursorCol,
        videoMode: this.videoMode,
        instructionsExecuted: this.instructionsExecuted,
        cycles: this.cycles,
        status: this.status
      });
      if (this.undoStack.length > MAX_UNDO) this.undoStack.shift();
    }

    stepBack() {
      if (this.undoStack.length === 0) return false;
      const snap = this.undoStack.pop();
      this.regs.set(snap.regs);
      this.sregs.set(snap.sregs);
      this.ip = snap.ip;
      this.flags = snap.flags;
      this.mem.set(snap.mem);
      this.ports.set(snap.ports);
      this.cursorRow = snap.cursorRow;
      this.cursorCol = snap.cursorCol;
      this.videoMode = snap.videoMode;
      this.instructionsExecuted = snap.instructionsExecuted;
      this.cycles = snap.cycles;
      this.status = 'paused';
      this.waitingFor = null;
      this.errorMsg = null;
      this.videoDirty = true;
      if (this.trace.length > 0) this.trace.pop();
      this.syncPrev();
      return true;
    }

    syncPrev() {
      this.prevRegs.set(this.regs);
      this.prevSregs.set(this.sregs);
      this.prevFlags = this.flags;
      this.prevIP = this.ip;
    }

    computeDiffs() {
      this.lastChangedRegs.clear();
      this.lastChangedFlags.clear();
      for (let i = 0; i < 8; i++) {
        if (this.regs[i] !== this.prevRegs[i]) this.lastChangedRegs.add(REG16[i]);
      }
      for (let i = 0; i < 4; i++) {
        if (this.sregs[i] !== this.prevSregs[i]) this.lastChangedRegs.add(SEGREG[i]);
      }
      if (this.ip !== this.prevIP) this.lastChangedRegs.add('IP');
      for (const f of Data.FLAGS_DEF) {
        if (((this.flags >> f.bit) & 1) !== ((this.prevFlags >> f.bit) & 1)) {
          this.lastChangedFlags.add(f.name);
        }
      }
    }

    // ---- Fetch / Decode / Execute 1 instruction ----
    step(recordUndo = true) {
      if (this.status === 'halted' || this.status === 'error' || this.status === 'waiting_key') {
        return false;
      }

      if (recordUndo && this.undoStack.length <= MAX_UNDO) {
        this.saveSnapshot();
      }

      this.syncPrev();
      this.lastAccess.read = null;
      this.lastAccess.write = null;

      const shouldTrace = recordUndo || this.trace.length < 150;
      const startCS = this.sregs[1];
      const startIP = this.ip;
      const startPhys = phys(startCS, startIP);
      const dis = shouldTrace ? Disasm.decodeAt(this.mem, startCS, startIP) : null;

      const fetchU8 = () => {
        const b = this.mem[phys(this.sregs[1], this.ip)];
        this.ip = (this.ip + 1) & 0xFFFF;
        return b;
      };
      const fetchU16 = () => {
        const lo = fetchU8(), hi = fetchU8();
        return lo | (hi << 8);
      };

      // Prefixes
      let segOverride = -1; // -1 none, 0:ES, 1:CS, 2:SS, 3:DS
      let rep = 0; // 0 none, 1 REP/REPE, 2 REPNE
      let op = 0;
      for (let k = 0; k < 4; k++) {
        op = fetchU8();
        if (op === 0x26) segOverride = 0;
        else if (op === 0x2E) segOverride = 1;
        else if (op === 0x36) segOverride = 2;
        else if (op === 0x3E) segOverride = 3;
        else if (op === 0xF0) { /* LOCK */ }
        else if (op === 0xF2) rep = 2;
        else if (op === 0xF3) rep = 1;
        else break;
      }

      const dataSegFor = (rm) => {
        if (segOverride >= 0) return this.sregs[segOverride];
        const defName = RM16_DEFAULT_SEG[rm];
        return this.sregs[SEGREG.indexOf(defName)];
      };
      const dsSeg = segOverride >= 0 ? this.sregs[segOverride] : this.sregs[3];

      const decodeModRM = () => {
        const m = fetchU8();
        const mod = (m >> 6) & 3;
        const reg = (m >> 3) & 7;
        const rm = m & 7;
        let eaSeg = 0, eaOff = 0;
        if (mod !== 3) {
          if (mod === 0 && rm === 6) {
            eaSeg = segOverride >= 0 ? this.sregs[segOverride] : this.sregs[3];
            eaOff = fetchU16();
          } else {
            const [ax, cx, dx, bx, sp, bp, si, di] = this.regs;
            let base = 0;
            if (rm === 0) base = bx + si;
            else if (rm === 1) base = bx + di;
            else if (rm === 2) base = bp + si;
            else if (rm === 3) base = bp + di;
            else if (rm === 4) base = si;
            else if (rm === 5) base = di;
            else if (rm === 6) base = bp;
            else base = bx;
            if (mod === 1) base += s8(fetchU8());
            else if (mod === 2) base += s16(fetchU16());
            eaSeg = dataSegFor(rm);
            eaOff = base & 0xFFFF;
          }
        }
        return { mod, reg, rm, eaSeg, eaOff };
      };

      const readRM = (x, isWord) => {
        if (x.mod === 3) return isWord ? this.regs[x.rm] : this.getReg8(x.rm);
        return isWord ? this.readU16(x.eaSeg, x.eaOff) : this.readU8(x.eaSeg, x.eaOff);
      };
      const writeRM = (x, isWord, val) => {
        if (x.mod === 3) {
          if (isWord) this.regs[x.rm] = val & 0xFFFF;
          else this.setReg8(x.rm, val);
        } else {
          if (isWord) this.writeU16(x.eaSeg, x.eaOff, val);
          else this.writeU8(x.eaSeg, x.eaOff, val);
        }
      };

      let stepCycles = 4;

      try {
        // ALU 0x00..0x3F
        if (op <= 0x3F) {
          const grp = (op >> 3) & 7;
          const sub = op & 7;
          if (sub <= 5) {
            const isW = (sub & 1) === 1;
            if (sub <= 1) {
              const x = decodeModRM();
              const res = this.execALU(grp, readRM(x, isW), isW ? this.regs[x.reg] : this.getReg8(x.reg), isW);
              if (grp !== 7) writeRM(x, isW, res);
            } else if (sub <= 3) {
              const x = decodeModRM();
              const res = this.execALU(grp, isW ? this.regs[x.reg] : this.getReg8(x.reg), readRM(x, isW), isW);
              if (grp !== 7) { if (isW) this.regs[x.reg] = res; else this.setReg8(x.reg, res); }
            } else {
              const imm = isW ? fetchU16() : fetchU8();
              const res = this.execALU(grp, isW ? this.regs[0] : this.getReg8(0), imm, isW);
              if (grp !== 7) { if (isW) this.regs[0] = res; else this.setReg8(0, res); }
            }
          } else if (sub === 6 && grp < 4) {
            this.push16(this.sregs[grp]);
          } else if (sub === 7 && grp < 4) {
            this.sregs[grp] = this.pop16();
          } else if (op === 0x27) { // DAA
            const oldAL = this.getReg8(0), oldCF = this.CF;
            let al = oldAL;
            if ((al & 0x0F) > 9 || this.AF) { al = (al + 6) & 0xFF; this.setFlag(4, 1); }
            else this.setFlag(4, 0);
            if (oldAL > 0x99 || oldCF) { al = (al + 0x60) & 0xFF; this.setFlag(0, 1); }
            else this.setFlag(0, 0);
            this.setReg8(0, al);
            this.updateZSP(al, false);
          } else if (op === 0x2F) { // DAS
            const oldAL = this.getReg8(0), oldCF = this.CF;
            let al = oldAL;
            if ((al & 0x0F) > 9 || this.AF) { al = (al - 6) & 0xFF; this.setFlag(4, 1); }
            else this.setFlag(4, 0);
            if (oldAL > 0x99 || oldCF) { al = (al - 0x60) & 0xFF; this.setFlag(0, 1); }
            else this.setFlag(0, 0);
            this.setReg8(0, al);
            this.updateZSP(al, false);
          } else if (op === 0x37) { // AAA
            if ((this.getReg8(0) & 0x0F) > 9 || this.AF) {
              this.regs[0] = (this.regs[0] + 0x0106) & 0xFFFF;
              this.setFlag(4, 1); this.setFlag(0, 1);
            } else { this.setFlag(4, 0); this.setFlag(0, 0); }
            this.setReg8(0, this.getReg8(0) & 0x0F);
          } else if (op === 0x3F) { // AAS
            if ((this.getReg8(0) & 0x0F) > 9 || this.AF) {
              this.regs[0] = (this.regs[0] - 0x0106) & 0xFFFF;
              this.setFlag(4, 1); this.setFlag(0, 1);
            } else { this.setFlag(4, 0); this.setFlag(0, 0); }
            this.setReg8(0, this.getReg8(0) & 0x0F);
          }
        }
        // INC / DEC / PUSH / POP r16
        else if (op >= 0x40 && op <= 0x47) {
          const r = op - 0x40, old = this.regs[r], res = (old + 1) & 0xFFFF;
          this.regs[r] = res;
          this.setFlag(4, ((old & 0xF) + 1) > 0xF ? 1 : 0);
          this.setFlag(11, old === 0x7FFF ? 1 : 0);
          this.updateZSP(res, true);
        }
        else if (op >= 0x48 && op <= 0x4F) {
          const r = op - 0x48, old = this.regs[r], res = (old - 1) & 0xFFFF;
          this.regs[r] = res;
          this.setFlag(4, (old & 0xF) === 0 ? 1 : 0);
          this.setFlag(11, old === 0x8000 ? 1 : 0);
          this.updateZSP(res, true);
        }
        else if (op >= 0x50 && op <= 0x57) this.push16(this.regs[op - 0x50]);
        else if (op >= 0x58 && op <= 0x5F) this.regs[op - 0x58] = this.pop16();
        // 80186+ PUSH imm convenience
        else if (op === 0x68) this.push16(fetchU16());
        else if (op === 0x6A) this.push16(s8(fetchU8()) & 0xFFFF);
        // Jcc
        else if (op >= 0x70 && op <= 0x7F) {
          const rel = s8(fetchU8());
          let take = false;
          switch (op & 0xF) {
            case 0x0: take = this.OF === 1; break;
            case 0x1: take = this.OF === 0; break;
            case 0x2: take = this.CF === 1; break;
            case 0x3: take = this.CF === 0; break;
            case 0x4: take = this.ZF === 1; break;
            case 0x5: take = this.ZF === 0; break;
            case 0x6: take = this.CF === 1 || this.ZF === 1; break;
            case 0x7: take = this.CF === 0 && this.ZF === 0; break;
            case 0x8: take = this.SF === 1; break;
            case 0x9: take = this.SF === 0; break;
            case 0xA: take = this.PF === 1; break;
            case 0xB: take = this.PF === 0; break;
            case 0xC: take = this.SF !== this.OF; break;
            case 0xD: take = this.SF === this.OF; break;
            case 0xE: take = this.ZF === 1 || this.SF !== this.OF; break;
            case 0xF: take = this.ZF === 0 && this.SF === this.OF; break;
          }
          if (take) { this.ip = (this.ip + rel) & 0xFFFF; stepCycles = 16; }
        }
        // Group 1 ALU r/m, imm
        else if (op >= 0x80 && op <= 0x83) {
          const isW = (op & 1) === 1;
          const x = decodeModRM();
          const imm = op === 0x81 ? fetchU16() : op === 0x83 ? (s8(fetchU8()) & 0xFFFF) : fetchU8();
          const res = this.execALU(x.reg, readRM(x, isW), imm, isW);
          if (x.reg !== 7) writeRM(x, isW, res);
        }
        else if (op === 0x84 || op === 0x85) {
          const isW = op === 0x85;
          const x = decodeModRM();
          this.execALU(4, readRM(x, isW), isW ? this.regs[x.reg] : this.getReg8(x.reg), isW);
        }
        else if (op === 0x86 || op === 0x87) {
          const isW = op === 0x87;
          const x = decodeModRM();
          const a = readRM(x, isW);
          const b = isW ? this.regs[x.reg] : this.getReg8(x.reg);
          writeRM(x, isW, b);
          if (isW) this.regs[x.reg] = a; else this.setReg8(x.reg, a);
        }
        else if (op === 0x88) { const x = decodeModRM(); writeRM(x, false, this.getReg8(x.reg)); }
        else if (op === 0x89) { const x = decodeModRM(); writeRM(x, true, this.regs[x.reg]); }
        else if (op === 0x8A) { const x = decodeModRM(); this.setReg8(x.reg, readRM(x, false)); }
        else if (op === 0x8B) { const x = decodeModRM(); this.regs[x.reg] = readRM(x, true); }
        else if (op === 0x8C) { const x = decodeModRM(); writeRM(x, true, this.sregs[x.reg & 3]); }
        else if (op === 0x8D) { const x = decodeModRM(); this.regs[x.reg] = x.eaOff; } // LEA
        else if (op === 0x8E) { const x = decodeModRM(); this.sregs[x.reg & 3] = readRM(x, true); }
        else if (op === 0x8F) { const x = decodeModRM(); writeRM(x, true, this.pop16()); }
        else if (op === 0x90) { /* NOP */ }
        else if (op >= 0x91 && op <= 0x97) {
          const r = op - 0x90;
          const tmp = this.regs[0]; this.regs[0] = this.regs[r]; this.regs[r] = tmp;
        }
        else if (op === 0x98) { // CBW
          this.regs[0] = s8(this.getReg8(0)) & 0xFFFF;
        }
        else if (op === 0x99) { // CWD
          this.regs[2] = (this.regs[0] & 0x8000) ? 0xFFFF : 0x0000;
        }
        else if (op === 0x9A) { // CALL far
          const off = fetchU16(), sg = fetchU16();
          this.push16(this.sregs[1]); this.push16(this.ip);
          this.sregs[1] = sg; this.ip = off;
        }
        else if (op === 0x9B) { /* WAIT */ }
        else if (op === 0x9C) this.push16(this.flags);
        else if (op === 0x9D) this.setFlagsWord(this.pop16());
        else if (op === 0x9E) { // SAHF
          const ah = this.getReg8(4);
          this.flags = ((this.flags & 0xFF00) | (ah & 0xD5) | FLAGS_FIXED_ONE) & ~FLAGS_FIXED_ZERO;
        }
        else if (op === 0x9F) this.setReg8(4, this.flags & 0xFF); // LAHF
        else if (op === 0xA0) this.setReg8(0, this.readU8(dsSeg, fetchU16()));
        else if (op === 0xA1) this.regs[0] = this.readU16(dsSeg, fetchU16());
        else if (op === 0xA2) this.writeU8(dsSeg, fetchU16(), this.getReg8(0));
        else if (op === 0xA3) this.writeU16(dsSeg, fetchU16(), this.regs[0]);
        // String ops (with optional REP/REPE/REPNE)
        else if (op >= 0xA4 && op <= 0xA7 || op >= 0xAA && op <= 0xAF) {
          const isW = (op & 1) === 1;
          const stepDelta = (this.DF ? -1 : 1) * (isW ? 2 : 1);
          const es = this.sregs[0];
          const maxIter = rep ? this.regs[1] : 1;
          let count = 0;
          if (!rep || this.regs[1] > 0) {
            for (let i = 0; i < maxIter; i++) {
              const si = this.regs[6], di = this.regs[7];
              if (op === 0xA4 || op === 0xA5) { // MOVS
                if (isW) this.writeU16(es, di, this.readU16(dsSeg, si));
                else this.writeU8(es, di, this.readU8(dsSeg, si));
                this.regs[6] = (si + stepDelta) & 0xFFFF;
                this.regs[7] = (di + stepDelta) & 0xFFFF;
              } else if (op === 0xA6 || op === 0xA7) { // CMPS
                const a = isW ? this.readU16(dsSeg, si) : this.readU8(dsSeg, si);
                const b = isW ? this.readU16(es, di) : this.readU8(es, di);
                this.execALU(7, a, b, isW);
                this.regs[6] = (si + stepDelta) & 0xFFFF;
                this.regs[7] = (di + stepDelta) & 0xFFFF;
              } else if (op === 0xAA || op === 0xAB) { // STOS
                if (isW) this.writeU16(es, di, this.regs[0]);
                else this.writeU8(es, di, this.getReg8(0));
                this.regs[7] = (di + stepDelta) & 0xFFFF;
              } else if (op === 0xAC || op === 0xAD) { // LODS
                if (isW) this.regs[0] = this.readU16(dsSeg, si);
                else this.setReg8(0, this.readU8(dsSeg, si));
                this.regs[6] = (si + stepDelta) & 0xFFFF;
              } else if (op === 0xAE || op === 0xAF) { // SCAS
                const a = isW ? this.regs[0] : this.getReg8(0);
                const b = isW ? this.readU16(es, di) : this.readU8(es, di);
                this.execALU(7, a, b, isW);
                this.regs[7] = (di + stepDelta) & 0xFFFF;
              }
              count++;
              if (rep) {
                this.regs[1] = (this.regs[1] - 1) & 0xFFFF;
                if (this.regs[1] === 0) break;
                if ((op === 0xA6 || op === 0xA7 || op === 0xAE || op === 0xAF)) {
                  if (rep === 1 && this.ZF === 0) break;
                  if (rep === 2 && this.ZF === 1) break;
                }
              }
            }
          }
          stepCycles = 8 + count * 12;
        }
        else if (op === 0xA8) this.execALU(4, this.getReg8(0), fetchU8(), false);
        else if (op === 0xA9) this.execALU(4, this.regs[0], fetchU16(), true);
        else if (op >= 0xB0 && op <= 0xB7) this.setReg8(op - 0xB0, fetchU8());
        else if (op >= 0xB8 && op <= 0xBF) this.regs[op - 0xB8] = fetchU16();
        else if (op === 0xC2) { const n = fetchU16(); this.ip = this.pop16(); this.regs[4] = (this.regs[4] + n) & 0xFFFF; }
        else if (op === 0xC3) { this.ip = this.pop16(); }
        else if (op === 0xC4) { // LES
          const x = decodeModRM();
          this.regs[x.reg] = this.readU16(x.eaSeg, x.eaOff);
          this.sregs[0] = this.readU16(x.eaSeg, (x.eaOff + 2) & 0xFFFF);
        }
        else if (op === 0xC5) { // LDS
          const x = decodeModRM();
          this.regs[x.reg] = this.readU16(x.eaSeg, x.eaOff);
          this.sregs[3] = this.readU16(x.eaSeg, (x.eaOff + 2) & 0xFFFF);
        }
        else if (op === 0xC6) { const x = decodeModRM(); writeRM(x, false, fetchU8()); }
        else if (op === 0xC7) { const x = decodeModRM(); writeRM(x, true, fetchU16()); }
        else if (op === 0xCA) {
          const n = fetchU16();
          this.ip = this.pop16(); this.sregs[1] = this.pop16();
          this.regs[4] = (this.regs[4] + n) & 0xFFFF;
        }
        else if (op === 0xCB) { this.ip = this.pop16(); this.sregs[1] = this.pop16(); }
        else if (op === 0xCC) this.triggerInterrupt(3);
        else if (op === 0xCD) this.triggerInterrupt(fetchU8());
        else if (op === 0xCE) { if (this.OF) this.triggerInterrupt(4); }
        else if (op === 0xCF) { // IRET
          this.ip = this.pop16();
          this.sregs[1] = this.pop16();
          this.setFlagsWord(this.pop16());
        }
        else if (op >= 0xD0 && op <= 0xD3) {
          const isW = (op & 1) === 1;
          const byCL = (op & 2) === 2;
          const x = decodeModRM();
          const cnt = byCL ? this.getReg8(1) : 1;
          writeRM(x, isW, this.execShift(x.reg, readRM(x, isW), cnt, isW));
        }
        else if (op === 0xD4) { // AAM
          const base = fetchU8();
          if (base === 0) { this.triggerInterrupt(0); }
          else {
            const al = this.getReg8(0);
            this.setReg8(4, Math.floor(al / base));
            this.setReg8(0, al % base);
            this.updateZSP(this.getReg8(0), false);
          }
        }
        else if (op === 0xD5) { // AAD
          const base = fetchU8();
          const res = (this.getReg8(4) * base + this.getReg8(0)) & 0xFF;
          this.setReg8(0, res);
          this.setReg8(4, 0);
          this.updateZSP(res, false);
        }
        else if (op === 0xD7) { // XLAT
          this.setReg8(0, this.readU8(dsSeg, (this.regs[3] + this.getReg8(0)) & 0xFFFF));
        }
        else if (op >= 0xE0 && op <= 0xE3) {
          const rel = s8(fetchU8());
          if (op === 0xE3) { // JCXZ
            if (this.regs[1] === 0) this.ip = (this.ip + rel) & 0xFFFF;
          } else {
            this.regs[1] = (this.regs[1] - 1) & 0xFFFF;
            if (this.regs[1] !== 0) {
              if (op === 0xE2 || (op === 0xE1 && this.ZF === 1) || (op === 0xE0 && this.ZF === 0)) {
                this.ip = (this.ip + rel) & 0xFFFF;
              }
            }
          }
        }
        else if (op === 0xE4) this.setReg8(0, this.inPort(fetchU8(), false));
        else if (op === 0xE5) this.regs[0] = this.inPort(fetchU8(), true);
        else if (op === 0xE6) this.outPort(fetchU8(), this.getReg8(0), false);
        else if (op === 0xE7) this.outPort(fetchU8(), this.regs[0], true);
        else if (op === 0xE8) { const rel = s16(fetchU16()); this.push16(this.ip); this.ip = (this.ip + rel) & 0xFFFF; }
        else if (op === 0xE9) { const rel = s16(fetchU16()); this.ip = (this.ip + rel) & 0xFFFF; }
        else if (op === 0xEA) { const off = fetchU16(), sg = fetchU16(); this.sregs[1] = sg; this.ip = off; }
        else if (op === 0xEB) { const rel = s8(fetchU8()); this.ip = (this.ip + rel) & 0xFFFF; }
        else if (op === 0xEC) this.setReg8(0, this.inPort(this.regs[2], false));
        else if (op === 0xED) this.regs[0] = this.inPort(this.regs[2], true);
        else if (op === 0xEE) this.outPort(this.regs[2], this.getReg8(0), false);
        else if (op === 0xEF) this.outPort(this.regs[2], this.regs[0], true);
        else if (op === 0xF4) { this.status = 'halted'; }
        else if (op === 0xF5) this.setFlag(0, this.CF ^ 1);
        else if (op === 0xF6 || op === 0xF7) {
          const isW = op === 0xF7;
          const x = decodeModRM();
          const v = readRM(x, isW);
          if (x.reg <= 1) { // TEST r/m, imm
            const imm = isW ? fetchU16() : fetchU8();
            this.execALU(4, v, imm, isW);
          } else if (x.reg === 2) { // NOT
            writeRM(x, isW, isW ? (~v & 0xFFFF) : (~v & 0xFF));
          } else if (x.reg === 3) { // NEG
            const res = this.execALU(5, 0, v, isW);
            this.setFlag(0, v === 0 ? 0 : 1);
            writeRM(x, isW, res);
          } else if (x.reg === 4) { // MUL
            if (isW) {
              const p = this.regs[0] * v;
              this.regs[0] = p & 0xFFFF;
              this.regs[2] = (p >>> 16) & 0xFFFF;
              const ov = this.regs[2] !== 0 ? 1 : 0;
              this.setFlag(0, ov); this.setFlag(11, ov);
            } else {
              const p = this.getReg8(0) * v;
              this.regs[0] = p & 0xFFFF;
              const ov = this.getReg8(4) !== 0 ? 1 : 0;
              this.setFlag(0, ov); this.setFlag(11, ov);
            }
          } else if (x.reg === 5) { // IMUL
            if (isW) {
              const p = s16(this.regs[0]) * s16(v);
              this.regs[0] = p & 0xFFFF;
              this.regs[2] = (p >> 16) & 0xFFFF;
              const ov = (p < -32768 || p > 32767) ? 1 : 0;
              this.setFlag(0, ov); this.setFlag(11, ov);
            } else {
              const p = s8(this.getReg8(0)) * s8(v);
              this.regs[0] = p & 0xFFFF;
              const ov = (p < -128 || p > 127) ? 1 : 0;
              this.setFlag(0, ov); this.setFlag(11, ov);
            }
          } else if (x.reg === 6) { // DIV
            if (v === 0) { this.triggerInterrupt(0); }
            else if (isW) {
              const num = (this.regs[2] * 65536) + this.regs[0];
              const q = Math.trunc(num / v), r = num % v;
              if (q > 0xFFFF) { this.triggerInterrupt(0); }
              else { this.regs[0] = q; this.regs[2] = r; }
            } else {
              const num = this.regs[0];
              const q = Math.trunc(num / v), r = num % v;
              if (q > 0xFF) { this.triggerInterrupt(0); }
              else { this.setReg8(0, q); this.setReg8(4, r); }
            }
          } else if (x.reg === 7) { // IDIV
            const sv = isW ? s16(v) : s8(v);
            if (sv === 0) { this.triggerInterrupt(0); }
            else if (isW) {
              const hi = s16(this.regs[2]);
              const num = hi * 65536 + this.regs[0];
              const q = Math.trunc(num / sv), r = num - q * sv;
              if (q < -32768 || q > 32767) { this.triggerInterrupt(0); }
              else { this.regs[0] = q & 0xFFFF; this.regs[2] = r & 0xFFFF; }
            } else {
              const num = s16(this.regs[0]);
              const q = Math.trunc(num / sv), r = num - q * sv;
              if (q < -128 || q > 127) { this.triggerInterrupt(0); }
              else { this.setReg8(0, q & 0xFF); this.setReg8(4, r & 0xFF); }
            }
          }
        }
        else if (op === 0xF8) this.setFlag(0, 0);
        else if (op === 0xF9) this.setFlag(0, 1);
        else if (op === 0xFA) this.setFlag(9, 0);
        else if (op === 0xFB) this.setFlag(9, 1);
        else if (op === 0xFC) this.setFlag(10, 0);
        else if (op === 0xFD) this.setFlag(10, 1);
        else if (op === 0xFE) {
          const x = decodeModRM();
          const old = readRM(x, false);
          if (x.reg === 0) {
            const res = (old + 1) & 0xFF;
            this.setFlag(4, ((old & 0xF) + 1) > 0xF ? 1 : 0);
            this.setFlag(11, old === 0x7F ? 1 : 0);
            this.updateZSP(res, false);
            writeRM(x, false, res);
          } else if (x.reg === 1) {
            const res = (old - 1) & 0xFF;
            this.setFlag(4, (old & 0xF) === 0 ? 1 : 0);
            this.setFlag(11, old === 0x80 ? 1 : 0);
            this.updateZSP(res, false);
            writeRM(x, false, res);
          }
        }
        else if (op === 0xFF) {
          const x = decodeModRM();
          if (x.reg === 0) {
            const old = readRM(x, true), res = (old + 1) & 0xFFFF;
            this.setFlag(4, ((old & 0xF) + 1) > 0xF ? 1 : 0);
            this.setFlag(11, old === 0x7FFF ? 1 : 0);
            this.updateZSP(res, true);
            writeRM(x, true, res);
          } else if (x.reg === 1) {
            const old = readRM(x, true), res = (old - 1) & 0xFFFF;
            this.setFlag(4, (old & 0xF) === 0 ? 1 : 0);
            this.setFlag(11, old === 0x8000 ? 1 : 0);
            this.updateZSP(res, true);
            writeRM(x, true, res);
          } else if (x.reg === 2) { // CALL near indirect
            const target = readRM(x, true);
            this.push16(this.ip); this.ip = target;
          } else if (x.reg === 3) { // CALL far indirect
            const off = this.readU16(x.eaSeg, x.eaOff);
            const sg = this.readU16(x.eaSeg, (x.eaOff + 2) & 0xFFFF);
            this.push16(this.sregs[1]); this.push16(this.ip);
            this.sregs[1] = sg; this.ip = off;
          } else if (x.reg === 4) { // JMP near indirect
            this.ip = readRM(x, true);
          } else if (x.reg === 5) { // JMP far indirect
            const off = this.readU16(x.eaSeg, x.eaOff);
            const sg = this.readU16(x.eaSeg, (x.eaOff + 2) & 0xFFFF);
            this.sregs[1] = sg; this.ip = off;
          } else if (x.reg === 6) { // PUSH r/m16
            this.push16(readRM(x, true));
          }
        }
        else {
          this.status = 'error';
          this.errorMsg = `Unsupported or invalid opcode 0x${op.toString(16).toUpperCase().padStart(2, '0')} at ${startCS.toString(16).toUpperCase()}:${startIP.toString(16).toUpperCase()}`;
          return false;
        }
      } catch (e) {
        this.status = 'error';
        this.errorMsg = `Runtime error at ${startCS.toString(16)}:${startIP.toString(16)}: ${e.message}`;
        return false;
      }

      this.instructionsExecuted++;
      this.cycles += stepCycles;
      this.computeDiffs();

      // Record trace entry
      if (shouldTrace && dis) {
        const changes = [];
        for (const r of this.lastChangedRegs) {
          if (r !== 'IP') changes.push(`${r}=${this.getRegByName(r).toString(16).toUpperCase().padStart(4, '0')}`);
        }
        if (this.lastChangedFlags.size > 0) {
          changes.push('F:' + [...this.lastChangedFlags].map(fn => {
            const fd = Data.FLAGS_DEF.find(d => d.name === fn);
            return `${fn}=${this.getFlag(fd.bit)}`;
          }).join(','));
        }
        this.trace.push({
          n: this.instructionsExecuted,
          seg: startCS,
          off: startIP,
          line: this.lineMap.get(startPhys) || null,
          bytes: dis.hexBytes,
          text: dis.text,
          changes: changes.join(' ')
        });
        if (this.trace.length > MAX_TRACE) this.trace.shift();
      }

      if (this.videoDirty && this.onScreenChange) {
        this.onScreenChange();
      }
      return true;
    }

    getCurrentLine() {
      return this.lineMap.get(phys(this.sregs[1], this.ip)) || null;
    }

    peekCurrent() {
      return Disasm.decodeAt(this.mem, this.sregs[1], this.ip);
    }
  }

  const CPU = { CPU8086, phys, BIOS_SEG };

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = CPU;
  } else {
    root.Emu8086 = root.Emu8086 || {};
    root.Emu8086.CPU = CPU;
  }
})(typeof globalThis !== 'undefined' ? globalThis : this);
