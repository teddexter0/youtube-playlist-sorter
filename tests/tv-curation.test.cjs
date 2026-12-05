const fs = require("node:fs");
const test = require("node:test");
const assert = require("node:assert/strict");
const Module = require("node:module");
const path = require("node:path");
const ts = require("typescript");
const resolve = Module._resolveFilename;
Module._resolveFilename = function(request, parent, ...args) {
  return resolve.call(this, request.startsWith("@/") ? path.join(__dirname, "..", request.slice(2)) : request, parent, ...args);
};
require.extensions[".ts"] = (module, filename) => module._compile(ts.transpileModule(fs.readFileSync(filename, "utf8"), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true }
}).outputText, filename);
const { handPickedTvSearch, manualTvTail, mergeManualTvPicks, surpriseTvSearch, topWatchedChannels } = require("../lib/tv-curation.ts");
const { datedWatchesFromExport } = require("../lib/history-import.ts");

test("90-day channel ranking counts distinct qualified videos, then breaks ties by recency", () => {
  const now = Date.parse("2026-12-05T19:00:00Z");
  const watch = (videoId, channelId, at) => ({ videoId, channelId, at });
  const watches = [
    watch("a", "one", "2026-11-02T00:00:00Z"), watch("a", "one", "2026-12-02T00:00:00Z"),
    watch("b", "one", "2026-10-01T00:00:00Z"), watch("c", "two", "2026-11-22T00:00:00Z"),
    watch("d", "three", "2026-12-01T00:00:00Z"), watch("e", "old", "2026-09-05T00:00:00Z"),
    watch("f", "future", "2026-12-06T00:00:00Z")
  ];
  assert.deepEqual(topWatchedChannels(watches, now), ["one", "three", "two"]);
  assert.equal(topWatchedChannels(Array.from({ length: 15 }, (_, i) => watch(i, String(i), "2026-10-01T00:00:00Z")), now).length, 10);
});

test("manual additions must be after delivered entries and distinctly newer", () => {
  const entry = (videoId, time, title = "Practical effects behind the scenes") => ({ videoId, addedAt: "2026-12-05T19:" + time + ":00Z", title, channelId: "channel" });
  const picks = manualTvTail([entry("front", "57"), entry("auto1", "01"), entry("auto2", "02"), entry("tied", "02"), entry("mine", "10")], new Set(["auto1", "auto2"]));
  assert.deepEqual(picks.map(p => p.videoId), ["mine"]);
  assert.deepEqual(mergeManualTvPicks(picks, picks), picks);
  assert.match(handPickedTvSearch(picks, 0), /practical effects/);
  assert.notEqual(surpriseTvSearch(0), surpriseTvSearch(1));
});

test("dated Takeout extracts the latest real timestamp and keeps HTML fallback intact", () => {
  const watch = (titleUrl, time) => ({ titleUrl, time, title: "ignored" });
  const url = "https://www.youtube.com/watch?v=ABCDEFGHIJK";
  assert.deepEqual(datedWatchesFromExport(JSON.stringify([watch(url,"2026-12-01T00:00:00Z"), watch(url,"2026-11-29T00:00:00Z"), watch(url,"invalid")])), [
    { videoId: "ABCDEFGHIJK", watchedAt: "2026-12-01T00:00:00.000Z" }
  ]);
  assert.deepEqual(datedWatchesFromExport("<a href='" + url + "'>watched</a>"), []);
});
