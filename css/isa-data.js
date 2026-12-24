/**
 * Complete Intel 8086 ISA Reference Data, Register/Flag Tables,
 * Interrupt Documentation, and CGA/VGA Color Palettes.
 */
(function (root) {
  'use strict';

  const REG8 = ['AL', 'CL', 'DL', 'BL', 'AH', 'CH', 'DH', 'BH'];
  const REG16 = ['AX', 'CX', 'DX', 'BX', 'SP', 'BP', 'SI', 'DI'];
  const SEGREG = ['ES', 'CS', 'SS', 'DS'];
  const RM16 = ['BX+SI', 'BX+DI', 'BP+SI', 'BP+DI', 'SI', 'DI', 'BP', 'BX'];
  const RM16_DEFAULT_SEG = ['DS', 'DS', 'SS', 'SS', 'DS', 'DS', 'SS', 'DS'];

  const REG8_CODE = Object.fromEntries(REG8.map((r, i) => [r, i]));
  const REG16_CODE = Object.fromEntries(REG16.map((r, i) => [r, i]));
  const SEG_CODE = Object.fromEntries(SEGREG.map((r, i) => [r, i]));

  const FLAGS_DEF = [
    { bit: 11, name: 'OF', label: 'Overflow', group: 'status', desc: 'Set when a signed arithmetic result overflows the destination width (-128..127 or -32768..32767).' },
    { bit: 10, name: 'DF', label: 'Direction', group: 'control', desc: '0 = auto-increment SI/DI on string ops (CLD); 1 = auto-decrement SI/DI (STD).' },
    { bit: 9,  name: 'IF', label: 'Interrupt', group: 'control', desc: '1 = maskable hardware interrupts enabled (STI); 0 = disabled (CLI).' },
    { bit: 8,  name: 'TF', label: 'Trap', group: 'control', desc: '1 = single-step debug mode (CPU generates INT 1 after each instruction).' },
    { bit: 7,  name: 'SF', label: 'Sign', group: 'status', desc: 'Copy of the most significant bit of the result (1 = negative in two\'s complement).' },
    { bit: 6,  name: 'ZF', label: 'Zero', group: 'status', desc: 'Set to 1 when the result of an operation is zero.' },
    { bit: 4,  name: 'AF', label: 'Auxiliary', group: 'status', desc: 'Half-carry / borrow between bit 3 and bit 4 (used by BCD adjust instructions DAA/AAA/DAS/AAS).' },
    { bit: 2,  name: 'PF', label: 'Parity', group: 'status', desc: 'Set to 1 if the least-significant byte of the result contains an even number of 1-bits.' },
    { bit: 0,  name: 'CF', label: 'Carry', group: 'status', desc: 'Set on unsigned carry out or borrow into the most significant bit, or shifted-out bit.' }
  ];

  // Real 8086 reserved flags mask: bits 15..12 and bit 1 are always 1; bits 5 and 3 are always 0.
  const FLAGS_FIXED_ONE = 0xF002;
  const FLAGS_FIXED_ZERO = 0x0028;

  const FLAG_NAMES_ORDER = ['OF', 'DF', 'IF', 'TF', 'SF', 'ZF', 'AF', 'PF', 'CF'];

  // Flag matrix format: string of 9 chars matching FLAG_NAMES_ORDER:
  // 'M' modified, '0' cleared, '1' set, 'U' undefined, 'R' read, '-' unchanged
  const makeFlags = (str) => {
    const out = {};
    for (let i = 0; i < FLAG_NAMES_ORDER.length; i++) out[FLAG_NAMES_ORDER[i]] = str[i] || '-';
    return out;
  };

  // Complete 8086 instruction reference
  const INSTRUCTIONS = [
    // Data Transfer
    { m: 'MOV', g: 'Data Transfer', s: 'MOV dst, src', f: '---------', d: 'Copies byte or word from src to dst. Cannot move memory-to-memory or immediate-to-segment directly.', ex: 'MOV AX, 1234h' },
    { m: 'PUSH', g: 'Data Transfer', s: 'PUSH src', f: '---------', d: 'Decrements SP by 2 and writes the 16-bit operand to SS:[SP].', ex: 'PUSH AX' },
    { m: 'POP', g: 'Data Transfer', s: 'POP dst', f: '---------', d: 'Reads 16-bit word from SS:[SP] into dst and increments SP by 2.', ex: 'POP BX' },
    { m: 'XCHG', g: 'Data Transfer', s: 'XCHG dst, src', f: '---------', d: 'Swaps the values of dst and src (cannot be two memory operands).', ex: 'XCHG AX, BX' },
    { m: 'XLAT', g: 'Data Transfer', s: 'XLAT / XLATB', f: '---------', d: 'Table lookup: replaces AL with the byte at DS:[BX + AL].', ex: 'XLAT' },
    { m: 'LEA', g: 'Data Transfer', s: 'LEA reg16, mem', f: '---------', d: 'Loads the effective offset address of mem into reg16 without dereferencing memory.', ex: 'LEA SI, [BX+4]' },
    { m: 'LDS', g: 'Data Transfer', s: 'LDS reg16, mem32', f: '---------', d: 'Loads far pointer: reg16 ← [mem32], DS ← [mem32+2].', ex: 'LDS SI, ptr' },
    { m: 'LES', g: 'Data Transfer', s: 'LES reg16, mem32', f: '---------', d: 'Loads far pointer: reg16 ← [mem32], ES ← [mem32+2].', ex: 'LES DI, ptr' },
    { m: 'LAHF', g: 'Data Transfer', s: 'LAHF', f: '----RRRRR', d: 'Copies low byte of FLAGS (SF, ZF, -, AF, -, PF, 1, CF) into AH.', ex: 'LAHF' },
    { m: 'SAHF', g: 'Data Transfer', s: 'SAHF', f: '----MMMMM', d: 'Loads SF, ZF, AF, PF, CF from AH into low byte of FLAGS.', ex: 'SAHF' },
    { m: 'PUSHF', g: 'Data Transfer', s: 'PUSHF', f: 'RRRRRRRRR', d: 'Pushes the 16-bit FLAGS register onto the stack (SP -= 2).', ex: 'PUSHF' },
    { m: 'POPF', g: 'Data Transfer', s: 'POPF', f: 'MMMMMMMMM', d: 'Pops the top word of the stack into the 16-bit FLAGS register (SP += 2).', ex: 'POPF' },
    { m: 'IN', g: 'Data Transfer', s: 'IN AL/AX, port|DX', f: '---------', d: 'Reads a byte (AL) or word (AX) from I/O port (0..255 or DX).', ex: 'IN AL, 14h' },
    { m: 'OUT', g: 'Data Transfer', s: 'OUT port|DX, AL/AX', f: '---------', d: 'Writes a byte (AL) or word (AX) to I/O port (0..255 or DX).', ex: 'OUT 10h, AL' },

    // Arithmetic
    { m: 'ADD', g: 'Arithmetic', s: 'ADD dst, src', f: 'M---MMMMM', d: 'Adds src to dst and stores the sum in dst.', ex: 'ADD AX, BX' },
    { m: 'ADC', g: 'Arithmetic', s: 'ADC dst, src', f: 'M---MMMMM', d: 'Adds src + CF to dst (multi-precision addition).', ex: 'ADC DX, 0' },
    { m: 'INC', g: 'Arithmetic', s: 'INC dst', f: 'M---MMMM-', d: 'Adds 1 to dst. Does NOT modify CF.', ex: 'INC CX' },
    { m: 'SUB', g: 'Arithmetic', s: 'SUB dst, src', f: 'M---MMMMM', d: 'Subtracts src from dst and stores the difference in dst.', ex: 'SUB AX, 10' },
    { m: 'SBB', g: 'Arithmetic', s: 'SBB dst, src', f: 'M---MMMMM', d: 'Subtracts src + CF from dst (multi-precision subtraction).', ex: 'SBB DX, 0' },
    { m: 'DEC', g: 'Arithmetic', s: 'DEC dst', f: 'M---MMMM-', d: 'Subtracts 1 from dst. Does NOT modify CF.', ex: 'DEC CX' },
    { m: 'NEG', g: 'Arithmetic', s: 'NEG dst', f: 'M---MMMMM', d: 'Two\'s complement negation: dst ← 0 - dst. CF=0 if dst was 0, else CF=1.', ex: 'NEG AX' },
    { m: 'CMP', g: 'Arithmetic', s: 'CMP a, b', f: 'M---MMMMM', d: 'Compares a and b by computing (a - b) and updating flags without modifying a.', ex: 'CMP AL, \'Z\'' },
    { m: 'MUL', g: 'Arithmetic', s: 'MUL src', f: 'M---UUUUM', d: 'Unsigned multiply: byte AL*src→AX; word AX*src→DX:AX. CF=OF=1 if upper half ≠ 0.', ex: 'MUL BX' },
    { m: 'IMUL', g: 'Arithmetic', s: 'IMUL src', f: 'M---UUUUM', d: 'Signed multiply: byte AL*src→AX; word AX*src→DX:AX. CF=OF=1 if result doesn\'t fit in lower half.', ex: 'IMUL CX' },
    { m: 'DIV', g: 'Arithmetic', s: 'DIV src', f: 'U---UUUUU', d: 'Unsigned divide: byte AX/src → AL (quot), AH (rem); word DX:AX/src → AX (quot), DX (rem). Traps INT 0 on overflow or ÷0.', ex: 'DIV BL' },
    { m: 'IDIV', g: 'Arithmetic', s: 'IDIV src', f: 'U---UUUUU', d: 'Signed divide: byte AX/src → AL, AH; word DX:AX/src → AX, DX. Traps INT 0 on overflow or ÷0.', ex: 'IDIV BX' },
    { m: 'CBW', g: 'Arithmetic', s: 'CBW', f: '---------', d: 'Sign-extends AL (8-bit) into AX (16-bit).', ex: 'CBW' },
    { m: 'CWD', g: 'Arithmetic', s: 'CWD', f: '---------', d: 'Sign-extends AX (16-bit) into DX:AX (32-bit).', ex: 'CWD' },
    { m: 'DAA', g: 'Arithmetic', s: 'DAA', f: 'U---MMMMM', d: 'Decimal Adjust AL after Addition for packed BCD arithmetic.', ex: 'DAA' },
    { m: 'DAS', g: 'Arithmetic', s: 'DAS', f: 'U---MMMMM', d: 'Decimal Adjust AL after Subtraction for packed BCD arithmetic.', ex: 'DAS' },
    { m: 'AAA', g: 'Arithmetic', s: 'AAA', f: 'U---UUMUM', d: 'ASCII Adjust AL after Addition for unpacked BCD.', ex: 'AAA' },
    { m: 'AAS', g: 'Arithmetic', s: 'AAS', f: 'U---UUMUM', d: 'ASCII Adjust AL after Subtraction for unpacked BCD.', ex: 'AAS' },
    { m: 'AAM', g: 'Arithmetic', s: 'AAM [base]', f: 'U---MMUMU', d: 'ASCII Adjust AX after Multiply (default base 10): AH=AL/base, AL=AL%base.', ex: 'AAM' },
    { m: 'AAD', g: 'Arithmetic', s: 'AAD [base]', f: 'U---MMUMU', d: 'ASCII Adjust AX before Division (default base 10): AL=AH*base+AL, AH=0.', ex: 'AAD' },

    // Bitwise / Logic
    { m: 'NOT', g: 'Logic', s: 'NOT dst', f: '---------', d: 'One\'s complement bitwise inversion of every bit in dst. Flags unchanged.', ex: 'NOT AL' },
    { m: 'AND', g: 'Logic', s: 'AND dst, src', f: '0---MMUM0', d: 'Bitwise AND. Clears OF and CF; updates SF, ZF, PF.', ex: 'AND AL, 0Fh' },
    { m: 'OR', g: 'Logic', s: 'OR dst, src', f: '0---MMUM0', d: 'Bitwise OR. Clears OF and CF; updates SF, ZF, PF.', ex: 'OR AL, 20h' },
    { m: 'XOR', g: 'Logic', s: 'XOR dst, src', f: '0---MMUM0', d: 'Bitwise exclusive OR. XOR reg, reg zeroes reg and clears CF/OF.', ex: 'XOR AX, AX' },
    { m: 'TEST', g: 'Logic', s: 'TEST a, b', f: '0---MMUM0', d: 'Computes (a AND b) and updates flags without modifying a.', ex: 'TEST AL, 1' },

    // Shifts & Rotates
    { m: 'SHL', g: 'Shift/Rotate', s: 'SHL dst, 1|CL', f: 'M---MMUMM', d: 'Shift Logical Left (same as SAL). Zeroes LSB, shifts MSB into CF.', ex: 'SHL AX, 1' },
    { m: 'SAL', g: 'Shift/Rotate', s: 'SAL dst, 1|CL', f: 'M---MMUMM', d: 'Shift Arithmetic Left (alias of SHL).', ex: 'SAL AL, CL' },
    { m: 'SHR', g: 'Shift/Rotate', s: 'SHR dst, 1|CL', f: 'M---MMUMM', d: 'Shift Logical Right. Zeroes MSB, shifts LSB into CF.', ex: 'SHR AX, 1' },
    { m: 'SAR', g: 'Shift/Rotate', s: 'SAR dst, 1|CL', f: 'M---MMUMM', d: 'Shift Arithmetic Right. Preserves sign bit (MSB), shifts LSB into CF.', ex: 'SAR AX, 1' },
    { m: 'ROL', g: 'Shift/Rotate', s: 'ROL dst, 1|CL', f: 'M-------M', d: 'Rotate Left. MSB wraps around to LSB and into CF.', ex: 'ROL AL, 1' },
    { m: 'ROR', g: 'Shift/Rotate', s: 'ROR dst, 1|CL', f: 'M-------M', d: 'Rotate Right. LSB wraps around to MSB and into CF.', ex: 'ROR AL, 1' },
    { m: 'RCL', g: 'Shift/Rotate', s: 'RCL dst, 1|CL', f: 'M-------M', d: 'Rotate Left through Carry (9-bit or 17-bit ring including CF).', ex: 'RCL AX, 1' },
    { m: 'RCR', g: 'Shift/Rotate', s: 'RCR dst, 1|CL', f: 'M-------M', d: 'Rotate Right through Carry (9-bit or 17-bit ring including CF).', ex: 'RCR AX, 1' },

    // String
    { m: 'MOVSB', g: 'String', s: '[REP] MOVSB', f: '-R-------', d: 'Copies byte DS:[SI] → ES:[DI], then increments (DF=0) or decrements (DF=1) SI and DI by 1.', ex: 'REP MOVSB' },
    { m: 'MOVSW', g: 'String', s: '[REP] MOVSW', f: '-R-------', d: 'Copies word DS:[SI] → ES:[DI], then updates SI and DI by ±2.', ex: 'REP MOVSW' },
    { m: 'CMPSB', g: 'String', s: '[REPE/REPNE] CMPSB', f: 'MR--MMMMM', d: 'Compares byte DS:[SI] with ES:[DI] (sets flags) and updates SI/DI by ±1.', ex: 'REPE CMPSB' },
    { m: 'CMPSW', g: 'String', s: '[REPE/REPNE] CMPSW', f: 'MR--MMMMM', d: 'Compares word DS:[SI] with ES:[DI] (sets flags) and updates SI/DI by ±2.', ex: 'REPE CMPSW' },
    { m: 'SCASB', g: 'String', s: '[REPE/REPNE] SCASB', f: 'MR--MMMMM', d: 'Compares AL with byte ES:[DI] (sets flags) and updates DI by ±1.', ex: 'REPNE SCASB' },
    { m: 'SCASW', g: 'String', s: '[REPE/REPNE] SCASW', f: 'MR--MMMMM', d: 'Compares AX with word ES:[DI] (sets flags) and updates DI by ±2.', ex: 'REPNE SCASW' },
    { m: 'LODSB', g: 'String', s: 'LODSB', f: '-R-------', d: 'Loads byte DS:[SI] into AL and updates SI by ±1.', ex: 'LODSB' },
    { m: 'LODSW', g: 'String', s: 'LODSW', f: '-R-------', d: 'Loads word DS:[SI] into AX and updates SI by ±2.', ex: 'LODSW' },
    { m: 'STOSB', g: 'String', s: '[REP] STOSB', f: '-R-------', d: 'Stores AL into byte ES:[DI] and updates DI by ±1.', ex: 'REP STOSB' },
    { m: 'STOSW', g: 'String', s: '[REP] STOSW', f: '-R-------', d: 'Stores AX into word ES:[DI] and updates DI by ±2.', ex: 'REP STOSW' },

    // Control Transfer
    { m: 'JMP', g: 'Control', s: 'JMP target', f: '---------', d: 'Unconditional jump (short ±127, near ±32767, indirect reg/mem, or far seg:off).', ex: 'JMP loop_top' },
    { m: 'CALL', g: 'Control', s: 'CALL proc', f: '---------', d: 'Pushes return IP (and CS for far CALL) onto stack, then transfers control to proc.', ex: 'CALL print_num' },
    { m: 'RET', g: 'Control', s: 'RET [imm16]', f: '---------', d: 'Returns from near procedure (pops IP, optionally adds imm16 to SP).', ex: 'RET' },
    { m: 'RETN', g: 'Control', s: 'RETN [imm16]', f: '---------', d: 'Explicit near return (pops IP, optionally adds imm16 to SP).', ex: 'RETN 4' },
    { m: 'RETF', g: 'Control', s: 'RETF [imm16]', f: '---------', d: 'Far return (pops IP then CS, optionally adds imm16 to SP).', ex: 'RETF' },
    { m: 'JE', g: 'Control', s: 'JE/JZ label', f: '-----R---', d: 'Jump if Equal / Zero (ZF = 1).', ex: 'JE done' },
    { m: 'JZ', g: 'Control', s: 'JZ/JE label', f: '-----R---', d: 'Jump if Zero / Equal (ZF = 1).', ex: 'JZ done' },
    { m: 'JNE', g: 'Control', s: 'JNE/JNZ label', f: '-----R---', d: 'Jump if Not Equal / Not Zero (ZF = 0).', ex: 'JNE retry' },
    { m: 'JNZ', g: 'Control', s: 'JNZ/JNE label', f: '-----R---', d: 'Jump if Not Zero / Not Equal (ZF = 0).', ex: 'JNZ next' },
    { m: 'JA', g: 'Control', s: 'JA/JNBE label', f: '-----R--R', d: 'Jump if Above (unsigned >): CF=0 AND ZF=0.', ex: 'JA bigger' },
    { m: 'JNBE', g: 'Control', s: 'JNBE/JA label', f: '-----R--R', d: 'Jump if Not Below or Equal (unsigned >): CF=0 AND ZF=0.', ex: 'JNBE bigger' },
    { m: 'JAE', g: 'Control', s: 'JAE/JNB/JNC label', f: '--------R', d: 'Jump if Above or Equal (unsigned ≥): CF=0.', ex: 'JAE ok' },
    { m: 'JNB', g: 'Control', s: 'JNB/JAE/JNC label', f: '--------R', d: 'Jump if Not Below (unsigned ≥): CF=0.', ex: 'JNB ok' },
    { m: 'JNC', g: 'Control', s: 'JNC/JAE label', f: '--------R', d: 'Jump if No Carry (CF = 0).', ex: 'JNC ok' },
    { m: 'JB', g: 'Control', s: 'JB/JNAE/JC label', f: '--------R', d: 'Jump if Below (unsigned <): CF=1.', ex: 'JB lower' },
    { m: 'JNAE', g: 'Control', s: 'JNAE/JB/JC label', f: '--------R', d: 'Jump if Not Above or Equal (unsigned <): CF=1.', ex: 'JNAE lower' },
    { m: 'JC', g: 'Control', s: 'JC/JB label', f: '--------R', d: 'Jump if Carry (CF = 1).', ex: 'JC overflow' },
    { m: 'JBE', g: 'Control', s: 'JBE/JNA label', f: '-----R--R', d: 'Jump if Below or Equal (unsigned ≤): CF=1 OR ZF=1.', ex: 'JBE small' },
    { m: 'JNA', g: 'Control', s: 'JNA/JBE label', f: '-----R--R', d: 'Jump if Not Above (unsigned ≤): CF=1 OR ZF=1.', ex: 'JNA small' },
    { m: 'JG', g: 'Control', s: 'JG/JNLE label', f: 'R---RR---', d: 'Jump if Greater (signed >): ZF=0 AND SF=OF.', ex: 'JG pos' },
    { m: 'JNLE', g: 'Control', s: 'JNLE/JG label', f: 'R---RR---', d: 'Jump if Not Less or Equal (signed >): ZF=0 AND SF=OF.', ex: 'JNLE pos' },
    { m: 'JGE', g: 'Control', s: 'JGE/JNL label', f: 'R---R----', d: 'Jump if Greater or Equal (signed ≥): SF=OF.', ex: 'JGE nonneg' },
    { m: 'JNL', g: 'Control', s: 'JNL/JGE label', f: 'R---R----', d: 'Jump if Not Less (signed ≥): SF=OF.', ex: 'JNL nonneg' },
    { m: 'JL', g: 'Control', s: 'JL/JNGE label', f: 'R---R----', d: 'Jump if Less (signed <): SF ≠ OF.', ex: 'JL neg' },
    { m: 'JNGE', g: 'Control', s: 'JNGE/JL label', f: 'R---R----', d: 'Jump if Not Greater or Equal (signed <): SF ≠ OF.', ex: 'JNGE neg' },
    { m: 'JLE', g: 'Control', s: 'JLE/JNG label', f: 'R---RR---', d: 'Jump if Less or Equal (signed ≤): ZF=1 OR SF≠OF.', ex: 'JLE done' },
    { m: 'JNG', g: 'Control', s: 'JNG/JLE label', f: 'R---RR---', d: 'Jump if Not Greater (signed ≤): ZF=1 OR SF≠OF.', ex: 'JNG done' },
    { m: 'JO', g: 'Control', s: 'JO label', f: 'R--------', d: 'Jump if Overflow (OF = 1).', ex: 'JO err' },
    { m: 'JNO', g: 'Control', s: 'JNO label', f: 'R--------', d: 'Jump if No Overflow (OF = 0).', ex: 'JNO ok' },
    { m: 'JS', g: 'Control', s: 'JS label', f: '----R----', d: 'Jump if Sign (SF = 1, negative).', ex: 'JS neg' },
    { m: 'JNS', g: 'Control', s: 'JNS label', f: '----R----', d: 'Jump if Not Sign (SF = 0, non-negative).', ex: 'JNS pos' },
    { m: 'JP', g: 'Control', s: 'JP/JPE label', f: '-------R-', d: 'Jump if Parity Even (PF = 1).', ex: 'JP even_p' },
    { m: 'JPE', g: 'Control', s: 'JPE/JP label', f: '-------R-', d: 'Jump if Parity Even (PF = 1).', ex: 'JPE even_p' },
    { m: 'JNP', g: 'Control', s: 'JNP/JPO label', f: '-------R-', d: 'Jump if Parity Odd (PF = 0).', ex: 'JNP odd_p' },
    { m: 'JPO', g: 'Control', s: 'JPO/JNP label', f: '-------R-', d: 'Jump if Parity Odd (PF = 0).', ex: 'JPO odd_p' },
    { m: 'LOOP', g: 'Control', s: 'LOOP label', f: '---------', d: 'Decrements CX; jumps short to label if CX ≠ 0.', ex: 'LOOP next' },
    { m: 'LOOPE', g: 'Control', s: 'LOOPE/LOOPZ label', f: '-----R---', d: 'Decrements CX; jumps if CX ≠ 0 AND ZF = 1.', ex: 'LOOPE scan' },
    { m: 'LOOPZ', g: 'Control', s: 'LOOPZ/LOOPE label', f: '-----R---', d: 'Decrements CX; jumps if CX ≠ 0 AND ZF = 1.', ex: 'LOOPZ scan' },
    { m: 'LOOPNE', g: 'Control', s: 'LOOPNE/LOOPNZ label', f: '-----R---', d: 'Decrements CX; jumps if CX ≠ 0 AND ZF = 0.', ex: 'LOOPNE find' },
    { m: 'LOOPNZ', g: 'Control', s: 'LOOPNZ/LOOPNE label', f: '-----R---', d: 'Decrements CX; jumps if CX ≠ 0 AND ZF = 0.', ex: 'LOOPNZ find' },
    { m: 'JCXZ', g: 'Control', s: 'JCXZ label', f: '---------', d: 'Short jump to label if CX equals 0.', ex: 'JCXZ skip' },
    { m: 'INT', g: 'Interrupt', s: 'INT n', f: '--00-----', d: 'Calls software interrupt n via IVT at 0000:(n*4). Pushes FLAGS, CS, IP; clears IF and TF.', ex: 'INT 21h' },
    { m: 'INT3', g: 'Interrupt', s: 'INT3', f: '--00-----', d: 'Single-byte breakpoint interrupt (0xCC, INT 3).', ex: 'INT3' },
    { m: 'INTO', g: 'Interrupt', s: 'INTO', f: 'R-00-----', d: 'Triggers INT 4 if Overflow Flag (OF) is 1.', ex: 'INTO' },
    { m: 'IRET', g: 'Interrupt', s: 'IRET', f: 'MMMMMMMMM', d: 'Returns from interrupt handler: pops IP, CS, and FLAGS.', ex: 'IRET' },

    // Processor Control
    { m: 'CLC', g: 'Flag/Ctrl', s: 'CLC', f: '--------0', d: 'Clears Carry Flag (CF ← 0).', ex: 'CLC' },
    { m: 'STC', g: 'Flag/Ctrl', s: 'STC', f: '--------1', d: 'Sets Carry Flag (CF ← 1).', ex: 'STC' },
    { m: 'CMC', g: 'Flag/Ctrl', s: 'CMC', f: '--------M', d: 'Complements (flips) Carry Flag (CF ← NOT CF).', ex: 'CMC' },
    { m: 'CLD', g: 'Flag/Ctrl', s: 'CLD', f: '-0-------', d: 'Clears Direction Flag (DF ← 0): string ops increment SI/DI.', ex: 'CLD' },
    { m: 'STD', g: 'Flag/Ctrl', s: 'STD', f: '-1-------', d: 'Sets Direction Flag (DF ← 1): string ops decrement SI/DI.', ex: 'STD' },
    { m: 'CLI', g: 'Flag/Ctrl', s: 'CLI', f: '--0------', d: 'Clears Interrupt Flag (IF ← 0): disables maskable interrupts.', ex: 'CLI' },
    { m: 'STI', g: 'Flag/Ctrl', s: 'STI', f: '--1------', d: 'Sets Interrupt Flag (IF ← 1): enables maskable interrupts.', ex: 'STI' },
    { m: 'NOP', g: 'Flag/Ctrl', s: 'NOP', f: '---------', d: 'No operation (encoded as XCHG AX, AX = 0x90). Advances IP by 1.', ex: 'NOP' },
    { m: 'HLT', g: 'Flag/Ctrl', s: 'HLT', f: '---------', d: 'Halts CPU execution until reset or interrupt.', ex: 'HLT' },
    { m: 'WAIT', g: 'Flag/Ctrl', s: 'WAIT', f: '---------', d: 'Waits for coprocessor TEST line (no-op in emulator).', ex: 'WAIT' },
    { m: 'LOCK', g: 'Flag/Ctrl', s: 'LOCK instr', f: '---------', d: 'Bus lock prefix for atomic read-modify-write instructions.', ex: 'LOCK INC [BX]' },

    // Prefixes (for lookup)
    { m: 'REP', g: 'Prefix', s: 'REP MOVS/STOS', f: '---------', d: 'Repeats string instruction while CX ≠ 0 (decrements CX each iteration).', ex: 'REP MOVSB' },
    { m: 'REPE', g: 'Prefix', s: 'REPE/REPZ CMPS/SCAS', f: '-----R---', d: 'Repeats while CX ≠ 0 AND ZF = 1.', ex: 'REPE CMPSB' },
    { m: 'REPZ', g: 'Prefix', s: 'REPZ/REPE CMPS/SCAS', f: '-----R---', d: 'Repeats while CX ≠ 0 AND ZF = 1.', ex: 'REPZ CMPSB' },
    { m: 'REPNE', g: 'Prefix', s: 'REPNE/REPNZ CMPS/SCAS', f: '-----R---', d: 'Repeats while CX ≠ 0 AND ZF = 0.', ex: 'REPNE SCASB' },
    { m: 'REPNZ', g: 'Prefix', s: 'REPNZ/REPNE CMPS/SCAS', f: '-----R---', d: 'Repeats while CX ≠ 0 AND ZF = 0.', ex: 'REPNZ SCASB' }
  ].map(item => ({ ...item, flags: makeFlags(item.f) }));

  const INSTRUCTION_MAP = Object.fromEntries(INSTRUCTIONS.map(i => [i.m, i]));

  const INTERRUPT_REF = [
    { vec: 'INT 21h', fn: 'AH=00h', desc: 'Terminate program cleanly.' },
    { vec: 'INT 21h', fn: 'AH=01h', desc: 'Read character from stdin with echo → AL.' },
    { vec: 'INT 21h', fn: 'AH=02h', desc: 'Write single character in DL to console.' },
    { vec: 'INT 21h', fn: 'AH=06h', desc: 'Direct console I/O (DL=FFh read non-blocking; else write DL).' },
    { vec: 'INT 21h', fn: 'AH=07h / 08h', desc: 'Read character without echo → AL.' },
    { vec: 'INT 21h', fn: 'AH=09h', desc: 'Print "$"-terminated string at DS:DX.' },
    { vec: 'INT 21h', fn: 'AH=0Ah', desc: 'Buffered line input into DS:DX ([0]=max, [1]=actual, [2..]=chars+CR).' },
    { vec: 'INT 21h', fn: 'AH=0Bh', desc: 'Check stdin status → AL=FFh ready, 00h empty.' },
    { vec: 'INT 21h', fn: 'AH=2Ah', desc: 'Get date: CX=year, DH=month, DL=day, AL=weekday.' },
    { vec: 'INT 21h', fn: 'AH=2Ch', desc: 'Get time: CH=hour, CL=min, DH=sec, DL=centisec.' },
    { vec: 'INT 21h', fn: 'AH=40h', desc: 'Write CX bytes from DS:DX to handle BX (1=stdout, 2=stderr).' },
    { vec: 'INT 21h', fn: 'AH=4Ch', desc: 'Terminate program with exit code AL.' },
    { vec: 'INT 10h', fn: 'AH=00h', desc: 'Set video mode AL (03h = 80×25 text, 13h = 320×200 VGA).' },
    { vec: 'INT 10h', fn: 'AH=02h', desc: 'Set cursor position: DH=row, DL=col, BH=page.' },
    { vec: 'INT 10h', fn: 'AH=03h', desc: 'Get cursor position → DH=row, DL=col.' },
    { vec: 'INT 10h', fn: 'AH=06h / 07h', desc: 'Scroll window up/down (AL=lines, BH=attr, CX/DX=corners).' },
    { vec: 'INT 10h', fn: 'AH=08h', desc: 'Read char (AL) & attr (AH) at cursor.' },
    { vec: 'INT 10h', fn: 'AH=09h / 0Ah', desc: 'Write char AL, attr BL, count CX at cursor.' },
    { vec: 'INT 10h', fn: 'AH=0Ch', desc: 'Write pixel in mode 13h: AL=color, CX=x, DX=y.' },
    { vec: 'INT 10h', fn: 'AH=0Dh', desc: 'Read pixel color → AL at (CX, DX).' },
    { vec: 'INT 10h', fn: 'AH=0Eh', desc: 'Teletype print char AL (color BL in graphics).' },
    { vec: 'INT 10h', fn: 'AH=13h', desc: 'Write string ES:BP, len CX, attr BL, pos DH:DL.' },
    { vec: 'INT 16h', fn: 'AH=00h', desc: 'Wait for keystroke → AL=ASCII, AH=scan code.' },
    { vec: 'INT 16h', fn: 'AH=01h', desc: 'Peek keystroke buffer (ZF=1 empty, ZF=0 ready).' },
    { vec: 'INT 1Ah', fn: 'AH=00h', desc: 'Read system timer ticks → CX:DX (~18.2 Hz).' },
    { vec: 'INT 20h', fn: '—', desc: 'Terminate .COM program.' }
  ];

  // Classic CGA 16-color palette
  const CGA_PALETTE = [
    '#000000', '#0000AA', '#00AA00', '#00AAAA',
    '#AA0000', '#AA00AA', '#AA5500', '#AAAAAA',
    '#555555', '#5555FF', '#55FF55', '#55FFFF',
    '#FF5555', '#FF55FF', '#FFFF55', '#FFFFFF'
  ];

  // Standard 256-color VGA Mode 13h palette
  function buildVgaPalette() {
    const pal = new Uint32Array(256); // 0xAABBGGRR for ImageData little-endian
    const pack = (r, g, b) => (255 << 24) | (b << 16) | (g << 8) | r;
    const cgaRgb = [
      [0,0,0],[0,0,170],[0,170,0],[0,170,170],
      [170,0,0],[170,0,170],[170,85,0],[170,170,170],
      [85,85,85],[85,85,255],[85,255,85],[85,255,255],
      [255,85,85],[255,85,255],[255,255,85],[255,255,255]
    ];
    for (let i = 0; i < 16; i++) pal[i] = pack(cgaRgb[i][0], cgaRgb[i][1], cgaRgb[i][2]);
    // 16..31: grayscale ramp
    for (let i = 0; i < 16; i++) {
      const v = Math.round((i / 15) * 255);
      pal[16 + i] = pack(v, v, v);
    }
    // 32..247: 6x6x6 vivid rainbow/hue cube (matching DOS palette spirit)
    let idx = 32;
    for (let r = 0; r < 6; r++) {
      for (let g = 0; g < 6; g++) {
        for (let b = 0; b < 6; b++) {
          pal[idx++] = pack(Math.round(r * 51), Math.round(g * 51), Math.round(b * 51));
        }
      }
    }
    // 248..255: warm amber/cyan accents
    const extras = [[255,140,0],[255,190,60],[60,220,255],[0,180,220],[255,80,140],[140,255,120],[220,220,255],[255,255,255]];
    for (let i = 0; i < extras.length && idx < 256; i++) pal[idx++] = pack(...extras[i]);
    return pal;
  }

  const VGA_PALETTE = buildVgaPalette();

  // Hardware I/O virtual port descriptions
  const PORT_REF = [
    { port: 0x10, name: 'LED Bar (8-bit)', dir: 'R/W', desc: 'Writes display 8 virtual amber LEDs (bit 7 = left, bit 0 = right).' },
    { port: 0x12, name: '7-Seg Display (byte)', dir: 'R/W', desc: 'Displays byte value in hexadecimal (00..FF) on dual 7-segment display.' },
    { port: 0x14, name: 'DIP Switch Bank', dir: 'R', desc: 'Reads 8 toggle switches configured in the Hardware I/O panel.' },
    { port: 0x16, name: 'Counter / Timer', dir: 'R', desc: 'Returns incrementing low byte tick counter.' }
  ];

  // Key name -> BIOS scan code (AT/XT common subset)
  const SCAN_CODES = {
    Escape: 0x01, '1': 0x02, '2': 0x03, '3': 0x04, '4': 0x05, '5': 0x06, '6': 0x07, '7': 0x08, '8': 0x09, '9': 0x0A, '0': 0x0B,
    Backspace: 0x0E, Tab: 0x0F, Enter: 0x1C, Space: 0x39, ' ': 0x39,
    ArrowUp: 0x48, ArrowDown: 0x50, ArrowLeft: 0x4B, ArrowRight: 0x4D
  };

  function evenParity(byte) {
    let v = byte & 0xFF;
    v ^= v >> 4;
    v ^= v >> 2;
    v ^= v >> 1;
    return (v & 1) === 0 ? 1 : 0;
  }

  const ADDRESSING_MODES = [
    { name: 'Register', syntax: 'MOV AX, BX', eff: 'CPU register directly', seg: '—' },
    { name: 'Immediate', syntax: 'MOV AX, 1234h', eff: 'Constant inside opcode', seg: 'CS:IP' },
    { name: 'Direct', syntax: 'MOV AX, [1200h]', eff: 'disp16', seg: 'DS' },
    { name: 'Register Indirect', syntax: 'MOV AX, [BX]', eff: 'BX, SI, DI, or BP', seg: 'DS (SS for BP)' },
    { name: 'Based', syntax: 'MOV AX, [BP+4]', eff: 'BX/BP + disp', seg: 'DS (SS for BP)' },
    { name: 'Indexed', syntax: 'MOV AL, arr[SI]', eff: 'SI/DI + disp', seg: 'DS' },
    { name: 'Based-Indexed', syntax: 'MOV AX, [BX+SI]', eff: 'BX/BP + SI/DI', seg: 'DS (SS for BP)' },
    { name: 'Based-Indexed + Disp', syntax: 'MOV AL, tbl[BX+DI+2]', eff: 'BX/BP + SI/DI + disp', seg: 'DS (SS for BP)' }
  ];

  const EmuData = {
    REG8, REG16, SEGREG, RM16, RM16_DEFAULT_SEG,
    REG8_CODE, REG16_CODE, SEG_CODE,
    FLAGS_DEF, FLAGS_FIXED_ONE, FLAGS_FIXED_ZERO, FLAG_NAMES_ORDER,
    INSTRUCTIONS, INSTRUCTION_MAP, INTERRUPT_REF, PORT_REF,
    CGA_PALETTE, VGA_PALETTE, SCAN_CODES, ADDRESSING_MODES,
    evenParity
  };

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = EmuData;
  } else {
    root.Emu8086 = root.Emu8086 || {};
    root.Emu8086.Data = EmuData;
  }
})(typeof globalThis !== 'undefined' ? globalThis : this);
