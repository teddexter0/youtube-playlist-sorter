import { google, youtube_v3 } from "googleapis";
import { decryptSecret } from "@/lib/crypto";
import type { UserSettings } from "@/lib/config";
import { envValue, missingGoogleConfig } from "@/lib/runtime-config";
import { deriveTasteTopics } from "@/lib/taste-topics";
export const youtubeScope = "https://www.googleapis.com/auth/youtube";

export async function getYouTubeAccountTaste(youtube: youtube_v3.Youtube) {
  const [likes, subscriptions] = await Promise.all([
    youtube.videos.list({ part: ["snippet", "topicDetails"], myRating: "like", maxResults: 50 }),
    getSubscribedChannelIds(youtube)
  ]);
  const channelIds = [...subscriptions].slice(0, 500);
  const groups = Array.from({ length: Math.ceil(channelIds.length / 50) }, (_, i) => channelIds.slice(i * 50, i * 50 + 50));
  const channels = (await Promise.all(groups.map(async id => (await youtube.channels.list({ part: ["snippet", "topicDetails"], id })).data.items ?? []))).flat();
  const likedVideos = likes.data.items ?? [];
  const names = channels.map((channel) => channel.snippet?.title ?? "");
  return {
    interests: deriveTasteTopics([...likedVideos, ...channels], names),
    subscriptionTopics: deriveTasteTopics(channels, names),
    subscriptionChannels: channels.flatMap(channel => channel.id && channel.snippet?.title ? [{ id: channel.id, title: channel.snippet.title }] : []),
    likedTitles: likedVideos.map((video) => video.snippet?.title ?? "").filter(Boolean),
    likedVideoIds: likedVideos.map((video) => video.id ?? "").filter(Boolean),
    subscriptionCount: channelIds.length,
    likedCount: likedVideos.length
  };
}

export function oauthClient() {
  if (missingGoogleConfig().length) throw new Error("Google sign-in is not configured. See the setup page.");
  return new google.auth.OAuth2(
    envValue("GOOGLE_CLIENT_ID"),
    envValue("GOOGLE_CLIENT_SECRET"),
    envValue("GOOGLE_REDIRECT_URI")
  );
}

export function googleAuthUrl(state: string) {
  const client = oauthClient();
  return client.generateAuthUrl({
    access_type: "offline",
    prompt: "select_account consent",
    state,
    scope: [
      "openid",
      "email",
      "profile",
      youtubeScope
    ]
  });
}

export function youtubeForUser(user: UserSettings & { encryptedRefreshToken?: string }) {
  if (!user.encryptedRefreshToken) throw new Error("User has not connected Google");
  const client = oauthClient();
  client.setCredentials({ refresh_token: decryptSecret(user.encryptedRefreshToken) });
  return google.youtube({ version: "v3", auth: client });
}

export async function listPlaylistItems(
  youtube: youtube_v3.Youtube,
  playlistId: string,
  maxItems = 200,
  fresh = false
) {
  const items: youtube_v3.Schema$PlaylistItem[] = [];
  let pageToken: string | undefined;

  do {
    const res = await youtube.playlistItems.list({
      part: ["id", "snippet", "contentDetails"],
      playlistId,
      maxResults: 50,
      pageToken
    }, fresh ? { headers: { "cache-control": "no-cache, no-store" } } : {});
    items.push(...(res.data.items ?? []));
    pageToken = res.data.nextPageToken ?? undefined;
  } while (pageToken && items.length < maxItems);

  return items;
}

export async function getVideos(youtube: youtube_v3.Youtube, videoIds: string[], includeStatistics = false, includeStatus = false) {
  const chunks: string[][] = [];
  for (let i = 0; i < videoIds.length; i += 50) chunks.push(videoIds.slice(i, i + 50));
  const videos: youtube_v3.Schema$Video[] = [];

  for (const chunk of chunks) {
    const res = await youtube.videos.list({
      part: ["snippet", "contentDetails", ...(includeStatistics ? ["statistics"] : []), ...(includeStatus ? ["status"] : [])],
      id: chunk
    });
    videos.push(...(res.data.items ?? []));
  }

  return videos;
}

export async function getSubscribedChannelIds(youtube: youtube_v3.Youtube, maxItems = 500) {
  const channelIds = new Set<string>();
  let pageToken: string | undefined;

  do {
    const res = await youtube.subscriptions.list({
      part: ["snippet"],
      mine: true,
      maxResults: 50,
      pageToken
    });
    for (const item of res.data.items ?? []) {
      const channelId = item.snippet?.resourceId?.channelId;
      if (channelId) channelIds.add(channelId);
    }
    pageToken = res.data.nextPageToken ?? undefined;
  } while (pageToken && channelIds.size < maxItems);

  return channelIds;
}

