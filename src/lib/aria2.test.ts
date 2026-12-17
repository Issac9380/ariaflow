import { describe, expect, it } from "vitest";
import { isFileName, partition, sortTasks, taskName, toTask } from "./aria2";
import type { TaskRecord, TaskRecords } from "./records";
import type { Aria2Task, StateSnapshot, Task } from "./types";

/** 按 aria2 的原始载荷构造，缺的字段就是真的缺。 */
function raw(fields: Partial<Aria2Task>): Aria2Task {
  return fields as Aria2Task;
}

function record(fields: Partial<TaskRecord> = {}): TaskRecord {
  return { addedAt: 0, finishedAt: null, name: null, uris: [], out: null, task: null, ...fields };
}

const minimal: Aria2Task = raw({ gid: "2089b05ecca3d829", status: "active" });

describe("toTask", () => {
  it("最小载荷不抛错，数值为 0", () => {
    const task = toTask(minimal);
    expect(task.gid).toBe("2089b05ecca3d829");
    expect(task.status).toBe("active");
    expect(task.name).toBe("2089b05ecca3d829");
    expect(task.total).toBe(0);
    expect(task.completed).toBe(0);
    expect(task.uploaded).toBe(0);
    expect(task.downloadSpeed).toBe(0);
    expect(task.uploadSpeed).toBe(0);
    expect(task.connections).toBe(0);
    expect(task.seeders).toBeNull();
    expect(task.seeding).toBe(false);
    expect(task.dir).toBe("");
    expect(task.errorMessage).toBeNull();
    expect(task.addedOn).toBeNull();
    expect(task.completedOn).toBeNull();
    expect(task.isTorrent).toBe(false);
    expect(task.hasMetadata).toBe(false);
    expect(task.infoHash).toBeNull();
  });

  it("字符串数字转成 number", () => {
    const task = toTask({
      ...minimal,
      totalLength: "3400000000",
      completedLength: "2100000000",
      uploadLength: "1024",
      downloadSpeed: "12400000",
      uploadSpeed: "1200000",
      connections: "8",
      numSeeders: "12",
      dir: "C:\\Users\\Issac\\Downloads",
    });
    expect(task.total).toBe(3_400_000_000);
    expect(task.completed).toBe(2_100_000_000);
    expect(task.uploaded).toBe(1024);
    expect(task.downloadSpeed).toBe(12_400_000);
    expect(task.uploadSpeed).toBe(1_200_000);
    expect(task.connections).toBe(8);
    expect(task.seeders).toBe(12);
    expect(task.dir).toBe("C:\\Users\\Issac\\Downloads");
  });

  it("字段不是数字时取 0", () => {
    const task = toTask({ ...minimal, totalLength: "", completedLength: "abc", numSeeders: "" });
    expect(task.total).toBe(0);
    expect(task.completed).toBe(0);
    expect(task.seeders).toBeNull();
  });

  it("时间取自档案", () => {
    const task = toTask(minimal, record({ addedAt: 1700, finishedAt: 1900 }));
    expect(task.addedOn).toBe(1700);
    expect(task.completedOn).toBe(1900);
  });

  it("没有 bittorrent 时名字回退到档案里的文件名", () => {
    expect(toTask(minimal, record({ name: "ubuntu-24.04.1-desktop-amd64.iso" })).name).toBe(
      "ubuntu-24.04.1-desktop-amd64.iso",
    );
  });

  it("没有名字也没有档案时回退到 gid", () => {
    expect(taskName(minimal)).toBe("2089b05ecca3d829");
  });

  it("有 bittorrent.info.name 时用名字", () => {
    const task = toTask(
      { ...minimal, bittorrent: { info: { name: "ubuntu-24.04.1.iso" }, mode: "multi" } },
      record({ name: "ignored.bin" }),
    );
    expect(task.name).toBe("ubuntu-24.04.1.iso");
    expect(task.isTorrent).toBe(true);
    expect(task.hasMetadata).toBe(true);
  });

  it("只有 infoHash 时显示 Magnet", () => {
    const task = toTask({ ...minimal, infoHash: "0123456789abcdef0123456789abcdef01234567" });
    expect(task.name).toBe("Magnet 01234567…");
    expect(task.infoHash).toBe("0123456789abcdef0123456789abcdef01234567");
    expect(task.isTorrent).toBe(true);
    expect(task.hasMetadata).toBe(false);
  });

  it("做种中的任务 seeding 为 true", () => {
    const seeder = toTask({
      ...minimal,
      status: "complete",
      seeder: "true",
      uploadSpeed: "50000",
      bittorrent: { info: { name: "debian.iso" } },
    });
    expect(seeder.seeding).toBe(true);

    const uploading = toTask({
      ...minimal,
      status: "complete",
      uploadSpeed: "50000",
      bittorrent: { info: { name: "debian.iso" } },
    });
    expect(uploading.seeding).toBe(true);
  });

  it("已完成的普通任务不做种", () => {
    const task = toTask({ ...minimal, status: "complete", completedLength: "64", totalLength: "64" });
    expect(task.seeding).toBe(false);
  });

  it("失败的任务带错误信息", () => {
    const task = toTask({ ...minimal, status: "error", errorCode: "1", errorMessage: "Network problem" });
    expect(task.errorMessage).toBe("Network problem");
  });

  it("200 个汉字的任务名原样保留，不截断", () => {
    const name = "下载".repeat(100);
    expect(name).toHaveLength(200);
    const task = toTask({ ...minimal, bittorrent: { info: { name }, mode: "multi" } });
    expect(task.name).toBe(name);
    // 界面靠 CSS 省略号截断，title 里是完整的名字
    expect(task.name).not.toContain("…");
  });
});

