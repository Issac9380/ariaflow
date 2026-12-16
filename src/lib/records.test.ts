import { afterEach, describe, expect, it, vi } from "vitest";
import {
  RECORD_LIMIT,
  dropFinished,
  dropRecord,
  loadRecords,
  mergeMeta,
  nameFromUri,
  saveRecords,
  setLinks,
  updateRecords,
  type TaskRecord,
  type TaskRecords,
} from "./records";
import type { Aria2Task } from "./types";

function raw(fields: Partial<Aria2Task>): Aria2Task {
  return { gid: "a", status: "active", ...fields } as Aria2Task;
}

function record(fields: Partial<TaskRecord> = {}): TaskRecord {
  return { addedAt: 100, finishedAt: null, name: null, uris: [], out: null, task: null, ...fields };
}

describe("updateRecords", () => {
  it("新出现的任务记下添加时间", () => {
    const records = updateRecords({}, [raw({ gid: "a", status: "active" })], 1000);
    expect(records.a).toEqual({ addedAt: 1000, finishedAt: null, name: null, uris: [], out: null, task: null });
  });

  it("第一次看到就已结束的任务，添加时间和结束时间都是现在", () => {
    const records = updateRecords({}, [raw({ gid: "a", status: "complete" })], 1000);
    expect(records.a.addedAt).toBe(1000);
    expect(records.a.finishedAt).toBe(1000);
    expect(records.a.task?.status).toBe("complete");
  });

  it("任务结束时记下结束时间和当时的状态，速度清零", () => {
    const first = updateRecords({}, [raw({ gid: "a", status: "active", downloadSpeed: "500" })], 1000);
    const done = updateRecords(
      first,
      [raw({ gid: "a", status: "complete", downloadSpeed: "0", uploadSpeed: "900", connections: "8", seeder: "true" })],
      2000,
    );
    expect(done.a.addedAt).toBe(1000);
    expect(done.a.finishedAt).toBe(2000);
    expect(done.a.task).toMatchObject({ status: "complete", downloadSpeed: "0", uploadSpeed: "0", connections: "0", seeder: "false" });
  });

  it("已结束的任务状态不变时返回原对象", () => {
    const done = updateRecords({}, [raw({ gid: "a", status: "complete", completedLength: "10" })], 1000);
    const again = updateRecords(done, [raw({ gid: "a", status: "complete", completedLength: "10" })], 2000);
    expect(again).toBe(done);
  });

  it("已结束的任务状态变了就更新状态，结束时间不动", () => {
    const failed = updateRecords({}, [raw({ gid: "a", status: "error", errorMessage: "one" })], 1000);
    const again = updateRecords(failed, [raw({ gid: "a", status: "error", errorMessage: "two" })], 2000);
    expect(again.a.finishedAt).toBe(1000);
    expect(again.a.task?.errorMessage).toBe("two");
  });

  it("归档的任务又活了：清掉结束时间和存档，添加时间保留", () => {
    const failed = updateRecords({}, [raw({ gid: "a", status: "error" })], 1000);
    const alive = updateRecords(failed, [raw({ gid: "a", status: "active" })], 2000);
    expect(alive.a).toEqual({ addedAt: 1000, finishedAt: null, name: null, uris: [], out: null, task: null });
  });

  it("只删 gone 名单里确认不在的档案", () => {
    const first = updateRecords({}, [raw({ gid: "a", status: "active" }), raw({ gid: "b", status: "active" })], 1000);
    const next = updateRecords(first, [raw({ gid: "b", status: "active" })], 2000, ["a"]);
    expect(Object.keys(next)).toEqual(["b"]);
    const kept = updateRecords(first, [raw({ gid: "b", status: "active" })], 2000, []);
    expect(kept).toBe(first);
    const live = updateRecords(first, [raw({ gid: "b", status: "active" })], 2000, ["b"]);
    expect(Object.keys(live)).toEqual(["a", "b"]);
  });

  it("没结束的任务不在了就删掉档案，已结束的任务留着", () => {
    const records: TaskRecords = { a: record(), b: record({ finishedAt: 100, task: raw({ gid: "b", status: "complete" }) }) };
    const next = updateRecords(records, [], 2000);
    expect(Object.keys(next)).toEqual(["b"]);
  });

  it("removed 状态的任务不留档案", () => {
    const first = updateRecords({}, [raw({ gid: "a", status: "active" })], 1000);
    const next = updateRecords(first, [raw({ gid: "a", status: "removed" })], 2000);
    expect(next.a.task).toBeNull();
    expect(updateRecords(next, [], 3000).a).toBeUndefined();
  });

  it("归档超过上限时丢掉结束时间最早的", () => {
    const records: TaskRecords = {};
    for (let i = 0; i <= RECORD_LIMIT; i++) {
      records[`g${i}`] = record({ addedAt: i, finishedAt: i, task: raw({ gid: `g${i}`, status: "complete" }) });
    }
    const next = updateRecords(records, [], 9999);
    expect(Object.keys(next)).toHaveLength(RECORD_LIMIT);
    expect(next.g0).toBeUndefined();
    expect(next[`g${RECORD_LIMIT}`]).toBeDefined();
  });

  it("没有任何变化时返回原对象", () => {
    const first = updateRecords({}, [raw({ gid: "a", status: "active" })], 1000);
    expect(updateRecords(first, [raw({ gid: "a", status: "active" })], 2000)).toBe(first);
  });
});

