const fs = require('node:fs');
const test = require('node:test');
const assert = require('node:assert/strict');
const ts = require('typescript');
require.extensions['.ts'] = (module, filename) => module._compile(ts.transpileModule(fs.readFileSync(filename, 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020, esModuleInterop: true } }).outputText, filename);
const { defaultTvProfile, categoryForVideo, selectTvMix, passesMetadataFilter } = require('../lib/tv-profile.ts');
const now = Date.parse('2026-11-01T12:00:00Z');
const video = (id, patch = {}) => ({ videoId: id, title: 'Something worth watching', description: '', channelId: id, channelTitle: 'A channel', topic: 'Science', durationSeconds: 600, publishedAt: '2026-10-30T00:00:00Z', score: .9, reason: 'A match', ...patch });

test('related football niches share one three-video ceiling, including existing queue items', () => {
  const candidates = Array.from({ length: 16 }, (_, i) => video(`v${i}`, { title: i % 2 ? 'Champions League match highlights' : 'FIFA World Cup goals', topic: i % 2 ? 'UEFA' : 'FIFA' }));
  assert.equal(selectTvMix(candidates, { ...defaultTvProfile, sessionMinutes: 240 }, new Set(), now).length, 3);
  const mix = selectTvMix(candidates, { ...defaultTvProfile, sessionMinutes: 240 }, new Set(), now, { categoryCounts: new Map([['football', 2]]) });
  assert.equal(mix.length, 1);
  assert.equal(categoryForVideo(mix[0]), 'football');
});

test('a complete mix uses different lanes, discovery and alternating topics', () => {
  const lanes = ['football', 'technology', 'travel', 'nature', 'music', 'food'];
  const candidates = lanes.flatMap((category, lane) => Array.from({ length: 3 }, (_, i) => video(`${lane}-${i}`, { category, discovery: lane > 2, score: lane < 2 ? 1 : .7 })));
  const mix = selectTvMix(candidates, { ...defaultTvProfile, sessionMinutes: 180 }, new Set(), now);
  assert.ok(new Set(mix.map(categoryForVideo)).size >= 5);
  assert.ok(mix.some(v => v.discovery));
  for (let i = 1; i < mix.length; i++) assert.notEqual(categoryForVideo(mix[i]), categoryForVideo(mix[i - 1]));
});

test('comfort TV excludes heavy talks and raunchy formats while keeping visual stories and football analysis', () => {
  for (const title of ['Jordan B. Peterson: Raising Kids', 'The philosophy of existence', 'Wild N Out best moments', "Wild 'N Out episode", 'Dating advice for men', 'A full interview with a billionaire', 'Lex Fridman: the meaning of life']) {
    assert.equal(passesMetadataFilter(video('a', { title }), defaultTvProfile, now), false, title);
  }
  for (const title of ['Champions League tactical analysis in ten minutes', 'A robot that plants trees', 'Film practical effects behind the scenes', 'Saxophone live performance']) {
    assert.equal(passesMetadataFilter(video('a', { title }), defaultTvProfile, now), true, title);
  }
});

test('news stays brief and current; monthly motorsport remains an occasional cameo', () => {
  assert.equal(passesMetadataFilter(video('a', { title: 'Local news headlines', durationSeconds: 1200 }), defaultTvProfile, now), false);
  assert.equal(passesMetadataFilter(video('a', { title: 'Local news headlines', durationSeconds: 300, publishedAt: '2025-01-01' }), defaultTvProfile, now), false);
  assert.equal(passesMetadataFilter(video('a', { title: 'Citizen TV headlines on AI', durationSeconds: 300 }), defaultTvProfile, now), true);
  const profile = { ...defaultTvProfile, monthlyMotorsport: true };
  const races = Array.from({ length: 5 }, (_, i) => video(String(i), { title: 'F1 race recap' }));
  assert.equal(selectTvMix(races, profile, new Set(), now).length, 1);
  assert.equal(selectTvMix(races, profile, new Set(), now, { monthlyMotorsportSeen: true }).length, 0);
  assert.equal(passesMetadataFilter(video('old', { title: 'F1 race recap', publishedAt: '2025-01-01' }), profile, now), false);
});

test('a recurring channel cannot exceed the limit through repeated top-ups', () => {
  const mix = selectTvMix([video('a', { channelId: 'repeated' }), video('b')], defaultTvProfile, new Set(), now, { channelCounts: new Map([['repeated', 2]]) });
  assert.deepEqual(mix.map(v => v.videoId), ['b']);
});