describe("partition", () => {
  const snapshot: Pick<StateSnapshot, "active" | "waiting" | "stopped"> = {
    active: [raw({ gid: "a", status: "active", totalLength: "100", completedLength: "50", downloadSpeed: "10" })],
    waiting: [raw({ gid: "w", status: "waiting" }), raw({ gid: "p", status: "paused" })],
    stopped: [
      raw({ gid: "c1", status: "complete" }),
      raw({ gid: "c2", status: "complete" }),
      raw({ gid: "e", status: "error", errorMessage: "Network problem" }),
      raw({ gid: "r", status: "removed" }),
    ],
  };

  it("把任务分到四个视图", () => {
    const views = partition(snapshot);
    expect(views.downloading.map((task) => task.gid)).toEqual(["a"]);
    expect(views.waiting.map((task) => task.gid)).toEqual(["w", "p"]);
    expect(views.completed.map((task) => task.gid).sort()).toEqual(["c1", "c2"]);
    expect(views.failed.map((task) => task.gid)).toEqual(["e"]);
  });

  it("removed 不进任何视图", () => {
    const views = partition(snapshot);
    const all = [...views.downloading, ...views.waiting, ...views.completed, ...views.failed];
    expect(all.map((task) => task.gid)).not.toContain("r");
  });

  it("用档案里的文件名", () => {
    const views = partition(snapshot, { a: record({ name: "ubuntu.iso" }) });
    expect(views.downloading[0].name).toBe("ubuntu.iso");
  });

  it("已结束的任务按结束时间从新到旧排", () => {
    const records: TaskRecords = {
      c1: record({ addedAt: 10, finishedAt: 100 }),
      c2: record({ addedAt: 20, finishedAt: 300 }),
      e: record({ addedAt: 5, finishedAt: 200 }),
    };
    const views = partition(snapshot, records);
    expect(views.completed.map((task) => task.gid)).toEqual(["c2", "c1"]);
    expect(views.completed[0].completedOn).toBe(300);
  });

  it("aria2 里已经没有的已结束任务从档案恢复", () => {
    const records: TaskRecords = {
      old: record({
        name: "old.iso",
        addedAt: 1,
        finishedAt: 50,
        task: raw({ gid: "old", status: "complete", totalLength: "10", completedLength: "10", dir: "D:\\x" }),
      }),
      gone: record({
        addedAt: 2,
        finishedAt: 60,
        task: raw({ gid: "gone", status: "error", errorMessage: "Resource not found" }),
      }),
      live: record(),
    };
    const views = partition({ active: [], waiting: [], stopped: [] }, records);
    expect(views.completed.map((task) => task.gid)).toEqual(["old"]);
    expect(views.completed[0]).toMatchObject({ name: "old.iso", total: 10, dir: "D:\\x", completedOn: 50 });
    expect(views.failed.map((task) => task.gid)).toEqual(["gone"]);
    expect(views.failed[0].errorMessage).toBe("Resource not found");
  });

  it("aria2 里还活着的任务以 aria2 为准，档案里的存档不重复出现", () => {
    const records: TaskRecords = {
      e: record({ addedAt: 1, finishedAt: 50, task: raw({ gid: "e", status: "error", errorMessage: "old" }) }),
    };
    const views = partition(snapshot, records);
    expect(views.failed.map((task) => task.gid)).toEqual(["e"]);
    expect(views.failed[0].errorMessage).toBe("Network problem");
  });

  it("空快照得到四个空列表", () => {
    expect(partition({ active: [], waiting: [], stopped: [] })).toEqual({
      downloading: [],
      waiting: [],
      completed: [],
      failed: [],
    });
  });

  it("同一个 gid 出现在两个列表里时只算一次，以靠后的列表为准", () => {
    // 快照是三次查询拼起来的：任务在查询之间从“下载中”变成“已完成”
    const views = partition({
      active: [raw({ gid: "x", status: "active", completedLength: "50" })],
      waiting: [raw({ gid: "y", status: "waiting" }), raw({ gid: "y", status: "paused" })],
      stopped: [raw({ gid: "x", status: "complete", completedLength: "100" })],
    });
    expect(views.downloading).toEqual([]);
    expect(views.completed.map((task) => task.gid)).toEqual(["x"]);
    expect(views.completed[0].completed).toBe(100);
    expect(views.waiting.map((task) => task.gid)).toEqual(["y"]);
    expect(views.waiting[0].status).toBe("paused");
  });
});

