import { describe, expect, it } from "vitest";
import { decode, rawEntry } from "./bencode";
import { base64ToBytes, infoHash, parseTorrent, torrentFiles } from "./torrent";

function ascii(value: string): Uint8Array {
  return new TextEncoder().encode(value);
}

/** 按字节原样编码：0xff 这类字节不能被 UTF-8 改写。 */
function raw(value: string): Uint8Array {
  const out = new Uint8Array(value.length);
  for (let index = 0; index < value.length; index += 1) out[index] = value.charCodeAt(index) & 0xff;
  return out;
}

function join(...parts: Uint8Array[]): Uint8Array {
  const total = parts.reduce((sum, part) => sum + part.length, 0);
  const out = new Uint8Array(total);
  let offset = 0;
  for (const part of parts) {
    out.set(part, offset);
    offset += part.length;
  }
  return out;
}

const PIECES = "a".repeat(20);
const HEAD = "d8:announce18:http://tracker/ann4:info";

/** 单文件种子的 info 字典：length 是整个文件的大小。 */
const INFO_SINGLE = `d6:lengthi1024e4:name8:test.txt12:piece lengthi16384e6:pieces20:${PIECES}e`;
const SINGLE = join(ascii(HEAD), ascii(INFO_SINGLE), ascii("e"));

/** 多文件种子：files 里两项，其中一项在子目录里；多一个 private 键。 */
const INFO_MULTI =
  "d5:filesld6:lengthi100e4:pathl5:a.txteed6:lengthi200e4:pathl3:sub5:b.txteee" +
  `4:name6:bundle7:privatei1e12:piece lengthi16384e6:pieces20:${PIECES}e`;
const MULTI = join(ascii(HEAD), ascii(INFO_MULTI), ascii("e"));

/** 文件名是中文：长度按字节算，不按字数。 */
const INFO_UTF8 = join(
  ascii("d6:lengthi7e4:name10:"),
  ascii("测试.txt"),
  ascii(`12:piece lengthi16384e6:pieces20:${PIECES}e`),
);
const UTF8 = join(ascii(HEAD), INFO_UTF8, ascii("e"));

// 期望值用 node 的 crypto 独立算过，不是用被测代码算的。
const HASH_SINGLE = "250fee1de8eb05c91bac04884c2784821a00753d";
const HASH_MULTI = "8ed522e4dbfd373e7a131e1d5b3efbde3f61da86";
const HASH_UTF8 = "be9c3e7eebdca9b904684ce9ecac218092b5583f";

describe("decode", () => {
  it("整数", () => {
    expect(decode(ascii("i42e"))).toBe(42);
    expect(decode(ascii("i0e"))).toBe(0);
    expect(decode(ascii("i-3e"))).toBe(-3);
    expect(decode(ascii("i3400000000e"))).toBe(3_400_000_000);
  });

  it("整数不能有前导零、不能是 -0、不能带小数", () => {
    expect(() => decode(ascii("i03e"))).toThrow();
    expect(() => decode(ascii("i-0e"))).toThrow();
    expect(() => decode(ascii("i1.5e"))).toThrow();
    expect(() => decode(ascii("ie"))).toThrow();
  });

  it("字符串", () => {
    expect(decode(ascii("4:spam"))).toEqual(ascii("spam"));
    expect(decode(ascii("0:"))).toEqual(new Uint8Array(0));
    expect(decode(ascii("12:piece length"))).toEqual(ascii("piece length"));
  });

  it("列表", () => {
    expect(decode(ascii("l4:spami42ee"))).toEqual([ascii("spam"), 42]);
    expect(decode(ascii("le"))).toEqual([]);
    expect(decode(ascii("lli1eeli2eee"))).toEqual([[1], [2]]);
  });

  it("字典", () => {
    expect(decode(ascii("d3:foo3:bar3:numi1ee"))).toEqual(
      new Map<string, unknown>([
        ["foo", ascii("bar")],
        ["num", 1],
      ]),
    );
    expect(decode(ascii("de"))).toEqual(new Map());
  });

  it("字典可以嵌套", () => {
    const value = decode(ascii("d4:infod6:lengthi7eee"));
    expect(value).toBeInstanceOf(Map);
    const info = (value as Map<string, unknown>).get("info");
    expect(info).toEqual(new Map([["length", 7]]));
  });

  it("字节串保留原始字节", () => {
    const value = decode(join(ascii("3:"), Uint8Array.of(0xff, 0x00, 0x80)));
    expect(value).toBeInstanceOf(Uint8Array);
    expect(Array.from(value as Uint8Array)).toEqual([0xff, 0x00, 0x80]);
  });

  it("字典键保留原始字节", () => {
    const value = decode(join(ascii("d1:"), Uint8Array.of(0xff), ascii("i1ee")));
    expect([...(value as Map<string, unknown>).keys()]).toEqual(["ÿ"]);
  });

  it("非法的输入抛错", () => {
    expect(() => decode(ascii("x"))).toThrow();
    expect(() => decode(ascii("i12"))).toThrow();
    expect(() => decode(ascii("l4:spam"))).toThrow();
    expect(() => decode(ascii("d3:foo"))).toThrow();
    expect(() => decode(ascii("5:ab"))).toThrow();
    expect(() => decode(ascii("02:ab"))).toThrow();
    expect(() => decode(ascii("i1ei2e"))).toThrow();
    expect(() => decode(new Uint8Array(0))).toThrow();
  });
});

