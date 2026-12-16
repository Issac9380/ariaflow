import { describe, expect, it } from "vitest";
import { isMagnet, isSupportedLink, parseLinks } from "./links";

describe("parseLinks", () => {
  it("空行和空白被忽略", () => {
    const parsed = parseLinks("  \n\nhttp://example.com/a.zip\n \t \n");
    expect(parsed.links).toEqual([{ line: 3, uri: "http://example.com/a.zip" }]);
    expect(parsed.rejected).toEqual([]);
  });

  it("只有空行时两个列表都为空", () => {
    expect(parseLinks("")).toEqual({ links: [], rejected: [] });
    expect(parseLinks("\n \n\t")).toEqual({ links: [], rejected: [] });
  });

  it("http、https、ftp、sftp、magnet 被接受", () => {
    const text = [
      "http://example.com/a.zip",
      "https://example.com/b.iso",
      "ftp://ftp.example.com/pub/c.tar",
      "sftp://example.com/home/d.bin",
      "magnet:?xt=urn:btih:0123456789abcdef0123456789abcdef01234567",
    ].join("\n");
    const parsed = parseLinks(text);
    expect(parsed.rejected).toEqual([]);
    expect(parsed.links.map((link) => link.line)).toEqual([1, 2, 3, 4, 5]);
    expect(parsed.links[4].uri).toBe("magnet:?xt=urn:btih:0123456789abcdef0123456789abcdef01234567");
  });

  it("其他文本被拒绝并带行号", () => {
    const text = [
      "hello world",
      "http://example.com/a.zip",
      "www.example.com/b.zip",
      "file:///C:/Users/Issac/c.zip",
      "magnet:",
      "http://",
      "javascript:alert(1)",
    ].join("\n");
    const parsed = parseLinks(text);
    expect(parsed.links).toEqual([{ line: 2, uri: "http://example.com/a.zip" }]);
    expect(parsed.rejected).toEqual([
      { line: 1, text: "hello world" },
      { line: 3, text: "www.example.com/b.zip" },
      { line: 4, text: "file:///C:/Users/Issac/c.zip" },
      { line: 5, text: "magnet:" },
      { line: 6, text: "http://" },
      { line: 7, text: "javascript:alert(1)" },
    ]);
  });

  it("行号按原文计数，空行也占行号", () => {
    const parsed = parseLinks("not a link\n\n\nalso not");
    expect(parsed.rejected.map((item) => item.line)).toEqual([1, 4]);
  });

  it("首尾空白被去掉", () => {
    const parsed = parseLinks("  https://example.com/a.zip \t");
    expect(parsed.links).toEqual([{ line: 1, uri: "https://example.com/a.zip" }]);
  });

  it("Windows 换行", () => {
    const parsed = parseLinks("https://example.com/a.zip\r\n\r\nnope\r\n");
    expect(parsed.links).toEqual([{ line: 1, uri: "https://example.com/a.zip" }]);
    expect(parsed.rejected).toEqual([{ line: 3, text: "nope" }]);
  });

  it("协议不分大小写，原文照旧", () => {
    const parsed = parseLinks("HTTP://EXAMPLE.COM/A.ZIP\nMAGNET:?xt=urn:btih:abc");
    expect(parsed.rejected).toEqual([]);
    expect(parsed.links.map((link) => link.uri)).toEqual([
      "HTTP://EXAMPLE.COM/A.ZIP",
      "MAGNET:?xt=urn:btih:abc",
    ]);
  });

  it("一行里有两个链接算无效", () => {
    const parsed = parseLinks("http://example.com/a.zip http://example.com/b.zip");
    expect(parsed.links).toEqual([]);
    expect(parsed.rejected).toEqual([
      { line: 1, text: "http://example.com/a.zip http://example.com/b.zip" },
    ]);
  });

  it("链接前面有文字算无效", () => {
    expect(parseLinks("see http://example.com/a.zip").rejected).toHaveLength(1);
  });

  it("重复的链接不去重，交给 aria2 判断", () => {
    const parsed = parseLinks("https://example.com/a.zip\nhttps://example.com/a.zip");
    expect(parsed.links).toEqual([
      { line: 1, uri: "https://example.com/a.zip" },
      { line: 2, uri: "https://example.com/a.zip" },
    ]);
  });

  it("磁力链接的显示名里可以有空格", () => {
    const uri = "magnet:?xt=urn:btih:abc&dn=Ubuntu 24.04";
    expect(parseLinks(uri).links).toEqual([{ line: 1, uri }]);
  });
});

describe("isSupportedLink", () => {
  it("判断单行", () => {
    expect(isSupportedLink("http://a/b")).toBe(true);
    expect(isSupportedLink("https://a/b")).toBe(true);
    expect(isSupportedLink("ftp://a/b")).toBe(true);
    expect(isSupportedLink("sftp://a/b")).toBe(true);
    expect(isSupportedLink("magnet:?xt=urn:btih:abc")).toBe(true);
    expect(isSupportedLink("ftps://a/b")).toBe(false);
    expect(isSupportedLink("sftp:/a/b")).toBe(false);
    expect(isSupportedLink("magnet:?")).toBe(false);
    expect(isSupportedLink("")).toBe(false);
  });
});

describe("isMagnet", () => {
  it("只有 magnet 链接为 true", () => {
    expect(isMagnet("magnet:?xt=urn:btih:abc")).toBe(true);
    expect(isMagnet("MAGNET:?xt=urn:btih:abc")).toBe(true);
    expect(isMagnet("https://example.com/a.torrent")).toBe(false);
  });
});
