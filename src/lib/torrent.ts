import { decode, decodeText, rawEntry, type BencodeValue } from './bencode';

export interface TorrentFileEntry {
  /** aria2 的 select-file 用的序号，从 1 开始，顺序同 info.files。 */
  index: number;
  /** 种子内部的相对路径：单文件是文件名，多文件是用 / 连接的各段。 */
  path: string;
  length: number;
}

export interface Torrent {
  name: string;
  files: TorrentFileEntry[];
  totalLength: number;
  /** info 字典原始字节的 SHA-1，小写十六进制。 */
  infoHash: string;
}

function dictionary(value: BencodeValue | undefined, what: string): Map<string, BencodeValue> {
  if (!(value instanceof Map)) throw new Error(`${what} is not a dictionary`);
  return value;
}

function integer(value: BencodeValue | undefined, what: string): number {
  if (typeof value !== 'number') throw new Error(`${what} is not an integer`);
  return value;
}

function byteString(value: BencodeValue | undefined, what: string): Uint8Array {
  if (!(value instanceof Uint8Array)) throw new Error(`${what} is not a string`);
  return value;
}

function infoOf(data: Uint8Array): Map<string, BencodeValue> {
  const root = dictionary(decode(data), 'the torrent');
  return dictionary(root.get('info'), 'the info dictionary');
}

function filesOf(info: Map<string, BencodeValue>): TorrentFileEntry[] {
  const files = info.get('files');
  if (files === undefined) {
    // 单文件种子：info.length 就是整个文件的大小
    return [
      {
        index: 1,
        path: decodeText(byteString(info.get('name'), 'info.name')),
        length: integer(info.get('length'), 'info.length'),
      },
    ];
  }
  if (!Array.isArray(files)) throw new Error('info.files is not a list');

  return files.map((entry, position) => {
    const file = dictionary(entry, `info.files[${position}]`);
    const parts = file.get('path');
    if (!Array.isArray(parts)) throw new Error(`info.files[${position}].path is not a list`);
    return {
      index: position + 1,
      path: parts
        .map((part) => decodeText(byteString(part, `info.files[${position}].path`)))
        .join('/'),
      length: integer(file.get('length'), `info.files[${position}].length`),
    };
  });
}

function rotateLeft(value: number, bits: number): number {
  return (value << bits) | (value >>> (32 - bits));
}

/** SHA-1（RFC 3174）。同步实现，不依赖只在安全上下文里可用的 crypto.subtle。 */
function sha1(data: Uint8Array): Uint8Array {
  const length = data.length;
  const bitLength = length * 8;
  // 消息 + 1 字节的 0x80 + 8 字节的位长，补齐到 64 字节的整数倍
  const padded = new Uint8Array((((length + 8) >> 6) + 1) << 6);
  padded.set(data);
  padded[length] = 0x80;

  const view = new DataView(padded.buffer);
  view.setUint32(padded.length - 8, Math.floor(bitLength / 0x1_0000_0000), false);
  view.setUint32(padded.length - 4, bitLength >>> 0, false);

  let h0 = 0x67452301;
  let h1 = 0xefcdab89;
  let h2 = 0x98badcfe;
  let h3 = 0x10325476;
  let h4 = 0xc3d2e1f0;
  const words = new Uint32Array(80);

  for (let offset = 0; offset < padded.length; offset += 64) {
    for (let index = 0; index < 16; index += 1) {
      words[index] = view.getUint32(offset + index * 4, false);
    }
    for (let index = 16; index < 80; index += 1) {
      const mixed =
        words[index - 3] ^ words[index - 8] ^ words[index - 14] ^ words[index - 16];
      words[index] = (mixed << 1) | (mixed >>> 31);
    }

    let a = h0;
    let b = h1;
    let c = h2;
    let d = h3;
    let e = h4;

    for (let index = 0; index < 80; index += 1) {
      let f: number;
      let k: number;
      if (index < 20) {
        f = (b & c) | (~b & d);
        k = 0x5a827999;
      } else if (index < 40) {
        f = b ^ c ^ d;
        k = 0x6ed9eba1;
      } else if (index < 60) {
        f = (b & c) | (b & d) | (c & d);
        k = 0x8f1bbcdc;
      } else {
        f = b ^ c ^ d;
        k = 0xca62c1d6;
      }
      const next = (rotateLeft(a, 5) + f + e + k + words[index]) | 0;
      e = d;
      d = c;
      c = rotateLeft(b, 30);
      b = a;
      a = next;
    }

    h0 = (h0 + a) | 0;
    h1 = (h1 + b) | 0;
    h2 = (h2 + c) | 0;
    h3 = (h3 + d) | 0;
    h4 = (h4 + e) | 0;
  }

  const digest = new Uint8Array(20);
  const digestView = new DataView(digest.buffer);
  [h0, h1, h2, h3, h4].forEach((word, index) => {
    digestView.setUint32(index * 4, word >>> 0, false);
  });
  return digest;
}

function hex(bytes: Uint8Array): string {
  let out = '';
  for (const byte of bytes) out += byte.toString(16).padStart(2, '0');
  return out;
}

/** 种子里的文件列表。序号就是 aria2 的 select-file 用的序号。 */
export function torrentFiles(data: Uint8Array): TorrentFileEntry[] {
  return filesOf(infoOf(data));
}

/** info 字典原始字节的 SHA-1，小写十六进制。 */
export function infoHash(data: Uint8Array): string {
  const info = rawEntry(data, 'info');
  if (info === null) throw new Error('the torrent has no info dictionary');
  return hex(sha1(info));
}

/** 种子文件 → 名字、文件列表、总大小和 info hash。不是种子时抛错。 */
export function parseTorrent(data: Uint8Array): Torrent {
  const info = infoOf(data);
  const files = filesOf(info);
  const name = info.get('name');

  return {
    name: name instanceof Uint8Array ? decodeText(name) : '',
    files,
    totalLength: files.reduce((sum, file) => sum + file.length, 0),
    infoHash: infoHash(data),
  };
}

/** 标准 base64 → 字节。`pick_torrent` 返回的种子内容就是 base64。 */
export function base64ToBytes(value: string): Uint8Array {
  const binary = atob(value.replace(/\s+/g, ''));
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index += 1) bytes[index] = binary.charCodeAt(index);
  return bytes;
}
