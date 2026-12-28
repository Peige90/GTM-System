// The hidden password prompt (scripts/lib/prompt.ts feedHidden): what a terminal
// sends besides the keys typed must never end up inside the password.
import { describe, expect, it } from "vitest";
import { feedHidden, hiddenEntryNote, hiddenInput, type HiddenInput } from "../../scripts/lib/prompt";

const feed = (...chunks: string[]): HiddenInput => chunks.reduce(feedHidden, hiddenInput());
const ESC = "\u001b";

describe("feedHidden", () => {
  it("reads typed keys up to Enter (CR or LF)", () => {
    expect(feed("canh-tre-xanh-2027\r")).toMatchObject({ value: "canh-tre-xanh-2027", state: "done", ignored: 0 });
    expect(feed("abc", "def\n")).toMatchObject({ value: "abcdef", state: "done" });
    expect(feed("abc")).toMatchObject({ value: "abc", state: "reading" });
  });

  it("drops the focus reports a terminal pane sends when it is clicked (ESC[I / ESC[O)", () => {
    expect(feed(`${ESC}[I`, "secret-pass-1", `${ESC}[O`, `${ESC}[I`, "\r")).toMatchObject({ value: "secret-pass-1", ignored: 3, state: "done" });
  });

  it("drops arrow keys in both modes and Alt+key, even split across chunks", () => {
    expect(feed(`ab${ESC}[A${ESC}[D`, `cd${ESC}OB`, `ef${ESC}x\r`)).toMatchObject({ value: "abcdef", ignored: 4 });
    expect(feed("ab", ESC, "[", "A", "cd\r")).toMatchObject({ value: "abcd", ignored: 1 });
  });

  it("drops bracketed-paste markers but keeps the pasted text", () => {
    expect(feed(`${ESC}[200~pasted-pass-99${ESC}[201~\r`)).toMatchObject({ value: "pasted-pass-99", ignored: 2 });
  });

  it("drops other control characters (Tab, NUL, C1) instead of typing them", () => {
    expect(feed("a\tb\u0000c\u0085d\r")).toMatchObject({ value: "abcd", ignored: 3 });
  });

  it("Backspace deletes one character (a whole emoji or accented letter), Ctrl-U clears the line", () => {
    expect(feed("abcx\u007f\r").value).toBe("abc");
    expect(feed("abcx\b\r").value).toBe("abc");
    expect(feed("pass😀\u007f\r").value).toBe("pass");
    expect(feed("wrong-start\u0015right-pass-12\r").value).toBe("right-pass-12");
  });

  it("an over-long CSI is skipped up to its final byte, nothing of it reaches the value", () => {
    const r = feed(`${ESC}[${"1;".repeat(40)}`, "1m", "tail-pass-123\r");
    expect(r).toMatchObject({ value: "tail-pass-123", ignored: 1, state: "done" });
  });

  it("string sequences (OSC/DCS replies) are skipped to BEL or ESC \\", () => {
    expect(feed(`${ESC}]11;rgb:ffff/ffff/ffff\u0007pw-after-osc-1\r`).value).toBe("pw-after-osc-1");
    expect(feed(`${ESC}P1$r0m${ESC}\\`, "pw-after-dcs-1\r").value).toBe("pw-after-dcs-1");
  });

  it("normalizes to NFC so the length shown and the 12-character check count letters (the server hashes NFKC either way)", () => {
    const decomposed = "Mat-khau-dep-2027".replace("a", "a\u0302"); // â typed as a + combining circumflex
    expect(feed(`${decomposed}\r`).value).toBe(decomposed.normalize("NFC"));
  });

  it("Ctrl-C cancels and keeps nothing", () => {
    expect(feed("half\u0003more\r")).toMatchObject({ state: "cancelled", value: "" });
  });

  it("Esc never swallows Enter or Ctrl-C", () => {
    expect(feed("abc", ESC, "\r")).toMatchObject({ value: "abc", state: "done", ignored: 1 });
    expect(feed("abc", ESC, "\u0003")).toMatchObject({ state: "cancelled" });
    expect(feed(`abc${ESC}]partial`, "\r")).toMatchObject({ value: "abc", state: "done" });
  });

  it("ESC ESC [A (Alt+arrow) leaks nothing; SS3 and CSI with an intermediate byte split across chunks", () => {
    expect(feed(`abc${ESC}${ESC}[A\r`)).toMatchObject({ value: "abc", ignored: 2 });
    expect(feed("ab", ESC, "O", "B", "cd\r")).toMatchObject({ value: "abcd", ignored: 1 });
    expect(feed(`ab${ESC}[1;2 q`, "cd\r")).toMatchObject({ value: "abcd", ignored: 1 });
    const mid = feed("ab", `${ESC}[1`);
    expect(mid).toMatchObject({ state: "reading", pending: `${ESC}[1` });
    expect(feedHidden(mid, ";5Hcd\r")).toMatchObject({ value: "abcd", ignored: 1 });
  });

  it("Option+Backspace (ESC DEL) and Ctrl-W delete a word; only plain Backspaces are counted (the input-method clue)", () => {
    expect(feed("hai tu", ESC, "\u007f", "\r")).toMatchObject({ value: "hai ", deleted: 0 });
    expect(feed("hai tu\u0017\r")).toMatchObject({ value: "hai ", deleted: 0 });
    expect(feed("wrong\u0015right-pass-12\r")).toMatchObject({ value: "right-pass-12", deleted: 0 });
    expect(feed("\u007f\u007fab\u007f\r")).toMatchObject({ value: "a", deleted: 1 });
    // An input method (EVKey/OpenKey) rewriting "pas" + "s": Backspace, then the accented letter.
    expect(feed("pa", "s", "\u007f", "\u00e1", "\r")).toMatchObject({ value: "pa\u00e1", deleted: 1 });
  });

  it("keys after Enter in the same chunk are counted, never kept", () => {
    expect(feed("first-pass-12\rsecond")).toMatchObject({ value: "first-pass-12", ignored: 1 });
  });

  it("the note gives the length and the clues, never the value", () => {
    expect(hiddenEntryNote(feed("canh-tre-xanh-2027\r"))).toBe("(18 characters received: check that is the length you typed)");
    const telex = feed(`${ESC}[Iteeesst-pa\u01b0\u0111-2027\r`);
    const note = hiddenEntryNote(telex);
    expect(note).toMatch(/1 terminal control sequence\(s\) ignored/);
    expect(note).toMatch(/contains non-ASCII letters; if a Vietnamese input method is on, switch to ABC/);
    expect(note).not.toContain(telex.value);
    // Telex cancelling a doubled tone key leaves plain ASCII; an input method's Backspaces still show.
    const rewritten = hiddenEntryNote(feed("pa", "s", "\u007f", "s", "\r"));
    expect(rewritten).toMatch(/1 Backspace\(s\): if you did not press Backspace, an input method rewrote your keys/);
    expect(rewritten).toMatch(/switch to ABC/);
  });

  it("a typed Esc then ] / P / _ is an Alt+key, not a string: the keys after it are kept", () => {
    expect(feed("ab", `${ESC}P`, "cdef", "\r").value).toBe("abcdef");
    expect(feed("ab", ESC, "_", "cdef", "\r").value).toBe("abcdef");
    expect(feed(`ab${ESC}]`, "c", "d", "\r").value).toBe("abcd");
  });

  it("an ESC inside a string ends it and starts a new sequence; an endless string stops being skipped", () => {
    expect(feed(`${ESC}]x${ESC}[A`, "pw-after-str\r").value).toBe("pw-after-str");
    const r = feed(`${ESC}]${"x".repeat(600)}`, "\r");
    expect(r.state).toBe("done");
    expect(Array.from(r.value).length).toBeLessThan(100);
  });

  it("malformed sequences: ESC inside an over-long CSI restarts parsing; a non-CSI character aborts a pending CSI", () => {
    expect(feed(`${ESC}[${"1;".repeat(40)}`, `${ESC}[A`, "tail-pass-1\r").value).toBe("tail-pass-1");
    expect(feed("ab", `${ESC}[`, "\u007f", "cdef", "\r").value).toBe("acdef");
    expect(feed("ab", `${ESC}[`, "\u01b0cdef\r").value).toBe("ab\u01b0cdef");
  });
});
