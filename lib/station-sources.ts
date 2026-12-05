import type { UserSettings } from "./config";
import type { TvLane, TvProfile } from "./tv-profile";
import { cableSources, usesCableProgramming } from "./cable-programming";
import type { youtube_v3 } from "googleapis";
import { adminDb } from "./firebase";
import { tvErrorDetails } from "./tv-error";
import { getSubscribedChannelIds, readOptionalPlaylist, youtubeForUser } from "./google";
import { channelLookup, channelSourceKey, lifeSkillsPublishers, popCulturePublishers, tvDiscoveryCreators, tvFavoriteCreators } from "./channel-sources";
import { isStudioHandle, studioSources } from "./studio-sources";
import { previewTitle, tvClipTitle, usTvNetworks } from "./tv-network-sources";

export type CandidateOrigin = {
  topic: string;
  discovery: boolean;
  subscribed?: boolean;
  curation?: "hand-picked" | "surprise";
  officialTrailer?: boolean;
  officialNetwork?: boolean;
  officialPublisher?: string;
  officialChannelId?: string;
  cableLane?: TvLane;
  footballCoverage?: string;
  faithPublisher?: boolean;
};

async function channelUploads(yt: youtube_v3.Youtube, channelId: string, uploads: string | null, label: string, warnings: string[], regionCode?: string, limit = 50) {
  if (uploads) {
    const playlistWarnings: string[] = [];
    const items = (await readOptionalPlaylist(yt, uploads, limit, playlistWarnings, label)).slice(0, limit);
    if (!playlistWarnings.length && items.length) return items;
  }

  const result = await yt.search.list({ part: ["snippet"], channelId, type: ["video"], order: "date", maxResults: Math.min(limit, 24), regionCode, safeSearch: regionCode ? "strict" : undefined }).catch(error => {
    if (!["YOUTUBE_SEARCH_QUOTA", "YOUTUBE_QUOTA"].includes(tvErrorDetails(error).code)) throw error;
    warnings.push(`Skipped search fallback for ${label}: YouTube's daily search allowance is used. Other channel uploads remain available.`);
    return null;
  });
  const items = (result?.data.items ?? []).flatMap(item =>
    item.id?.videoId && item.snippet?.channelId === channelId
      ? [{ contentDetails: { videoId: item.id.videoId }, snippet: { title: item.snippet.title } }]
      : []
  );
  if (!items.length) warnings.push(`YouTube could not open ${label} and returned no public videos from that channel.`);
  return items;
}

