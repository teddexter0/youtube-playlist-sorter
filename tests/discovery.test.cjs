const fs = require('node:fs'), ts = require('typescript');
const test = require('node:test'), assert = require('node:assert/strict');
require.extensions['.ts'] = (mod, file) => mod._compile(ts.transpileModule(fs.readFileSync(file, 'utf8'), {compilerOptions: {module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020, esModuleInterop: true}}).outputText, file);
const {tvProfileSchema, planTvSearches, selectTvMix, passesMetadataFilter, exampleInterests} = require('../lib/tv-profile.ts');
const {mixTopic, practicalSearches, cableDiscoverySearches} = require('../lib/discovery.ts');
const now = Date.parse('2026-11-29T12:00:00Z');
const video = (title, n = 0, patch = {}) => ({videoId: title + n, title, description: '', channelId: title + n, channelTitle: 'An unfamiliar expert', topic: '', durationSeconds: 600, publishedAt: '2026-11-28', score: .8, reason: '', ...patch});

test('practical discovery covers everyday domains and rotates without permanently pinning sleep', () => {
 const p = tvProfileSchema.parse({stationMode: 'lifeskills', lightViewing: false});
 const queries = planTvSearches(p, 0);
 assert.equal(queries.length, 8);
 for (const word of ['parenting', 'finance', 'hygiene', 'first aid', 'etiquette', 'adulting']) assert.ok(queries.some(q => q.topic.includes(word)), word);
 assert.ok(!queries.some(q => q.topic.includes('sleep')));
 const covered = new Set();
 for (let cursor = 0; cursor < practicalSearches.length * 2; cursor += 8) planTvSearches(p, cursor).forEach(q => covered.add(q.topic));
 assert.equal(covered.size, practicalSearches.length);
});

test('unknown creators can teach practical life skills; each subject caps at three across a resumed refresh', () => {
 const p = tvProfileSchema.parse({stationMode: 'lifeskills', lightViewing: false, sessionMinutes: 240});
 const titles = ['Parenting practical guide', 'Money budgeting explained', 'Social etiquette tips', 'Personal hygiene practical guide', 'Adulting renting practical guide', 'Car maintenance tutorial', 'First aid CPR demonstration', 'Clothing care laundry tutorial', 'Communication boundaries practical advice'];
 for (const title of titles) assert.equal(passesMetadataFilter(video(title), p, now), true, title);
 const pool = titles.flatMap(title => Array.from({length: 7}, (_, i) => video(title, i)));
 const mix = selectTvMix(pool, p, new Set(), now);
 const counts = new Map();
 for (const v of mix) { const topic = mixTopic(v, p, 'other'); counts.set(topic, (counts.get(topic) || 0) + 1); }
 assert.ok(counts.size >= 8);
 assert.ok([...counts.values()].every(count => count <= 3));
 const queued = [0,1,2].map(i => video(titles[0], i));
 assert.equal(selectTvMix(pool, p, new Set(), now, {queued}).some(v => v.title === titles[0]), false);
});

test('nostalgia caps by franchise, and NJ retains its topic exemption', () => {
 const childhood = tvProfileSchema.parse({stationMode: 'childhood', franchises: ['Ben 10', 'Avatar'], lightViewing: false});
 const pool = ['Ben 10', 'Avatar'].flatMap(show => Array.from({length: 7}, (_, i) => video(show + ' retrospective', i)));
 assert.equal(selectTvMix(pool, childhood, new Set(), now).length, 6);
 const faith = tvProfileSchema.parse({stationMode: 'faith', lightViewing: false});
 assert.equal(selectTvMix(Array.from({length: 8}, (_, i) => video('Christian sermon', i, {subscribed: true})), faith, new Set(), now).length, 8);
 assert.equal(tvProfileSchema.parse({maxPerTopic: 4}).maxPerTopic, 3, 'legacy profiles remain readable with the new ceiling');
});

test('family TV admits visual documentaries, factory processes and experiments while retaining format screens', () => {
 const p = tvProfileSchema.parse({strictComfort: true, excludeHorror: true});
 for (const title of ['Wildlife full documentary', 'How Its Made factory tour full episode', 'Building a fast electric car experiment']) assert.equal(passesMetadataFilter(video(title, 0, {durationSeconds: 25 * 60}), p, now), true, title);
 for (const title of ['Wild N Out full episode', 'Quantum mechanics masterclass', 'A demonic horror documentary']) assert.equal(passesMetadataFilter(video(title), p, now), false, title);
});

