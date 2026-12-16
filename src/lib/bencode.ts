/**
 * bencode 解码。
 *
 * 字节串原样保留成 Uint8Array，不做 UTF-8 转换：info 字典的原始字节要拿去算
 * SHA-1，转成字符串再转回来会把非 UTF-8 的字节改掉。字典键按 Latin-1 解码，
 * 每个字节对应一个码点，同样可以无损还原。
 */

export type BencodeValue = number | Uint8Array | BencodeValue[] | Map<string, BencodeValue>;

const COLON = 0x3a;
const DICT = 0x64;
const END = 0x65;
const INT = 0x69;
const LIST = 0x6c;
const ZERO = 0x30;
const NINE = 0x39;

interface Parsed {
  value: BencodeValue;
  /** 这个值在输入里结束后的下一个位置。 */
  end: number;
}

function fail(message: string, at: number): never {
  throw new Error(`bencode: ${message} at byte ${at}`);
}

function latin1(bytes: Uint8Array): string {
  let out = '';
  for (const byte of bytes) out += String.fromCharCode(byte);
  return out;
}

function parseInteger(input: Uint8Array, start: number): Parsed {
  let end = start + 1;
  while (end < input.length && input[end] !== END) end += 1;
  if (end >= input.length) fail('integer has no end marker', start);

  let digits = '';
  for (let at = start + 1; at < end; at += 1) digits += String.fromCharCode(input[at]);
  if (!/^-?(?:0|[1-9]\d*)$/.test(digits) || digits === '-0') {
    fail(`invalid integer "${digits}"`, start);
  }

  return { value: Number(digits), end: end + 1 };
}

function parseString(input: Uint8Array, start: number): Parsed {
  let end = start;
  while (end < input.length && input[end] !== COLON) end += 1;
  if (end >= input.length) fail('string has no length separator', start);

  let digits = '';
  for (let at = start; at < end; at += 1) {
    const byte = input[at];
    if (byte < ZERO || byte > NINE) fail('string length is not a number', start);
    digits += String.fromCharCode(byte);
  }
  // 15 位十进制在 2^53 以内，再长就会丢精度
  if (digits.length === 0 || digits.length > 15 || (digits.length > 1 && digits[0] === '0')) {
    fail('invalid string length', start);
  }

  const from = end + 1;
  const to = from + Number(digits);
  if (to > input.length) fail('string is longer than the input', start);
  return { value: input.subarray(from, to), end: to };
}

function parseList(input: Uint8Array, start: number): Parsed {
  const items: BencodeValue[] = [];
  let at = start + 1;
  for (;;) {
    if (at >= input.length) fail('list has no end marker', start);
    if (input[at] === END) return { value: items, end: at + 1 };
    const item = parse(input, at);
    items.push(item.value);
    at = item.end;
  }
}

function parseDict(input: Uint8Array, start: number): Parsed {
  const entries = new Map<string, BencodeValue>();
  let at = start + 1;
  for (;;) {
    if (at >= input.length) fail('dictionary has no end marker', start);
    if (input[at] === END) return { value: entries, end: at + 1 };
    const key = parse(input, at);
    if (!(key.value instanceof Uint8Array)) fail('dictionary key is not a string', at);
    const value = parse(input, key.end);
    entries.set(latin1(key.value), value.value);
    at = value.end;
  }
}

function parse(input: Uint8Array, start: number): Parsed {
  if (start >= input.length) fail('unexpected end of input', start);
  const type = input[start];
  if (type === INT) return parseInteger(input, start);
  if (type === LIST) return parseList(input, start);
  if (type === DICT) return parseDict(input, start);
  if (type >= ZERO && type <= NINE) return parseString(input, start);
  return fail(`unexpected byte 0x${type.toString(16)}`, start);
}

/** 解码整个输入；后面还有多余的字节就抛错。 */
export function decode(input: Uint8Array): BencodeValue {
  const { value, end } = parse(input, 0);
  if (end !== input.length) fail('trailing bytes', end);
  return value;
}

/**
 * 顶层字典里某个键的值在输入中的原始字节，含类型前缀和结束符。
 * 没有这个键、或者输入不是字典时返回 null。
 */
export function rawEntry(input: Uint8Array, key: string): Uint8Array | null {
  if (input.length === 0 || input[0] !== DICT) return null;

  let at = 1;
  while (at < input.length && input[at] !== END) {
    const name = parse(input, at);
    if (!(name.value instanceof Uint8Array)) return null;
    const value = parse(input, name.end);
    if (latin1(name.value) === key) return input.subarray(name.end, value.end);
    at = value.end;
  }
  return null;
}

/** 字节串 → UTF-8 文本，用于名字和路径。 */
export function decodeText(bytes: Uint8Array): string {
  return new TextDecoder().decode(bytes);
}
