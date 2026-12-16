/**
 * 新建任务输入框的解析：一行一个链接。
 * 空行和只有空白的行忽略；其余的行要么是支持的链接，要么带着行号被拒绝。
 */

export interface LinkLine {
  /** 在原文里的行号，从 1 开始，空行也占行号。 */
  line: number;
  uri: string;
}

export interface RejectedLine {
  line: number;
  text: string;
}

export interface ParsedLinks {
  links: LinkLine[];
  rejected: RejectedLine[];
}

// 主机和路径里不能有空白：一行里粘了两个链接要报错，而不是悄悄当成一个
const HTTP = /^(?:https?|ftp|sftp):\/\/\S+$/i;
// 磁力链接的显示名（dn=）里可能有空格，所以只要求问号后面有内容
const MAGNET = /^magnet:\?\S/i;

export function isSupportedLink(value: string): boolean {
  return HTTP.test(value) || MAGNET.test(value);
}

export function isMagnet(uri: string): boolean {
  return /^magnet:\?/i.test(uri);
}

/** 重复的链接不去重：aria2 会报重复，由提示条告诉用户。 */
export function parseLinks(text: string): ParsedLinks {
  const links: LinkLine[] = [];
  const rejected: RejectedLine[] = [];

  text.split(/\r\n|\r|\n/).forEach((rawLine, index) => {
    const line = rawLine.trim();
    if (line === '') return;
    if (isSupportedLink(line)) links.push({ line: index + 1, uri: line });
    else rejected.push({ line: index + 1, text: line });
  });

  return { links, rejected };
}
