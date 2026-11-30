import type { youtube_v3 } from "googleapis";

// Public YouTube metadata does not expose a reliable isShort flag or source
// aspect ratio. Exclude the entire Shorts-duration range rather than guessing
// from thumbnails. This also excludes ordinary videos of three minutes or less.
export function isLongFormVideo(video: { title?: string; description?: string; durationSeconds: number }) {
  return Number.isFinite(video.durationSeconds) && video.durationSeconds > 180 &&
    !/(?:#shorts?\b|\byoutube shorts\b)/i.test(`${video.title ?? ""} ${video.description ?? ""}`);
}

export function playableInRegion(video: youtube_v3.Schema$Video, region?: string, requireEmbed = false) {
  if (video.status?.privacyStatus === "private" || (requireEmbed && video.status?.embeddable === false)) return false;
  const restriction = video.contentDetails?.regionRestriction;
  if (!region) return true;
  return !restriction?.blocked?.includes(region) && (!restriction?.allowed || restriction.allowed.includes(region));
}
