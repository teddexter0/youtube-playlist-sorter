// Called explicitly for a requested production refresh, scoped to the configured owner.
const fs = require("node:fs");
const path = require("node:path");
const Module = require("node:module");
const ts = require("typescript");

async function run() {
  const now = new Date();
  const today = new Intl.DateTimeFormat("en-CA", { timeZone: "Africa/Nairobi", year: "numeric", month: "2-digit", day: "2-digit" }).format(now);
  if (process.env.VERCEL_ENV !== "production" || process.argv[2] !== today) return;

  const resolve = Module._resolveFilename;
  Module._resolveFilename = function(request, parent, ...args) {
    return resolve.call(this, request.startsWith("@/") ? path.join(__dirname, "..", request.slice(2)) : request, parent, ...args);
  };
  require.extensions[".ts"] = (module, filename) => module._compile(ts.transpileModule(fs.readFileSync(filename, "utf8"), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true, resolveJsonModule: true }
  }).outputText, filename);

  const { adminDb } = require("../lib/firebase.ts");
  const { envValue } = require("../lib/runtime-config.ts");
  const { enableStations, runStations } = require("../lib/stations.ts");
  const { activeStationKeys } = require("../lib/station-rules.ts");
  const owner = envValue("PERSONAL_STATION_EMAIL");
  if (!owner) { console.log("Requested TV refresh: owner configuration missing."); return; }
  const matches = await adminDb().collection("users").where("email", "==", owner).limit(2).get();
  if (matches.size !== 1) { console.log("Requested TV refresh: account could not be uniquely matched."); return; }
  const ref = matches.docs[0].ref;
  let user = matches.docs[0].data();
  if (!user.encryptedRefreshToken || user.storageMigrating || !activeStationKeys(user).includes("tv")) {
    console.log("Requested TV refresh: account unavailable for TV."); return;
  }
  if (["cable-lineup", "cable-refresh-tv"].includes(process.argv[3])) {
    const { listPlaylistItems, getVideos, youtubeForUser } = require("../lib/google.ts");
    const { parseIsoDurationSeconds } = require("../lib/playlist.ts");
    const { runTvForUser, tvQueueCapacity } = require("../lib/tv.ts");
    const { categoryForVideo } = require("../lib/tv-profile.ts");
    const { footballCoverage } = require("../lib/cable-programming.ts");
    const { previewTitle } = require("../lib/tv-network-sources.ts");
    const { tvErrorDetails } = require("../lib/tv-error.ts");
    const youtube = youtubeForUser(user);
    const inspect = async playlistId => {
      const items = await listPlaylistItems(youtube, playlistId, 500, true);
      const ids = items.flatMap(item => {
        const id = item.contentDetails?.videoId ?? item.snippet?.resourceId?.videoId;
        return id ? [id] : [];
      });
      const videos = await getVideos(youtube, ids);
      const durations = new Map(videos.map(video => [video.id, parseIsoDurationSeconds(video.contentDetails?.duration)]));
      const ordered = ids.map(id => durations.get(id)).filter(seconds => seconds !== undefined);
      return {
        count: items.length,
        ids: new Set(ids),
        seconds: ordered.reduce((sum, seconds) => sum + seconds, 0),
        shortestFirst: ordered.every((seconds, index) => index === 0 || seconds >= ordered[index - 1]), videos
      };
    };
    if (process.argv[3] === "cable-refresh-tv") {
      if (!user.tv?.playlistId || !user.tv.rollingQueue) return;
      const before = await inspect(user.tv.playlistId);
      let [result] = await runStations(user, "evening", now, { trigger: "kickoff", onlyTv: true });
      let after = await inspect(user.tv.playlistId);
      const marker = (await ref.collection("stationRefresh").doc("tv").get()).data();
      if (marker?.phase === "complete" && !result?.error && !result?.held && [...after.ids].every(id => before.ids.has(id))) {
        // A scheduled claim can finish a previous partial batch. Use the finished queue as the baseline for this release.
        const current = (await ref.get()).data();
        const [fresh] = await runStations(current, "evening", now, {
          trigger: "kickoff", onlyTv: true, replaceToday: true, refreshVersion: "cable-lineup"
        });
        if (fresh) result = fresh;
        after = await inspect(user.tv.playlistId);
      }
      const confirmed = result?.replacement?.count === after.count && after.shortestFirst;
      const titles = after.videos.map(video => ({ title: video.snippet?.title ?? "", channelTitle: video.snippet?.channelTitle ?? "",
        channelId: video.snippet?.channelId ?? "", description: video.snippet?.description ?? "", topic: "" }));
      console.log("Cable TV refresh:", JSON.stringify({
        confirmed, code: result?.code, held: result?.held, automatic: Boolean(user.stationAutopilot), before: before.count,
        size: after.count, minutes: Math.round(after.seconds / 60), shortestFirst: after.shortestFirst,
        fresh: [...after.ids].filter(id => !before.ids.has(id)).length, trailers: titles.filter(({ title }) => previewTitle.test(title)).length,
        football: [...new Set(titles.filter(video => categoryForVideo(video) === "football").map(footballCoverage))],
        coverageWarnings: result?.warnings?.filter(warning => /eligible unseen|Mix limits|quota|sort/i.test(warning)),
        samples: titles.filter(video => ["history", "manufacturing", "talent", "nostalgia", "nature", "celebrity", "travel", "food"].includes(categoryForVideo(video)) ||
          /cleo abram|golazo/i.test(video.channelTitle)).slice(0, 12).map(({ title, channelTitle }) => [title, channelTitle])
      }));
      return;
    }
    for (const station of ["tv", "childhood", "popculture", "lifeskills"]) {
      const current = (await ref.get()).data();
      if (!activeStationKeys(current).includes(station)) continue;
      const profile = station === "tv" ? current.tv : current.stationProfiles?.[station];
      if (!profile?.playlistId) continue;
      try {
        const before = await inspect(profile.playlistId);
        const topUp = before.count < tvQueueCapacity && before.seconds < profile.sessionMinutes * 60 - 120;
        const result = await runTvForUser({ ...current, tv: profile }, topUp ? "live" : "dry-run", {
          manual: true, stationKey: station,
          ...(topUp ? { appendLimit: tvQueueCapacity, previousAppendSeconds: before.seconds } : { previewReplacement: true })
        });
        const after = topUp ? await inspect(profile.playlistId) : before;
        const topics = {};
        for (const video of result.videos) {
          const lane = categoryForVideo(video);
          topics[lane] = (topics[lane] ?? 0) + 1;
        }
        const confirmed = topUp ? result.videos.every(video => after.ids.has(video.videoId)) : undefined;
        console.log("Cable lineup:", JSON.stringify({
          station, mode: result.mode, checked: result.candidateCount, selected: result.videos.length,
          queueItems: after.count, queueMinutes: Math.round(after.seconds / 60), shortestFirst: after.shortestFirst,
          confirmed, preserved: [...before.ids].every(id => after.ids.has(id)), topics,
          publishers: [...new Set(result.videos.map(video => video.officialPublisher).filter(Boolean))],
          football: [...new Set(result.videos.filter(video => categoryForVideo(video) === "football").map(footballCoverage))],
          examples: result.videos.filter(video => ["history", "nature", "travel", "talent", "manufacturing", "nostalgia", "celebrity", "food"].includes(categoryForVideo(video)))
            .slice(0, 8).map(video => [video.title, video.channelTitle]),
          warnings: result.warnings.filter(warning => /eligible unseen|Mix limits|quota|requested \d+ minutes|No new picks|shortest-first/.test(warning))
        }));
      } catch (error) {
        console.log("Cable lineup:", JSON.stringify({ station, code: tvErrorDetails(error).code }));
      }
    }
    return;
  }
  if (process.argv[3] === "discovery-top-up") {
    const { tvProfileSchema } = require("../lib/tv-profile.ts");
    // Extended features and craftsmanship belong in the Pop Culture station.
    // Apply this owner-requested repair once, preserving later user edits.
    if (!user.personalPopDiscoveryVersion) {
      const profile = tvProfileSchema.parse({ ...user.stationProfiles?.popculture, lightViewing: false, maxVideoMinutes: 60,
        favoriteCelebrities: user.stationProfiles?.popculture?.favoriteCelebrities?.length ? user.stationProfiles.popculture.favoriteCelebrities : user.tv?.favoriteCelebrities ?? [] });
      await ref.update({ "stationProfiles.popculture": profile, personalPopDiscoveryVersion: 1 });
      user = (await ref.get()).data();
    }
    const { listPlaylistItems, getVideos, youtubeForUser } = require("../lib/google.ts");
    const { parseIsoDurationSeconds } = require("../lib/playlist.ts");
    const { runTvForUser } = require("../lib/tv.ts");
    const { isDistressingNews } = require("../lib/tv-profile.ts");
    const yt = youtubeForUser(user);
    for (const station of ["tv", "childhood", "popculture"]) {
      if (!activeStationKeys(user).includes(station)) continue;
      const profile = station === "tv" ? user.tv : user.stationProfiles?.[station];
      if (!profile?.playlistId) continue;
      for (let attempt = 0; attempt < (station === "tv" ? 1 : 3); attempt++) {
        const current = (await ref.get()).data();
        const queue = await listPlaylistItems(yt, profile.playlistId, 500, true);
        let videos = await getVideos(yt, queue.map(item => item.contentDetails?.videoId).filter(Boolean));
        if (station === "tv" && profile.strictComfort) {
          const distressing = new Set(videos.filter(video => isDistressingNews({ title: video.snippet?.title ?? "", description: video.snippet?.description ?? "", channelId: video.snippet?.channelId ?? "", channelTitle: video.snippet?.channelTitle ?? "", topic: "" })).map(video => video.id));
          for (const item of queue) if (distressing.has(item.contentDetails?.videoId)) await yt.playlistItems.delete({ id: item.id });
          videos = videos.filter(video => !distressing.has(video.id));
        }
        const seconds = videos.reduce((sum, video) => sum + parseIsoDurationSeconds(video.contentDetails?.duration), 0);
        if (seconds >= profile.sessionMinutes * 60 - 60) break;
        const result = await runTvForUser({ ...current, tv: profile }, "live", { manual: true, stationKey: station, appendLimit: 60, previousAppendSeconds: seconds });
        console.log("Requested duration top-up:", JSON.stringify({ station, beforeSeconds: seconds, added: result.videos.length, addedSeconds: result.videos.reduce((sum, video) => sum + video.durationSeconds, 0), warnings: result.warnings }));
        if (!result.videos.length && station === "tv") break;
      }
    }
    return;
  }
  if (["append-lineup", "append-lineup-retry", "append-popculture"].includes(process.argv[3])) {
    const mode = process.argv[3];
    const options = mode === "append-lineup" ? { lineupUpgrade: true } : { lineupRetry: mode === "append-popculture" ? "popculture" : true };
    const results = await runStations(user, "evening", now, { trigger: "kickoff", ...options });
    console.log("Requested append-only lineup:", JSON.stringify({ automatic: Boolean(user.stationAutopilot), runs: results.map(({ station, added, appended, code, warnings }) => ({
      station, added, appended, code, sourceWarnings: warnings?.filter(warning => /YouTube could not find channel|No suitable unseen trailers|No new picks/.test(warning))
    })) }));
    return;
  }
  if (process.argv[3] === "append-three") {
    const marker = ref.collection("stationRuns").doc(today + "--requested-top-up");
    const claimed = await adminDb().runTransaction(async tx => {
      if ((await tx.get(marker)).exists) return false;
      tx.create(marker, { station: "tv", trigger: "requested-top-up", at: now.toISOString() });
      return true;
    });
    if (!claimed) { console.log("Requested TV top-up: already attempted."); return; }
    const { runTvForUser } = require("../lib/tv.ts");
    const { tvErrorDetails } = require("../lib/tv-error.ts");
    try {
      const result = await runTvForUser(user, "live", { manual: true, appendLimit: 3 });
      await marker.update({ complete: true, added: result.videos.length, warnings: result.warnings });
      console.log("Requested TV top-up:", JSON.stringify({ added: result.videos.length }));
    } catch (error) {
      const { code, error: message } = tvErrorDetails(error);
      await marker.update({ complete: false, error: message });
      console.log("Requested TV top-up:", JSON.stringify({ failure: code }));
    }
    return;
  }
  if (process.argv[3] === "inspect-lineup") {
    const { listPlaylistItems, getVideos, youtubeForUser } = require("../lib/google.ts");
    const { parseIsoDurationSeconds } = require("../lib/playlist.ts");
    const yt = youtubeForUser(user);
    const status = await Promise.all(activeStationKeys(user).map(async station => {
      const profile = station === "tv" ? user.tv : user.stationProfiles?.[station];
      const marker = (await ref.collection("stationRefresh").doc(station).get()).data();
      const queue = profile?.playlistId ? await listPlaylistItems(yt, profile.playlistId, 500, true) : [];
      const old = new Set(marker?.retiring ?? []);
      const videos = await getVideos(yt, queue.flatMap(item => {
        const id = item.contentDetails?.videoId ?? item.snippet?.resourceId?.videoId;
        return id ? [id] : [];
      }));
      const { categoryForVideo } = require("../lib/tv-profile.ts");
      const { mixTopic } = require("../lib/discovery.ts");
      const byId = new Map(videos.map(video => [video.id, video]));
      const ordered = queue.map(item => byId.get(item.contentDetails?.videoId ?? item.snippet?.resourceId?.videoId)).filter(Boolean);
      const durations = ordered.map(video => parseIsoDurationSeconds(video.contentDetails?.duration));
      const topics = {};
      for (const video of ordered) {
        const candidate = { title: video.snippet?.title ?? "", channelTitle: video.snippet?.channelTitle ?? "", channelId: video.snippet?.channelId ?? "", description: video.snippet?.description ?? "", topic: "" };
        const topic = mixTopic(candidate, profile, categoryForVideo(candidate));
        topics[topic] = (topics[topic] ?? 0) + 1;
      }
      return { station, shortestFirst: durations.every((seconds, i) => i === 0 || seconds >= durations[i-1]), channels: new Set(videos.map(video => video.snippet?.channelId)).size, topics, count: queue.length, oldEntries: queue.filter(item => old.has(item.id)).length, phase: marker?.phase,
        filters: { lightViewing: profile?.lightViewing, maxVideoMinutes: profile?.maxVideoMinutes, aiEnabled: profile?.aiEnabled }, targetMinutes: profile?.sessionMinutes, seconds: videos.reduce((sum, v) => sum + parseIsoDurationSeconds(v.contentDetails?.duration), 0),
        highlights: queue.slice(0, 4).map(item => [item.snippet?.title, item.snippet?.videoOwnerChannelTitle]) };
    }));
    for (const row of status) console.log("Verified station:", JSON.stringify({ automatic: user.stationAutopilot, ...row }));
    return;
  }
  if (!user.stationAutopilot) {
    await enableStations(user, true);
    user = (await ref.get()).data();
  }
  if (["replace-lineup", "discovery-refresh"].includes(process.argv[3])) {
    const { listPlaylistItems, youtubeForUser } = require("../lib/google.ts");
    const yt = youtubeForUser(user);
    const keys = activeStationKeys(user);
    const previous = await Promise.all(keys.map(async station => {
      const slot = ["childhood", "popculture", "lifeskills"].includes(station) ? "morning" : "evening";
      const claim = await ref.collection("stationRuns").doc(`${today}--${slot}--${station}`).get();
      const profile = station === "tv" ? user.tv : user.stationProfiles?.[station];
      const count = profile?.playlistId ? (await listPlaylistItems(yt, profile.playlistId, 500).catch(() => [])).length : 0;
      return { station, count, scheduled: claim.data()?.complete ?? null, issue: claim.data()?.error ?? null };
    }));
    console.log("Previous lineup:", JSON.stringify(previous));
    const results = await runStations(user, "evening", now, { trigger: "kickoff", replaceToday: true, ...(process.argv[3] === "discovery-refresh" ? { refreshVersion: "discovery-v1" } : {}) });
    const current = (await ref.get()).data();
    const status = await Promise.all(keys.map(async station => {
      const slot = ["childhood", "popculture", "lifeskills"].includes(station) ? "morning" : "evening";
      const marker = (await ref.collection("stationRuns").doc(`${today}--${slot}--${station}${process.argv[3] === "discovery-refresh" ? "--discovery-v1" : ""}--replacement`).get()).data();
      const profile = station === "tv" ? current.tv : current.stationProfiles?.[station];
      return { station, targetMinutes: profile?.sessionMinutes, complete: marker?.complete === true,
        replacement: marker?.replacement, code: results.find(result => result.station === station)?.code, error: marker?.error };
    }));
    console.log("Requested replacement lineup:", JSON.stringify({ automatic: current.stationAutopilot, runs: status }));
    return;
  }
  if (process.argv[3] === "all-stations") {
    const results = await runStations(user, "evening", now, { trigger: "kickoff" });
    const date = new Intl.DateTimeFormat("en-CA", { timeZone: "Africa/Nairobi", year: "numeric", month: "2-digit", day: "2-digit" }).format(now).replaceAll("/", "-");
    const runs = await Promise.all(activeStationKeys(user).map(async station => {
      const slot = ["childhood", "popculture", "lifeskills"].includes(station) ? "morning" : "evening";
      const entry = (await ref.collection("stationRuns").doc(`${date}--${slot}--${station}`).get()).data();
      return { station, complete: entry?.complete === true, added: entry?.added ?? 0, held: entry?.held === true,
        code: results.find(result => result.station === station)?.code, trigger: entry?.trigger };
    }));
    console.log("Requested daily stations:", JSON.stringify({ automatic: user.stationAutopilot, runs }));
    return;
  }
  const [result] = await runStations(user, "evening", now, { trigger: "kickoff", onlyTv: true });
  if (!result) { console.log("Requested TV refresh: existing run already claimed."); return; }
  const failure = result.error && result.code;
  console.log("Requested TV refresh:", JSON.stringify({
    status: failure ? "failed" : result.held ? "held" : result.added ? "refreshed" : "no-suitable-picks",
    added: result.added ?? 0, ...(failure ? { failure } : {})
  }));
}

run().catch(error => {
  try {
    const { tvErrorDetails } = require("../lib/tv-error.ts");
    const details = tvErrorDetails(error);
    console.log("Requested TV refresh:", JSON.stringify({ code: details.code, error: details.error }));
  } catch {
    console.log("Requested TV refresh: could not complete (UNKNOWN).");
  }
});
