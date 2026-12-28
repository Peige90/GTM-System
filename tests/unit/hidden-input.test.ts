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

  it("an escape sequence that never ends is dropped once it grows past its limit", () => {
    const r = feed(`${ESC}[${"1;".repeat(40)}`, "tail-pass-123\r");
    expect(r.ignored).toBe(1);
    expect(r.value.endsWith("pass-123")).toBe(true);
    expect(r.value).not.toContain(ESC);
  });

  it("normalizes to NFC, as a browser form submits the same keys", () => {
    const decomposed = "Mat-khau-dep-2027".replace("a", "a\u0302"); // â typed as a + combining circumflex
    expect(feed(`${decomposed}\r`).value).toBe(decomposed.normalize("NFC"));
  });

  it("Ctrl-C cancels and keeps nothing", () => {
    expect(feed("half\u0003more\r")).toMatchObject({ state: "cancelled", value: "" });
  });

  it("stops at the first Enter: later keys are not read into this line", () => {
    expect(feed("first-pass-12\rsecond")).toMatchObject({ value: "first-pass-12", state: "done" });
  });

  it("the note after an entry gives its length and warnings, never the value", () => {
    expect(hiddenEntryNote(feed("canh-tre-xanh-2027\r"))).toBe("(18 characters)");
    const telex = feed(`${ESC}[Itésst-pa\u01b0\u0111-2027\r`); // what Telex makes of "tessst-paw-dd-2027"-style keys
    const note = hiddenEntryNote(telex);
    expect(note).toMatch(/1 terminal control sequence\(s\) ignored/);
    expect(note).toMatch(/non-ASCII letters: .*switch to ABC/);
    expect(note).not.toContain(telex.value);
  });
});