describe("isFileName", () => {
  it("普通文件名可以用", () => {
    for (const name of ["report.pdf", "下载 (1).zip", "a.b.c", ".hidden", "file-name_v2"]) {
      expect(isFileName(name), name).toBe(true);
    }
  });

  it("带路径的名字不能用", () => {
    for (const name of [
      "..\\..\\..\\Users\\me\\Desktop\\report.exe",
      "../report.exe",
      "C:report.exe",
      "folder/report.exe",
      "..",
      ".",
      "",
    ]) {
      expect(isFileName(name), name).toBe(false);
    }
  });

  it("Windows 上建不出文件的名字不能用", () => {
    for (const name of ["a:b", "a*b", "a?b", 'a"b', "a<b", "a>b", "a|b", "name.", "name ", "a\u0000b"]) {
      expect(isFileName(name), JSON.stringify(name)).toBe(false);
    }
  });
});

describe("sortTasks", () => {
  const list: Task[] = [
    { ...toTask(minimal), gid: "b", name: "file10.iso", total: 10 },
    { ...toTask(minimal), gid: "a", name: "file2.iso", total: 300 },
    { ...toTask(minimal), gid: "c", name: "File1.iso", total: 200 },
  ];

  it("默认顺序原样返回", () => {
    expect(sortTasks(list, "default", "en")).toBe(list);
  });

  it("按名称排，数字按数值、忽略大小写", () => {
    expect(sortTasks(list, "name", "en").map((task) => task.gid)).toEqual(["c", "a", "b"]);
  });

  it("按大小从大到小排", () => {
    expect(sortTasks(list, "size", "en").map((task) => task.gid)).toEqual(["a", "c", "b"]);
  });

  it("不改动原数组", () => {
    sortTasks(list, "name", "en");
    expect(list.map((task) => task.gid)).toEqual(["b", "a", "c"]);
  });
});
