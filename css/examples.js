/**
 * Curated, thoroughly verified 8086 Assembly Example Programs.
 */
(function (root) {
  'use strict';

  const EXAMPLES = [
    {
      id: 'hello',
      name: 'Hello World (INT 21h)',
      desc: 'Classic DOS .COM program printing a string with INT 21h AH=09h.',
      code: `; Hello World for Intel 8086 (DOS .COM format)
; Press Assemble (Ctrl+Enter) then Run (F5) or Step (F7)!

ORG 100h

start:
    LEA DX, msg         ; Load offset of string into DX
    MOV AH, 09h         ; DOS service 09h: print '$'-terminated string
    INT 21h             ; Call DOS interrupt

    LEA DX, sub_msg     ; Print second line
    MOV AH, 09h
    INT 21h

    MOV AH, 4Ch         ; DOS service 4Ch: terminate program
    MOV AL, 00h         ; Exit code 0
    INT 21h

msg     DB 'Hello, 8086 World!', 0Dh, 0Ah, '$'
sub_msg DB 'Running real 16-bit machine code in your browser.', 0Dh, 0Ah, '$'
`
    },
    {
      id: 'flags',
      name: 'Flags & Arithmetic Lab',
      desc: 'Step through instructions to watch CF, OF, ZF, SF, PF, and AF toggle.',
      code: `; 8086 Flags & Arithmetic Laboratory
; Step through with F7 and watch the FLAGS panel light up!

ORG 100h

start:
    ; 1. Zero Flag (ZF=1) & Parity Flag (PF=1)
    MOV AL, 05h
    SUB AL, 05h         ; AL=00h -> ZF=1, PF=1, CF=0, SF=0, OF=0

    ; 2. Unsigned Carry (CF=1) vs Signed Overflow (OF=0)
    MOV AL, 0FFh        ; 255 unsigned, -1 signed
    ADD AL, 01h         ; AL=00h -> CF=1, AF=1, ZF=1, PF=1, OF=0

    ; 3. Signed Overflow (OF=1) & Sign Flag (SF=1)
    MOV AL, 7Fh         ; +127 (max signed 8-bit)
    ADD AL, 01h         ; +128 wraps to -128 (80h) -> OF=1, SF=1, AF=1

    ; 4. Borrow (CF=1) and Negative Sign (SF=1)
    MOV AX, 10
    SUB AX, 25          ; AX=-15 (FFF1h) -> CF=1, SF=1, AF=1, OF=0

    ; 5. INC does NOT touch Carry Flag!
    STC                 ; Set CF=1 explicitly
    MOV CX, 0FFFFh
    INC CX              ; CX=0000h, ZF=1, but CF STAYS 1!

    ; 6. NEG sets CF=1 for non-zero, CF=0 for zero
    MOV BL, 5
    NEG BL              ; BL=-5 (FBh), CF=1, SF=1
    MOV BL, 0
    NEG BL              ; BL=0, CF=0, ZF=1

    ; 7. 16-bit Multiply overflowing into DX
    MOV AX, 1000h
    MOV BX, 20h
    MUL BX              ; DX:AX = 0002:0000h -> CF=1, OF=1

    ; 8. Direction Flag control
    STD                 ; DF=1 (decrement string index)
    CLD                 ; DF=0 (increment string index)

    HLT
`
    },
    {
      id: 'bubble_sort',
      name: 'Bubble Sort (Memory Array)',
      desc: 'Sorts an 8-element byte array in place and prints the result.',
      code: `; Bubble Sort in 8086 Assembly
; Watch the sorted bytes appear in Memory (DS:offset arr) and on Screen!

ORG 100h

start:
    LEA DX, banner
    MOV AH, 09h
    INT 21h

    ; Print array before sorting
    CALL print_array

    ; Bubble sort outer loop: CX = count - 1
    MOV CX, count - 1

outer_loop:
    PUSH CX             ; Save outer counter
    LEA SI, arr         ; SI points to arr[0]

inner_loop:
    MOV AL, [SI]        ; AL = arr[i]
    MOV BL, [SI + 1]    ; BL = arr[i + 1]
    CMP AL, BL
    JLE no_swap         ; Signed compare: skip if arr[i] <= arr[i+1]
    XCHG AL, BL         ; Swap using XCHG
    MOV [SI], AL
    MOV [SI + 1], BL

no_swap:
    INC SI
    LOOP inner_loop     ; Decrement CX, loop while CX != 0

    POP CX
    LOOP outer_loop

    LEA DX, after_msg
    MOV AH, 09h
    INT 21h

    ; Print array after sorting
    CALL print_array

    MOV AH, 4Ch
    INT 21h

; Subroutine: print single-digit array elements
print_array PROC
    PUSH AX
    PUSH CX
    PUSH DX
    PUSH SI

    LEA SI, arr
    MOV CX, count
pa_loop:
    MOV DL, [SI]
    ADD DL, '0'         ; Convert 0..9 to ASCII '0'..'9'
    MOV AH, 02h
    INT 21h
    MOV DL, ' '
    INT 21h
    INC SI
    LOOP pa_loop

    LEA DX, nl
    MOV AH, 09h
    INT 21h

    POP SI
    POP DX
    POP CX
    POP AX
    RET
print_array ENDP

banner    DB 'Before: $'
after_msg DB 'After : $'
nl        DB 0Dh, 0Ah, '$'
arr       DB 7, 2, 9, 1, 5, 8, 3, 4
count     EQU 8
`
    },
    {
      id: 'factorial',
      name: 'Factorial (Recursion & Stack)',
      desc: 'Computes 7! = 5040 recursively and prints it using DIV 10.',
      code: `; Recursive Factorial using CALL/RET and the 8086 Stack
; Watch the Stack tab grow downward as fact() calls itself!

ORG 100h

start:
    LEA DX, prompt
    MOV AH, 09h
    INT 21h

    MOV AX, 7           ; Compute 7! = 5040
    CALL fact           ; Result returned in AX

    CALL print_uint     ; Print AX as decimal

    LEA DX, nl
    MOV AH, 09h
    INT 21h

    MOV AH, 4Ch
    INT 21h

; Input:  AX = n
; Output: AX = n!
fact PROC
    CMP AX, 1
    JBE base_case
    PUSH AX             ; Save n on stack
    DEC AX              ; AX = n - 1
    CALL fact           ; AX = (n - 1)!
    POP BX              ; Restore n into BX
    MUL BX              ; AX = n * (n - 1)!
    RET
base_case:
    MOV AX, 1
    RET
fact ENDP

; Prints unsigned 16-bit integer in AX
print_uint PROC
    PUSH AX
    PUSH BX
    PUSH CX
    PUSH DX

    MOV CX, 0           ; Digit count
    MOV BX, 10

div_loop:
    XOR DX, DX          ; Clear DX for DX:AX / BX
    DIV BX              ; AX = quotient, DX = remainder
    PUSH DX             ; Push digit
    INC CX
    TEST AX, AX
    JNZ div_loop

print_loop:
    POP DX
    ADD DL, '0'
    MOV AH, 02h
    INT 21h
    LOOP print_loop

    POP DX
    POP CX
    POP BX
    POP AX
    RET
print_uint ENDP

prompt DB '7! = $'
nl     DB 0Dh, 0Ah, '$'
`
    },
    {
      id: 'keyboard_upper',
      name: 'Keyboard Echo & Uppercase',
      desc: 'Reads a line via INT 21h AH=0Ah and converts it to uppercase.',
      code: `; Interactive Keyboard Input & ASCII Conversion
; Click the Screen panel when CPU shows WAIT KEY, type a line, press Enter!

ORG 100h

start:
    LEA DX, ask_msg
    MOV AH, 09h
    INT 21h

    ; DOS buffered input (AH=0Ah)
    LEA DX, input_buf
    MOV AH, 0Ah
    INT 21h

    LEA DX, out_msg
    MOV AH, 09h
    INT 21h

    ; Convert characters at input_buf+2 to uppercase
    LEA SI, input_buf + 2
    XOR CX, CX
    MOV CL, [input_buf + 1]  ; Actual number of chars typed
    JCXZ done

convert_loop:
    MOV AL, [SI]
    CMP AL, 'a'
    JB not_lower
    CMP AL, 'z'
    JA not_lower
    SUB AL, 20h         ; 'a'..'z' -> 'A'..'Z'
    MOV [SI], AL
not_lower:
    MOV DL, AL
    MOV AH, 02h
    INT 21h
    INC SI
    LOOP convert_loop

done:
    LEA DX, nl
    MOV AH, 09h
    INT 21h
    MOV AH, 4Ch
    INT 21h

ask_msg   DB 'Type a message: $'
out_msg   DB 0Dh, 0Ah, 'UPPERCASE: $'
nl        DB 0Dh, 0Ah, '$'
input_buf DB 40, 0, 40 DUP(0)
`
    },
    {
      id: 'vga_graphics',
      name: 'VGA Graphics (Mode 13h)',
      desc: 'Writes colorful diagonal waves directly to VGA framebuffer A000:0000.',
      code: `; VGA Mode 13h (320x200, 256 colors) Direct Framebuffer Demo
; Set Speed to MAX and press Run (F5)!

ORG 100h

start:
    MOV AX, 0013h       ; BIOS INT 10h AH=00h, AL=13h (320x200x256)
    INT 10h

    MOV AX, 0A000h      ; VGA framebuffer segment
    MOV ES, AX
    XOR DI, DI          ; Offset 0

    MOV DX, 0           ; Y = 0..199
row_loop:
    MOV CX, 0           ; X = 0..319
col_loop:
    ; Color = 32 + ((X + Y) ^ (X - Y)) mod 180
    MOV AX, CX
    ADD AX, DX          ; X + Y
    MOV BX, CX
    SUB BX, DX          ; X - Y
    XOR AX, BX          ; XOR interference pattern
    SHR AX, 2           ; Smooth bands
    AND AL, 7Fh         ; 0..127
    ADD AL, 32          ; Use vivid cube palette (32..159)
    STOSB               ; ES:[DI] = AL, DI++

    INC CX
    CMP CX, 320
    JB col_loop

    INC DX
    CMP DX, 200
    JB row_loop

    ; Draw crisp center rectangle border
    MOV AL, 15          ; Bright white
    MOV CX, 100
box_h:
    MOV BX, 60 * 320
    ADD BX, CX
    MOV ES:[BX], AL
    MOV BX, 140 * 320
    ADD BX, CX
    MOV ES:[BX], AL
    INC CX
    CMP CX, 220
    JBE box_h

    MOV SI, 60
    MOV CL, 15          ; Bright white
box_v:
    MOV AX, SI
    MOV BX, 320
    MUL BX
    MOV BX, AX
    MOV ES:[BX + 100], CL
    MOV ES:[BX + 220], CL
    INC SI
    CMP SI, 140
    JBE box_v

    HLT
`
    },
    {
      id: 'cga_text',
      name: 'Direct Video Text (B800h)',
      desc: 'Writes colored characters directly into CGA text memory B800:0000.',
      code: `; Direct CGA Text-Mode Video Memory Write (B800:0000)
; Each screen cell is 2 bytes: [ASCII char] [Attr: BG(4) | FG(4)]

ORG 100h

start:
    MOV AX, 0B800h
    MOV ES, AX          ; ES points to video memory

    ; Draw a colorful header bar on row 1, col 10
    MOV DI, (1 * 80 + 10) * 2
    LEA SI, title_str
    MOV AH, 1Fh         ; White (F) on Blue (1) background

draw_title:
    LODSB               ; AL = DS:[SI], SI++
    TEST AL, AL
    JZ draw_rainbow
    STOSW               ; ES:[DI] = AX (char + attr), DI += 2
    JMP draw_title

draw_rainbow:
    MOV DI, (3 * 80 + 10) * 2
    MOV CX, 16          ; Show all 16 CGA colors
    MOV BX, 0           ; Color index 0..15

color_loop:
    MOV AL, '#'
    MOV AH, BL          ; Foreground = color index
    STOSW
    MOV AL, 0DBh        ; Solid block character
    STOSW
    MOV AL, ' '
    STOSW
    INC BX
    LOOP color_loop

    ; Set cursor safely below banner
    MOV AH, 02h
    MOV BH, 0
    MOV DH, 6
    MOV DL, 0
    INT 10h

    HLT

title_str DB '  INTEL 8086 DIRECT VIDEO MEMORY  (B800:0000)  ', 0
`
    },
    {
      id: 'string_ops',
      name: 'String Ops (REP MOVSB/SCASB)',
      desc: 'Demonstrates CLD, REP MOVSB copy, and REPNE SCASB character search.',
      code: `; 8086 Hardware String Operations: MOVSB, SCASB, STOSB
; Watch DF, CX, SI, DI update automatically!

ORG 100h

start:
    CLD                 ; Clear Direction Flag -> forward (SI++, DI++)

    ; 1. Copy string using REP MOVSB
    LEA SI, src_str
    LEA DI, dst_str
    MOV CX, src_len
    REP MOVSB           ; Copies CX bytes from DS:SI to ES:DI

    ; 2. Print copied string
    LEA DX, copy_msg
    MOV AH, 09h
    INT 21h
    LEA DX, dst_str
    INT 21h

    ; 3. Search for '8' inside dst_str using REPNE SCASB
    LEA DI, dst_str
    MOV CX, src_len
    MOV AL, '8'
    REPNE SCASB         ; Scans until ES:[DI] == '8' or CX == 0
    JNZ not_found

    ; Compute index found: (DI - 1) - OFFSET dst_str
    DEC DI
    SUB DI, OFFSET dst_str
    PUSH DI

    LEA DX, found_msg
    MOV AH, 09h
    INT 21h
    POP DX
    ADD DL, '0'
    MOV AH, 02h
    INT 21h

not_found:
    MOV AH, 4Ch
    INT 21h

src_str   DB 'ASM 8086!', 0Dh, 0Ah, '$'
src_len   EQU 12
dst_str   DB 16 DUP(0)
copy_msg  DB 'Copied: $'
found_msg DB 'Found ''8'' at index: $'
`
    },
    {
      id: 'bcd_math',
      name: 'BCD Arithmetic (DAA / AAA)',
      desc: 'Shows packed (DAA) and unpacked (AAA) decimal adjustment.',
      code: `; Binary Coded Decimal (BCD) Arithmetic on 8086
; Demonstrates Auxiliary Carry (AF) with DAA and AAA

ORG 100h

start:
    ; Packed BCD: 29 + 37 = 66
    MOV AL, 29h         ; Packed BCD 29
    ADD AL, 37h         ; Raw hex sum = 60h, AF=1!
    DAA                 ; Decimal adjust -> AL = 66h!
    MOV [packed_res], AL

    ; Unpacked BCD: '5' + '8' = 13 (AH=1, AL=3)
    XOR AX, AX
    MOV AL, 05h
    ADD AL, 08h         ; AL = 0Dh
    AAA                 ; Adjust -> AH=01h, AL=03h, CF=1, AF=1!
    ADD AX, 3030h       ; Convert both digits to ASCII '1', '3'

    PUSH AX
    LEA DX, msg
    MOV AH, 09h
    INT 21h
    POP AX

    MOV DL, AH          ; Print '1'
    MOV BL, AL          ; Save '3'
    MOV AH, 02h
    INT 21h
    MOV DL, BL          ; Print '3'
    INT 21h

    MOV AX, 4C00h
    INT 21h

msg        DB 'Unpacked BCD 5 + 8 = $'
packed_res DB 0
`
    },
    {
      id: 'custom_ivt',
      name: 'Custom Interrupt (IVT & IRET)',
      desc: 'Installs a custom handler for INT 60h into the real-mode IVT.',
      code: `; Real-Mode Interrupt Vector Table (IVT) & IRET Demo
; Vector 60h lives at physical address 0000:(60h * 4) = 0000:0180h

ORG 100h

start:
    ; Install custom ISR for INT 60h
    CLI                 ; Disable interrupts while patching IVT
    PUSH ES
    XOR AX, AX
    MOV ES, AX          ; ES = 0000h (IVT segment)
    MOV WORD PTR ES:[60h * 4], OFFSET my_isr
    MOV WORD PTR ES:[60h * 4 + 2], CS
    POP ES
    STI

    ; Call our custom software interrupt twice!
    LEA DX, msg1
    INT 60h

    LEA DX, msg2
    INT 60h

    MOV AH, 4Ch
    INT 21h

; Custom INT 60h Service Routine: prints string in DS:DX with prefix
my_isr PROC
    PUSH AX
    PUSH DX

    LEA DX, prefix
    MOV AH, 09h
    INT 21h

    POP DX              ; Restore caller's DX
    MOV AH, 09h
    INT 21h

    POP AX
    IRET                ; Pops IP, CS, and FLAGS!
my_isr ENDP

prefix DB '[INT 60h] $'
msg1   DB 'First custom interrupt fired!', 0Dh, 0Ah, '$'
msg2   DB 'IRET returned cleanly to caller.', 0Dh, 0Ah, '$'
`
    },
    {
      id: 'hardware_io',
      name: 'Hardware I/O (LEDs & 7-Seg)',
      desc: 'Drives virtual LEDs (Port 10h) and 7-Segment display (Port 12h).',
      code: `; Virtual Hardware I/O Ports Demo (IN / OUT)
; Open the "Hardware I/O" tab below to see LEDs, 7-Segment, and Switches!

ORG 100h

start:
    MOV AL, 01h         ; Start with rightmost LED lit
    MOV BL, 0           ; Counter for 7-segment display
    MOV CX, 24          ; 24 animation steps

anim_loop:
    OUT 10h, AL         ; Output AL to 8-bit LED bar (Port 10h)

    PUSH AX
    MOV AL, BL
    OUT 12h, AL         ; Output counter to 7-Segment display (Port 12h)
    IN  AL, 14h         ; Read DIP Switch Bank (Port 14h) into AL
    MOV [last_sw], AL   ; Store switch reading in memory
    POP AX

    ROL AL, 1           ; Rotate lit LED left
    INC BL
    LOOP anim_loop

    LEA DX, done_msg
    MOV AH, 09h
    INT 21h
    MOV AX, 4C00h
    INT 21h

done_msg DB 'Hardware I/O cycle complete! Check the Hardware I/O tab.$'
last_sw  DB 0
`
    }
  ];

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = { EXAMPLES };
  } else {
    root.Emu8086 = root.Emu8086 || {};
    root.Emu8086.Examples = EXAMPLES;
  }
})(typeof globalThis !== 'undefined' ? globalThis : this);