export async function stationSources(user: UserSettings, profile: TvProfile, cursor = 0, regionCode?: string) {
  const yt = youtubeForUser(user);
  const origins = new Map<string, CandidateOrigin>();
  const warnings: string[] = [];
  const cable = usesCableProgramming(profile);
  const programmeSources = new Map(cableSources.filter(source => cable || profile.stationMode === "popculture" && source.lane === "celebrity")
    .map(source => [channelSourceKey(source.handle), source]));
  const studioHandles = [...profile.studioHandles, ...(cable ? usTvNetworks.map(source => source.handle) : [])];
  const networks = new Set(usTvNetworks.map(source => channelSourceKey(source.handle)));
  const selectedStudios = new Set(studioHandles.map(channelSourceKey));
  const publishers = new Map(studioSources.map(source => [channelSourceKey(source.handle), source.name]));
  const comparableCreators = tvDiscoveryCreators.map((_, i) => tvDiscoveryCreators[(Math.floor(cursor / 2) + i) % tvDiscoveryCreators.length]).slice(0, 5);
  const specialist = profile.stationMode === "popculture" ? popCulturePublishers : profile.stationMode === "lifeskills" ? Array.from({ length: Math.min(12, lifeSkillsPublishers.length) }, (_, i) => lifeSkillsPublishers[(cursor + i) % lifeSkillsPublishers.length]) :
    profile.strictComfort && profile.mandatoryDaily ? [...tvFavoriteCreators, ...comparableCreators] : [];
  const newCreators = new Set(comparableCreators.map(channelSourceKey));
  const handles = new Map([...profile.preferredHandles, ...studioHandles, ...specialist, ...[...programmeSources.values()].map(source => source.handle)]
    .map(handle => [channelSourceKey(handle), handle]));
  const collect = async ([key, handle]: [string, string]) => {
    const cache = adminDb().collection("publicChannelCache").doc(key);
    let cached = (await cache.get()).data();
    const lookup = channelLookup(handle);
    if (!cached || cached.at < Date.now() - 7 * 86400000 || (lookup.id && cached.id !== lookup.id[0])) {
      const result = await yt.channels.list({ part: ["id", "snippet", "contentDetails"], ...lookup });
      const channel = result.data.items?.[0];
      if (!channel?.id) { warnings.push(`YouTube could not find channel @${handle}.`); return; }
      cached = { id: channel.id, title: channel.snippet?.title ?? handle, uploads: channel.contentDetails?.relatedPlaylists?.uploads ?? null, at: Date.now() };
      await cache.set(cached);
    }
    const programme = programmeSources.get(key);
    const studio = selectedStudios.has(key) && publishers.has(key);
    const network = studio && networks.has(key);
    const programmePublisher = cable ? programme?.network : undefined;
    const collectionPattern = /trailers?|teasers?|promos?|previews?|sneak peeks?|coming soon|new releases?|originals|upcoming/i;
    const networkCollections = /full episodes|best moments|classic clips|throwbacks?|behind the scenes|cast interviews?/i;
    const networkProgramme = /\b(episodes?|scenes?|clip(?:s)?|funniest|showcase)\b/i;
    const collectItem = (item: youtube_v3.Schema$PlaylistItem, collectionTitle?: string) => {
      const id = item.contentDetails?.videoId;
      const title = item.snippet?.title ?? "";
      if (!id || !title || (item.snippet?.videoOwnerChannelId && item.snippet.videoOwnerChannelId !== cached.id)) return;
      const preview = previewTitle.test(title);
      const clip = tvClipTitle.test(title) || (cable && network && networkProgramme.test(title));
      const matchesProgramme = Boolean(programme && (!programme.title || programme.title.test(title) || collectionTitle && programme.collections?.test(collectionTitle)));
      if (studio && !preview && !clip && !matchesProgramme) return;
      if (!studio && programme && !matchesProgramme) return;
      origins.set(id, {
        topic: collectionTitle ? `${cached.title}: ${collectionTitle}` : cached.title,
        discovery: Boolean(programme?.discovery || newCreators.has(key)),
        officialTrailer: studio && preview, officialNetwork: network || Boolean(programmePublisher),
        officialPublisher: studio ? publishers.get(key) : programmePublisher,
        officialChannelId: studio || matchesProgramme ? cached.id : undefined,
        cableLane: matchesProgramme ? programme?.lane : undefined, footballCoverage: matchesProgramme ? programme?.football : undefined
      });
    };
    const uploads = await channelUploads(yt, cached.id, cached.uploads, `uploads from @${handle}`, warnings, regionCode, studio || !programme ? 50 : 25);
    uploads.forEach(item => collectItem(item));
    for (const id of programme?.sampleVideos ?? []) {
      if (!origins.has(id)) origins.set(id, {
        topic: cached.title, discovery: false, officialChannelId: cached.id, cableLane: programme?.lane,
        officialPublisher: programmePublisher, officialNetwork: Boolean(programmePublisher)
      });
    }
    if (studio || programme?.collections) {
      // The uploader must match the publisher on items from owned collections.
      let playlists = cached.channelPlaylists as { id: string; title: string }[] | undefined;
      if (!playlists || (cached.channelPlaylistsAt ?? 0) < Date.now() - 7 * 86400000) {
        const result = await yt.playlists.list({ part: ["snippet"], channelId: cached.id, maxResults: 50 });
        playlists = (result.data.items ?? []).flatMap(item =>
          item.id && item.snippet && item.snippet.channelId === cached.id && item.snippet.title ? [{ id: item.id, title: item.snippet.title }] : []);
        await cache.set({ channelPlaylists: playlists, channelPlaylistsAt: Date.now() }, { merge: true });
      }
      const selected = playlists.filter(playlist => programme?.collections?.test(playlist.title) ||
        (studio && (collectionPattern.test(playlist.title) || cable && network && networkCollections.test(playlist.title))))
        .sort((a, b) => Number(previewTitle.test(b.title)) - Number(previewTitle.test(a.title))).slice(0, 2);
      for (const playlist of selected) {
        const items = await readOptionalPlaylist(yt, playlist.id, 25, warnings, `${cached.title}: ${playlist.title}`);
        for (const item of items.slice(0, 25)) {
          if (item.snippet?.videoOwnerChannelId === cached.id) collectItem(item, playlist.title);
        }
      }
    }
  };
  const selected = [...handles];
  for (let i = 0; i < selected.length; i += 8) {
    await Promise.all(selected.slice(i, i + 8).map(collect));
  }
  for (const source of profile.publisherSources ?? []) {
    const cache = adminDb().collection("publicChannelCache").doc(source.channelId);
    let channel = (await cache.get()).data();
    if (!channel?.id || channel.at < Date.now() - 7 * 86400000) {
      const response = await yt.channels.list({ part: ["id", "snippet", "contentDetails"], id: [source.channelId] });
      const actual = response.data.items?.[0];
      if (!actual?.id) { warnings.push(`The selected channel ${source.title} is unavailable.`); continue; }
      channel = { id: actual.id, title: actual.snippet?.title ?? source.title, uploads: actual.contentDetails?.relatedPlaylists?.uploads ?? null, at: Date.now() };
      await cache.set(channel);
    }
    for (const item of await channelUploads(yt, channel.id, channel.uploads, `uploads from ${source.title}`, warnings, regionCode)) {
      const id = item.contentDetails?.videoId;
      const studio = isStudioHandle(source.channelId) || isStudioHandle(source.handle);
      const title = item.snippet?.title ?? "";
      const publisherKey = publishers.has(channel.id) ? channel.id : channelSourceKey(source.handle);
      if (id && (!studio || previewTitle.test(title) || tvClipTitle.test(title)) && !origins.has(id)) origins.set(id, {
        topic: channel.title, discovery: false, officialTrailer: studio && previewTitle.test(title),
        officialNetwork: networks.has(publisherKey), officialPublisher: studio ? publishers.get(publisherKey) : undefined,
        officialChannelId: studio ? channel.id : undefined
      });
    }
  }
  if (profile.stationMode === "faith") {
    const subscriptions = [...await getSubscribedChannelIds(yt)];
    const groups = Array.from({ length: Math.ceil(subscriptions.length / 50) }, (_, i) => subscriptions.slice(i * 50, i * 50 + 50));
    const channels = (await Promise.all(groups.map(id => yt.channels.list({ part: ["snippet", "contentDetails", "topicDetails"], id })))).flatMap(result => result.data.items ?? []);
    const sources = channels.flatMap(channel => {
      const uploads = channel.contentDetails?.relatedPlaylists?.uploads;
      if (!uploads) return [];
      const meta = `${channel.snippet?.title} ${channel.snippet?.description?.slice(0, 800) ?? ""}`;
      return [{ uploads, faithPublisher: /christian|bible|church|gospel|sermon|ministr|worship|jesus/i.test(meta),
        religionTopic: channel.topicDetails?.topicCategories?.some(topic => /\/Religion$/i.test(topic)) }];
    });
    const matching = sources.filter(source => source.faithPublisher || source.religionTopic);
    const other = sources.filter(source => !source.faithPublisher && !source.religionTopic);
    const rotate = <T>(list: T[], limit: number) => Array.from({ length: Math.min(limit, list.length) }, (_, i) => list[(cursor + i) % list.length]);
    const selected = [...rotate(matching, 28), ...rotate(other, 12)];
    for (let i = 0; i < selected.length; i += 8) {
      await Promise.all(selected.slice(i, i + 8).map(async source => {
        for (const item of await readOptionalPlaylist(yt, source.uploads, 40, warnings, "a subscribed channel's uploads")) {
          const id = item.contentDetails?.videoId;
          const text = `${item.snippet?.title ?? ""} ${item.snippet?.description?.slice(0, 300) ?? ""}`;
          if (id && (source.faithPublisher || source.religionTopic || /\b(sermons?|bible|jesus|christian|gospel|scripture|prayer|church|worship|devotional)\b/i.test(text))) {
            origins.set(id, { topic: "Your subscribed faith channels", discovery: false, subscribed: true, faithPublisher: source.faithPublisher });
          }
        }
      }));
    }
  }
  return { origins, warnings };
}

