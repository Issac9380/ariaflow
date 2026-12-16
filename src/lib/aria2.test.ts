import { describe, expect, it } from "vitest";
import { partition, taskName, toTask } from "./aria2";
import type { Aria2Task, StateSnapshot } from "./types";

/** 按 aria2 的原始载荷构造，缺的字段就是真的缺。 */
function raw(fields: Partial<Aria2Task>): Aria2Task {
  return fields as Aria2Task;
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
      addedOn: "1700000000",
      completedOn: "0",
    });
    expect(task.total).toBe(3_400_000_000);
    expect(task.completed).toBe(2_100_000_000);
    expect(task.uploaded).toBe(1024);
    expect(task.downloadSpeed).toBe(12_400_000);
    expect(task.uploadSpeed).toBe(1_200_000);
    expect(task.connections).toBe(8);
    expect(task.seeders).toBe(12);
    expect(task.dir).toBe("C:\\Users\\Issac\\Downloads");
    expect(task.addedOn).toBe(1_700_000_000);
    expect(task.completedOn).toBeNull();
  });

  it("字段不是数字时取 0", () => {
    const task = toTask({ ...minimal, totalLength: "", completedLength: "abc", numSeeders: "" });
    expect(task.total).toBe(0);
    expect(task.completed).toBe(0);
    expect(task.seeders).toBeNull();
  });

  it("没有 bittorrent 时名字回退到缓存的文件名", () => {
    expect(toTask(minimal, "ubuntu-24.04.1-desktop-amd64.iso").name).toBe("ubuntu-24.04.1-desktop-amd64.iso");
  });

  it("没有名字也没有缓存时回退到 gid", () => {
    expect(taskName(minimal)).toBe("2089b05ecca3d829");
  });

  it("有 bittorrent.info.name 时用名字", () => {
    const task = toTask(
      { ...minimal, bittorrent: { info: { name: "ubuntu-24.04.1.iso" }, mode: "multi" } },
      "ignored.bin",
    );
    expect(task.name).toBe("ubuntu-24.04.1.iso");
    expect(task.isTorrent).toBe(true);
  });

  it("只有 infoHash 时显示 Magnet", () => {
    const task = toTask({ ...minimal, infoHash: "0123456789abcdef0123456789abcdef01234567" });
    expect(task.name).toBe("Magnet 01234567…");
    expect(task.infoHash).toBe("0123456789abcdef0123456789abcdef01234567");
    expect(task.isTorrent).toBe(true);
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
      raw({ gid: "c1", status: "complete", completedOn: "100" }),
      raw({ gid: "c2", status: "complete", completedOn: "300" }),
      raw({ gid: "e", status: "error", errorMessage: "Network problem", completedOn: "200" }),
      raw({ gid: "r", status: "removed" }),
    ],
  };

  it("把任务分到四个视图", () => {
    const views = partition(snapshot);
    expect(views.downloading.map((task) => task.gid)).toEqual(["a"]);
    expect(views.waiting.map((task) => task.gid)).toEqual(["w", "p"]);
    expect(views.completed.map((task) => task.gid)).toEqual(["c2", "c1"]);
    expect(views.failed.map((task) => task.gid)).toEqual(["e"]);
  });

  it("removed 不进任何视图", () => {
    const views = partition(snapshot);
    const all = [...views.downloading, ...views.waiting, ...views.completed, ...views.failed];
    expect(all.map((task) => task.gid)).not.toContain("r");
  });

  it("用缓存的文件名", () => {
    const views = partition(snapshot, { a: "ubuntu.iso" });
    expect(views.downloading[0].name).toBe("ubuntu.iso");
  });

  it("空快照得到四个空列表", () => {
    const views = partition({ active: [], waiting: [], stopped: [] });
    expect(views).toEqual({ downloading: [], waiting: [], completed: [], failed: [] });
  });
});