test('comfort TV has one Kenyan news slot across fresh picks and existing queue entries', () => {
  const p = { ...defaultTvProfile, strictComfort: true };
  const news = [
    video('ntv', { channelId: 'UCqBJ47FjJcl61fmSbcadAVg', title: 'Morning bulletin', durationSeconds: 260 }),
    video('ruto', { title: 'Kenya government press conference', durationSeconds: 300 }),
    video('kbc', { channelTitle: 'KBC Channel 1', title: 'Top stories', durationSeconds: 330 })
  ];
  const creator = video('cleo', { channelId: 'UC415bOPUcGSamy543abLmRA', title: 'How this robot works', durationSeconds: 1200 });
  const mix = selectTvMix([...news, creator], p, new Set(), now);
  assert.equal(mix.filter(v => categoryForVideo(v) === 'news').length, 1);
  assert.ok(mix.some(v => v.videoId === 'cleo'));
  assert.deepEqual(selectTvMix([...news.slice(1), creator], p, new Set(), now, { queued: [news[0]] }).map(v => v.videoId), ['cleo']);
});

test('wide preset survives validation and discovery visits every interest without more than eight calls', () => {
  const { tvProfileSchema, exampleInterests, planTvSearches } = require('../lib/tv-profile.ts');
  const profile = tvProfileSchema.parse({ interests: exampleInterests });
  assert.ok(profile.interests.length > 40);
  const visited = new Set();
  let cursor = 0;
  for (let run = 0; run < 10; run++) {
    const queries = planTvSearches(profile, cursor);
    assert.ok(queries.length <= 8);
    assert.equal(new Set(queries.map(q => q.topic)).size, queries.length);
    const personal = queries.filter(q => !q.discovery);
    personal.forEach(q => visited.add(q.topic));
    cursor += personal.length;
    for (const q of queries) {
      if (/highlights|trailer|hardware|TechCrunch/i.test(q.topic)) assert.equal(q.archive, false, q.topic);
    }
  }
  assert.equal(visited.size, exampleInterests.length);
});

test('celebrity affinity permits short favourites without opening heavy conversations', () => {
  const favourite = { ...defaultTvProfile, favoriteCelebrities: ['Tom Holland'] };
  assert.equal(passesMetadataFilter(video('a', { title: 'Tom Holland funny interview', channelTitle: 'The Tonight Show' }), favourite, now), true);
  assert.equal(passesMetadataFilter(video('a', { title: 'An unfamiliar actor interview', channelTitle: 'The Tonight Show' }), favourite, now), false);
  assert.equal(passesMetadataFilter(video('a', { title: 'Tom Holland podcast', channelTitle: 'The Tonight Show' }), favourite, now), false);
  assert.equal(passesMetadataFilter(video('a', { title: 'Tom Holland interview', durationSeconds: 3600 }), favourite, now), false);
  for (const title of ['SNL funny sketch', 'Oscars opening monologue', 'Victoria Secret runway fashion show']) {
    assert.equal(passesMetadataFilter(video('a', { title }), defaultTvProfile, now), true, title);
  }
});

test('fresh long-form trailers are eligible; Shorts-duration clips, old trailers and stale sports stay out', () => {
  assert.equal(passesMetadataFilter(video('a', { title: 'Official movie trailer', durationSeconds: 210 }), defaultTvProfile, now), true);
  assert.equal(passesMetadataFilter(video('a', { title: 'Official movie trailer', durationSeconds: 95 }), defaultTvProfile, now), false);
  assert.equal(passesMetadataFilter(video('a', { title: 'Official movie trailer', durationSeconds: 95, publishedAt: '2025-01-01' }), defaultTvProfile, now), false);
  for (const title of ['WWE highlights', 'Ligue 1 highlights', 'Bundesliga match highlights']) {
    assert.equal(passesMetadataFilter(video('a', { title, publishedAt: '2026-10-01' }), defaultTvProfile, now), false, title);
  }
  assert.equal(categoryForVideo(video('a', { title: 'Gameranx Falcon: new games' })), 'gaming');
  assert.equal(categoryForVideo(video('a', { title: 'Magnus Carlsen brilliant chess game' })), 'chess');
  assert.equal(categoryForVideo(video('a', { title: 'Met Gala best looks' })), 'fashion');
});

