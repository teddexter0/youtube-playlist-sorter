import crypto from "crypto";
import { adminDb } from "./firebase";
import { youtubeForUser, listPlaylistItems, getVideos } from "./google";
import { orderExistingQueue } from "./playlist-order";
import { tvErrorDetails } from "./tv-error";
import type { StationKey } from "./station-rules";
import { rememberSeen } from "./station-history";
export type Playback = { seconds?: number; completed?: boolean };
type Queue = Awaited<ReturnType<typeof listPlaylistItems>>;
export type Replacement = { count: number; seconds: number; highlights: string[] };
const videoIds = (items: Queue) => items.flatMap(item => {
  const id = item.contentDetails?.videoId ?? item.snippet?.resourceId?.videoId;
  return id ? [id] : [];
});

async function confirmQueue(yt: ReturnType<typeof youtubeForUser>, playlistId: string, expected: string[], retiring: Queue, count: number, exact: boolean) {
  const oldIds = new Set(retiring.map(item => item.id));
  let detail = "";
  for (const delay of [0, 1500, 4000]) {
    if (delay) await new Promise(resolve => setTimeout(resolve, delay));
    const snapshot = await listPlaylistItems(yt, playlistId, 500, true);
    const visible = new Set(videoIds(snapshot.filter(item => !oldIds.has(item.id))));
    const missing = expected.filter(id => !visible.has(id)).length;
    const remaining = snapshot.filter(item => oldIds.has(item.id)).length;
    if (!missing && visible.size === count && (!exact || (remaining === 0 && snapshot.length === count))) return snapshot;
    detail = `expected ${count}, visible ${visible.size}, missing ${missing}, old entries ${remaining}`;
  }
  throw new Error(`YouTube has not confirmed the replacement queue yet (${detail}).`);
}
const maxTvQueueAge = 48 * 60 * 60000;
export function tvWatchGate(ids: string[], playback: Map<string, Playback>) {
  const unique = [...new Set(ids.filter(Boolean))];
  const watched = unique.filter(id => { const p = playback.get(id); return p?.completed || (p?.seconds ?? 0) >= 120; }).length;
  const required = Math.ceil(unique.length / 2);
  return { total: unique.length, watched, required, eligible: unique.length === 0 || watched >= required };
}
export async function recordPlayback(userId: string, videoId: string, seconds: number, eventId: string, completed = false) {
  const ref = adminDb().collection("users").doc(userId).collection("playback").doc(videoId);
  let result: Playback = {};
  await adminDb().runTransaction(async tx => {
    const prior = (await tx.get(ref)).data() ?? {};
    if ((prior.events ?? []).includes(eventId)) { result = prior; return; }
    result = { seconds: Math.min(86400, (prior.seconds ?? 0) + seconds), completed: Boolean(prior.completed || completed) };
    tx.set(ref, { ...result, events: [...(prior.events ?? []), eventId].slice(-30), at: new Date().toISOString() });
  });
  if (result.completed || (result.seconds ?? 0) >= 120) await rememberSeen(userId, [videoId], "playback");
  return result;
}
export async function prepareStationRefresh(userId: string, key: StationKey, items: Queue, cycleId?: string, now = Date.now(), forceRefresh = false) {
  const userRef = adminDb().collection("users").doc(userId);
  const marker = userRef.collection("stationRefresh").doc(key);
  const previous = (await marker.get()).data();
  const token = cycleId ?? crypto.randomUUID();
  if (previous && ["filling", "retiring"].includes(previous.phase) && (!cycleId?.endsWith("--replacement") || previous.cycleId === token)) {
    const retiring = items.filter(item => previous.retiring?.includes(item.id));
    const replacement = previous.replacement as Replacement | undefined;
    const expected = [...new Set<string>(previous.replacementIds ?? [])];
    // Older runs saved the count without video IDs. Rebuild from the live queue before deleting anything.
    const pending = expected.length > 0 && expected.length === replacement?.count ? replacement : undefined;
    return { items: items.filter(item => !retiring.includes(item)), held: false, token: previous.cycleId as string,
      retiring, started: true, pending, expected: pending ? expected : undefined };
  }
  if ((previous?.phase === "complete" && previous.cycleId === token) || (key !== "tv" && !cycleId)) {
    return { items, held: false, token: "", retiring: [], started: false, completed: previous?.cycleId === token ? previous?.replacement as Replacement | undefined : undefined };
  }
  const lastFilledAt = Math.max(previous?.at ?? 0, ...items.map(item => Date.parse(item.snippet?.publishedAt ?? "") || 0));
  const stale = lastFilledAt > 0 && now - lastFilledAt >= maxTvQueueAge;
  if (key === "tv" && items.length && previous?.phase !== "clearing" && !stale && !forceRefresh) {
    const ids = [...new Set(items.map(item => item.contentDetails?.videoId ?? "").filter(Boolean))];
    const [playback, watched] = await Promise.all([
      ids.length ? adminDb().getAll(...ids.map(id => userRef.collection("playback").doc(id))) : [],
      ids.length ? adminDb().getAll(...ids.map(id => userRef.collection("watched").doc(id))) : []
    ]);
    const states = new Map<string, Playback>(playback.map(doc => [doc.id, doc.data() ?? {}]));
    for (const doc of watched) if (doc.data()?.qualifiedWatch || doc.data()?.source === "watched") states.set(doc.id, { completed: true });
    const gate = tvWatchGate(ids, states);
    if (!gate.eligible) return { items, held: true, token: "", retiring: [], started: false, gate };
  }
  return { items: [], held: false, token, retiring: items, started: false };
}
export async function beginStationRefresh(userId: string, key: StationKey, token: string, retiring: Queue) {
  const ref = adminDb().collection("users").doc(userId).collection("stationRefresh").doc(key);
  await ref.set({ cycleId: token, phase: "filling", at: Date.now(), retiring: retiring.flatMap(item => item.id ? [item.id] : []) });
}
export async function finishStationRefresh(userId: string, key: StationKey, token: string, yt: ReturnType<typeof youtubeForUser>, retiring: Queue, confirmation?: { playlistId: string; ids: string[]; replacement: Replacement; durationOrder?: boolean }) {
  const ref = adminDb().collection("users").doc(userId).collection("stationRefresh").doc(key);
  if (confirmation) {
    await confirmQueue(yt, confirmation.playlistId, confirmation.ids, retiring, confirmation.replacement.count, false);
    await ref.set({ phase: "retiring", replacement: confirmation.replacement, replacementIds: confirmation.ids }, { merge: true });
  }
  // Retire the prior entries only after the replacement has reached YouTube.
  for (const item of retiring) {
    if (!item.id) continue;
    try { await yt.playlistItems.delete({ id: item.id }); }
    catch (error) {
      const status = (error as { response?: { status?: number }; code?: number }).response?.status ?? (error as { code?: number }).code;
      if (status !== 404) throw error;
    }
  }
  let orderWarning: string | undefined;
  if (confirmation) {
    const confirmed = await confirmQueue(yt, confirmation.playlistId, confirmation.ids, retiring, confirmation.replacement.count, true);
    if (confirmation.durationOrder && confirmed.length > 1) {
      try {
        await orderExistingQueue(yt, confirmation.playlistId, confirmed, await getVideos(yt, confirmation.ids));
      } catch (error) {
        if (tvErrorDetails(error).code !== "MANUAL_SORT_REQUIRED") throw error;
        orderWarning = "YouTube requires manual playlist sorting to apply shortest-first order.";
      }
    }
  }
  await adminDb().runTransaction(async tx => {
    if ((await tx.get(ref)).data()?.cycleId === token) tx.set(ref, { cycleId: token, phase: "complete", at: Date.now(), ...(confirmation ? { replacement: confirmation.replacement } : {}) });
  });
  return orderWarning;
}
