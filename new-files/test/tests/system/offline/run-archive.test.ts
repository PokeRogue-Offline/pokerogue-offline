import { backupPayload, RUN_ARCHIVE_PAYLOAD_KEY, serializeBackup } from "#system/offline/backup-provider";
import { packArchive, unpackArchive } from "#system/offline/run-archive";
import { describe, expect, it } from "vitest";

describe("run history archive in backups", () => {
  it("survives packing", async () => {
    const json = JSON.stringify({ version: 1, runs: Array.from({ length: 200 }, (_, i) => ({ id: `Guest|${i}` })) });
    const packed = await packArchive(json);
    expect(packed.length).toBeLessThan(json.length);
    expect(await unpackArchive(packed)).toBe(json);
  });

  it("is kept out of `data`, where an older client would put it in localStorage", () => {
    const payload = { data_Guest: "save", [RUN_ARCHIVE_PAYLOAD_KEY]: "gz:abc" };
    const file = JSON.parse(serializeBackup("now", "token", payload));
    expect(file.data).toEqual({ data_Guest: "save" });
    expect(file.runArchive).toBe("gz:abc");
    expect(backupPayload(file)).toEqual(payload);
  });

  it("leaves a backup without run history unchanged", () => {
    const file = JSON.parse(serializeBackup("now", "token", { data_Guest: "save" }));
    expect(file).toEqual({ backedUpAt: "now", syncToken: "token", data: { data_Guest: "save" } });
  });
});