test('short official TV previews are eligible in family mode and remain subject to screening', () => {
  const p = { ...defaultTvProfile, strictComfort: true, mandatoryDaily: true };
  const promo = video('a', { title: 'Family Game Night | Season 2 Promo', channelTitle: 'NBC', durationSeconds: 95, officialNetwork: true, officialTrailer: true });
  assert.equal(categoryForVideo(promo), 'trailers');
  assert.equal(passesMetadataFilter(promo, p, now), true);
  for (const patch of [
    { officialTrailer: false }, { title: 'Family Game Night Season 2 Promo #Shorts' },
    { title: 'Season 2 Trailer | Red Band' }, { matureRating: true },
    { description: 'This preview includes strong language and nudity.' },
    { description: 'A Sunday service with Bible study.' },
    { title: 'Quantum Mechanics Masterclass | Official Trailer' }
  ]) {
    assert.equal(passesMetadataFilter({ ...promo, ...patch }, p, now), false, JSON.stringify(patch));
  }
  assert.equal(passesMetadataFilter(video('b', { title: 'Mountain wildlife', durationSeconds: 35 * 60 }), p, now), false);
});

test('two-hour compact mix fits many clips, rotates official networks, and honors smaller requested runtimes', () => {
  assert.equal(defaultTvProfile.sessionMinutes, 240);
  const p = { ...defaultTvProfile, strictComfort: true, mandatoryDaily: true, sessionMinutes: 120 };
  const lanes = ['football', 'technology', 'travel', 'nature', 'music', 'food', 'comedy', 'gaming'];
  const pool = lanes.flatMap(category => Array.from({ length: 6 }, (_, i) =>
    video(`${category}-${i}`, { category, durationSeconds: [250, 310, 420, 465, 800, 1050][i] })));
  for (let i = 0; i < 5; i++) pool.push(video(`network-${i}`, {
    title: `Official Season ${i + 1} Promo`, officialNetwork: true, officialTrailer: true, durationSeconds: 105
  }));
  const mix = selectTvMix(pool, p, new Set(), now);
  const total = mix.reduce((sum, v) => sum + v.durationSeconds, 0);
  assert.ok(mix.length > 12);
  assert.ok(mix.filter(v => v.officialNetwork).length >= 3);
  assert.ok(total >= 110 * 60 && total <= 120 * 60);
  assert.ok(mix.every((v, i) => i === 0 || categoryForVideo(v) !== categoryForVideo(mix[i - 1])));
  const resumed = selectTvMix(pool, { ...p, sessionMinutes: 30 }, new Set(), now, { deliveredSeconds: 600 });
  assert.ok(resumed.reduce((sum, v) => sum + v.durationSeconds, 600) <= 30 * 60);
});


test('cable TV covers broadcasters beyond four and allows more than three distinct trailers', () => {
  const p = { ...defaultTvProfile, strictComfort: true, mandatoryDaily: true, sessionMinutes: 90 };
  const trailers = ['ABC', 'NBC', 'CBS', 'FOX', 'FX', 'Peacock', 'HBO'].map((publisher, index) => video(publisher, {
    title: 'Film ' + index + ' | Official Trailer', officialPublisher: publisher, officialTrailer: true, durationSeconds: 120
  }));
  const duplicate = video('duplicate', { title: 'Film 1 - Official Teaser', officialTrailer: true, durationSeconds: 95 });
  const shows = Array.from({ length: 6 }, (_, i) => video('food' + i, { title: 'Cooking easy weeknight dinners', cableLane: 'food' }));
  const mix = selectTvMix([...trailers, duplicate, ...shows], p, new Set(), now);
  assert.deepEqual(new Set(mix.filter(v => v.officialTrailer).map(v => v.officialPublisher)), new Set(trailers.map(v => v.officialPublisher)));
  assert.equal(mix.filter(v => categoryForVideo(v) === 'food').length, 3);
  assert.equal(mix.some(v => v.videoId === 'duplicate'), false);
});

