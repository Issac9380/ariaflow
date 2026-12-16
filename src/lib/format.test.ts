import { describe, expect, it } from "vitest";
import { formatBytes, formatDuration, formatSpeed, percent } from "./format";

describe("formatBytes", () => {
  it("0 字节", () => {
    expect(formatBytes(0)).toBe("0 B");
  });

  it("不到 1 KB", () => {
    expect(formatBytes(999)).toBe("999 B");
  });

  it("1024 字节", () => {
    expect(formatBytes(1024)).toBe("1.0 KB");
  });

  it("1536 字节", () => {
    expect(formatBytes(1536)).toBe("1.5 KB");
  });

  it("1e12 字节", () => {
    expect(formatBytes(1e12)).toBe("1.0 TB");
  });

  it("1e15 字节", () => {
    expect(formatBytes(1e15)).toBe("1.0 PB");
  });

  it("超过 PB 仍用 PB", () => {
    expect(formatBytes(2.5e16)).toBe("25.0 PB");
  });

  it("四舍五入后进位", () => {
    expect(formatBytes(999_960)).toBe("1.0 MB");
    expect(formatBytes(999.6)).toBe("1.0 KB");
  });

  it("非法值当作 0", () => {
    expect(formatBytes(Number.NaN)).toBe("0 B");
    expect(formatBytes(Number.POSITIVE_INFINITY)).toBe("0 B");
    expect(formatBytes(-1)).toBe("0 B");
  });
});

describe("formatSpeed", () => {
  it("0 带单位", () => {
    expect(formatSpeed(0)).toBe("0 B/s");
  });

  it("KB/s", () => {
    expect(formatSpeed(1500)).toBe("1.5 KB/s");
  });

  it("MB/s", () => {
    expect(formatSpeed(12_400_000)).toBe("12.4 MB/s");
  });
});

describe("formatDuration", () => {
  it("0 返回 —", () => {
    expect(formatDuration(0)).toBe("—");
    expect(formatDuration(0.4)).toBe("—");
    expect(formatDuration(Number.POSITIVE_INFINITY)).toBe("—");
    expect(formatDuration(-5)).toBe("—");
  });

  it("秒", () => {
    expect(formatDuration(45)).toBe("45 秒");
  });

  it("分钟", () => {
    expect(formatDuration(72)).toBe("1 分 12 秒");
    expect(formatDuration(245)).toBe("4 分 05 秒");
  });

  it("小时", () => {
    expect(formatDuration(3725)).toBe("1 小时 02 分");
  });

  it("英文", () => {
    expect(formatDuration(45, "en")).toBe("45 s");
    expect(formatDuration(72, "en")).toBe("1 min 12 s");
    expect(formatDuration(3725, "en")).toBe("1 h 02 min");
  });
});

describe("percent", () => {
  it("0", () => {
    expect(percent(0, 100)).toBe(0);
  });

  it("0.5", () => {
    expect(percent(50, 100)).toBe(0.5);
  });

  it("1", () => {
    expect(percent(100, 100)).toBe(1);
  });

  it("总大小未知时为 0", () => {
    expect(percent(10, 0)).toBe(0);
  });

  it("不超过 1", () => {
    expect(percent(150, 100)).toBe(1);
  });
});