describe("mergeMeta", () => {
  it("并入文件名和链接", () => {
    const next = mergeMeta({ a: record() }, "a", { name: "file.iso", uris: ["http://h/file.iso"] });
    expect(next.a).toMatchObject({ name: "file.iso", uris: ["http://h/file.iso"] });
  });

  it("没查到链接时保留已有的，没查到名字时也保留", () => {
    const before = { a: record({ name: "m", uris: ["magnet:?xt=urn:btih:abc"] }) };
    const next = mergeMeta(before, "a", { name: null, uris: [] });
    expect(next).toBe(before);
  });

  it("已有链接时不被查到的链接替换", () => {
    const before = { a: record({ uris: ["http://h/original.iso"] }) };
    const next = mergeMeta(before, "a", { name: "file.iso", uris: ["http://h/redirected.iso"] });
    expect(next.a.uris).toEqual(["http://h/original.iso"]);
    expect(next.a.name).toBe("file.iso");
  });

  it("档案不存在时什么都不做", () => {
    const before = { a: record() };
    expect(mergeMeta(before, "b", { name: "x", uris: [] })).toBe(before);
  });

  it("内容相同时返回原对象", () => {
    const before = { a: record({ name: "n", uris: ["u"] }) };
    expect(mergeMeta(before, "a", { name: "n", uris: ["u"] })).toBe(before);
  });
});

describe("setLinks", () => {
  it("档案不存在时新建一个", () => {
    const next = setLinks({}, "a", ["magnet:?xt=urn:btih:abc"], 500);
    expect(next.a).toEqual({ addedAt: 500, finishedAt: null, name: null, uris: ["magnet:?xt=urn:btih:abc"], out: null, task: null });
  });

  it("档案已存在时只换链接，其余保留", () => {
    const before = { a: record({ name: "n", finishedAt: 9 }) };
    const next = setLinks(before, "a", ["u1"], 500);
    expect(next.a).toMatchObject({ name: "n", finishedAt: 9, uris: ["u1"] });
    expect(setLinks(next, "a", ["u1"], 600)).toBe(next);
  });

  it("记下另存为的文件名", () => {
    const next = setLinks({}, "a", ["http://h/x.bin"], 500, "note.txt");
    expect(next.a.out).toBe("note.txt");
    // 不传文件名就是没填，会把已有的清掉
    expect(setLinks(next, "a", ["http://h/x.bin"], 600, null).a.out).toBeNull();
    expect(setLinks(next, "a", ["http://h/x.bin"], 600, "note.txt")).toBe(next);
    expect(setLinks(next, "a", ["http://h/x.bin"], 600, "other.txt").a.out).toBe("other.txt");
  });
});