export async function getTopCommentTexts(
  youtube: youtube_v3.Youtube,
  videoId: string,
  maxResults = 20
) {
  const res = await youtube.commentThreads.list({
    part: ["snippet"],
    videoId,
    maxResults,
    order: "relevance",
    textFormat: "plainText"
  });

  return (res.data.items ?? [])
    .map((item) => item.snippet?.topLevelComment?.snippet?.textDisplay?.trim())
    .filter((text): text is string => Boolean(text));
}

export async function validatePlaylist(youtube: youtube_v3.Youtube, playlistId: string) {
  const res = await youtube.playlists.list({
    part: ["id", "snippet"],
    id: [playlistId],
    maxResults: 1
  });
  return res.data.items?.[0] ?? null;
}

export function youtubePlaylistUnavailable(error: unknown) {
  const failure = error as { response?: { data?: { error?: { errors?: { reason?: string }[] } } }; code?: number } | null;
  const reason = failure?.response?.data?.error?.errors?.[0]?.reason;
  return ["playlistNotFound", "playlistItemsNotAccessible", "playlistOperationUnsupported", "watchLaterNotAccessible", "watchHistoryNotAccessible"].includes(reason ?? "");
}

export async function readOptionalPlaylist(youtube: youtube_v3.Youtube, id: string, limit: number, warnings: string[], label: string) {
  try {
    return await listPlaylistItems(youtube, id, limit);
  } catch (error) {
    if (!youtubePlaylistUnavailable(error)) throw error;
    warnings.push(`Skipped ${label} because YouTube could not open it.`);
    return [];
  }
}

export async function findOwnedStationPlaylist(youtube: youtube_v3.Youtube, id: string) {
  if (!id) return null;
  try {
    const saved = await validatePlaylist(youtube, id);
    if (!saved) return null;
    const own = await youtube.channels.list({ part: ["id"], mine: true });
    if (!own.data.items?.some(channel => channel.id === saved.snippet?.channelId)) {
      throw new Error("This playlist belongs to a different YouTube channel. Reconnect as its owner or clear the saved TV playlist in your settings.");
    }
    await youtube.playlistItems.list({ part: ["id"], playlistId: id, maxResults: 1 });
    return saved;
  } catch (error) {
    const reason = (error as { response?: { data?: { error?: { errors?: { reason?: string }[] } } } })?.response?.data?.error?.errors?.[0]?.reason;
    if (reason === "playlistNotFound") return null;
    throw error;
  }
}

export async function listOwnPlaylistTitles(youtube: youtube_v3.Youtube, maxItems = 500) {
  const titles = new Set<string>();
  let pageToken: string | undefined;

  do {
    const res = await youtube.playlists.list({
      part: ["snippet"],
      mine: true,
      maxResults: 50,
      pageToken
    });
    for (const item of res.data.items ?? []) {
      const title = item.snippet?.title?.trim();
      if (title) titles.add(title.toLowerCase());
    }
    pageToken = res.data.nextPageToken ?? undefined;
  } while (pageToken && titles.size < maxItems);

  return titles;
}

export function uniquePlaylistTitle(baseTitle: string, existingTitles: Set<string>) {
  if (!existingTitles.has(baseTitle.toLowerCase())) return baseTitle;

  for (let index = 1; index < 100; index += 1) {
    const candidate = `${baseTitle} (${index})`;
    if (!existingTitles.has(candidate.toLowerCase())) return candidate;
  }

  let suffix = "w";
  while (existingTitles.has(`${baseTitle}${suffix}`.toLowerCase())) suffix += "w";
  return `${baseTitle}${suffix}`;
}

export async function playlistVideoIds(youtube: youtube_v3.Youtube, playlistId: string) {
  const items = await listPlaylistItems(youtube, playlistId, 500);
  return items
    .map((item) => item.contentDetails?.videoId)
    .filter((id): id is string => Boolean(id));
}

export async function playlistVideoRefs(youtube: youtube_v3.Youtube, playlistId: string) {
  const items = await listPlaylistItems(youtube, playlistId, 500);
  return items
    .map((item) => ({
      playlistItemId: item.id ?? "",
      videoId: item.contentDetails?.videoId ?? "",
      position: item.snippet?.position ?? 0
    }))
    .filter((item) => item.videoId);
}

