/**
 * Full Two-Pass Intel 8086 Assembler.
 * Encodes real 8086 machine code bytes with ModR/M, displacements,
 * segment overrides, directives (ORG, DB/DW/DD, DUP, EQU, .MODEL/.DATA/.CODE/.STACK,
 * PROC/ENDP, SEGMENT/ENDS, MACRO/ENDM), expressions, and helpful diagnostics.
 */
(function (root) {
  'use strict';

  const Data = (typeof module !== 'undefined' && module.exports)
    ? require('./isa-data.js')
    : root.Emu8086.Data;

  const { REG8_CODE, REG16_CODE, SEG_CODE } = Data;

  const JCC_OPCODES = {
    JO: 0x70, JNO: 0x71,
    JB: 0x72, JNAE: 0x72, JC: 0x72,
    JAE: 0x73, JNB: 0x73, JNC: 0x73,
    JE: 0x74, JZ: 0x74,
    JNE: 0x75, JNZ: 0x75,
    JBE: 0x76, JNA: 0x76,
    JA: 0x77, JNBE: 0x77,
    JS: 0x78, JNS: 0x79,
    JP: 0x7A, JPE: 0x7A,
    JNP: 0x7B, JPO: 0x7B,
    JL: 0x7C, JNGE: 0x7C,
    JGE: 0x7D, JNL: 0x7D,
    JLE: 0x7E, JNG: 0x7E,
    JG: 0x7F, JNLE: 0x7F
  };

  const LOOP_OPCODES = {
    LOOPNZ: 0xE0, LOOPNE: 0xE0,
    LOOPZ: 0xE1, LOOPE: 0xE1,
    LOOP: 0xE2,
    JCXZ: 0xE3
  };

  const ALU_OPS = {
    ADD: 0, OR: 1, ADC: 2, SBB: 3, AND: 4, SUB: 5, XOR: 6, CMP: 7
  };

  const SHIFT_OPS = {
    ROL: 0, ROR: 1, RCL: 2, RCR: 3, SHL: 4, SAL: 4, SHR: 5, SAR: 7
  };

  const SIMPLE_OPS = {
    AAA: [0x37], AAS: [0x3F], DAA: [0x27], DAS: [0x2F],
    CBW: [0x98], CWD: [0x99],
    LAHF: [0x9F], SAHF: [0x9E],
    PUSHF: [0x9C], POPF: [0x9D],
    XLAT: [0xD7], XLATB: [0xD7],
    MOVSB: [0xA4], MOVSW: [0xA5],
    CMPSB: [0xA6], CMPSW: [0xA7],
    STOSB: [0xAA], STOSW: [0xAB],
    LODSB: [0xAC], LODSW: [0xAD],
    SCASB: [0xAE], SCASW: [0xAF],
    INT3: [0xCC], INTO: [0xCE], IRET: [0xCF],
    CLC: [0xF8], STC: [0xF9], CLI: [0xFA], STI: [0xFB],
    CLD: [0xFC], STD: [0xFD], CMC: [0xF5],
    NOP: [0x90], HLT: [0xF4], WAIT: [0x9B], FWAIT: [0x9B]
  };

  const PREFIX_BYTES = {
    ES: 0x26, CS: 0x2E, SS: 0x36, DS: 0x3E,
    LOCK: 0xF0,
    REPNE: 0xF2, REPNZ: 0xF2,
    REP: 0xF3, REPE: 0xF3, REPZ: 0xF3
  };

  const ALL_MNEMONICS = [
    ...Object.keys(SIMPLE_OPS), ...Object.keys(JCC_OPCODES),
    ...Object.keys(LOOP_OPCODES), ...Object.keys(ALU_OPS),
    ...Object.keys(SHIFT_OPS),
    'MOV','PUSH','POP','XCHG','LEA','LDS','LES','IN','OUT',
    'INC','DEC','NEG','NOT','TEST','MUL','IMUL','DIV','IDIV',
    'JMP','CALL','RET','RETN','RETF','INT','AAM','AAD',
    'REP','REPE','REPZ','REPNE','REPNZ','LOCK'
  ];

  // Suggestion helper for typos
  function levenshtein(a, b) {
    const dp = Array.from({ length: a.length + 1 }, (_, i) => [i]);
    for (let j = 1; j <= b.length; j++) dp[0][j] = j;
    for (let i = 1; i <= a.length; i++) {
      for (let j = 1; j <= b.length; j++) {
        const cost = a[i - 1] === b[j - 1] ? 0 : 1;
        dp[i][j] = Math.min(
          dp[i - 1][j] + 1,
          dp[i][j - 1] + 1,
          dp[i - 1][j - 1] + cost
        );
        if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) {
          dp[i][j] = Math.min(dp[i][j], dp[i - 2][j - 2] + 1);
        }
      }
    }
    return dp[a.length][b.length];
  }

  function suggestMnemonic(word) {
    const up = word.toUpperCase();
    let best = null, bestD = 3;
    for (const m of ALL_MNEMONICS) {
      const d = levenshtein(up, m);
      if (d < bestD) { bestD = d; best = m; }
    }
    return best ? `Did you mean "${best}"?` : null;
  }

  function stripComment(line) {
    let inStr = null;
    for (let i = 0; i < line.length; i++) {
      const ch = line[i];
      if (inStr) {
        if (ch === inStr) {
          if (line[i + 1] === inStr) { i++; continue; }
          inStr = null;
        }
      } else {
        if (ch === "'" || ch === '"') inStr = ch;
        else if (ch === ';') return line.slice(0, i);
      }
    }
    return line;
  }

  function splitTopLevelCommas(str) {
    const parts = [];
    let cur = '';
    let inStr = null, depth = 0;
    for (let i = 0; i < str.length; i++) {
      const ch = str[i];
      if (inStr) {
        cur += ch;
        if (ch === inStr) {
          if (str[i + 1] === inStr) { cur += str[++i]; continue; }
          inStr = null;
        }
      } else {
        if (ch === "'" || ch === '"') { inStr = ch; cur += ch; }
        else if (ch === '(' || ch === '[') { depth++; cur += ch; }
        else if (ch === ')' || ch === ']') { depth = Math.max(0, depth - 1); cur += ch; }
        else if (ch === ',' && depth === 0) {
          parts.push(cur.trim());
          cur = '';
        } else cur += ch;
      }
    }
    if (cur.trim().length > 0 || parts.length > 0) parts.push(cur.trim());
    return parts;
  }

  // Expression tokenizer
  function tokenizeExpr(expr) {
    const toks = [];
    let i = 0;
    while (i < expr.length) {
      const ch = expr[i];
      if (/\s/.test(ch)) { i++; continue; }
      if (ch === "'" || ch === '"') {
        const q = ch; i++;
        let val = '';
        while (i < expr.length) {
          if (expr[i] === q) {
            if (expr[i + 1] === q) { val += q; i += 2; continue; }
            i++; break;
          }
          val += expr[i++];
        }
        toks.push({ t: 'str', v: val });
        continue;
      }
      if ('+-*/()[]:'.includes(ch)) {
        toks.push({ t: 'op', v: ch });
        i++;
        continue;
      }
      if (ch === '$') {
        toks.push({ t: 'loc', v: '$' });
        i++;
        continue;
      }
      if (ch === '@') {
        let j = i + 1;
        while (j < expr.length && /[A-Za-z0-9_]/.test(expr[j])) j++;
        toks.push({ t: 'id', v: expr.slice(i, j).toUpperCase() });
        i = j;
        continue;
      }
      if (/[0-9]/.test(ch)) {
        let j = i;
        while (j < expr.length && /[0-9A-Fa-fXxBbOoQqDdHh]/.test(expr[j])) j++;
        const raw = expr.slice(i, j);
        toks.push({ t: 'num', v: parseNumberLiteral(raw) });
        i = j;
        continue;
      }
      if (/[A-Za-z._?]/.test(ch)) {
        let j = i;
        while (j < expr.length && /[A-Za-z0-9._?]/.test(expr[j])) j++;
        toks.push({ t: 'id', v: expr.slice(i, j).toUpperCase() });
        i = j;
        continue;
      }
      throw new Error(`Unexpected character '${ch}' in expression "${expr}"`);
    }
    return toks;
  }

  function parseNumberLiteral(raw) {
    const s = raw.trim();
    if (/^0[xX][0-9A-Fa-f]+$/.test(s)) return parseInt(s.slice(2), 16);
    if (/^0[bB][01]+$/.test(s)) return parseInt(s.slice(2), 2);
    if (/^0[oO][0-7]+$/.test(s)) return parseInt(s.slice(2), 8);
    if (/^[0-9][0-9A-Fa-f]*[hH]$/.test(s)) return parseInt(s.slice(0, -1), 16);
    if (/^[01]+[bB]$/.test(s)) return parseInt(s.slice(0, -1), 2);
    if (/^[0-7]+[oOqQ]$/.test(s)) return parseInt(s.slice(0, -1), 8);
    if (/^[0-9]+[dD]$/.test(s)) return parseInt(s.slice(0, -1), 10);
    if (/^[0-9]+$/.test(s)) return parseInt(s, 10);
    throw new Error(`Invalid numeric literal "${raw}"`);
  }

  function assemble(source, options = {}) {
    const errors = [];
    const warnings = [];
    const rawLines = source.replace(/\r\n?/g, '\n').split('\n');

    // Step 0: Macro expansion
    const macros = new Map();
    const expandedLines = []; // { lineNo, text }
    let localCounter = 0;

    for (let i = 0; i < rawLines.length; i++) {
      const lineNo = i + 1;
      const clean = stripComment(rawLines[i]).trim();
      const macroMatch = clean.match(/^([A-Za-z_.$?][A-Za-z0-9_.$?]*)\s+MACRO(?:\s+(.*))?$/i);
      if (macroMatch) {
        const mName = macroMatch[1].toUpperCase();
        const params = macroMatch[2]
          ? macroMatch[2].split(',').map(p => p.trim().toUpperCase()).filter(Boolean)
          : [];
        const body = [];
        const locals = [];
        i++;
        let closed = false;
        while (i < rawLines.length) {
          const bClean = stripComment(rawLines[i]).trim();
          if (/^ENDM\b/i.test(bClean)) { closed = true; break; }
          const locMatch = bClean.match(/^LOCAL\s+(.+)$/i);
          if (locMatch) {
            locals.push(...locMatch[1].split(',').map(x => x.trim().toUpperCase()).filter(Boolean));
          } else {
            body.push({ lineNo: i + 1, text: rawLines[i] });
          }
          i++;
        }
        if (!closed) {
          errors.push({ line: lineNo, msg: `MACRO "${mName}" missing matching ENDM.` });
        }
        macros.set(mName, { params, body, locals });
        continue;
      }

      // Check macro invocation
      const invMatch = clean.match(/^([A-Za-z_.$?][A-Za-z0-9_.$?]*)(?:\s+(.*))?$/i);
      if (invMatch && macros.has(invMatch[1].toUpperCase())) {
        const m = macros.get(invMatch[1].toUpperCase());
        const args = invMatch[2] ? splitTopLevelCommas(invMatch[2]) : [];
        const locMap = {};
        for (const loc of m.locals) locMap[loc] = `__ml_${++localCounter}_${loc}`;
        for (const bl of m.body) {
          let txt = bl.text;
          m.params.forEach((p, idx) => {
            const re = new RegExp(`\\b${p}\\b`, 'gi');
            txt = txt.replace(re, args[idx] ?? '');
          });
          for (const [k, v] of Object.entries(locMap)) {
            txt = txt.replace(new RegExp(`\\b${k}\\b`, 'gi'), v);
          }
          expandedLines.push({ lineNo, text: txt });
        }
        continue;
      }
      expandedLines.push({ lineNo, text: rawLines[i] });
    }

    // Determine layout mode (flat COM vs segmented)
    let hasSegments = false;
    let hasOrg = false;
    for (const el of expandedLines) {
      const c = stripComment(el.text).trim();
      if (/^\.(DATA|STACK)\b/i.test(c) || /\bSEGMENT\b/i.test(c)) hasSegments = true;
      if (/^ORG\b/i.test(c)) hasOrg = true;
    }

    const baseCS = options.codeSegment ?? 0x0700;
    const defaultOrg = hasSegments ? 0x0000 : (hasOrg ? 0x0000 : 0x0100);

    // State across two passes
    const symbols = new Map(); // name -> { name, kind, segName, segVal, offset, value, size, type, length, line }
    const anonLabels = []; // [{ segName, offset, lineNo }]
    let currentAnonIdx = 0;

    let pass = 1;
    let segList = [];
    let segMap = {};
    let savedSegVals = {};
    let currentSeg = null;
    let entryLabel = null;
    let entryPoint = null;
    let stackSize = 0x0200;
    let dataSegVal = baseCS;
    let stackSegVal = baseCS;
    let codeSegVal = baseCS;
    let lastGlobalLabel = '';
    const listing = [];
    const blobs = [];
    const lineMap = new Map();
    const addrByLine = new Map();

    function initPass() {
      segList = [];
      segMap = {};
      const mkSeg = (name, type, startOff = 0) => {
        const s = { name, type, loc: startOff, bytes: [], baseOff: startOff, chunks: [], segVal: savedSegVals[name] ?? baseCS };
        segList.push(s);
        segMap[name] = s;
        return s;
      };
      if (hasSegments) {
        currentSeg = mkSeg('CODE', 'CODE', 0);
      } else {
        currentSeg = mkSeg('CODE', 'CODE', defaultOrg);
      }
      currentAnonIdx = 0;
      lastGlobalLabel = '';
    }

    function ensureSeg(name, type = 'DATA') {
      const up = name.toUpperCase();
      if (!segMap[up]) {
        const s = { name: up, type, loc: 0, bytes: [], baseOff: 0, chunks: [], segVal: savedSegVals[up] ?? baseCS };
        segList.push(s);
        segMap[up] = s;
      }
      return segMap[up];
    }

    function resolveSegVal(segName) {
      if (!hasSegments) return baseCS;
      const s = segMap[segName];
      return s ? (s.segVal ?? baseCS) : baseCS;
    }

    function emitByte(b) {
      const val = b & 0xFF;
      if (pass === 2) {
        // Record in chunk for current segment
        const curOff = currentSeg.loc;
        let last = currentSeg.chunks[currentSeg.chunks.length - 1];
        if (!last || last.offset + last.bytes.length !== curOff) {
          last = { offset: curOff, bytes: [] };
          currentSeg.chunks.push(last);
        }
        last.bytes.push(val);
      }
      currentSeg.loc = (currentSeg.loc + 1) & 0xFFFF;
    }

    function emitBytes(arr) {
      for (let i = 0; i < arr.length; i++) emitByte(arr[i]);
    }

    function emitWord(w) {
      emitByte(w & 0xFF);
      emitByte((w >> 8) & 0xFF);
    }

    function qualifyLabel(name) {
      if (name.startsWith('.') && lastGlobalLabel) return `${lastGlobalLabel}${name}`;
      return name;
    }

    // Evaluate constant / symbol expression
    // Returns { value, isSym, sym, undefinedSym }
    function evalExpr(str, lineNo, allowUnresolved = (pass === 1)) {
      const toks = tokenizeExpr(str.trim());
      let pos = 0;
      let refSym = null;
      let usedOffset = false;
      let undefinedSym = null;

      function peek() { return toks[pos]; }
      function next() { return toks[pos++]; }

      function parseOr() {
        let v = parseAnd();
        while (peek() && peek().t === 'id' && (peek().v === 'OR' || peek().v === 'XOR')) {
          const op = next().v;
          const r = parseAnd();
          v = op === 'OR' ? (v | r) : (v ^ r);
          refSym = null;
        }
        return v;
      }
      function parseAnd() {
        let v = parseAdd();
        while (peek() && peek().t === 'id' && peek().v === 'AND') {
          next();
          v = v & parseAdd();
          refSym = null;
        }
        return v;
      }
      function parseAdd() {
        let v = parseMul();
        while (peek() && peek().t === 'op' && (peek().v === '+' || peek().v === '-')) {
          const op = next().v;
          const r = parseMul();
          v = op === '+' ? (v + r) : (v - r);
          if (op === '-' && usedOffset === false) {
            // Subtracting two offsets produces a plain constant
          }
        }
        return v;
      }
      function parseMul() {
        let v = parseUnary();
        while (peek() && (
          (peek().t === 'op' && (peek().v === '*' || peek().v === '/')) ||
          (peek().t === 'id' && (peek().v === 'MOD' || peek().v === 'SHL' || peek().v === 'SHR'))
        )) {
          const op = next().v;
          const r = parseUnary();
          if (op === '*') v = v * r;
          else if (op === '/') v = r === 0 ? 0 : Math.trunc(v / r);
          else if (op === 'MOD') v = r === 0 ? 0 : (v % r);
          else if (op === 'SHL') v = v << r;
          else if (op === 'SHR') v = v >>> r;
          refSym = null;
        }
        return v;
      }
      function parseUnary() {
        const t = peek();
        if (!t) throw new Error(`Incomplete expression "${str}"`);
        if (t.t === 'op' && t.v === '+') { next(); return parseUnary(); }
        if (t.t === 'op' && t.v === '-') { next(); return -parseUnary(); }
        if (t.t === 'id' && t.v === 'NOT') { next(); return (~parseUnary()) & 0xFFFF; }
        if (t.t === 'id' && t.v === 'LOW') { next(); return parseUnary() & 0xFF; }
        if (t.t === 'id' && t.v === 'HIGH') { next(); return (parseUnary() >> 8) & 0xFF; }
        if (t.t === 'id' && t.v === 'OFFSET') {
          next();
          usedOffset = true;
          const prevRef = refSym;
          const val = parsePrimary(true);
          refSym = prevRef; // OFFSET turns var into immediate!
          return val;
        }
        if (t.t === 'id' && t.v === 'SEG') {
          next();
          const idTok = next();
          if (!idTok || idTok.t !== 'id') throw new Error('Expected symbol after SEG');
          const sym = symbols.get(qualifyLabel(idTok.v)) || symbols.get(idTok.v);
          if (!sym) {
            if (allowUnresolved) { undefinedSym = idTok.v; return 0; }
            throw new Error(`Undefined symbol "${idTok.v}"`);
          }
          return resolveSegVal(sym.segName);
        }
        if (t.t === 'id' && t.v === 'TYPE') {
          next();
          const idTok = next();
          const sym = idTok && (symbols.get(qualifyLabel(idTok.v)) || symbols.get(idTok.v));
          return sym ? (sym.type || 1) : 1;
        }
        if (t.t === 'id' && t.v === 'LENGTH') {
          next();
          const idTok = next();
          const sym = idTok && (symbols.get(qualifyLabel(idTok.v)) || symbols.get(idTok.v));
          return sym ? (sym.length || 1) : 1;
        }
        if (t.t === 'id' && t.v === 'SIZE') {
          next();
          const idTok = next();
          const sym = idTok && (symbols.get(qualifyLabel(idTok.v)) || symbols.get(idTok.v));
          return sym ? (sym.size || 1) : 1;
        }
        return parsePrimary(false);
      }
      function parsePrimary(isOffset) {
        const t = next();
        if (!t) throw new Error(`Incomplete expression "${str}"`);
        if (t.t === 'num') return t.v;
        if (t.t === 'loc') return currentSeg.loc;
        if (t.t === 'str') {
          if (t.v.length === 1) return t.v.charCodeAt(0);
          if (t.v.length === 2) return t.v.charCodeAt(0) | (t.v.charCodeAt(1) << 8);
          throw new Error(`String "${t.v}" too long for numeric expression (max 2 chars)`);
        }
        if (t.t === 'op' && t.v === '(') {
          const v = parseOr();
          if (!peek() || peek().v !== ')') throw new Error(`Missing closing ')' in "${str}"`);
          next();
          return v;
        }
        if (t.t === 'id') {
          const name = t.v;
          if (name === '@DATA') return dataSegVal;
          if (name === '@CODE') return codeSegVal;
          if (name === '@STACK') return stackSegVal;
          if (name === '@F') {
            const nxt = anonLabels.find(a => a.idx >= currentAnonIdx && a.segName === currentSeg.name);
            if (!nxt) {
              if (allowUnresolved) { undefinedSym = '@F'; return currentSeg.loc; }
              throw new Error('No forward anonymous label "@@:" found for @F');
            }
            return nxt.offset;
          }
          if (name === '@B') {
            const prev = [...anonLabels].reverse().find(a => a.idx < currentAnonIdx && a.segName === currentSeg.name);
            if (!prev) throw new Error('No backward anonymous label "@@:" found for @B');
            return prev.offset;
          }
          const qName = qualifyLabel(name);
          const sym = symbols.get(qName) || symbols.get(name);
          if (!sym) {
            if (allowUnresolved) { undefinedSym = name; return 0; }
            throw new Error(`Undefined symbol "${name}"`);
          }
          if (!isOffset && (sym.kind === 'var' || sym.kind === 'label')) {
            refSym = sym;
          }
          return sym.kind === 'equ' ? sym.value : sym.offset;
        }
        throw new Error(`Unexpected token "${t.v}" in expression "${str}"`);
      }

      const value = parseOr();
      if (pos < toks.length) {
        throw new Error(`Unexpected trailing token "${toks[pos].v}" in expression "${str}"`);
      }
      return { value, refSym, usedOffset, undefinedSym };
    }

    // Parse an instruction operand into structured descriptor
    function parseOperand(raw, lineNo) {
      let s = raw.trim();
      if (!s) return null;

      let size = null; // 1 = byte, 2 = word, 4 = dword
      let jumpDist = null; // 'SHORT' | 'NEAR' | 'FAR'
      let segOverride = null;

      // Leading qualifiers (repeatable e.g. FAR PTR)
      let matched = true;
      while (matched) {
        matched = false;
        const mPtr = s.match(/^(BYTE|WORD|DWORD|TBYTE|QWORD)\s+(?:PTR\s+)?(.+)$/i);
        if (mPtr) {
          const w = mPtr[1].toUpperCase();
          size = w === 'BYTE' ? 1 : w === 'WORD' ? 2 : w === 'DWORD' ? 4 : 8;
          s = mPtr[2].trim();
          matched = true;
          continue;
        }
        const mDist = s.match(/^(SHORT|NEAR|FAR)\s+(?:PTR\s+)?(.+)$/i);
        if (mDist) {
          jumpDist = mDist[1].toUpperCase();
          s = mDist[2].trim();
          matched = true;
          continue;
        }
        const mSeg = s.match(/^(ES|CS|SS|DS)\s*:\s*(.+)$/i);
        if (mSeg) {
          segOverride = mSeg[1].toUpperCase();
          s = mSeg[2].trim();
          matched = true;
          continue;
        }
      }

      const up = s.toUpperCase();

      // Check far immediate seg:off like 0F000h:0FFF0h
      if (!s.includes('[') && s.includes(':')) {
        const colonIdx = s.indexOf(':');
        const left = s.slice(0, colonIdx).trim();
        const right = s.slice(colonIdx + 1).trim();
        if (!/^(ES|CS|SS|DS)$/i.test(left)) {
          const segRes = evalExpr(left, lineNo);
          const offRes = evalExpr(right, lineNo);
          return { kind: 'far_imm', seg: segRes.value & 0xFFFF, offset: offRes.value & 0xFFFF, raw };
        }
      }

      // Register?
      if (!segOverride && up in REG8_CODE) {
        return { kind: 'reg8', reg: REG8_CODE[up], name: up, size: 1, raw };
      }
      if (!segOverride && up in REG16_CODE) {
        return { kind: 'reg16', reg: REG16_CODE[up], name: up, size: 2, raw };
      }
      if (!segOverride && up in SEG_CODE) {
        return { kind: 'sreg', reg: SEG_CODE[up], name: up, size: 2, raw };
      }

      // Memory operand: var[BX+SI] or [BX+SI+4] or [var][BX]
      if (s.includes('[')) {
        // Normalize var[a][b] into (var)+(a)+(b)
        const parts = [];
        let outside = '';
        let i = 0;
        while (i < s.length) {
          if (s[i] === '[') {
            if (outside.trim()) { parts.push(outside.trim()); outside = ''; }
            const close = s.indexOf(']', i);
            if (close === -1) throw new Error(`Unclosed '[' in operand "${raw}"`);
            parts.push(s.slice(i + 1, close).trim());
            i = close + 1;
          } else {
            outside += s[i++];
          }
        }
        if (outside.trim()) parts.push(outside.trim());
        const combined = parts.join(' + ');
        return parseMemoryExpr(combined, size, segOverride, jumpDist, lineNo, raw);
      }

      // Bare symbol or constant expression
      const ev = evalExpr(s, lineNo);
      if (ev.refSym && ev.refSym.kind === 'var' && !ev.usedOffset) {
        // MASM/EMU8086 convention: variable name refers to direct memory [var]
        const inferredSize = size ?? (ev.refSym.type === 2 ? 2 : ev.refSym.type === 4 ? 4 : ev.refSym.type === 1 ? 1 : null);
        return {
          kind: 'mem',
          mod: 0, rm: 6,
          disp: ev.value & 0xFFFF,
          dispSize: 2,
          size: inferredSize,
          segOverride,
          jumpDist,
          isDirect: true,
          sym: ev.refSym,
          raw
        };
      }
      return {
        kind: 'imm',
        val: ev.value,
        sym: ev.refSym,
        undefinedSym: ev.undefinedSym,
        usedOffset: ev.usedOffset,
        jumpDist,
        size,
        raw
      };
    }

    function parseMemoryExpr(expr, explicitSize, segOverride, jumpDist, lineNo, raw) {
      // Extract BX, BP, SI, DI register terms with + signs
      const regs = { BX: 0, BP: 0, SI: 0, DI: 0 };
      const dispParts = [];
      let inferredSize = explicitSize;
      let sign = '+';

      // Split on top-level + and -
      const pieces = [];
      let cur = '', depth = 0, inStr = null;
      for (let i = 0; i < expr.length; i++) {
        const ch = expr[i];
        if (inStr) {
          cur += ch;
          if (ch === inStr) { if (expr[i + 1] === inStr) { cur += expr[++i]; continue; } inStr = null; }
        } else {
          if (ch === "'" || ch === '"') { inStr = ch; cur += ch; }
          else if (ch === '(') { depth++; cur += ch; }
          else if (ch === ')') { depth--; cur += ch; }
          else if ((ch === '+' || ch === '-') && depth === 0) {
            if (cur.trim()) pieces.push({ sign, text: cur.trim() });
            sign = ch;
            cur = '';
          } else cur += ch;
        }
      }
      if (cur.trim()) pieces.push({ sign, text: cur.trim() });

      for (const p of pieces) {
        const up = p.text.toUpperCase();
        if (up in regs) {
          if (p.sign === '-') throw new Error(`Cannot subtract register ${up} in 8086 addressing "${raw}"`);
          regs[up]++;
        } else {
          dispParts.push((p.sign === '-' ? '-' : '+') + '(' + p.text + ')');
        }
      }

      const bCount = regs.BX + regs.BP;
      const iCount = regs.SI + regs.DI;
      if (bCount > 1) throw new Error(`Invalid 8086 memory operand "${raw}": cannot combine BX and BP or repeat base register.`);
      if (iCount > 1) throw new Error(`Invalid 8086 memory operand "${raw}": cannot combine SI and DI or repeat index register.`);

      let disp = 0;
      let hasDisp = false;
      let undefinedSym = false;
      if (dispParts.length > 0) {
        const dExpr = dispParts.join(' ');
        const ev = evalExpr(dExpr, lineNo);
        disp = ev.value;
        hasDisp = true;
        if (ev.undefinedSym) undefinedSym = true;
        if (!inferredSize && ev.refSym && ev.refSym.type) {
          inferredSize = ev.refSym.type;
        }
      }

      let rm = -1;
      if (regs.BX && regs.SI) rm = 0;
      else if (regs.BX && regs.DI) rm = 1;
      else if (regs.BP && regs.SI) rm = 2;
      else if (regs.BP && regs.DI) rm = 3;
      else if (regs.SI) rm = 4;
      else if (regs.DI) rm = 5;
      else if (regs.BP) rm = 6;
      else if (regs.BX) rm = 7;

      // Direct addressing [disp16]
      if (rm === -1) {
        return {
          kind: 'mem',
          mod: 0, rm: 6,
          disp: disp & 0xFFFF,
          dispSize: 2,
          size: inferredSize,
          segOverride,
          jumpDist,
          isDirect: true,
          raw
        };
      }

      // Compute mod & displacement size
      let mod = 0, dispSize = 0;
      const signedDisp = disp << 16 >> 16;
      if (undefinedSym) {
        // Reserve 16-bit disp during pass 1 for forward symbol stability
        mod = 2; dispSize = 2;
      } else if (hasDisp && signedDisp !== 0) {
        if (signedDisp >= -128 && signedDisp <= 127) {
          mod = 1; dispSize = 1;
        } else {
          mod = 2; dispSize = 2;
        }
      } else if (rm === 6) {
        // [BP] alone requires mod=01, disp8=0
        mod = 1; dispSize = 1; disp = 0;
      } else {
        mod = 0; dispSize = 0;
      }

      return {
        kind: 'mem', mod, rm,
        disp, dispSize,
        size: inferredSize,
        segOverride,
        jumpDist,
        isDirect: false,
        raw
      };
    }

    function emitSegPrefix(op) {
      if (op && op.segOverride) {
        emitByte(PREFIX_BYTES[op.segOverride]);
      }
    }

    function emitModRM(mod, reg, rm, mem) {
      emitByte(((mod & 3) << 6) | ((reg & 7) << 3) | (rm & 7));
      if (mem) {
        if (mem.dispSize === 1) emitByte(mem.disp & 0xFF);
        else if (mem.dispSize === 2) emitWord(mem.disp & 0xFFFF);
      }
    }

    function emitRMOp(opcode, regField, rmOp) {
      emitSegPrefix(rmOp);
      emitByte(opcode);
      if (rmOp.kind === 'reg8' || rmOp.kind === 'reg16') {
        emitModRM(3, regField, rmOp.reg, null);
      } else {
        emitModRM(rmOp.mod, regField, rmOp.rm, rmOp);
      }
    }

    function parseDataItems(rest, elemSize, lineNo) {
      const out = [];
      let totalCount = 0;
      const parts = splitTopLevelCommas(rest);

      function expandItem(item) {
        const s = item.trim();
        if (!s) return;
        // DUP syntax: N DUP (item1, item2, ...)
        const dupMatch = s.match(/^(.+?)\s+DUP\s*\(([\s\S]*)\)$/i);
        if (dupMatch) {
          const count = evalExpr(dupMatch[1], lineNo, pass === 1).value;
          if (count < 0 || count > 65535) throw new Error(`Invalid DUP count: ${count}`);
          const inner = splitTopLevelCommas(dupMatch[2]);
          const unit = [];
          const saveLen = out.length;
          const saveCount = totalCount;
          for (const p of inner) expandItem(p);
          const added = out.splice(saveLen);
          totalCount = saveCount;
          for (let k = 0; k < count; k++) {
            for (let j = 0; j < added.length; j++) out.push(added[j]);
            totalCount += added.length / elemSize;
          }
          return;
        }
        if (s === '?') {
          for (let k = 0; k < elemSize; k++) out.push(0);
          totalCount++;
          return;
        }
        // String literal
        if ((s.startsWith("'") && s.endsWith("'")) || (s.startsWith('"') && s.endsWith('"'))) {
          const q = s[0];
          const inner = s.slice(1, -1).replace(new RegExp(q + q, 'g'), q);
          if (elemSize === 1) {
            for (let i = 0; i < inner.length; i++) out.push(inner.charCodeAt(i) & 0xFF);
            totalCount += inner.length;
            return;
          }
        }
        const val = evalExpr(s, lineNo, pass === 1).value;
        for (let k = 0; k < elemSize; k++) {
          out.push((val >>> (k * 8)) & 0xFF);
        }
        totalCount++;
      }

      for (const p of parts) expandItem(p);
      return { bytes: out, count: totalCount };
    }

    function encodeInstruction(mnemonic, argsRaw, lineNo) {
      const prefixes = [];
      let m = mnemonic.toUpperCase();
      let rest = argsRaw.trim();

      // Handle inline prefixes like "REP MOVSB", "LOCK INC [BX]"
      while (m === 'REP' || m === 'REPE' || m === 'REPZ' || m === 'REPNE' || m === 'REPNZ' || m === 'LOCK') {
        prefixes.push(PREFIX_BYTES[m]);
        const nextTok = rest.match(/^([A-Za-z0-9_]+)(?:\s+([\s\S]*))?$/);
        if (!nextTok) break;
        m = nextTok[1].toUpperCase();
        rest = (nextTok[2] || '').trim();
      }

      for (const p of prefixes) emitByte(p);

      // Zero-operand simple instructions
      if (m in SIMPLE_OPS) {
        if (rest) throw new Error(`Instruction ${m} takes no operands (got "${rest}")`);
        emitBytes(SIMPLE_OPS[m]);
        return;
      }

      // AAM / AAD with optional base
      if (m === 'AAM' || m === 'AAD') {
        const base = rest ? evalExpr(rest, lineNo).value & 0xFF : 0x0A;
        emitBytes([m === 'AAM' ? 0xD4 : 0xD5, base]);
        return;
      }

      // Conditional jumps
      if (m in JCC_OPCODES) {
        const op = parseOperand(rest, lineNo);
        if (!op || op.kind !== 'imm') throw new Error(`${m} expects a label target`);
        emitByte(JCC_OPCODES[m]);
        if (pass === 1) { emitByte(0); return; }
        const rel = op.val - (currentSeg.loc + 1);
        if (rel < -128 || rel > 127) {
          throw new Error(
            `Jump target "${op.raw}" is out of 8086 short jump range (${rel > 0 ? '+' : ''}${rel} bytes; max -128..+127). ` +
            `Invert the condition and use a near JMP.`
          );
        }
        emitByte(rel & 0xFF);
        return;
      }

      // LOOP / LOOPE / LOOPNE / JCXZ
      if (m in LOOP_OPCODES) {
        const op = parseOperand(rest, lineNo);
        if (!op || op.kind !== 'imm') throw new Error(`${m} expects a label target`);
        emitByte(LOOP_OPCODES[m]);
        if (pass === 1) { emitByte(0); return; }
        const rel = op.val - (currentSeg.loc + 1);
        if (rel < -128 || rel > 127) {
          throw new Error(`${m} target "${op.raw}" is out of short range (${rel} bytes; max -128..+127).`);
        }
        emitByte(rel & 0xFF);
        return;
      }

      // INT n
      if (m === 'INT') {
        const op = parseOperand(rest, lineNo);
        if (!op || op.kind !== 'imm') throw new Error('INT requires an interrupt number (0..255)');
        const n = op.val & 0xFF;
        emitBytes([0xCD, n]);
        return;
      }

      // RET / RETN / RETF
      if (m === 'RET' || m === 'RETN' || m === 'RETF') {
        const isFar = m === 'RETF';
        if (!rest) { emitByte(isFar ? 0xCB : 0xC3); return; }
        const imm = evalExpr(rest, lineNo).value & 0xFFFF;
        emitByte(isFar ? 0xCA : 0xC2);
        emitWord(imm);
        return;
      }

      // JMP
      if (m === 'JMP') {
        const op = parseOperand(rest, lineNo);
        if (!op) throw new Error('JMP requires a target');
        if (op.kind === 'far_imm') {
          emitByte(0xEA); emitWord(op.offset); emitWord(op.seg);
          return;
        }
        if (op.kind === 'imm') {
          if (op.jumpDist === 'SHORT') {
            emitByte(0xEB);
            if (pass === 1) { emitByte(0); return; }
            const rel = op.val - (currentSeg.loc + 1);
            if (rel < -128 || rel > 127) throw new Error(`JMP SHORT target out of range (${rel} bytes)`);
            emitByte(rel & 0xFF);
            return;
          }
          emitByte(0xE9);
          const rel = pass === 1 ? 0 : (op.val - (currentSeg.loc + 2));
          emitWord(rel & 0xFFFF);
          return;
        }
        if (op.kind === 'reg16') {
          emitRMOp(0xFF, 4, op); return;
        }
        if (op.kind === 'mem') {
          const isFar = op.jumpDist === 'FAR' || op.size === 4;
          emitRMOp(0xFF, isFar ? 5 : 4, op); return;
        }
        throw new Error(`Invalid JMP operand "${rest}"`);
      }

      // CALL
      if (m === 'CALL') {
        const op = parseOperand(rest, lineNo);
        if (!op) throw new Error('CALL requires a target');
        if (op.kind === 'far_imm') {
          emitByte(0x9A); emitWord(op.offset); emitWord(op.seg); return;
        }
        if (op.kind === 'imm') {
          emitByte(0xE8);
          const rel = pass === 1 ? 0 : (op.val - (currentSeg.loc + 2));
          emitWord(rel & 0xFFFF);
          return;
        }
        if (op.kind === 'reg16') {
          emitRMOp(0xFF, 2, op); return;
        }
        if (op.kind === 'mem') {
          const isFar = op.jumpDist === 'FAR' || op.size === 4;
          emitRMOp(0xFF, isFar ? 3 : 2, op); return;
        }
        throw new Error(`Invalid CALL operand "${rest}"`);
      }

      const rawArgs = rest ? splitTopLevelCommas(rest) : [];
      if (rawArgs.length === 0) throw new Error(`Instruction ${m} requires operands.`);
      const op1 = parseOperand(rawArgs[0], lineNo);
      const op2 = rawArgs.length > 1 ? parseOperand(rawArgs[1], lineNo) : null;
      if (rawArgs.length > 2) throw new Error(`Too many operands for ${m}.`);

      // PUSH / POP
      if (m === 'PUSH') {
        if (op1.kind === 'reg16') { emitByte(0x50 + op1.reg); return; }
        if (op1.kind === 'sreg') { emitByte(0x06 + (op1.reg << 3)); return; }
        if (op1.kind === 'mem') { emitRMOp(0xFF, 6, op1); return; }
        if (op1.kind === 'imm') {
          // Strict 8086 doesn't have PUSH imm, but synthesize helpful warning & PUSH via trick or 186 opcode 68h
          if (pass === 1) warnings.push({ line: lineNo, msg: 'PUSH immediate is an 80186+ extension (not native on original 8086).' });
          const sv = op1.val << 16 >> 16;
          if (!op1.undefinedSym && sv >= -128 && sv <= 127) { emitBytes([0x6A, sv & 0xFF]); }
          else { emitByte(0x68); emitWord(op1.val & 0xFFFF); }
          return;
        }
        throw new Error(`Cannot PUSH "${rawArgs[0]}" (8086 stack operates on 16-bit words).`);
      }

      if (m === 'POP') {
        if (op1.kind === 'reg16') { emitByte(0x58 + op1.reg); return; }
        if (op1.kind === 'sreg') {
          if (op1.reg === 1 && pass === 1) warnings.push({ line: lineNo, msg: 'POP CS is invalid on real 8086 hardware.' });
          emitByte(0x07 + (op1.reg << 3)); return;
        }
        if (op1.kind === 'mem') { emitRMOp(0x8F, 0, op1); return; }
        throw new Error(`Cannot POP into "${rawArgs[0]}".`);
      }

      // INC / DEC
      if (m === 'INC' || m === 'DEC') {
        const isInc = m === 'INC';
        if (op1.kind === 'reg16') { emitByte((isInc ? 0x40 : 0x48) + op1.reg); return; }
        if (op1.kind === 'reg8') { emitRMOp(0xFE, isInc ? 0 : 1, op1); return; }
        if (op1.kind === 'mem') {
          if (!op1.size) throw new Error(`Ambiguous operand size for ${m} ${rawArgs[0]}. Use BYTE PTR or WORD PTR.`);
          emitRMOp(op1.size === 1 ? 0xFE : 0xFF, isInc ? 0 : 1, op1); return;
        }
        throw new Error(`Invalid operand for ${m}.`);
      }

      // NOT / NEG / MUL / IMUL / DIV / IDIV
      const grp3 = { NOT: 2, NEG: 3, MUL: 4, IMUL: 5, DIV: 6, IDIV: 7 };
      if (m in grp3) {
        const rf = grp3[m];
        if (op1.kind === 'reg8') { emitRMOp(0xF6, rf, op1); return; }
        if (op1.kind === 'reg16') { emitRMOp(0xF7, rf, op1); return; }
        if (op1.kind === 'mem') {
          if (!op1.size) throw new Error(`Ambiguous size for ${m} ${rawArgs[0]}. Add BYTE PTR or WORD PTR.`);
          emitRMOp(op1.size === 1 ? 0xF6 : 0xF7, rf, op1); return;
        }
        throw new Error(`Invalid operand for ${m}.`);
      }

      // MOV
      if (m === 'MOV') {
        if (!op2) throw new Error('MOV requires two operands (dst, src).');
        if (op1.kind === 'mem' && op2.kind === 'mem') {
          throw new Error('8086 cannot move memory-to-memory directly. Load into a register first (e.g., MOV AX, [a] then MOV [b], AX).');
        }
        if (op1.kind === 'sreg' && op2.kind === 'imm') {
          throw new Error('8086 cannot load an immediate directly into a segment register. Use MOV AX, imm then MOV ' + op1.name + ', AX.');
        }
        if (op1.kind === 'sreg' && op2.kind === 'sreg') {
          throw new Error('8086 cannot move segment-to-segment directly. Use a general register or PUSH/POP.');
        }
        // reg8, reg8
        if (op1.kind === 'reg8' && op2.kind === 'reg8') {
          emitByte(0x8A); emitModRM(3, op1.reg, op2.reg, null); return;
        }
        // reg16, reg16
        if (op1.kind === 'reg16' && op2.kind === 'reg16') {
          emitByte(0x8B); emitModRM(3, op1.reg, op2.reg, null); return;
        }
        // reg, imm
        if (op1.kind === 'reg8' && op2.kind === 'imm') {
          emitByte(0xB0 + op1.reg); emitByte(op2.val & 0xFF); return;
        }
        if (op1.kind === 'reg16' && op2.kind === 'imm') {
          emitByte(0xB8 + op1.reg); emitWord(op2.val & 0xFFFF); return;
        }
        // sreg <-> rm16
        if (op1.kind === 'sreg' && (op2.kind === 'reg16' || op2.kind === 'mem')) {
          emitRMOp(0x8E, op1.reg, op2); return;
        }
        if ((op1.kind === 'reg16' || op1.kind === 'mem') && op2.kind === 'sreg') {
          emitRMOp(0x8C, op2.reg, op1); return;
        }
        // Accumulator direct moffs optimization
        if (op1.kind === 'reg8' && op1.reg === 0 && op2.kind === 'mem' && op2.isDirect && !op2.segOverride) {
          emitByte(0xA0); emitWord(op2.disp); return;
        }
        if (op1.kind === 'reg16' && op1.reg === 0 && op2.kind === 'mem' && op2.isDirect && !op2.segOverride) {
          emitByte(0xA1); emitWord(op2.disp); return;
        }
        if (op1.kind === 'mem' && op1.isDirect && !op1.segOverride && op2.kind === 'reg8' && op2.reg === 0) {
          emitByte(0xA2); emitWord(op1.disp); return;
        }
        if (op1.kind === 'mem' && op1.isDirect && !op1.segOverride && op2.kind === 'reg16' && op2.reg === 0) {
          emitByte(0xA3); emitWord(op1.disp); return;
        }
        // reg, mem
        if (op1.kind === 'reg8' && op2.kind === 'mem') { emitRMOp(0x8A, op1.reg, op2); return; }
        if (op1.kind === 'reg16' && op2.kind === 'mem') { emitRMOp(0x8B, op1.reg, op2); return; }
        // mem, reg
        if (op1.kind === 'mem' && op2.kind === 'reg8') { emitRMOp(0x88, op2.reg, op1); return; }
        if (op1.kind === 'mem' && op2.kind === 'reg16') { emitRMOp(0x89, op2.reg, op1); return; }
        // mem, imm
        if (op1.kind === 'mem' && op2.kind === 'imm') {
          const sz = op1.size || op2.size;
          if (!sz) throw new Error(`Ambiguous size for MOV ${rawArgs[0]}, ${rawArgs[1]}. Use BYTE PTR or WORD PTR.`);
          if (sz === 1) { emitRMOp(0xC6, 0, op1); emitByte(op2.val & 0xFF); }
          else { emitRMOp(0xC7, 0, op1); emitWord(op2.val & 0xFFFF); }
          return;
        }
        throw new Error(`Operand size or type mismatch in MOV ${rawArgs[0]}, ${rawArgs[1]}.`);
      }

      // XCHG
      if (m === 'XCHG') {
        if (!op2) throw new Error('XCHG requires two operands.');
        if (op1.kind === 'reg16' && op2.kind === 'reg16') {
          if (op1.reg === 0) { emitByte(0x90 + op2.reg); return; }
          if (op2.reg === 0) { emitByte(0x90 + op1.reg); return; }
          emitByte(0x87); emitModRM(3, op1.reg, op2.reg, null); return;
        }
        if (op1.kind === 'reg8' && op2.kind === 'reg8') {
          emitByte(0x86); emitModRM(3, op1.reg, op2.reg, null); return;
        }
        if (op1.kind === 'reg8' && op2.kind === 'mem') { emitRMOp(0x86, op1.reg, op2); return; }
        if (op1.kind === 'mem' && op2.kind === 'reg8') { emitRMOp(0x86, op2.reg, op1); return; }
        if (op1.kind === 'reg16' && op2.kind === 'mem') { emitRMOp(0x87, op1.reg, op2); return; }
        if (op1.kind === 'mem' && op2.kind === 'reg16') { emitRMOp(0x87, op2.reg, op1); return; }
        throw new Error(`Invalid operands for XCHG ${rawArgs[0]}, ${rawArgs[1]}.`);
      }

      // LEA / LDS / LES
      if (m === 'LEA' || m === 'LDS' || m === 'LES') {
        const rhs = (pass === 1 && op2 && op2.kind === 'imm' && op2.undefinedSym)
          ? { kind: 'mem', mod: 0, rm: 6, disp: 0, dispSize: 2, size: null, segOverride: null, isDirect: true, raw: op2.raw }
          : op2;
        if (!rhs || op1.kind !== 'reg16' || rhs.kind !== 'mem') {
          throw new Error(`${m} requires a 16-bit register and a memory operand.`);
        }
        const opc = m === 'LEA' ? 0x8D : m === 'LDS' ? 0xC5 : 0xC4;
        emitRMOp(opc, op1.reg, rhs);
        return;
      }

      // IN / OUT
      if (m === 'IN') {
        if (!op2) throw new Error('IN requires destination (AL/AX) and port.');
        const isWord = op1.kind === 'reg16' && op1.reg === 0;
        const isByte = op1.kind === 'reg8' && op1.reg === 0;
        if (!isWord && !isByte) throw new Error('IN destination must be AL or AX.');
        if (op2.kind === 'imm') { emitBytes([isWord ? 0xE5 : 0xE4, op2.val & 0xFF]); return; }
        if (op2.kind === 'reg16' && op2.reg === 2) { emitByte(isWord ? 0xED : 0xEC); return; }
        throw new Error('IN port must be an 8-bit immediate or DX.');
      }

      if (m === 'OUT') {
        if (!op2) throw new Error('OUT requires port and source (AL/AX).');
        const isWord = op2.kind === 'reg16' && op2.reg === 0;
        const isByte = op2.kind === 'reg8' && op2.reg === 0;
        if (!isWord && !isByte) throw new Error('OUT source must be AL or AX.');
        if (op1.kind === 'imm') { emitBytes([isWord ? 0xE7 : 0xE6, op1.val & 0xFF]); return; }
        if (op1.kind === 'reg16' && op1.reg === 2) { emitByte(isWord ? 0xEF : 0xEE); return; }
        throw new Error('OUT port must be an 8-bit immediate or DX.');
      }

      // Shifts & Rotates
      if (m in SHIFT_OPS) {
        if (!op2) throw new Error(`${m} requires destination and shift count (1 or CL).`);
        const rf = SHIFT_OPS[m];
        const sz = op1.size;
        if (!sz) throw new Error(`Ambiguous size for ${m} ${rawArgs[0]}. Use BYTE PTR or WORD PTR.`);
        const isByte = sz === 1;
        if (op2.kind === 'reg8' && op2.reg === 1) {
          emitRMOp(isByte ? 0xD2 : 0xD3, rf, op1); return;
        }
        if (op2.kind === 'imm') {
          const cnt = op2.val;
          if (cnt === 1) { emitRMOp(isByte ? 0xD0 : 0xD1, rf, op1); return; }
          if (cnt === 0) { emitByte(0x90); return; }
          if (cnt > 1 && cnt <= 31) {
            if (pass === 1) warnings.push({ line: lineNo, msg: `Original 8086 only shifts by 1 or CL; expanded ${m} by ${cnt} into ${cnt}× 1-bit shifts.` });
            for (let k = 0; k < cnt; k++) emitRMOp(isByte ? 0xD0 : 0xD1, rf, op1);
            return;
          }
        }
        throw new Error(`${m} count must be 1, CL, or a small constant.`);
      }

      // TEST
      if (m === 'TEST') {
        if (!op2) throw new Error('TEST requires two operands.');
        if (op1.kind === 'reg8' && op2.kind === 'reg8') { emitByte(0x84); emitModRM(3, op2.reg, op1.reg, null); return; }
        if (op1.kind === 'reg16' && op2.kind === 'reg16') { emitByte(0x85); emitModRM(3, op2.reg, op1.reg, null); return; }
        if (op1.kind === 'mem' && op2.kind === 'reg8') { emitRMOp(0x84, op2.reg, op1); return; }
        if (op1.kind === 'reg8' && op2.kind === 'mem') { emitRMOp(0x84, op1.reg, op2); return; }
        if (op1.kind === 'mem' && op2.kind === 'reg16') { emitRMOp(0x85, op2.reg, op1); return; }
        if (op1.kind === 'reg16' && op2.kind === 'mem') { emitRMOp(0x85, op1.reg, op2); return; }
        if (op1.kind === 'reg8' && op1.reg === 0 && op2.kind === 'imm') { emitBytes([0xA8, op2.val & 0xFF]); return; }
        if (op1.kind === 'reg16' && op1.reg === 0 && op2.kind === 'imm') { emitByte(0xA9); emitWord(op2.val & 0xFFFF); return; }
        if ((op1.kind === 'reg8' || (op1.kind === 'mem' && op1.size === 1)) && op2.kind === 'imm') {
          emitRMOp(0xF6, 0, op1); emitByte(op2.val & 0xFF); return;
        }
        if ((op1.kind === 'reg16' || (op1.kind === 'mem' && op1.size === 2)) && op2.kind === 'imm') {
          emitRMOp(0xF7, 0, op1); emitWord(op2.val & 0xFFFF); return;
        }
        throw new Error(`Invalid or ambiguous operands for TEST ${rawArgs[0]}, ${rawArgs[1]}.`);
      }

      // Standard ALU instructions (ADD, OR, ADC, SBB, AND, SUB, XOR, CMP)
      if (m in ALU_OPS) {
        if (!op2) throw new Error(`${m} requires two operands.`);
        const rf = ALU_OPS[m];
        const base = rf << 3;
        if (op1.kind === 'mem' && op2.kind === 'mem') {
          throw new Error(`8086 cannot execute ${m} on two memory operands directly.`);
        }
        if (op1.kind === 'reg8' && op2.kind === 'reg8') { emitByte(base + 0x02); emitModRM(3, op1.reg, op2.reg, null); return; }
        if (op1.kind === 'reg16' && op2.kind === 'reg16') { emitByte(base + 0x03); emitModRM(3, op1.reg, op2.reg, null); return; }
        if (op1.kind === 'reg8' && op2.kind === 'mem') { emitRMOp(base + 0x02, op1.reg, op2); return; }
        if (op1.kind === 'reg16' && op2.kind === 'mem') { emitRMOp(base + 0x03, op1.reg, op2); return; }
        if (op1.kind === 'mem' && op2.kind === 'reg8') { emitRMOp(base + 0x00, op2.reg, op1); return; }
        if (op1.kind === 'mem' && op2.kind === 'reg16') { emitRMOp(base + 0x01, op2.reg, op1); return; }
        if (op2.kind === 'imm') {
          if (op1.kind === 'reg8' && op1.reg === 0) { emitBytes([base + 0x04, op2.val & 0xFF]); return; }
          if (op1.kind === 'reg16' && op1.reg === 0) { emitByte(base + 0x05); emitWord(op2.val & 0xFFFF); return; }
          if (op1.kind === 'reg8') { emitRMOp(0x80, rf, op1); emitByte(op2.val & 0xFF); return; }
          if (op1.kind === 'reg16') {
            const sv = op2.val << 16 >> 16;
            if (!op2.undefinedSym && !op2.usedOffset && sv >= -128 && sv <= 127) {
              emitRMOp(0x83, rf, op1); emitByte(sv & 0xFF);
            } else {
              emitRMOp(0x81, rf, op1); emitWord(op2.val & 0xFFFF);
            }
            return;
          }
          if (op1.kind === 'mem') {
            if (!op1.size) throw new Error(`Ambiguous size for ${m} ${rawArgs[0]}, ${rawArgs[1]}. Use BYTE PTR or WORD PTR.`);
            if (op1.size === 1) { emitRMOp(0x80, rf, op1); emitByte(op2.val & 0xFF); }
            else { emitRMOp(0x81, rf, op1); emitWord(op2.val & 0xFFFF); }
            return;
          }
        }
        throw new Error(`Operand mismatch in ${m} ${rawArgs[0]}, ${rawArgs[1]}.`);
      }

      const hint = suggestMnemonic(m);
      throw new Error(`Unknown 8086 instruction "${mnemonic}"${hint ? '. ' + hint : '.'}`);
    }

    function runPass(p) {
      pass = p;
      initPass();
      if (pass === 2) {
        listing.length = 0;
        blobs.length = 0;
        lineMap.clear();
        addrByLine.clear();
      }

      for (const el of expandedLines) {
        const lineNo = el.lineNo;
        const clean = stripComment(el.text).trim();
        if (!clean) continue;

        try {
          // 1. Model / Stack / Data / Code simplified directives
          const dotMatch = clean.match(/^\.(MODEL|STACK|DATA|CODE|STARTUP|EXIT)(?:\s+(.*))?$/i);
          if (dotMatch) {
            const dir = dotMatch[1].toUpperCase();
            const arg = (dotMatch[2] || '').trim();
            if (dir === 'DATA') currentSeg = ensureSeg('DATA', 'DATA');
            else if (dir === 'CODE') currentSeg = ensureSeg('CODE', 'CODE');
            else if (dir === 'STACK') {
              currentSeg = ensureSeg('STACK', 'STACK');
              if (arg) stackSize = evalExpr(arg, lineNo).value || 0x0200;
            } else if (dir === 'STARTUP') {
              currentSeg = ensureSeg('CODE', 'CODE');
              emitBytes([0xB8, dataSegVal & 0xFF, (dataSegVal >> 8) & 0xFF, 0x8E, 0xD8]);
            } else if (dir === 'EXIT') {
              const code = arg ? evalExpr(arg, lineNo).value & 0xFF : 0;
              emitBytes([0xB4, 0x4C, 0xB0, code, 0xCD, 0x21]);
            }
            continue;
          }

          // 2. ASSUME / PUBLIC / EXTRN / TITLE / PAGE / NAME
          if (/^(ASSUME|PUBLIC|EXTRN|GLOBAL|TITLE|PAGE|NAME)\b/i.test(clean)) continue;

          // 3. END [entry]
          const endMatch = clean.match(/^END(?:\s+([A-Za-z_.$?][A-Za-z0-9_.$?]*))?$/i);
          if (endMatch) {
            if (endMatch[1]) entryLabel = endMatch[1].toUpperCase();
            continue;
          }

          // 4. SEGMENT / ENDS
          const segStart = clean.match(/^([A-Za-z_.$?][A-Za-z0-9_.$?]*)\s+SEGMENT\b/i);
          if (segStart) {
            const nm = segStart[1].toUpperCase();
            const typ = nm.includes('STACK') ? 'STACK' : nm.includes('DATA') ? 'DATA' : 'CODE';
            currentSeg = ensureSeg(nm, typ);
            continue;
          }
          if (/^[A-Za-z_.$?][A-Za-z0-9_.$?]*\s+ENDS\b/i.test(clean)) continue;

          // 5. ORG
          const orgMatch = clean.match(/^ORG\s+(.+)$/i);
          if (orgMatch) {
            currentSeg.loc = evalExpr(orgMatch[1], lineNo).value & 0xFFFF;
            if (pass === 1 && currentSeg.name === 'CODE' && !hasSegments && entryPoint === null) {
              entryPoint = currentSeg.loc;
            }
            continue;
          }

          // 6. EVEN / ALIGN
          if (/^EVEN$/i.test(clean)) {
            if (currentSeg.loc % 2 === 1) emitByte(0x90);
            continue;
          }
          const alignMatch = clean.match(/^ALIGN\s+(.+)$/i);
          if (alignMatch) {
            const a = evalExpr(alignMatch[1], lineNo).value;
            while (a > 1 && (currentSeg.loc % a) !== 0) emitByte(0x00);
            continue;
          }

          // 7. EQU / =
          const equMatch = clean.match(/^([A-Za-z_.$?][A-Za-z0-9_.$?]*)\s+(?:EQU|=)\s+(.+)$/i);
          if (equMatch) {
            const nm = equMatch[1].toUpperCase();
            const val = evalExpr(equMatch[2], lineNo, pass === 1).value;
            symbols.set(nm, {
              name: nm, kind: 'equ', segName: currentSeg.name,
              offset: val & 0xFFFF, value: val, size: 0, type: 0, line: lineNo
            });
            continue;
          }

          // 8. PROC / ENDP
          const procMatch = clean.match(/^([A-Za-z_.$?][A-Za-z0-9_.$?]*)\s+PROC\b(?:\s+(NEAR|FAR))?/i);
          if (procMatch) {
            const nm = procMatch[1].toUpperCase();
            lastGlobalLabel = nm;
            if (pass === 1) {
              symbols.set(nm, {
                name: nm, kind: 'label', segName: currentSeg.name,
                offset: currentSeg.loc, value: currentSeg.loc, size: 0, type: 0, line: lineNo
              });
            }
            continue;
          }
          if (/^[A-Za-z_.$?][A-Za-z0-9_.$?]*\s+ENDP\b/i.test(clean)) continue;

          // 9. Strip leading label(s)
          let restLine = clean;
          let labelMatch;
          while ((labelMatch = restLine.match(/^([A-Za-z_.$?@][A-Za-z0-9_.$?@]*)\s*:\s*([\s\S]*)$/))) {
            const rawLbl = labelMatch[1].toUpperCase();
            if (rawLbl === 'CS' || rawLbl === 'DS' || rawLbl === 'SS' || rawLbl === 'ES') break;
            if (rawLbl === '@@') {
              if (pass === 1) {
                anonLabels.push({ idx: currentAnonIdx, segName: currentSeg.name, offset: currentSeg.loc, lineNo });
              }
              currentAnonIdx++;
            } else {
              const qName = qualifyLabel(rawLbl);
              if (!rawLbl.startsWith('.')) lastGlobalLabel = rawLbl;
              if (pass === 1) {
                if (passIter === 0 && symbols.has(qName) && symbols.get(qName).kind === 'label') {
                  errors.push({ line: lineNo, msg: `Duplicate label "${rawLbl}".` });
                } else {
                  symbols.set(qName, {
                    name: qName, kind: 'label', segName: currentSeg.name,
                    offset: currentSeg.loc, value: currentSeg.loc, size: 0, type: 0, line: lineNo
                  });
                }
              }
            }
            restLine = labelMatch[2].trim();
          }
          if (!restLine) continue;

          // 10. Data declarations: [name] DB|DW|DD|DQ ...
          const dataMatch = restLine.match(/^(?:([A-Za-z_.$?][A-Za-z0-9_.$?]*)\s+)?(DB|DW|DD|DQ|DT)\s+([\s\S]+)$/i);
          if (dataMatch) {
            const varName = dataMatch[1] ? dataMatch[1].toUpperCase() : null;
            const dir = dataMatch[2].toUpperCase();
            const elemSize = dir === 'DB' ? 1 : dir === 'DW' ? 2 : dir === 'DD' ? 4 : dir === 'DQ' ? 8 : 10;
            const startOff = currentSeg.loc;
            const parsed = parseDataItems(dataMatch[3], elemSize, lineNo);
            if (varName && pass === 1) {
              symbols.set(varName, {
                name: varName, kind: 'var', segName: currentSeg.name,
                offset: startOff, value: startOff,
                size: parsed.bytes.length, type: elemSize, length: parsed.count, line: lineNo
              });
            }
            emitBytes(parsed.bytes);
            if (pass === 2) {
              const segVal = resolveSegVal(currentSeg.name);
              listing.push({
                line: lineNo, seg: segVal, offset: startOff,
                bytes: parsed.bytes.slice(0, 16), totalBytes: parsed.bytes.length,
                text: clean, kind: 'data'
              });
              if (!addrByLine.has(lineNo)) addrByLine.set(lineNo, { seg: segVal, offset: startOff, bytes: parsed.bytes });
            }
            continue;
          }

          // 11. Instruction!
          const instrMatch = restLine.match(/^([A-Za-z][A-Za-z0-9]*)(?:\s+([\s\S]*))?$/);
          if (!instrMatch) throw new Error(`Syntax error: "${restLine}"`);
          const startOff = currentSeg.loc;
          const chunkStart = pass === 2 ? (currentSeg.chunks[currentSeg.chunks.length - 1]?.bytes.length ?? 0) : 0;
          const chunkCountBefore = pass === 2 ? currentSeg.chunks.length : 0;
          const prevChunk = pass === 2 ? currentSeg.chunks[currentSeg.chunks.length - 1] : null;

          encodeInstruction(instrMatch[1], instrMatch[2] || '', lineNo);

          if (pass === 2) {
            const segVal = resolveSegVal(currentSeg.name);
            const emitted = [];
            const len = (currentSeg.loc - startOff) & 0xFFFF;
            // Collect exact bytes emitted for this line
            for (const ch of currentSeg.chunks) {
              const cStart = ch.offset;
              const cEnd = ch.offset + ch.bytes.length;
              const oStart = startOff;
              const oEnd = startOff + len;
              if (cEnd > oStart && cStart < oEnd) {
                for (let k = Math.max(cStart, oStart); k < Math.min(cEnd, oEnd); k++) {
                  emitted.push(ch.bytes[k - cStart]);
                }
              }
            }
            const phys = ((segVal << 4) + startOff) & 0xFFFFF;
            lineMap.set(phys, lineNo);
            addrByLine.set(lineNo, { seg: segVal, offset: startOff, bytes: emitted });
            listing.push({
              line: lineNo, seg: segVal, offset: startOff,
              bytes: emitted, totalBytes: emitted.length,
              text: clean, kind: 'code'
            });
          }
        } catch (err) {
          if (pass === 2 || !/Undefined symbol|No forward anonymous/.test(err.message)) {
            if (pass === 2 || !errors.some(e => e.line === lineNo && e.msg === err.message)) {
              errors.push({ line: lineNo, msg: err.message });
            }
          }
        }
      }
    }

    // PASS 1: collect sizes & symbols (converge forward var/equ/LEA/disp offsets)
    let passIter = 0;
    for (let iter = 0; iter < 4; iter++) {
      passIter = iter;
      warnings.length = 0;
      const prevSnap = [...symbols.values()].map(s => `${s.name}:${s.segName}:${s.offset}:${s.value}`).join('|');
      if (iter > 0) anonLabels.length = 0;
      runPass(1);
      const nextSnap = [...symbols.values()].map(s => `${s.name}:${s.segName}:${s.offset}:${s.value}`).join('|');
      if (prevSnap === nextSnap && iter > 0) break;
    }

    // Assign paragraph-aligned segment base values
    let nextSegVal = baseCS;
    for (const s of segList) {
      if (s.type === 'CODE') {
        s.segVal = nextSegVal;
        codeSegVal = nextSegVal;
        nextSegVal += Math.max(0x0100, Math.ceil(s.loc / 16) + 0x10);
      }
    }
    for (const s of segList) {
      if (s.type === 'DATA') {
        s.segVal = nextSegVal;
        dataSegVal = nextSegVal;
        nextSegVal += Math.max(0x0100, Math.ceil(s.loc / 16) + 0x10);
      }
    }
    for (const s of segList) {
      if (s.type === 'STACK') {
        s.segVal = nextSegVal;
        stackSegVal = nextSegVal;
        nextSegVal += Math.max(0x0100, Math.ceil(Math.max(stackSize, s.loc) / 16) + 0x10);
      }
    }
    if (!hasSegments) {
      codeSegVal = dataSegVal = stackSegVal = baseCS;
      if (segMap.CODE) segMap.CODE.segVal = baseCS;
    }
    savedSegVals = {};
    for (const s of segList) savedSegVals[s.name] = s.segVal;

    // PASS 2: emit exact bytes & resolve all forward references
    // Preserve pass-1 symbols cleanly (do not wipe), wait - we need to reset errors for pass 2 only if duplicate-free
    const pass1DupErrors = errors.filter(e => e.msg.startsWith('Duplicate') || e.msg.startsWith('MACRO'));
    errors.length = 0;
    errors.push(...pass1DupErrors);
    runPass(2);

    // Update symbol segVal metadata
    const symList = [];
    for (const sym of symbols.values()) {
      sym.seg = sym.kind === 'equ' ? 0 : resolveSegVal(sym.segName);
      symList.push(sym);
    }

    // Build blobs for memory loader
    let codeBytes = 0, dataBytes = 0;
    for (const s of segList) {
      for (const ch of s.chunks) {
        blobs.push({ seg: s.segVal, offset: ch.offset, bytes: ch.bytes });
        if (s.type === 'CODE') codeBytes += ch.bytes.length;
        else if (s.type === 'DATA') dataBytes += ch.bytes.length;
      }
    }

    // Determine initial CS:IP
    let initCS = codeSegVal;
    let initIP = hasSegments ? 0x0000 : (entryPoint ?? defaultOrg);
    if (entryLabel && symbols.has(entryLabel)) {
      const es = symbols.get(entryLabel);
      initCS = resolveSegVal(es.segName);
      initIP = es.offset;
    }

    const initDS = hasSegments ? baseCS : codeSegVal;
    const initES = initDS;
    const initSS = hasSegments ? stackSegVal : codeSegVal;
    const initSP = hasSegments ? (stackSize & 0xFFFE) : 0xFFFE;

    return {
      success: errors.length === 0,
      errors,
      warnings,
      segments: {
        cs: initCS, ds: initDS, es: initES, ss: initSS,
        ip: initIP, sp: initSP,
        codeSegVal, dataSegVal, stackSegVal,
        codeSize: codeBytes, dataSize: dataBytes,
        isSegmented: hasSegments
      },
      blobs,
      listing,
      lineMap,
      addrByLine,
      symbols: symList
    };
  }

  const Assembler = { assemble, stripComment, parseNumberLiteral, suggestMnemonic };

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = Assembler;
  } else {
    root.Emu8086 = root.Emu8086 || {};
    root.Emu8086.Assembler = Assembler;
  }
})(typeof globalThis !== 'undefined' ? globalThis : this);