describe("dropRecord / dropFinished", () => {
  it("dropRecord 删掉一个，没有时返回原对象", () => {
    const before = { a: record(), b: record() };
    expect(Object.keys(dropRecord(before, "a"))).toEqual(["b"]);
    expect(dropRecord(before, "z")).toBe(before);
  });

  it("dropFinished 删掉所有已结束的，没结束的不动", () => {
    const before = {
      a: record(),
      b: record({ finishedAt: 1, task: raw({ gid: "b", status: "complete" }) }),
      c: record({ finishedAt: 2, task: raw({ gid: "c", status: "error" }) }),
    };
    expect(Object.keys(dropFinished(before))).toEqual(["a"]);
    expect(dropFinished({ a: record() })).toEqual({ a: record() });
  });
});

describe("nameFromUri", () => {
  it("取路径的最后一段", () => {
    expect(nameFromUri("http://example.com/a/b/file.iso")).toBe("file.iso");
    expect(nameFromUri("https://example.com/file.iso?token=1")).toBe("file.iso");
    // 以 / 结尾的链接没有文件名，aria2 也取路径最后一段
    expect(nameFromUri("ftp://example.com/pub/")).toBe("pub");
    expect(nameFromUri("http://example.com")).toBe("example.com");
  });

  it("百分号编码的名字解码成原文", () => {
    expect(nameFromUri("http://h/%E6%96%87%E4%BB%B6.zip")).toBe("文件.zip");
  });

  it("磁力链接和无效链接没有文件名", () => {
    expect(nameFromUri("magnet:?xt=urn:btih:0123456789abcdef")).toBe("");
    expect(nameFromUri("not a url")).toBe("");
    expect(nameFromUri("http://h/%E0%A4%A")).toBe("");
  });
});

describe("loadRecords / saveRecords", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  function memoryStorage(initial?: string) {
    const store = new Map<string, string>();
    if (initial !== undefined) store.set("ariaflow.records.v1", initial);
    return {
      getItem: (key: string) => store.get(key) ?? null,
      setItem: (key: string, value: string) => void store.set(key, value),
      store,
    };
  }

  it("写入后再读出来一样", () => {
    vi.stubGlobal("localStorage", memoryStorage());
    const records: TaskRecords = {
      a: record({ name: "文件.iso", uris: ["http://h/x"], finishedAt: 20, task: raw({ gid: "a", status: "complete" }) }),
      b: record(),
    };
    saveRecords(records);
    expect(loadRecords()).toEqual(records);
  });

  it("没有本地存储时读到空档案，写入也不抛错", () => {
    vi.stubGlobal("localStorage", undefined);
    expect(loadRecords()).toEqual({});
    expect(() => saveRecords({ a: record() })).not.toThrow();
  });

  it("内容损坏时读到空档案", () => {
    vi.stubGlobal("localStorage", memoryStorage("{not json"));
    expect(loadRecords()).toEqual({});
    vi.stubGlobal("localStorage", memoryStorage("[1,2]"));
    expect(loadRecords()).toEqual({});
  });

  it("格式不对的条目被丢掉，其余保留", () => {
    const text = JSON.stringify({
      a: record({ name: "ok" }),
      b: { addedAt: "x" },
      c: { ...record(), uris: [1, 2] },
      d: { ...record(), task: { status: "complete" } },
      e: null,
      f: { ...record(), out: 3 },
      g: { addedAt: 1, finishedAt: null, name: null, uris: [], task: null },
    });
    vi.stubGlobal("localStorage", memoryStorage(text));
    expect(Object.keys(loadRecords())).toEqual(["a", "g"]);
  });

  it("写入失败时不抛错", () => {
    vi.stubGlobal("localStorage", {
      getItem: () => null,
      setItem: () => {
        throw new Error("quota");
      },
    });
    expect(() => saveRecords({ a: record() })).not.toThrow();
  });
});
