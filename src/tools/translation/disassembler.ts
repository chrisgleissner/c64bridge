export * from "6502-toolkit/disassembler";
import type { disassemble } from "6502-toolkit/disassembler";

/** One line per instruction without padding, as the model gets it: `C000 A900 LDA #$00`. */
export function compactDisassembly(lines: ReturnType<typeof disassemble>): string {
  const hex = (value: number, digits: number) => value.toString(16).toUpperCase().padStart(digits, "0");
  return lines.flatMap((line) => [
    ...(line.label ? [`${line.label}:`] : []),
    `${hex(line.address, 4)} ${line.bytes.map((byte) => hex(byte, 2)).join("")} ${line.mnemonic}${line.undocumented ? "*" : ""}${line.operand ? ` ${line.operand}` : ""}${line.operandLabel ? ` ;${line.operandLabel}` : ""}`,
  ]).join("\n");
}
