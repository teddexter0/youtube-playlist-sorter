import { adminDb } from "./firebase";
export async function knownSeenIds(userId: string, ids: string[]) {
  if (!ids.length) return new Set<string>();
  const collection = adminDb().collection("users").doc(userId).collection("watched");
  const found = await adminDb().getAll(...[...new Set(ids)].map((id) => collection.doc(id)));
  return new Set(found.filter((doc) => doc.exists).map((doc) => doc.id));
}
export async function rememberSeen(userId: string, ids: string[], source: string) {
  const unique = [...new Set(ids)];
  for (let i = 0; i < unique.length; i += 400) {
    const batch = adminDb().batch();
    for (const id of unique.slice(i, i + 400)) batch.set(adminDb().collection("users").doc(userId).collection("watched").doc(id), { at: new Date().toISOString(), source, ...(source === "watched" ? { qualifiedWatch: true } : {}) }, { merge: true });
    await batch.commit();
  }
  return unique.length;
}

export async function rememberDatedWatches(userId: string, watches: { videoId: string; watchedAt: string }[], now = Date.now()) {
  const clean = new Map<string, string>();
  for (const watch of watches) {
    const time = Date.parse(watch.watchedAt);
    if (!Number.isFinite(time) || time > now) continue;
    const at = new Date(time).toISOString();
    if (at > (clean.get(watch.videoId) ?? "")) clean.set(watch.videoId, at);
  }
  const rows = [...clean];
  const db = adminDb();
  const collection = db.collection("users").doc(userId).collection("watched");
  for (let offset = 0; offset < rows.length; offset += 400) {
    const batch = rows.slice(offset, offset + 400);
    await db.runTransaction(async tx => {
      const snaps = await tx.getAll(...batch.map(([id]) => collection.doc(id)));
      const prior = new Map(snaps.map(snap => [snap.id, snap.data()?.historyWatchedAt]));
      for (const [id, at] of batch) {
        if (at > (prior.get(id) ?? "")) tx.set(collection.doc(id), { historyWatchedAt: at }, { merge: true });
      }
    });
  }
  return rows.length;
}
