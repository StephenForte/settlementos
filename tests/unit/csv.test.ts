import { describe, expect, it } from "vitest";
import { csvCell } from "@/lib/csv";

describe("csvCell", () => {
  it.each(["=", "+", "-", "@", "\t"])("neutralises the leading %j", (prefix) => {
    expect(csvCell(`${prefix}value`)).toBe(`'${prefix}value`);
  });

  it.each(["\uFF1D", "\uFF0B", "\uFF0D", "\uFF20"])("neutralises the leading full-width %j", (prefix) => {
    expect(csvCell(`${prefix}value`)).toBe(`'${prefix}value`);
  });

  it.each(["a\uFF1D", "a\uFF0B", "a\uFF0D", "a\uFF20"])("leaves a non-leading full-width %j alone", (value) => {
    expect(csvCell(value)).toBe(value);
  });

  it("neutralises and quotes a leading carriage return", () => {
    expect(csvCell("\rvalue")).toBe("\"'\rvalue\"");
  });

  it("neutralises before quoting commas and embedded quotes", () => {
    expect(csvCell('=EXAMPLE("a","b")')).toBe(`"'=EXAMPLE(""a"",""b"")"`);
  });

  it("quotes a lone embedded carriage return", () => {
    expect(csvCell("a\rb")).toBe('"a\rb"');
  });

  it.each(["0xabc", "100000.00", "", "ACME US Inc"])("preserves an ordinary cell %j", (value) => {
    expect(csvCell(value)).toBe(value);
  });

  it.each([
    ["a,b", '"a,b"'],
    ['a"b', '"a""b"'],
    ["a\nb", '"a\nb"'],
    [null, ""],
    [undefined, ""],
    [100, "100"],
  ])("preserves normal CSV encoding for %j", (value, expected) => {
    expect(csvCell(value)).toBe(expected);
  });
});
