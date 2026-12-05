import type { UserSettings } from "./config";
import { adminDb } from "./firebase";
import { getVideos, readOptionalPlaylist, type youtubeForUser } from "./google";
import { cableDiscoverySearches, tasteKeywords } from "./discovery";
import { referenceSearch } from "./cable-programming";

export type ManualTvPick = { videoId: string; channelId: string; title: string };
type Watch = { videoId: string; channelId: string; at: string };
const dayMs = 86400000;
const watchWindow = 90 * dayMs;

export function topWatchedChannels(watches: Watch[], now = Date.now()) {
  const videos = new Map<string, Watch>();
  for (const watch of watches) {
    const at = Date.parse(watch.at);
    if (!watch.channelId || !(at >= now - watchWindow && at <= now)) continue;
    const prior = videos.get(watch.videoId);
    if (!prior || at > Date.parse(prior.at)) videos.set(watch.videoId, watch);
  }
  const channels = new Map<string, { count: number; latest: number }>();
  for (const watch of videos.values()) {
    const prior = channels.get(watch.channelId);
    channels.set(watch.channelId, { count: (prior?.count ?? 0) + 1, latest: Math.max(prior?.latest ?? 0, Date.parse(watch.at)) });
  }
  return [...channels].sort(([aId, a], [bId, b]) => b.count - a.count || b.latest - a.latest || aId.localeCompare(bId))
    .slice(0, 10).map(([id]) => id);
}

export async function readTopWatchedChannels(user: UserSettings, youtube: ReturnType<typeof youtubeForUser>, now = Date.now()) {
  const userRef = adminDb().collection("users").doc(user.userId);
  const cutoff = new Date(now - watchWindow).toISOString();
  const [playback, imported] = await Promise.all([
    userRef.collection("playback").where("at", ">=", cutoff).get(),
    userRef.collection("watched").where("historyWatchedAt", ">=", cutoff).get()
  ]);
  const watched = new Map<string, string>();
  const noteWatch = (id: string, at: string) => { if (at > (watched.get(id) ?? "")) watched.set(id, at); };
  for (const doc of playback.docs) {
    const value = doc.data();
    if (value.completed || value.seconds >= 120) noteWatch(doc.id, value.at);
  }
  for (const doc of imported.docs) noteWatch(doc.id, doc.data().historyWatchedAt);
  const known = new Map((user.tvRecent ?? []).map(video => [video.videoId, video.channelId]));
  for (const [id, feedback] of Object.entries(user.tvFeedback ?? {})) {
    if (feedback.action === "watched" && feedback.at >= cutoff) noteWatch(id, feedback.at);
    if (feedback.channelId) known.set(id, feedback.channelId);
  }
  for (const video of await getVideos(youtube, [...watched.keys()].filter(id => !known.get(id)))) {
    if (video.id && video.snippet?.channelId) known.set(video.id, video.snippet.channelId);
  }
  return topWatchedChannels([...watched].map(([videoId, at]) => ({ videoId, at, channelId: known.get(videoId) ?? "" })), now);
}

export function mergeManualTvPicks(existing: ManualTvPick[], additions: ManualTvPick[]) {
  const picks = new Map(existing.map(pick => [pick.videoId, pick]));
  for (const pick of additions) {
    if (!picks.has(pick.videoId)) picks.set(pick.videoId, pick);
  }
  return [...picks.values()].slice(-24);
}

type QueueEntry = { videoId: string; addedAt?: string | null; channelId?: string | null; title?: string | null };
export function manualTvTail(queue: QueueEntry[], delivered: Set<string>) {
  const endOfDelivery = queue.findLastIndex(item => delivered.has(item.videoId));
  if (endOfDelivery < 0) return [];
  const lastDelivery = Math.max(...queue.filter(item => delivered.has(item.videoId)).map(item => Date.parse(item.addedAt ?? "")));
  if (!Number.isFinite(lastDelivery)) return [];
  return queue.slice(endOfDelivery + 1).flatMap(({ videoId, addedAt, channelId, title }) =>
    videoId && channelId && title && Date.parse(addedAt ?? "") >= lastDelivery + 60_000
      ? [{ videoId, channelId, title }] : []);
}

export async function recentChannelUploads(youtube: ReturnType<typeof youtubeForUser>, channelIds: string[], warnings: string[]) {
  if (!channelIds.length) return [];
  const response = await youtube.channels.list({ part: ["contentDetails"], id: channelIds });
  return (await Promise.all((response.data.items ?? []).map(async channel => {
    const uploads = channel.contentDetails?.relatedPlaylists?.uploads;
    if (!uploads) return [];
    const items = await readOptionalPlaylist(youtube, uploads, 20, warnings, "a familiar channel’s uploads");
    return items.slice(0, 20).flatMap(item => {
      const id = item.contentDetails?.videoId ?? item.snippet?.resourceId?.videoId;
      return id && (!item.snippet?.videoOwnerChannelId || item.snippet.videoOwnerChannelId === channel.id)
        ? [{ id, channelId: channel.id ?? "" }] : [];
    });
  }))).flat();
}

const surpriseFormats = [
  "surprising museum objects restoration behind the scenes",
  "short unusual jobs behind the scenes how things work",
  "animation voice actors recording behind the scenes",
  "theme park ride design behind the scenes engineering",
  "street food forgotten recipes around the world",
  "train cabin unusual scenic railway short documentary",
  "sports trick shot world record precision skills",
  "hotel or cinema set design practical craftsmanship",
  "unexpected inventions field test visual demo",
  "wildlife rescue release short visual documentary",
  "lost video game technology development retrospective",
  "architecture unusual homes adaptive reuse tour"
];

export function surpriseTvSearch(turn: number) {
  const formats = [...surpriseFormats, ...cableDiscoverySearches];
  return formats[(turn * 7) % formats.length];
}

export function handPickedTvSearch(picks: ManualTvPick[], turn: number) {
  if (!picks.length) return "";
  const pick = picks[turn % picks.length];
  const adjacent = referenceSearch([pick.title], Math.floor(turn / picks.length));
  if (adjacent) return adjacent;
  const keywords = [...tasteKeywords([pick.title])].slice(0, 6);
  return keywords.length >= 2 ? keywords.join(" ") + " video feature" : "";
}