test('discovery cycles visit the full cable palette at the live cursor stride', () => {
 const p = tvProfileSchema.parse({interests: exampleInterests, mandatoryDaily: true, strictComfort: true});
 let cursor = 0; const covered = new Set();
 for (let run = 0; run < 50; run++) {
  const queries = planTvSearches(p, cursor);
  // Live account taste replaces the last discovery query. Verify the remaining
  // cable query still reaches the entire palette instead of four stride aliases.
  queries.slice(0, -1).forEach(q => { if (cableDiscoverySearches.includes(q.topic)) covered.add(q.topic); });
  cursor += Math.max(1, queries.filter(q => !q.discovery).length);
 }
 assert.equal(covered.size, cableDiscoverySearches.length);
});

test('an AI candidate window retains sparse interests and taste affinity works without AI', () => {
 const {diverseRankingWindow, tasteAffinity} = require('../lib/discovery.ts');
 const p = tvProfileSchema.parse({});
 const travel = video('A trip to Vancouver', 0, {category: 'travel'});
 const pool = [...Array.from({length: 200}, (_, i) => video('Gadget review', i, {category: 'technology'})), travel];
 assert.ok(diverseRankingWindow(pool, p, v => v.category).some(v => v === travel));
 assert.ok(tasteAffinity(travel, ['Vancouver travel adventures']) > tasteAffinity(video('A robot experiment'), ['Vancouver travel adventures']));
 assert.ok(tasteAffinity(travel, ['Vancouver '.repeat(500)]) <= .15);
});

test('different sports receive separate topic budgets, with a three-video ceiling for each', () => {
 const p = tvProfileSchema.parse({sessionMinutes: 240});
 const pool = ['NBA basketball highlights', 'Tennis Wimbledon highlights', 'Rugby sevens highlights'].flatMap(title => Array.from({length: 8}, (_, i) => video(title, i)));
 const mix = selectTvMix(pool, p, new Set(), now);
 assert.equal(mix.length, 9);
 for (const title of new Set(pool.map(v => v.title))) assert.equal(mix.filter(v => v.title === title).length, 3);
});

test('everyday instructions can introduce a skill outside the named domain catalogue', () => {
 const p = tvProfileSchema.parse({stationMode: 'lifeskills', lightViewing: false});
 for (const title of ['How to tie a tie', "What to do if you are locked out", 'Common mistakes when using an escalator']) assert.equal(passesMetadataFilter(video(title), p, now), true, title);
 for (const title of ['How to win at Minecraft', 'How to manifest instant wealth']) assert.equal(passesMetadataFilter(video(title), p, now), false, title);
});

test('comfort TV excludes distressing news while allowing controlled engineering experiments', () => {
 const p = tvProfileSchema.parse({strictComfort: true});
 assert.equal(passesMetadataFilter(video('Truck kills 10-year-old boy', 0, {channelTitle: 'NTV Kenya', durationSeconds: 300}), p, now), false);
 assert.equal(passesMetadataFilter(video('Kenya headlines: a new public park opens', 0, {channelTitle: 'NTV Kenya', durationSeconds: 300}), p, now), true);
 assert.equal(passesMetadataFilter(video('Crashing a test car in a controlled experiment'), p, now), true);
});

test('pop culture craftsmanship features can be evergreen without admitting stale gossip', () => {
 const p = tvProfileSchema.parse({stationMode: 'popculture', lightViewing: false});
 assert.equal(passesMetadataFilter(video('Couture craftsmanship: How a jacket is made', 0, {publishedAt: '2026-03-01'}), p, now), true);
 assert.equal(passesMetadataFilter(video('Breaking celebrity news this week', 0, {publishedAt: '2026-03-01'}), p, now), false);
});

test('fashion publisher aliases resolve to the verified official channel IDs', () => {
 const {channelLookup} = require('../lib/channel-sources.ts');
 assert.deepEqual(channelLookup('GQ'), {id: ['UCsEukrAd64fqA7FjwkmZ_Dw']});
 assert.deepEqual(channelLookup('ArchitecturalDigest'), {id: ['UC0k238zFx-Z8xFH0sxCrPJg']});
});
