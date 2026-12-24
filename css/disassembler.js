/**
 * Real Intel 8086 Machine-Code Disassembler & Instruction Explainer.
 * Decodes bytes straight from 1 MB segmented memory and explains ModR/M,
 * effective addresses, flags affected, and live operand values.
 */
(function (root) {
  'use strict';

  const Data = (typeof module !== 'undefined' && module.exports)
    ? require('./isa-data.js')
    : root.Emu8086.Data;

  const { REG8, REG16, SEGREG, RM16, INSTRUCTION_MAP } = Data;

  const hex = (v, n = 2) => (v >>> 0).toString(16).toUpperCase().padStart(n, '0');
  const hexH = (v, n = 4) => hex(v, n) + 'h';
  const s8 = (b) => (b << 24) >> 24;
  const s16 = (w) => (w << 16) >> 16;

  const ALU_NAMES = ['ADD', 'OR', 'ADC', 'SBB', 'AND', 'SUB', 'XOR', 'CMP'];
  const SHIFT_NAMES = ['ROL', 'ROR', 'RCL', 'RCR', 'SHL', 'SHR', 'SAL', 'SAR'];
  const GRP3_NAMES = ['TEST', 'TEST', 'NOT', 'NEG', 'MUL', 'IMUL', 'DIV', 'IDIV'];
  const JCC_NAMES = [
    'JO','JNO','JB','JAE','JE','JNE','JBE','JA',
    'JS','JNS','JP','JNP','JL','JGE','JLE','JG'
  ];

  function decodeAt(mem, seg, startIP) {
    let ip = startIP & 0xFFFF;
    const readU8 = () => {
      const b = mem[((seg << 4) + ip) & 0xFFFFF];
      ip = (ip + 1) & 0xFFFF;
      return b;
    };
    const readU16 = () => {
      const lo = readU8();
      const hi = readU8();
      return lo | (hi << 8);
    };

    const bytes = [];
    const takeU8 = () => { const b = readU8(); bytes.push(b); return b; };
    const takeU16 = () => { const lo = takeU8(), hi = takeU8(); return lo | (hi << 8); };

    let segOverride = null;
    let repPrefix = null;
    let lockPrefix = false;
    let op = 0;

    // Read prefixes (max 4 to stay safe)
    for (let k = 0; k < 4; k++) {
      op = takeU8();
      if (op === 0x26) segOverride = 'ES';
      else if (op === 0x2E) segOverride = 'CS';
      else if (op === 0x36) segOverride = 'SS';
      else if (op === 0x3E) segOverride = 'DS';
      else if (op === 0xF0) lockPrefix = true;
      else if (op === 0xF2) repPrefix = 'REPNE';
      else if (op === 0xF3) repPrefix = 'REP';
      else break;
    }

    let modrmInfo = null;
    const segPfx = segOverride ? `${segOverride}:` : '';

    function fmtMem(mod, rm, sizeHint) {
      const sz = sizeHint === 1 ? 'BYTE PTR ' : sizeHint === 2 ? 'WORD PTR ' : sizeHint === 4 ? 'DWORD PTR ' : '';
      if (mod === 0 && rm === 6) {
        const disp = takeU16();
        return `${sz}${segPfx}[${hexH(disp, 4)}]`;
      }
      let expr = RM16[rm];
      if (mod === 1) {
        const d = s8(takeU8());
        if (d > 0) expr += `+${hexH(d, 2)}`;
        else if (d < 0) expr += `-${hexH(-d, 2)}`;
      } else if (mod === 2) {
        const d = s16(takeU16());
        if (d > 0) expr += `+${hexH(d, 4)}`;
        else if (d < 0) expr += `-${hexH(-d, 4)}`;
      }
      return `${sz}${segPfx}[${expr}]`;
    }

    function readModRM(isWord, sizeHint, forceMemSize = false) {
      const m = takeU8();
      const mod = (m >> 6) & 3;
      const reg = (m >> 3) & 7;
      const rm = m & 7;
      modrmInfo = { byte: m, mod, reg, rm };
      const rmStr = mod === 3
        ? (isWord ? REG16[rm] : REG8[rm])
        : fmtMem(mod, rm, forceMemSize ? (sizeHint ?? (isWord ? 2 : 1)) : sizeHint);
      return { mod, reg, rm, rmStr };
    }

    let mnemonic = 'DB';
    let operands = hexH(op, 2);

    const set = (m, o = '') => { mnemonic = m; operands = o; };

    // ALU 0x00..0x3F
    if (op <= 0x3F) {
      const grp = (op >> 3) & 7;
      const sub = op & 7;
      if (sub <= 5) {
        const nm = ALU_NAMES[grp];
        if (sub === 0) { const x = readModRM(false, null); set(nm, `${x.rmStr}, ${REG8[x.reg]}`); }
        else if (sub === 1) { const x = readModRM(true, null); set(nm, `${x.rmStr}, ${REG16[x.reg]}`); }
        else if (sub === 2) { const x = readModRM(false, null); set(nm, `${REG8[x.reg]}, ${x.rmStr}`); }
        else if (sub === 3) { const x = readModRM(true, null); set(nm, `${REG16[x.reg]}, ${x.rmStr}`); }
        else if (sub === 4) { set(nm, `AL, ${hexH(takeU8(), 2)}`); }
        else if (sub === 5) { set(nm, `AX, ${hexH(takeU16(), 4)}`); }
      } else {
        const segOps = [
          'PUSH ES','POP ES','PUSH CS','??',
          'PUSH SS','POP SS','PUSH DS','POP DS',
          'DAA','DAS','AAA','AAS'
        ];
        if (sub === 6 && grp < 4) set('PUSH', SEGREG[grp]);
        else if (sub === 7 && grp < 4) set('POP', SEGREG[grp]);
        else if (op === 0x27) set('DAA');
        else if (op === 0x2F) set('DAS');
        else if (op === 0x37) set('AAA');
        else if (op === 0x3F) set('AAS');
        else set('DB', hexH(op, 2));
      }
    }
    else if (op >= 0x40 && op <= 0x47) set('INC', REG16[op - 0x40]);
    else if (op >= 0x48 && op <= 0x4F) set('DEC', REG16[op - 0x48]);
    else if (op >= 0x50 && op <= 0x57) set('PUSH', REG16[op - 0x50]);
    else if (op >= 0x58 && op <= 0x5F) set('POP', REG16[op - 0x58]);
    else if (op === 0x68) set('PUSH', hexH(takeU16(), 4));
    else if (op === 0x6A) set('PUSH', hexH(s8(takeU8()) & 0xFFFF, 4));
    else if (op >= 0x70 && op <= 0x7F) {
      const rel = s8(takeU8());
      const target = (ip + rel) & 0xFFFF;
      set(JCC_NAMES[op - 0x70], hexH(target, 4));
    }
    else if (op >= 0x80 && op <= 0x83) {
      const isW = (op & 1) === 1;
      const x = readModRM(isW, isW ? 2 : 1, true);
      const imm = op === 0x81 ? takeU16() : op === 0x83 ? (s8(takeU8()) & 0xFFFF) : takeU8();
      set(ALU_NAMES[x.reg], `${x.rmStr}, ${hexH(imm, isW ? 4 : 2)}`);
    }
    else if (op === 0x84) { const x = readModRM(false, null); set('TEST', `${x.rmStr}, ${REG8[x.reg]}`); }
    else if (op === 0x85) { const x = readModRM(true, null); set('TEST', `${x.rmStr}, ${REG16[x.reg]}`); }
    else if (op === 0x86) { const x = readModRM(false, null); set('XCHG', `${REG8[x.reg]}, ${x.rmStr}`); }
    else if (op === 0x87) { const x = readModRM(true, null); set('XCHG', `${REG16[x.reg]}, ${x.rmStr}`); }
    else if (op === 0x88) { const x = readModRM(false, null); set('MOV', `${x.rmStr}, ${REG8[x.reg]}`); }
    else if (op === 0x89) { const x = readModRM(true, null); set('MOV', `${x.rmStr}, ${REG16[x.reg]}`); }
    else if (op === 0x8A) { const x = readModRM(false, null); set('MOV', `${REG8[x.reg]}, ${x.rmStr}`); }
    else if (op === 0x8B) { const x = readModRM(true, null); set('MOV', `${REG16[x.reg]}, ${x.rmStr}`); }
    else if (op === 0x8C) { const x = readModRM(true, null); set('MOV', `${x.rmStr}, ${SEGREG[x.reg & 3]}`); }
    else if (op === 0x8D) { const x = readModRM(true, null); set('LEA', `${REG16[x.reg]}, ${x.rmStr}`); }
    else if (op === 0x8E) { const x = readModRM(true, null); set('MOV', `${SEGREG[x.reg & 3]}, ${x.rmStr}`); }
    else if (op === 0x8F) { const x = readModRM(true, 2, true); set('POP', x.rmStr); }
    else if (op === 0x90) set('NOP');
    else if (op >= 0x91 && op <= 0x97) set('XCHG', `AX, ${REG16[op - 0x90]}`);
    else if (op === 0x98) set('CBW');
    else if (op === 0x99) set('CWD');
    else if (op === 0x9A) { const off = takeU16(), sg = takeU16(); set('CALL', `${hexH(sg, 4)}:${hexH(off, 4)}`); }
    else if (op === 0x9B) set('WAIT');
    else if (op === 0x9C) set('PUSHF');
    else if (op === 0x9D) set('POPF');
    else if (op === 0x9E) set('SAHF');
    else if (op === 0x9F) set('LAHF');
    else if (op === 0xA0) set('MOV', `AL, ${segPfx}[${hexH(takeU16(), 4)}]`);
    else if (op === 0xA1) set('MOV', `AX, ${segPfx}[${hexH(takeU16(), 4)}]`);
    else if (op === 0xA2) set('MOV', `${segPfx}[${hexH(takeU16(), 4)}], AL`);
    else if (op === 0xA3) set('MOV', `${segPfx}[${hexH(takeU16(), 4)}], AX`);
    else if (op === 0xA4) set('MOVSB');
    else if (op === 0xA5) set('MOVSW');
    else if (op === 0xA6) set('CMPSB');
    else if (op === 0xA7) set('CMPSW');
    else if (op === 0xA8) set('TEST', `AL, ${hexH(takeU8(), 2)}`);
    else if (op === 0xA9) set('TEST', `AX, ${hexH(takeU16(), 4)}`);
    else if (op === 0xAA) set('STOSB');
    else if (op === 0xAB) set('STOSW');
    else if (op === 0xAC) set('LODSB');
    else if (op === 0xAD) set('LODSW');
    else if (op === 0xAE) set('SCASB');
    else if (op === 0xAF) set('SCASW');
    else if (op >= 0xB0 && op <= 0xB7) set('MOV', `${REG8[op - 0xB0]}, ${hexH(takeU8(), 2)}`);
    else if (op >= 0xB8 && op <= 0xBF) set('MOV', `${REG16[op - 0xB8]}, ${hexH(takeU16(), 4)}`);
    else if (op === 0xC2) set('RETN', hexH(takeU16(), 4));
    else if (op === 0xC3) set('RET');
    else if (op === 0xC4) { const x = readModRM(true, null); set('LES', `${REG16[x.reg]}, ${x.rmStr}`); }
    else if (op === 0xC5) { const x = readModRM(true, null); set('LDS', `${REG16[x.reg]}, ${x.rmStr}`); }
    else if (op === 0xC6) { const x = readModRM(false, 1, true); set('MOV', `${x.rmStr}, ${hexH(takeU8(), 2)}`); }
    else if (op === 0xC7) { const x = readModRM(true, 2, true); set('MOV', `${x.rmStr}, ${hexH(takeU16(), 4)}`); }
    else if (op === 0xCA) set('RETF', hexH(takeU16(), 4));
    else if (op === 0xCB) set('RETF');
    else if (op === 0xCC) set('INT3');
    else if (op === 0xCD) set('INT', hexH(takeU8(), 2));
    else if (op === 0xCE) set('INTO');
    else if (op === 0xCF) set('IRET');
    else if (op >= 0xD0 && op <= 0xD3) {
      const isW = (op & 1) === 1;
      const byCL = (op & 2) === 2;
      const x = readModRM(isW, isW ? 2 : 1, true);
      set(SHIFT_NAMES[x.reg], `${x.rmStr}, ${byCL ? 'CL' : '1'}`);
    }
    else if (op === 0xD4) { const b = takeU8(); set('AAM', b === 10 ? '' : hexH(b, 2)); }
    else if (op === 0xD5) { const b = takeU8(); set('AAD', b === 10 ? '' : hexH(b, 2)); }
    else if (op === 0xD7) set('XLAT');
    else if (op === 0xE0) set('LOOPNE', hexH((ip + s8(takeU8())) & 0xFFFF, 4));
    else if (op === 0xE1) set('LOOPE', hexH((ip + s8(takeU8())) & 0xFFFF, 4));
    else if (op === 0xE2) set('LOOP', hexH((ip + s8(takeU8())) & 0xFFFF, 4));
    else if (op === 0xE3) set('JCXZ', hexH((ip + s8(takeU8())) & 0xFFFF, 4));
    else if (op === 0xE4) set('IN', `AL, ${hexH(takeU8(), 2)}`);
    else if (op === 0xE5) set('IN', `AX, ${hexH(takeU8(), 2)}`);
    else if (op === 0xE6) set('OUT', `${hexH(takeU8(), 2)}, AL`);
    else if (op === 0xE7) set('OUT', `${hexH(takeU8(), 2)}, AX`);
    else if (op === 0xE8) { const rel = s16(takeU16()); set('CALL', hexH((ip + rel) & 0xFFFF, 4)); }
    else if (op === 0xE9) { const rel = s16(takeU16()); set('JMP', hexH((ip + rel) & 0xFFFF, 4)); }
    else if (op === 0xEA) { const off = takeU16(), sg = takeU16(); set('JMP', `${hexH(sg, 4)}:${hexH(off, 4)}`); }
    else if (op === 0xEB) { const rel = s8(takeU8()); set('JMP', `SHORT ${hexH((ip + rel) & 0xFFFF, 4)}`); }
    else if (op === 0xEC) set('IN', 'AL, DX');
    else if (op === 0xED) set('IN', 'AX, DX');
    else if (op === 0xEE) set('OUT', 'DX, AL');
    else if (op === 0xEF) set('OUT', 'DX, AX');
    else if (op === 0xF4) set('HLT');
    else if (op === 0xF5) set('CMC');
    else if (op === 0xF6 || op === 0xF7) {
      const isW = op === 0xF7;
      const x = readModRM(isW, isW ? 2 : 1, true);
      const nm = GRP3_NAMES[x.reg];
      if (x.reg <= 1) {
        const imm = isW ? takeU16() : takeU8();
        set('TEST', `${x.rmStr}, ${hexH(imm, isW ? 4 : 2)}`);
      } else {
        set(nm, x.rmStr);
      }
    }
    else if (op === 0xF8) set('CLC');
    else if (op === 0xF9) set('STC');
    else if (op === 0xFA) set('CLI');
    else if (op === 0xFB) set('STI');
    else if (op === 0xFC) set('CLD');
    else if (op === 0xFD) set('STD');
    else if (op === 0xFE) {
      const x = readModRM(false, 1, true);
      set(x.reg === 0 ? 'INC' : x.reg === 1 ? 'DEC' : 'DB', x.rmStr);
    }
    else if (op === 0xFF) {
      const x = readModRM(true, 2, true);
      if (x.reg === 0) set('INC', x.rmStr);
      else if (x.reg === 1) set('DEC', x.rmStr);
      else if (x.reg === 2) set('CALL', x.rmStr);
      else if (x.reg === 3) set('CALL', `FAR ${x.rmStr}`);
      else if (x.reg === 4) set('JMP', x.rmStr);
      else if (x.reg === 5) set('JMP', `FAR ${x.rmStr}`);
      else if (x.reg === 6) set('PUSH', x.rmStr);
      else set('DB', hexH(op, 2));
    }

    const prefixStr = [
      lockPrefix ? 'LOCK ' : '',
      repPrefix ? (repPrefix + (mnemonic.startsWith('CMPS') || mnemonic.startsWith('SCAS') ? (repPrefix === 'REP' ? 'E ' : ' ') : ' ')) : ''
    ].join('');

    const fullMnemonic = prefixStr + mnemonic;
    const text = operands ? `${fullMnemonic} ${operands}` : fullMnemonic;

    return {
      seg,
      offset: startIP & 0xFFFF,
      nextIP: ip,
      bytes,
      hexBytes: bytes.map(b => hex(b, 2)).join(' '),
      mnemonic,
      fullMnemonic,
      operands,
      text,
      opcode: op,
      modrm: modrmInfo,
      segOverride,
      repPrefix,
      lockPrefix,
      info: INSTRUCTION_MAP[mnemonic] || null
    };
  }

  function disassembleRange(mem, seg, startIP, count = 16) {
    const rows = [];
    let ip = startIP & 0xFFFF;
    for (let i = 0; i < count; i++) {
      const d = decodeAt(mem, seg, ip);
      rows.push(d);
      ip = d.nextIP;
    }
    return rows;
  }

  const Disassembler = { decodeAt, disassembleRange };

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = Disassembler;
  } else {
    root.Emu8086 = root.Emu8086 || {};
    root.Emu8086.Disassembler = Disassembler;
  }
})(typeof globalThis !== 'undefined' ? globalThis : this);
