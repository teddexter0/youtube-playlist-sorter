import { tasteKeywords, tasteAffinity, diverseRankingWindow, mixTopic } from "./discovery";
import crypto from "crypto";
import type { UserSettings } from "./config";
import { adminDb } from "./firebase";
import { getSubscribedChannelIds, getYouTubeAccountTaste, getVideos, listPlaylistItems, readOptionalPlaylist, validatePlaylist, youtubeForUser } from "./google";
import { parseIsoDurationSeconds } from "./playlist";
import { knownSeenIds, rememberSeen } from "./station-history";
import { stationSources, type CandidateOrigin } from "./station-sources";
import { orderExistingQueue } from "./playlist-order";
import { prepareStationRefresh, beginStationRefresh, finishStationRefresh, type Replacement } from "./station-refresh";
import type { StationKey } from "./station-rules";
import { rankTvCandidates } from "./tv-ai";
import { selectTvMix, passesMetadataFilter, tvProfileSchema, categoryForVideo, planTvSearches, tvRankingScore, type TvCandidate, type TvProfile, type TvLane } from "./tv-profile";
import { envValue } from "./runtime-config";
import { tvErrorDetails } from "./tv-error";
import { footballCoverage, referenceSearch, sharedScreenBlocked, usesCableProgramming } from "./cable-programming";
import { playableInRegion } from "./video-format";
import { previewTitle, usTvNetworks } from "./tv-network-sources";
import { channelSourceKey } from "./channel-sources";
import { studioSources } from "./studio-sources";
import { handPickedTvSearch, manualTvTail, mergeManualTvPicks, readTopWatchedChannels, recentChannelUploads, surpriseTvSearch } from "./tv-curation";

export const tvQueueCapacity = 60;

export function tvProfileHash(profile: TvProfile) {
  const { liveEnabled: _live, ...preferences } = profile;
  return crypto.createHash("sha256").update(JSON.stringify(preferences)).digest("hex");
}

export type TvRun = { videos: (TvCandidate & { action: string })[]; candidateCount: number; warnings: string[]; mode: "dry-run" | "live"; replacement?: Replacement; appended?: { count: number; seconds: number; preserved: number; networks: string[]; previews: number } };

