import { describe, expect, it } from "vitest";
import { en } from "./en";
import { zh } from "./zh";

function placeholders(text: string): string[] {
  return [...text.matchAll(/\{(\w+)\}/g)].map((match) => match[1]).sort();
}

describe("i18n", () => {
  it("zh 和 en 的键集合相同", () => {
    expect(Object.keys(zh).sort()).toEqual(Object.keys(en).sort());
  });

  it("没有空文案", () => {
    for (const [key, value] of Object.entries(zh)) {
      expect(value, `zh:${key}`).not.toBe("");
    }
    for (const [key, value] of Object.entries(en)) {
      expect(value, `en:${key}`).not.toBe("");
    }
  });

  it("同一个键的占位符相同", () => {
    const keys = Object.keys(zh) as (keyof typeof zh)[];
    for (const key of keys) {
      expect(placeholders(en[key]), key).toEqual(placeholders(zh[key]));
    }
  });
});
