import test from "#test/runner";
import assert from "#test/assert";
import { translateCondition } from "../src/debugger/condition.js";

const labels = new Map([["lives", 0xc03d], ["frame", 0x02], ["x_pos", 0xc100]]);
const translate = (text) => translateCondition(text, (name) => labels.get(name));

test("operators get their usual precedence as parentheses, because VICE has only one level", () => {
  assert.equal(translate("A == 0 && X >= 3"), "(A == $00) && (X >= $03)");
  assert.equal(translate("A==1||X==2&&Y==3"), "(A == $01) || ((X == $02) && (Y == $03))");
  assert.equal(translate("@$D011 & $80 == $80"), "(@cpu:($D011) & $80) == $80");
  assert.equal(translate("(A + 1) * 2 > SP"), "((A + $01) * $02) > SP");
});

test("labels are addresses, @ reads the byte, and plain numbers are decimal", () => {
  assert.equal(translate("@lives == 10"), "@cpu:($C03D) == $0A");
  assert.equal(translate("@ram:(frame+1) != %101"), "@ram:(($02 + $01)) != $05");
  assert.equal(translate("pc == .lives"), "PC == $C03D");
  assert.equal(translate("@x_pos > 0x40"), "@cpu:($C100) > $40");
  assert.equal(translate("RL >= 100"), "RL >= $64");
});

test("an expression that is not understood names the part and the accepted syntax", () => {
  for (const [text, reason] of [["A == score", /"score" is neither a register nor a loaded label/], ["A ==", /ends where a value/], ["(A == 1", /closing parenthesis/], ["A = 1", /"= 1" is not understood/], ["@disk:lives == 1", /unknown bank "disk"/], ["A == 1 X", /"X" is not expected/]]) {
    assert.throws(() => translate(text), (error) => reason.test(error.message) && /Accepted: registers A X Y/.test(error.message), text);
  }
});

test("a number with a leading zero in a condition is refused as ambiguous, as in every other argument", () => {
  assert.throws(() => translateCondition("PC == 0400", () => undefined), /Ambiguous number "0400".*"\$0400" for hex or "400" for decimal/);
  assert.equal(translateCondition("PC == $0400", () => undefined), translateCondition("PC == 1024", () => undefined));
});