export async function runTvForUser(user: UserSettings, mode: "dry-run" | "live", options: { manual?: boolean; forceRefresh?: boolean; stationKey?: StationKey; cycleId?: string; maxItems?: number; appendLimit?: number; appendCycleId?: string; previousAppendSeconds?: number; previewReplacement?: boolean } = {}): Promise<TvRun> {
  const profile = tvProfileSchema.parse(user.tv ?? {});
  if (profile.stationMode === "childhood") {
    if (!profile.franchises.length) throw new Error("Add your childhood show titles before building nostalgia recommendations; generic children's content is not used.");
  }
  const key = options.stationKey ?? "tv";
  const cable = usesCableProgramming(profile);
  const owner = envValue("PERSONAL_STATION_EMAIL");
  const region = owner && user.email?.toLowerCase() === owner.toLowerCase() ? "KE" : undefined;
  const personalTv = key === "tv" && profile.stationMode === "tv" && Boolean(region);
  if (!profile.playlistId || (!profile.interests.length && profile.stationMode === "tv")) throw new Error("Save a TV playlist and at least one interest first.");
  if (mode === "live" && !options.manual && (!profile.liveEnabled || user.tvPreviewHash !== tvProfileHash(profile))) {
    throw new Error("Preview your saved TV preferences, then enable daily TV before running live.");
  }
  if (Object.entries(user.playlistIds).some(([name, id]) => name !== "tv" && !(key === "faith" && name === "newNj") && id === profile.playlistId) || (key !== "tv" && user.playlistIds.tv === profile.playlistId) || profile.seedPlaylistIds.includes(profile.playlistId)) {
    throw new Error("Use a separate TV playlist, distinct from Inbox, seed and sorted playlists.");
  }
  if (Object.entries(user.stationProfiles ?? {}).some(([name, station]) => name !== key && name !== "tv" && station?.playlistId === profile.playlistId)) {
    throw new Error("Each station needs its own YouTube playlist.");
  }
  const ref = adminDb().collection("users").doc(user.userId);
  const lease = crypto.randomUUID();
  await adminDb().runTransaction(async (tx) => {
    const snap = await tx.get(ref);
    if ((snap.data()?.tvLockUntil ?? 0) > Date.now()) throw new Error("A TV run is already in progress. Try again shortly.");
    const currentProfile = key === "tv" ? snap.data()?.tv : snap.data()?.stationProfiles?.[key];
    if (currentProfile && tvProfileHash(tvProfileSchema.parse(currentProfile)) !== tvProfileHash(profile)) throw new Error("TV preferences changed; reload before running again.");
    if (mode === "live" && !options.manual && (!snap.data()?.tv?.liveEnabled || snap.data()?.tvPreviewHash !== tvProfileHash(profile))) throw new Error("Daily TV is paused or its preferences need a preview.");
    tx.update(ref, { tvLock: lease, tvLockUntil: Date.now() + 10 * 60000 });
  });
  try {
    const youtube = youtubeForUser(user);
    const playlist = await validatePlaylist(youtube, profile.playlistId);
    const channels = await youtube.channels.list({ part: ["id"], mine: true });
    if (!playlist || !channels.data.items?.some((c) => c.id === playlist.snippet?.channelId)) {
      throw new Error("TV playlist is missing or belongs to another channel. Use Build my TV playlist to reconnect it.");
    }
    const queue = await listPlaylistItems(youtube, profile.playlistId, 500);
    const appendBatch = Boolean(options.appendCycleId);
    const capacity = appendBatch ? 500 : tvQueueCapacity;
    const refresh = mode === "live" && options.appendLimit === undefined && !appendBatch ? await prepareStationRefresh(user.userId, key, queue, options.cycleId, Date.now(), options.forceRefresh) : undefined;
    if (refresh?.held) return { videos: [], candidateCount: 0, mode, warnings: [`Keeping your TV queue: ${refresh.gate?.watched} of ${refresh.gate?.total} videos qualify as watched. It can refresh once ${refresh.gate?.required} qualify or the queue is 48 hours old. Native YouTube progress is unavailable.`] };
    const existingItems = mode === "dry-run" && options.previewReplacement ? [] : refresh?.items ?? queue;
    if (refresh?.completed) return { videos: [], candidateCount: 0, mode, warnings: [], replacement: refresh.completed };
    if (refresh?.pending) {
      const warning = await finishStationRefresh(user.userId, key, refresh.token, youtube, refresh.retiring, {
        playlistId: profile.playlistId, ids: refresh.expected ?? [], replacement: refresh.pending, durationOrder: profile.durationOrder
      });
      return { videos: [], candidateCount: 0, mode, warnings: warning ? [warning] : [], replacement: refresh.pending };
    }
    if (existingItems.length >= capacity && !refresh?.started) {
      if (mode === "dry-run") await ref.update({ tvPreviewHash: tvProfileHash(profile) });
      return { videos: [], candidateCount: 0, mode, warnings: ["The queue is at capacity; no more videos were added."] };
    }
    let priorBatchItems = existingItems;
    if (options.appendCycleId) {
      const batch = ref.collection("stationRuns").doc(options.appendCycleId);
      const baseline = (await batch.get()).data()?.baselineItemIds as string[] | undefined;
      if (!baseline) {
        await batch.update({ baselineItemIds: existingItems.flatMap(item => item.id ? [item.id] : []) });
        priorBatchItems = [];
      } else {
        const baselineIds = new Set(baseline);
        priorBatchItems = existingItems.filter(item => item.id && !baselineIds.has(item.id));
      }
    }
    const previousManualPicks = user.tvManualPicks ?? [];
    const manualPicks = personalTv && !refresh?.started ? mergeManualTvPicks(previousManualPicks, manualTvTail(queue.map(item => ({
      videoId: item.contentDetails?.videoId ?? item.snippet?.resourceId?.videoId ?? "",
      addedAt: item.snippet?.publishedAt, channelId: item.snippet?.videoOwnerChannelId, title: item.snippet?.title
    })), new Set(user.tvHistory))) : previousManualPicks;
    if (personalTv && mode === "live" && manualPicks.some((pick, index) => pick.videoId !== previousManualPicks[index]?.videoId)) {
      await ref.update({ tvManualPicks: manualPicks });
    }
    const seeds = personalTv && profile.discoveryPercent > 0 ? manualPicks.filter(pick =>
      !sharedScreenBlocked({ title: pick.title, channelTitle: "", description: "" }, "tv")) : [];
    const accountTaste = profile.useYouTubeLikes ? await getYouTubeAccountTaste(youtube) : null;
    const excluded = new Set([...queue.map(item => item.contentDetails?.videoId ?? item.snippet?.resourceId?.videoId ?? ""), ...(user.tvHistory ?? []), ...Object.keys(user.tvFeedback ?? {})]);
    for (const id of accountTaste?.likedVideoIds ?? []) excluded.add(id);
    const blockedChannels = new Set(Object.values(user.tvFeedback ?? {}).filter((f) => f.action === "block-channel").map((f) => f.channelId));
    const warnings: string[] = [];
    const watchedChannels = new Set(personalTv ? await readTopWatchedChannels(user, youtube).catch(() => {
      warnings.push("Recent watched channels could not be checked for this mix.");
      return [];
    }) : []);
    const origins = new Map<string, CandidateOrigin>();
    const add = (id: string | null | undefined, topic: string, discovery = false, subscribed = false, curation?: CandidateOrigin["curation"]) => {
      if (!id) return;
      const origin = origins.get(id);
      if (!origin) origins.set(id, { topic, discovery, subscribed, curation });
      else {
        if (subscribed) origin.subscribed = true;
        if (curation && !origin.curation) Object.assign(origin, { curation, discovery: true });
      }
    };
    // Keep the same eight-call budget while covering twice as many topics.
    const day = Math.floor(Date.now() / 86400000);
    const cursor = key === "tv" ? user.tvSearchCursor ?? 0 : user.stationCursors?.[key] ?? 0;
    const topics = planTvSearches(profile, cursor);
    const curationQueries = new Map<number, CandidateOrigin["curation"]>();
    const likedIds = Object.entries(user.tvFeedback ?? {}).filter(([, f]) => f.action === "like").slice(-20).map(([id]) => id);
    const liked = await getVideos(youtube, likedIds);
    const likedTitles = [...(accountTaste?.likedTitles ?? []), ...liked.map(v => v.snippet?.title ?? "")];
    const referenceTitles: string[] = [];
    for (const id of profile.seedPlaylistIds) {
      try {
        const items = await listPlaylistItems(youtube, id, 50);
        for (const item of items) {
          add(item.contentDetails?.videoId, "Your saved picks");
          const title = item.snippet?.title;
          const channelTitle = item.snippet?.videoOwnerChannelTitle ?? "";
          if (title && !/^(?:deleted|private) video$/i.test(title) &&
            !sharedScreenBlocked({ title, channelTitle, description: "" }, profile.stationMode)) referenceTitles.push(`${title} ${channelTitle}`.trim());
        }
      } catch (error) {
        const status = (error as { response?: { status?: number }; code?: number }).response?.status ?? (error as { code?: number }).code;
        if (status !== 404 && status !== 400) throw error;
        warnings.push("A reference playlist could not be read by YouTube. Check its full link and visibility.");
      }
    }
    if (profile.stationMode === "tv" && profile.useSubscriptions && accountTaste?.subscriptionTopics?.length && topics.some(topic => topic.discovery)) {
      const lastDiscovery = topics.map((topic, index) => topic.discovery && (!profile.strictComfort || index !== 2)).lastIndexOf(true);
      if (lastDiscovery >= 0) topics[lastDiscovery] = { topic: accountTaste.subscriptionChannels?.length ? `${accountTaste.subscriptionChannels[(day + cursor) % accountTaste.subscriptionChannels.length].title} latest` : accountTaste.subscriptionTopics[(day + cursor) % accountTaste.subscriptionTopics.length], discovery: true, archive: false, recentDays: 30 };
    }
    if (cable && profile.discoveryPercent > 0) {
      const adaptive = referenceSearch([...referenceTitles, ...likedTitles, ...profile.interests], Math.floor(cursor / 5));
      const index = topics.findLastIndex((topic, index) => topic.discovery && index !== 2);
      if (adaptive && index >= 0) topics[index] = { topic: adaptive, discovery: true, archive: false, recentDays: 365 * 4 };
    }
    if (personalTv && profile.discoveryPercent > 0) {
      const rotate = Math.floor(cursor / 5);
      const discoverySlots = topics.flatMap((topic, index) => topic.discovery && index !== 2 &&
        !/classic (?:match|funny)/i.test(topic.topic) ? [index] : []);
      const surprise = discoverySlots[0];
      if (surprise !== undefined) {
        topics[surprise] = { topic: surpriseTvSearch(rotate), discovery: true, archive: false, recentDays: 365 * 6 };
        curationQueries.set(surprise, "surprise");
      }
      const related = handPickedTvSearch(seeds, rotate);
      const slot = discoverySlots[1];
      if (related && slot !== undefined) {
        topics[slot] = { topic: related, discovery: true, archive: false, recentDays: 365 * 4 };
        curationQueries.set(slot, "hand-picked");
      }
    }
    if (profile.preferredHandles.length || profile.studioHandles.length || profile.publisherSources.length || profile.mandatoryDaily || ["faith", "popculture", "lifeskills"].includes(profile.stationMode)) {
      const direct = await stationSources(user, profile, cursor, region);
      direct.origins.forEach((origin, id) => origins.set(id, origin)); warnings.push(...direct.warnings);
    }
    if (personalTv) {
      const seedChannels = [...new Set(seeds.map(pick => pick.channelId))];
      const offset = Math.floor(cursor / 5);
      const related = new Set(Array.from({ length: Math.min(3, seedChannels.length) }, (_, index) => seedChannels[(offset + index) % seedChannels.length]));
      const sourceIds = [...new Set([...watchedChannels, ...related])].filter(id => !blockedChannels.has(id));
      try {
        const uploads = await recentChannelUploads(youtube, sourceIds, warnings);
        for (const { id, channelId } of uploads) {
          const fromSeed = related.has(channelId);
          add(id, fromSeed ? "Channels you added to TV" : "Frequently watched channels", fromSeed, false, fromSeed ? "hand-picked" : undefined);
        }
      } catch {
        warnings.push("Uploads from familiar channels could not be checked for this mix.");
      }
      for (const pick of manualPicks) excluded.add(pick.videoId);
    }
    const searches = await Promise.all(topics.map(async ({ archive, recentDays, topic, videoDuration }, index) => youtube.search.list({
      part: ["snippet"], type: ["video"], q: topic, maxResults: profile.stationMode === "childhood" ? 10 : 20,
      regionCode: region,
      ...(cable ? { videoEmbeddable: "true" } : {}),
      ...(profile.stationMode === "lifeskills" ? { relevanceLanguage: "en" } : {}),
      videoDuration,
      safeSearch: profile.sharedTv ? "strict" : "moderate",
      order: profile.stationMode !== "childhood" && !archive && (cursor + index) % 2 === 1 ? "viewCount" : "relevance",
      ...(archive ? { publishedBefore: new Date(Date.now() - 365 * 86400000).toISOString() }
        : { publishedAfter: new Date(Date.now() - recentDays * 86400000).toISOString() })
    }).catch(error => {
      if (!["YOUTUBE_QUOTA", "YOUTUBE_SEARCH_QUOTA"].includes(tvErrorDetails(error).code) || !origins.size) throw error;
      return null;
    })));
    if (searches.some(result => !result)) warnings.push("YouTube search quota ran out. This mix includes picks from available channels.");
    searches.forEach((result, i) => {
      for (const item of result?.data.items ?? []) add(item.id?.videoId, topics[i].topic, topics[i].discovery, false, curationQueries.get(i));
    });
    if (profile.useSubscriptions && profile.stationMode !== "faith") {
      const subscribed = Array.from(await getSubscribedChannelIds(youtube));
      const chosen = Array.from({ length: Math.min(12, subscribed.length) }, (_, i) => subscribed[(day * 12 + cursor + i) % subscribed.length]);
      if (chosen.length) {
        const details = await youtube.channels.list({ part: ["contentDetails"], id: chosen });
        for (const channel of details.data.items ?? []) {
          const uploads = channel.contentDetails?.relatedPlaylists?.uploads;
          if (!uploads) continue;
          const items = await readOptionalPlaylist(youtube, uploads, 50, warnings, "a subscribed channel’s uploads");
          for (const item of items.slice(0, 8)) add(item.contentDetails?.videoId, "Your subscriptions", false, true);
        }
      }
    }
    for (const id of await knownSeenIds(user.userId, [...origins.keys()].filter(id => !excluded.has(id)))) excluded.add(id);
    const raw = await getVideos(youtube, Array.from(origins.keys()).filter((id) => !excluded.has(id)), profile.stationMode !== "childhood", cable);
    let candidates: TvCandidate[] = raw.flatMap((video) => {
      if (!video.id || !video.snippet || video.snippet.liveBroadcastContent !== "none" || video.contentDetails?.contentRating?.ytRating === "ytAgeRestricted") return [];
      const origin = origins.get(video.id);
      const official = Boolean(origin?.officialChannelId && origin.officialChannelId === video.snippet.channelId);
      if (!playableInRegion(video, region, cable && !official)) return [];
      const rating = video.contentDetails?.contentRating;
      const candidate: TvCandidate = {
        videoId: video.id, title: video.snippet.title ?? "", description: video.snippet.description ?? "",
        channelId: video.snippet.channelId ?? "", channelTitle: video.snippet.channelTitle ?? "",
        topic: origins.get(video.id)?.topic ?? "Discovery", publishedAt: video.snippet.publishedAt ?? "",
        discovery: origins.get(video.id)?.discovery ?? false,
        subscribed: origins.get(video.id)?.subscribed ?? false,
        faithPublisher: origin?.faithPublisher,
        audioLanguage: video.snippet.defaultAudioLanguage ?? video.snippet.defaultLanguage ?? undefined,
        officialTrailer: official && Boolean(origin?.officialTrailer),
        officialNetwork: official && Boolean(origin?.officialNetwork),
        officialPublisher: official ? origin?.officialPublisher : undefined,
        cableLane: official ? origin?.cableLane : undefined,
        curation: origin?.curation,
        footballCoverage: official ? origin?.footballCoverage : undefined,
        matureRating: ["mpaaR", "mpaaNc17", "mpaaX"].includes(rating?.mpaaRating ?? "") || ["tvpgMa", "tvpg14"].includes(rating?.tvpgRating ?? ""),
        durationSeconds: parseIsoDurationSeconds(video.contentDetails?.duration), score: 0.7,
        ...(video.statistics?.viewCount ? { viewCount: Number(video.statistics.viewCount) } : {}),
        reason: `Found via ${origins.get(video.id)?.topic}. Selected using YouTube metadata.`
      };
      candidate.category = categoryForVideo(candidate);
      if (candidate.subscribed) candidate.score += 0.05;
      if (candidate.cableLane) candidate.score += 0.08;
      if (candidate.channelId === channelSourceKey("CleoAbram")) candidate.score += 0.15;
      if (cable && candidate.cableLane === "football" && footballCoverage(candidate) === "CBS panel") candidate.score += 0.12;
      const normalize = (value: string) => value.toLowerCase().replace(/[^a-z0-9]/g, "");
      if (profile.preferredHandles.some(handle => normalize(candidate.channelTitle).includes(normalize(handle)))) candidate.score += 0.1;
      if (profile.preferredHandles.some(handle => /gameranx/i.test(handle)) && /\bgameranx\b/i.test(candidate.channelTitle)) candidate.score += /\bfalcon\b/i.test(`${candidate.title} ${candidate.description}`) ? 0.15 : 0.05;
      if (profile.allowClassicFootball && /\b201\d\b|\b2020\b/.test(candidate.title) && categoryForVideo(candidate) === "football") { candidate.score = Math.max(0.85, candidate.score); candidate.classicFootball = true; }
      return blockedChannels.has(candidate.channelId) || !passesMetadataFilter(candidate, profile) ? [] : [candidate];
    });
    {
      const positiveSignals = tasteKeywords([...likedTitles, ...referenceTitles, ...seeds.map(pick => pick.title)]);
      candidates = candidates.map(video => ({ ...video, score: video.score + tasteAffinity(video, positiveSignals) }));
      const now = Date.now();
      const requiredLane = (video: TvCandidate) => Number(profile.mandatoryDaily && ["trailers", "football"].includes(categoryForVideo(video))) +
        Number(cable && Boolean(video.officialPublisher));
      if (profile.stationMode !== "childhood") candidates.sort((a, b) => requiredLane(b) - requiredLane(a) || tvRankingScore(b, profile, now) - tvRankingScore(a, profile, now));
      if (profile.aiEnabled && candidates.length) try {
        const used = new Map<string, number>();
        const priority = candidates.filter(video => {
          const signal = watchedChannels.has(video.channelId) ? video.channelId : video.curation;
          if (!signal || (used.get(signal) ?? 0) >= 2) return false;
          used.set(signal, (used.get(signal) ?? 0) + 1);
          return true;
        });
        const ids = new Set(priority.map(video => video.videoId));
        const others = diverseRankingWindow(candidates.filter(video => !ids.has(video.videoId)), profile, categoryForVideo, 120 - priority.length);
        candidates = await rankTvCandidates([...priority, ...others], profile, likedTitles);
      } catch (error) {
        if (!region) throw error;
        warnings.push("AI ranking was unavailable. This mix used your viewing rules and YouTube metadata.");
      }
    }
    if (!profile.aiEnabled) {
      warnings.push("AI is off: selection uses search relevance, metadata filters and diversity rules, plus recent viewership outside Childhood Recaps.");
    }
    const categoryCounts = new Map<TvLane, number>();
    const channelCounts = new Map<string, number>();
    const queuedVideos = await getVideos(youtube, [...new Set(priorBatchItems.flatMap(item => {
      const id = item.contentDetails?.videoId ?? item.snippet?.resourceId?.videoId;
      return id ? [id] : [];
    }))]);
    const queuedCandidates: TvCandidate[] = queuedVideos.map(video => {
      const channelId = video.snippet?.channelId ?? "";
      const title = video.snippet?.title ?? "";
      const origin = origins.get(video.id ?? "");
      const verified = origin?.officialChannelId === channelId;
      const publisher = (verified ? origin?.officialPublisher : undefined) ??
        studioSources.find(source => channelSourceKey(source.handle) === channelId)?.name;
      return {
        videoId: video.id ?? "", title, channelTitle: video.snippet?.channelTitle ?? "", channelId,
        description: video.snippet?.description ?? "", topic: origin?.topic ?? "Existing queue",
        officialPublisher: publisher, officialTrailer: Boolean(publisher && previewTitle.test(title)),
        cableLane: verified ? origin?.cableLane : undefined, footballCoverage: verified ? origin?.footballCoverage : undefined,
        durationSeconds: parseIsoDurationSeconds(video.contentDetails?.duration), publishedAt: "", score: 0, reason: ""
      };
    });
    for (const queued of queuedCandidates) {
      const lane = categoryForVideo(queued);
      categoryCounts.set(lane, (categoryCounts.get(lane) ?? 0) + 1);
      channelCounts.set(queued.channelId, (channelCounts.get(queued.channelId) ?? 0) + 1);
    }
    const recent = (user.tvRecent ?? []).filter((v) => Date.parse(v.at) > Date.now() - 31 * 86400000);
    const recentChannels = new Set(recent.filter(video => Date.parse(video.at) > Date.now() - 3 * 86400000).map(video => video.channelId));
    const deliveredSeconds = appendBatch || refresh?.started ? queuedVideos.reduce((total, video) => total + parseIsoDurationSeconds(video.contentDetails?.duration), 0) : 0;
    let videos = selectTvMix(candidates, profile, excluded, Date.now(), { categoryCounts, channelCounts, queued: queuedCandidates, deliveredSeconds, previousAppendSeconds: options.previousAppendSeconds,
      maxItems: Math.max(0, Math.min((options.appendLimit ?? options.maxItems ?? tvQueueCapacity) - ((appendBatch || refresh?.started) ? priorBatchItems.length : 0), capacity - existingItems.length)),
      balanceRuntime: options.maxItems !== undefined,
      personalTv, watchedChannels, recentChannels,
      recentLanes: recent.filter((v) => Date.parse(v.at) > Date.now() - 3 * 86400000).map((v) => v.category),
      recentFootball: recent.filter(v => v.footballCompetition && Date.parse(v.at) > Date.now() - 7 * 86400000).map(v => v.footballCompetition!),
      monthlyMotorsportSeen: recent.some((v) => v.category === "motorsport"),
      classicFootballSeen: recent.some(v => v.classicFootball)
    });
    if (watchedChannels.size && ![...queuedCandidates, ...videos].some(video => watchedChannels.has(video.channelId))) {
      warnings.push("No unseen pick from your most-watched channels fit this TV mix.");
    }
    const orderByDuration = profile.durationOrder;
    let orderQueue = orderByDuration && !appendBatch && !refresh?.token;
    if (orderByDuration) videos = videos.sort((a, b) => a.durationSeconds - b.durationSeconds);
    if (profile.mandatoryDaily) for (const lane of ["trailers", "football"] as const) {
      if (!videos.some(v => categoryForVideo(v) === lane) && !(categoryCounts.get(lane) ?? 0)) warnings.push(`No suitable unseen ${lane} could be added today. Freshness, source checks, time limits and topic caps still apply.`);
    }
    if (cable) {
      const requested = new Set([...usTvNetworks.map(network => network.name),
        ...studioSources.filter(source => profile.studioHandles.some(handle => channelSourceKey(handle) === channelSourceKey(source.handle))).map(source => source.name)]);
      const hasSuitablePick = new Set(candidates.flatMap(video => video.officialPublisher ? [video.officialPublisher] : []));
      const represented = new Set([...queuedCandidates, ...videos].flatMap(video => video.officialPublisher ? [video.officialPublisher] : []));
      const unavailable = [...requested].filter(name => !represented.has(name) && !hasSuitablePick.has(name));
      const limited = [...requested].filter(name => !represented.has(name) && hasSuitablePick.has(name));
      if (unavailable.length) warnings.push(`No eligible unseen picks from ${unavailable.join(", ")} this run.`);
      if (limited.length) warnings.push(`Mix limits left out picks from ${limited.join(", ")} this run.`);
    }
    const queuedTopics = new Map<string, number>();
    for (const video of queuedCandidates) {
      if (cable && video.officialTrailer) continue;
      const topic = mixTopic(video, profile, categoryForVideo(video));
      queuedTopics.set(topic, (queuedTopics.get(topic) ?? 0) + 1);
    }
    if (profile.stationMode !== "faith" && [...queuedTopics.values()].some(count => count > profile.maxPerTopic)) warnings.push("Your existing queue already has a topic above the new cap. No more of that topic will be added; manage older items in YouTube.");
    if (!videos.length) warnings.push(refresh?.retiring.length && !existingItems.length
      ? "No suitable replacement picks were found. Your current playlist is still in place."
      : "No new picks fit this mix. Check your topics, seen videos and duration limits.");
    const selectedSeconds = deliveredSeconds + (appendBatch ? 0 : options.previousAppendSeconds ?? 0) + videos.reduce((total, video) => total + video.durationSeconds, 0);
    if (selectedSeconds < profile.sessionMinutes * 60 * 0.9) warnings.push(`This search found ${Math.round(selectedSeconds / 60)} of the requested ${profile.sessionMinutes} minutes within your source, topic and seen-video rules.`);
    const results: TvRun["videos"] = [];
    if (refresh?.token && !refresh.started && videos.length) await beginStationRefresh(user.userId, key, refresh.token, refresh.retiring);
    let queuedDurations: number[] = [];
    if (mode === "live" && orderQueue) {
      try { queuedDurations = await orderExistingQueue(youtube, profile.playlistId, existingItems, queuedVideos); }
      catch (error) {
        if (tvErrorDetails(error).code !== "MANUAL_SORT_REQUIRED") throw error;
        orderQueue = false;
        warnings.push("YouTube requires this playlist to use manual sorting before shortest-first ordering can be applied.");
      }
    }
    for (const video of videos) {
      if (mode === "live") {
        const insert = () => youtube.playlistItems.insert({ part: ["snippet"], requestBody: { snippet: {
          playlistId: profile.playlistId, ...(orderQueue ? { position: queuedDurations.filter(seconds => seconds <= video.durationSeconds).length } : {}), resourceId: { kind: "youtube#video", videoId: video.videoId }
        } } });
        try { await insert(); }
        catch (error) {
          if (!orderQueue || tvErrorDetails(error).code !== "MANUAL_SORT_REQUIRED") throw error;
          orderQueue = false;
          await insert();
        }
        if (orderQueue) queuedDurations.push(video.durationSeconds);
        await rememberSeen(user.userId, [video.videoId], "delivered");
        // Record each successful insertion so a partially failed run can resume safely.
        await adminDb().runTransaction(async (tx) => {
          const snap = await tx.get(ref);
          tx.update(ref, { tvHistory: [...new Set([...(snap.data()?.tvHistory ?? []), video.videoId])].slice(-500),
            tvRecent: [...(snap.data()?.tvRecent ?? []), { videoId: video.videoId, category: categoryForVideo(video), channelId: video.channelId, at: new Date().toISOString(), classicFootball: Boolean(video.classicFootball),
              ...(categoryForVideo(video) === "football" ? { footballCompetition: footballCoverage(video) } : {}) }].slice(-300) });
        });
      }
      results.push({ ...video, action: mode === "live" ? "Added to TV" : "Would add to TV" });
    }
    if (key === "tv" && ((mode === "dry-run" && !options.previewReplacement) || (mode === "live" && options.manual && videos.length))) await ref.update({ tvPreviewHash: tvProfileHash(profile) });
    if (mode === "live") await ref.update({ [key === "tv" ? "tvSearchCursor" : `stationCursors.${key}`]: cursor + (key === "faith" ? 5 : Math.max(1, topics.filter((topic) => !topic.discovery).length)) });
    let replacement: TvRun["replacement"];
    if (refresh?.token && (videos.length || (refresh.started && existingItems.length))) {
      const finished = [...queuedCandidates, ...videos];
      replacement = { count: finished.length, seconds: finished.reduce((sum, video) => sum + video.durationSeconds, 0), highlights: finished.slice(0, 3).map(video => video.title) };
      const warning = await finishStationRefresh(user.userId, key, refresh.token, youtube, refresh.retiring, {
        playlistId: profile.playlistId, ids: finished.map(video => video.videoId), replacement, durationOrder: orderByDuration
      });
      if (warning) warnings.push(warning);
    }
    let appended: TvRun["appended"];
    if (appendBatch) {
      const confirmed = await listPlaylistItems(youtube, profile.playlistId, 500);
      const priorIds = new Set(priorBatchItems.map(item => item.id));
      const preserved = queue.filter(item => !priorIds.has(item.id));
      const baselineIds = new Set(preserved.map(item => item.id));
      const preservedAfter = confirmed.filter(item => baselineIds.has(item.id));
      const confirmedVideos = new Set(confirmed.map(item => item.contentDetails?.videoId));
      if (preservedAfter.length !== preserved.length || preservedAfter.some((item, index) => item.id !== preserved[index].id) || videos.some(video => !confirmedVideos.has(video.videoId))) {
        throw new Error("YouTube did not confirm the full append-only update.");
      }
      appended = { count: priorBatchItems.length + videos.length, seconds: deliveredSeconds + videos.reduce((total, video) => total + video.durationSeconds, 0), preserved: preserved.length,
        networks: [...new Set(videos.filter(video => video.officialNetwork).map(video => video.channelTitle))], previews: videos.filter(video => video.officialTrailer).length };
    }
    await ref.collection("logs").add({ userId: user.userId, level: "info", message: `${mode} TV run: ${results.length} selections`, createdAt: new Date().toISOString() });
    return { videos: results, candidateCount: candidates.length, warnings, mode, appended, replacement };
  } finally {
    await adminDb().runTransaction(async (tx) => {
      const snap = await tx.get(ref);
      if (snap.data()?.tvLock === lease) tx.update(ref, { tvLockUntil: 0, tvLock: "" });
    });
  }
}