test('cable matches clean archive programming and respects the shared screen preferences', () => {
  const p = { ...defaultTvProfile, strictComfort: true, mandatoryDaily: true };
  const picks = [
    ['Why the Berlin Airlift happened | Cold War documentary', 'history'],
    ['How wooden pencils are made at the factory', 'manufacturing'],
    ["Britain's Got Talent: a brilliant audition", 'talent'],
    ['Victorious cast reunion: member stories', 'nostalgia'],
    ['Vintage TV commercials from 1988', 'commercials'],
    ['What happened on Bear Grylls Running Wild', 'travel'],
    ['Cleo Abram on what powers a robot', 'technology'],
    ['A budget dinner recipe | Gordon Ramsay', 'food'],
    ['Inventing a water bottle on Shark Tank', 'reality']
  ];
  for (const [title, lane] of picks) {
    const candidate = video(title, { title, ...(lane === 'food' || lane === 'technology' ? { cableLane: lane } : {}), discovery: true });
    assert.equal(categoryForVideo(candidate), lane, title);
    assert.equal(passesMetadataFilter(candidate, p, now), true, title);
  }
  for (const title of ['Make money fast with passive income', 'Breaking: World War III is coming', 'Behind the scenes: uncensored adult humor',
    'A TV star tells racist jokes on the red carpet', 'Divorce rumors about a classic TV cast', 'A celebrity preaches a sermon',
    'Watch these dangerous pranks gone wrong', 'The woke agenda in movies']) {
    assert.equal(passesMetadataFilter(video(title, { title }), p, now), false, title);
  }
});

test('football uses different competitions and makes room for the CBS panel within the cap', () => {
  const p = { ...defaultTvProfile, strictComfort: true, mandatoryDaily: true, sessionMinutes: 120 };
  const picks = [
    ['Premier League matchday highlights', 'EPL'],
    ['Best saves this Premier League matchday', 'EPL'],
    ['Serie A highlights', 'Serie A'],
    ['Bundesliga goals of the weekend', 'Bundesliga'],
    ['UCL Today Best Bits: Thierry Henry and Micah Richards', 'CBS sports']
  ].map(([title, name], index) => video('sport' + index, { title, topic: name, cableLane: 'football' }));
  const { footballCoverage } = require('../lib/cable-programming.ts');
  const mix = selectTvMix(picks, p, new Set(), now, { recentFootball: ['Premier League', 'Premier League'] });
  assert.equal(mix.length, 3);
  assert.deepEqual(new Set(mix.map(footballCoverage)), new Set(['Serie A', 'Bundesliga', 'CBS panel']));
});

test('Kenya catalogues and embedding flags are evaluated before playback', () => {
  const { playableInRegion } = require('../lib/video-format.ts');
  const clip = (regionRestriction, status) => ({ contentDetails: { regionRestriction }, status });
  assert.equal(playableInRegion(clip({ allowed: ['US'] }), 'KE', true), false);
  assert.equal(playableInRegion(clip({ blocked: ['KE'] }), 'KE', true), false);
  assert.equal(playableInRegion(clip({ allowed: [] }), 'KE', true), false);
  assert.equal(playableInRegion(clip({ blocked: ['US'] }, { embeddable: false }), 'KE', true), false);
  assert.equal(playableInRegion(clip({ allowed: ['KE'] }, { embeddable: true }), 'KE', true), true);
});

test('TV reserves an eligible familiar-channel pick and keeps room for both kinds of discovery', () => {
  const profile = { ...defaultTvProfile, sessionMinutes: 35, strictComfort: true, sharedTv: true };
  const candidates = [
    video('watched-blocked', { channelId: 'familiar', title: 'Uncensored raunchy dating show', category: 'technology', durationSeconds: 240 }),
    video('watched-fresh', { channelId: 'familiar', title: 'How a tiny robot builds a bridge', category: 'technology', durationSeconds: 240 }),
    video('watched-recent', { channelId: 'yesterday', title: 'A new robot prototype', category: 'technology', durationSeconds: 240 }),
    video('surprise', { title: 'Restoring rare museum objects', category: 'arts', curation: 'surprise', discovery: true }),
    video('related', { title: 'Train journeys and scenic railway', category: 'travel', curation: 'hand-picked', discovery: true }),
    video('regular', { title: 'A rare bird in the wild', category: 'nature', score: 1 })
  ];
  const context = { personalTv: true, watchedChannels: new Set(['familiar', 'yesterday']), recentChannels: new Set(['yesterday']), maxItems: 3 };
  const mix = selectTvMix(candidates, profile, new Set(), now, context);
  assert.equal(mix[0].videoId, 'watched-fresh');
  assert.deepEqual(new Set(mix.slice(1).map(video => video.curation)), new Set(['hand-picked', 'surprise']));
  assert.equal(selectTvMix(candidates, profile, new Set(['watched-fresh']), now, context)[0].videoId, 'watched-recent');
});