describe("rawEntry", () => {
  it("返回顶层字典里这个值的原始字节，含前缀和结束符", () => {
    const input = ascii("d3:fooi1e4:infod1:ai1eee");
    expect(rawEntry(input, "info")).toEqual(ascii("d1:ai1ee"));
    expect(rawEntry(input, "foo")).toEqual(ascii("i1e"));
  });

  it("没有这个键或不是字典时返回 null", () => {
    expect(rawEntry(ascii("d3:fooi1ee"), "info")).toBeNull();
    expect(rawEntry(ascii("i1e"), "info")).toBeNull();
  });
});

describe("torrentFiles", () => {
  it("单文件种子", () => {
    expect(torrentFiles(SINGLE)).toEqual([{ index: 1, path: "test.txt", length: 1024 }]);
  });

  it("多文件种子，index 从 1 开始", () => {
    expect(torrentFiles(MULTI)).toEqual([
      { index: 1, path: "a.txt", length: 100 },
      { index: 2, path: "sub/b.txt", length: 200 },
    ]);
  });

  it("中文文件名", () => {
    expect(torrentFiles(UTF8)).toEqual([{ index: 1, path: "测试.txt", length: 7 }]);
  });

  it("不是种子时抛错", () => {
    expect(() => torrentFiles(ascii("d3:fooi1ee"))).toThrow();
    expect(() => torrentFiles(ascii("i1e"))).toThrow();
    expect(() => torrentFiles(ascii("d4:infod4:name1:ae"))).toThrow();
    expect(() => torrentFiles(ascii("d4:infod6:lengthi1eee"))).toThrow();
  });
});

describe("infoHash", () => {
  it("是 info 字典原始字节的 SHA-1", () => {
    expect(infoHash(SINGLE)).toBe(HASH_SINGLE);
    expect(infoHash(MULTI)).toBe(HASH_MULTI);
    expect(infoHash(UTF8)).toBe(HASH_UTF8);
  });

  it("小写十六进制，40 位", () => {
    expect(infoHash(SINGLE)).toMatch(/^[0-9a-f]{40}$/);
  });

  it("info 字典之外的内容不影响 hash", () => {
    const other = join(ascii("d8:announce8:udp://xy4:info"), ascii(INFO_SINGLE), ascii("e"));
    expect(infoHash(other)).toBe(HASH_SINGLE);
  });

  it("info 字典里的任何字节都会改变 hash", () => {
    const changed = join(ascii(HEAD), ascii(INFO_SINGLE.replace("i1024e", "i1025e")), ascii("e"));
    expect(infoHash(changed)).not.toBe(HASH_SINGLE);
  });

  it("没有 info 字典时抛错", () => {
    expect(() => infoHash(ascii("d3:fooi1ee"))).toThrow();
  });
});

describe("parseTorrent", () => {
  it("给出名字、文件列表、总大小和 info hash", () => {
    expect(parseTorrent(MULTI)).toEqual({
      name: "bundle",
      files: [
        { index: 1, path: "a.txt", length: 100 },
        { index: 2, path: "sub/b.txt", length: 200 },
      ],
      totalLength: 300,
      infoHash: HASH_MULTI,
    });
  });

  it("单文件种子的总大小就是文件大小", () => {
    expect(parseTorrent(SINGLE)).toEqual({
      name: "test.txt",
      files: [{ index: 1, path: "test.txt", length: 1024 }],
      totalLength: 1024,
      infoHash: HASH_SINGLE,
    });
  });
});

describe("base64ToBytes", () => {
  it("还原成原始字节", () => {
    expect(base64ToBytes("Zm9vYmFy")).toEqual(ascii("foobar"));
    expect(base64ToBytes("Zg==")).toEqual(ascii("f"));
    expect(base64ToBytes("")).toEqual(new Uint8Array(0));
    expect(Array.from(base64ToBytes("/w=="))).toEqual([0xff]);
  });

  it("种子文件经过 base64 往返后不变", () => {
    const encoded = btoa(String.fromCharCode(...MULTI));
    expect(base64ToBytes(encoded)).toEqual(MULTI);
  });
});

describe("字节串不被改写", () => {
  it("raw 编码的种子文件解码后与输入一致", () => {
    const input = raw(`d4:infod6:lengthi1e4:name3:${String.fromCharCode(0xff, 0xfe, 0xfd)}ee`);
    const info = (decode(input) as Map<string, unknown>).get("info") as Map<string, unknown>;
    const name = info.get("name") as Uint8Array;
    expect(Array.from(name)).toEqual([0xff, 0xfe, 0xfd]);
  });
});
