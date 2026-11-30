import { isNostalgiaVideo, normaliseTitle } from "./childhood";
import type { TvCandidate, TvLane, TvProfile } from "./tv-profile";

export function usesCableProgramming(profile: TvProfile) {
  return profile.stationMode === "tv" && profile.strictComfort && profile.mandatoryDaily;
}

type CableSource = {
  handle: string;
  id?: string;
  lane: TvLane;
  title?: RegExp;
  collections?: RegExp;
  football?: string;
  network?: string;
  discovery?: boolean;
  sampleVideos?: readonly string[];
};

const talkShowClips = /\b(games?|quiz|impressions?|charades|cast|behind the scenes|reunion|stories|first time|funny|challenges?|interview|best bits|best moments|cold open)\b/i;
const footballClips = /\b(highlights?|goals?|matchday|round.?up|match recap|best bits|post.match|ucl today|analysis|tactics?|goalkeepers?|saves)\b/i;
const cookingClips = /\b(recipes?|cook(?:s|ing)?|bake[sd]?|baking|meals?|dinner|breakfast|lunch|mains?|desserts?|kitchen tips|masterchef|dish(?:es)?)\b/i;
const archiveHistory = /\b(?:world war (?:[12]|ii?|one|two)|ww[12]|wwii?|cold war|berlin (?:wall|airlift)|cuban missile crisis|d.day|iron curtain|space race)\b/i;
const nostalgicClips = /\b(official clip|scenes?|best moments|cast|reunion|recap|retrospective|throwback|full episode|story|remember)\b/i;

export const liveActionFranchises = [
  "iCarly", "Victorious", "Drake & Josh", "Big Time Rush", "Zoey 101", "Ned's Declassified",
  "Sam & Cat", "Hannah Montana", "The Suite Life", "Wizards of Waverly Place", "That's So Raven",
  "Good Luck Charlie", "Jessie", "Austin & Ally", "Lab Rats", "Mighty Med", "Pair of Kings",
  "Kickin' It", "Even Stevens", "Power Rangers", "Arrow", "Merlin"
];

export const cableSources: readonly CableSource[] = [
  { handle: "NatGeo", id: "UCpVm7bg6pXKo1Pr6k5kxG9A", lane: "nature", title: /\b(wild|wildlife|nature|ocean|animal|safari|explorer|documentary|full episode)\b/i, collections: /wildlife|animals|oceans|full episodes|documentar/i },
  { handle: "NatGeoWild", lane: "nature", collections: /wildlife|animals|full episodes|documentar/i },
  { handle: "BBCEarth", lane: "nature", discovery: true },
  { handle: "NatGeoUK", id: "UCVoT8fZqVM44z6huWSaxUIQ", lane: "science", title: /science of stupid|experiment|how .* works/i, collections: /science of stupid/i, sampleVideos: ["oOkP3oBGH7A"] },
  { handle: "ScienceChannel", id: "UCvJiYiBUbw4tmpRSZT2r1Hw", lane: "manufacturing", title: /how it.s made|how .+ (?:is|are) made|factory|manufactur/i, collections: /how it.s made/i },
  { handle: "Discovery", lane: "manufacturing", title: /how it.s made|how .+ (?:is|are) made|factory|manufactur|assembly line/i, collections: /how it.s made|how do they do it/i },
  { handle: "Insider", lane: "manufacturing", title: /how .+ (?:is|are) made|still standing|factory|manufactur|so expensive/i, discovery: true },
  { handle: "CleoAbram", id: "UC415bOPUcGSamy543abLmRA", lane: "technology", collections: /huge if true/i },
  { handle: "AGT", id: "UCT2X19JJaJGUN7mrYuImANQ", lane: "talent", network: "NBC", collections: /golden buzzer|best auditions|performances/i },
  { handle: "BGT", id: "UCUtZaxDF3hD5VK4xRYFBePQ", lane: "talent", collections: /golden buzzer|best auditions|performances/i },
  { handle: "GotTalentGlobal", id: "UCe_Fx4EZAgKjDz0aQ_Y7hSA", lane: "talent", discovery: true },
  { handle: "LexieLimitless", id: "UCWoEpiHaC7LOQhaHFT8Rx7A", lane: "travel" },
  { handle: "BearGrylls", id: "UCCJKLpwZC0H6cEX_GYxX5TA", lane: "travel", collections: /wild|adventure|survival/i },
  { handle: "KaraandNate", lane: "travel", discovery: true },
  { handle: "GreatBigStory", lane: "travel", discovery: true },
  { handle: "ImperialWarMuseums", id: "UC3uAjWoLZ4bSi6qI9SjALxA", lane: "history", collections: /world war|cold war|archives?/i },
  { handle: "BritishPathe", id: "UCGp4u0WHLsK8OAxnvwiTyhA", lane: "history", title: archiveHistory, collections: /world war|cold war/i, sampleVideos: ["jtjSxVFWBdw"] },
  { handle: "TheColdWarTV", id: "UCCGvq-qmjFmmMD4e-PLQqGg", lane: "history", discovery: true },
  { handle: "AmericanExperiencePBS", id: "UC5zrlRzhT_cFI9zT6uQSijg", lane: "history", network: "PBS", title: archiveHistory, collections: /world war|cold war/i },
  { handle: "History", id: "UC9MAhZQQd9egwWCxrwSIsJQ", lane: "history", network: "HISTORY", title: archiveHistory, sampleVideos: ["XSRMJtC2124"] },
  { handle: "SharkTankGlobal", id: "UCREgA-BmOocJ9Is_bZV6aJQ", lane: "reality", collections: /inventions?|products?|pitches/i },
  { handle: "Ridiculousness", id: "UC5hk6O61heulo6Ld-ZNP6WA", lane: "comedy", title: /best moments|funny (?:animals|pets)|unexpected|wholesome|best of|compilation/i },
  { handle: "RoadshowPBS", id: "UCdnJJ2_mzqHwKIX_SmCVHTA", lane: "reality", network: "PBS", title: /appraisal|roadshow|find|heirloom/i, discovery: true },
  { handle: "GordonRamsay", id: "UCIEv3lZ_tNXHzL3ox-_uUGQ", lane: "food", title: cookingClips, collections: /recipes?|cooking|ramsay in 10/i },
  { handle: "MasterChefOnFOX", id: "UC-kIKjS3gUFvsi4YoxveiWA", lane: "food", network: "FOX", title: cookingClips },
  { handle: "MasterChefWorld", lane: "food", title: cookingClips, discovery: true },
  { handle: "SaturdayNightLive", lane: "comedy", network: "NBC", title: /sketch|cold open|monologue|weekend update|^.+ - snl$/i, collections: /classic|cast|sketches|cold opens/i },
  { handle: "FallonTonight", lane: "celebrity", network: "NBC", title: talkShowClips, collections: /games|cast|best moments/i },
  { handle: "TheGrahamNortonShowOfficial", lane: "celebrity", title: talkShowClips, collections: /best|cast|compilation/i },
  { handle: "TeamCoco", lane: "celebrity", title: talkShowClips, discovery: true },
  { handle: "ALittleLateWithLillySingh", lane: "celebrity", title: talkShowClips, discovery: true },
  { handle: "FuzzyMemoriesTV", id: "UC-ssAZ6qVu0glgFUIsC8VSA", lane: "commercials", title: /commercial breaks?|commercials compilation|tv ads?/i, collections: /commercial breaks?|television ads?/i },
  { handle: "Suits", id: "UCxWZgHXx7tV_qXdmgPnsxqw", lane: "nostalgia", network: "USA Network", title: /suits|mike ross|harvey specter/i },
  { handle: "NickRewind", id: "UCOWUNZA1AijnF_uTcEt1GVA", lane: "nostalgia", title: nostalgicClips, collections: /iCarly|Drake|Victorious|Big Time Rush|throwbacks?|reunion/i },
  { handle: "SuperSport", id: "UCZH6G3Z5XINU6r92QN1l5Lw", lane: "football", title: /premier league|la\s?liga|serie\s?a|bundesliga|champions league|ucl|uefa|world cup|football/i },
  { handle: "PremierLeague", lane: "football", title: footballClips, football: "Premier League" },
  { handle: "manutd", lane: "football", title: footballClips, football: "Premier League" },
  { handle: "mancity", lane: "football", title: footballClips, football: "Premier League" },
  { handle: "LaLiga", lane: "football", title: footballClips, football: "La Liga" },
  { handle: "Bundesliga", lane: "football", title: footballClips, football: "Bundesliga" },
  { handle: "SerieA", lane: "football", title: footballClips, football: "Serie A" },
  { handle: "UEFA", lane: "football", title: footballClips, football: "Champions League" },
  { handle: "CBSSportsGolazo", id: "UCET00YnetHT7tOpu12v8jxg", lane: "football", title: footballClips, collections: /ucl today|champions league|best bits/i, sampleVideos: ["L4rbulIIVDY", "58kgvSKp27I"] },
  { handle: "CBSSportsGolazoEurope", id: "UCf8YPuOWXlpTS7RibaJlP4g", lane: "football", title: footballClips },
  { handle: "Tifo", lane: "football", title: /\b(why|how|tactics?|analysis|explained)\b/i, discovery: true },
  { handle: "WWE", lane: "sports", title: /\b(highlights?|(?:raw|smackdown|nxt) top \d+|best moments|recap)\b/i },
  { handle: "gameranxTV", lane: "gaming", title: /before you buy|gameranx|best|games?|gaming|retrospective|things you/i }
];

const cablePatterns: readonly [TvLane, RegExp][] = [
  ["commercials", /\b(vintage|retro|classic|archive|(?:19|20)\d\d)\b.*\b(tv ads?|tv commercials?|television advertis(?:ing|ements?)|commercial breaks?)\b|\b(tv commercials?|tv ads?|commercial breaks?)\b.*\b(archive|(?:19|20)\d\d)\b/i],
  ["history", archiveHistory],
  ["nostalgia", /\b(?:iCarly|Victorious|Drake (?:&|and) Josh|Big Time Rush|Hannah Montana|The Suite Life|Wizards of Waverly Place|That.s So Raven|Good Luck Charlie|Disney Channel|TeenNick|Power Rangers|Smallville|Arrow season)\b/i],
  ["talent", /\b(got talent|golden buzzer|the x factor|talent show|talent competition|singing competition)\b/i],
  ["reality", /\b(shark tank|dragons. den|antiques roadshow|the repair shop|bake off|baking championship|competition series|amazing race)\b/i],
  ["manufacturing", /\b(how it.s made|how .+ (?:is|are) made|factory|manufactur(?:ing|ed)|production line|assembly line)\b/i],
  ["science", /\b(science of stupid|mythbusters)\b/i],
  ["travel", /\b(bear grylls|man vs[. ]+wild|lexie limitless|running wild|cinematic travel|travel documentary|travel film)\b/i],
  ["football", /\b(ucl today|golazo|henry,? micah|post.match analysis)\b/i]
];

type ProgrammeMetadata = Pick<TvCandidate, "title" | "channelTitle" | "channelId"> & { cableLane?: TvLane };

export function cableLaneForVideo(video: ProgrammeMetadata): TvLane | undefined {
  const topical = cablePatterns.find(([lane, title]) =>
    title.test(video.title) && (lane !== "nostalgia" || nostalgicClips.test(video.title)))?.[0];
  if (topical) return topical;
  if (isNostalgiaVideo(video, liveActionFranchises)) return "nostalgia";
  if (video.cableLane) return video.cableLane;
  // Queue entries loaded from YouTube have no saved discovery metadata.
  if (!video.channelId) return undefined;
  return cableSources.find(source => source.id === video.channelId && (!source.title || source.title.test(video.title)))?.lane;
}

const coveragePatterns: readonly [string, RegExp][] = [
  ["CBS panel", /\b(ucl today|micah richards|jamie carragher|kate (?:abdo|scott)|thierry henry)\b/i],
  ["Champions League", /\b(champions league|ucl)\b/i],
  ["Premier League", /\b(premier league|epl)\b/i],
  ["La Liga", /\b(la\s?liga|laliga ea sports)\b/i],
  ["Bundesliga", /\bbundesliga\b/i],
  ["Serie A", /\bserie\s?a\b/i],
  ["International", /\b(fifa|world cup|nations league)\b/i],
  ["Other UEFA", /\b(europa league|conference league)\b/i]
];

export function footballCoverage(video: ProgrammeMetadata & { footballCoverage?: string; topic: string; description?: string }) {
  const { title, channelTitle, channelId, topic } = video;
  const competition = coveragePatterns.find(([, pattern]) => pattern.test(title))?.[0];
  const synopsis = video.description?.split(/\n\s*\n/)[0].slice(0, 220) ?? "";
  return competition ?? coveragePatterns.find(([name, pattern]) => name !== "CBS panel" && pattern.test(synopsis))?.[0] ?? video.footballCoverage ??
    coveragePatterns.find(([, pattern]) => pattern.test(channelTitle + " " + topic))?.[0] ??
    cableSources.find(source => source.id === channelId)?.football ?? "Other football";
}

export const cableSearches: readonly [TvLane, string, number][] = [
  ["science", "Science of Stupid National Geographic MythBusters short science of everyday experiments", 3650],
  ["technology", "Cleo Abram Huge If True invention engineering visual explanation episodes", 1200],
  ["history", "Imperial War Museums British Pathe Cold War World War documentary archives explained", 3650],
  ["nature", "National Geographic Nat Geo Wild BBC Earth wildlife documentary full episode", 1825],
  ["manufacturing", "How It's Made Science Channel factory manufacturing craftsmanship", 3650],
  ["talent", "America's Got Talent Britain's Got Talent best audition golden buzzer full performance", 3650],
  ["travel", "Lexie Limitless Bear Grylls cinematic travel documentary local culture adventure", 1825],
  ["food", "Gordon Ramsay at home everyday dinner cooking recipes food network", 1825],
  ["reality", "Shark Tank invention product demonstration The Repair Shop Antiques Roadshow appraisal", 3650],
  ["celebrity", "late night television cast games impressions Graham Norton Lilly Singh Conan funny clean classic interviews", 3650],
  ["comedy", "Saturday Night Live family friendly classic sketch clean ensemble comedy", 3650],
  ["nostalgia", "classic live action Disney Channel Nickelodeon childhood cast reunion story recap", 3650],
  ["commercials", "vintage TV commercials archive funny creative international television advertisements", 7300],
  ["gaming", "classic superhero video games retrospective Uncharted FIFA gameranx making of stories", 1825],
  ["film", "movie practical effects behind the scenes film storytelling breakdown", 1825]
];

export const cableVariety = new Set<TvLane>([...cableSearches.map(([lane]) => lane), "sports"]);

export function referenceSearch(titles: string[], cursor: number) {
  const formats = [
    { match: /behind the scenes|everything wrong with|cinemasins|movie breakdown/i, query: "film storytelling breakdown movie practical effects behind the scenes family viewing" },
    { match: /gta|games?|gameranx|playstation|uncharted|superhero/i, query: "video game storytelling making of classic licensed games retrospective" },
    { match: /golazo|carragher|football|champions league|laliga|serie a|match highlights/i, query: "European football tactical stories Tifo Football CBS Sports Golazo short analysis" },
    { match: /wwe|survivor series|wrestling/i, query: "WWE weekly highlights throwback technical wrestling stories" },
    { match: /peacock|trailers?|sneak peek|teasers?/i, query: "studio first look behind the scenes television show production cast games" },
    { match: /childhood|arrow|cartoon|nickelodeon|disney channel/i, query: "classic live action television story recap cast reunion childhood throwback" },
    { match: /mark rober|experiment|cleo abram|science|gadget/i, query: "visual engineering science experiments invention demos curious creators" },
    { match: /travel|bear grylls|lexie limitless|airports/i, query: "cinematic unusual travel local culture adventure documentary creators" }
  ].filter(({ match }) => titles.some(title => match.test(title)));
  return formats.length ? formats[cursor % formats.length].query : undefined;
}

export function sharedScreenBlocked(video: Pick<TvCandidate, "title" | "channelTitle" | "description">, mode: TvProfile["stationMode"]) {
  const headline = video.title + " " + video.channelTitle;
  const synopsis = video.description.trim().split(/\n\s*\n|\b(?:subscribe|follow us|check out our)\b/i)[0].slice(0, 500);
  const text = headline + " " + synopsis;
  if (/\b(?:racial slurs?|racist jokes?|racial stereotypes?|race bait|race war|white supremacy|race realism|hate speech|cancel culture|culture wars?|anti.woke|woke agenda|political rants?|red pill|manosphere|uncensored|adult humor|double entendres?|sex scenes?|sexual innuendo|striptease|hookups?|onlyfans|polyamory|cheating scandal|divorce rumors?|dating secrets?|celebrity gossip|wardrobe malfunction|kardashians?|kuwtk|love is blind|love island|too hot to handle|graphic war footage|war footage uncensored|combat gore|war is coming|ww[iI]{1,3} is coming|world war (?:3|iii|three) is coming|world war (?:3|iii|three) starts|nuclear (?:apocalypse|annihilation)|daredevil stunts?|dangerous pranks?|pranks? gone wrong|extreme challenge gone wrong|dying cities|civil war is coming)\b/i.test(text)) return true;
  if (/\b(?:get rich quick|forex signals?|money guru|passive income in \d+ days|make money fast)\b/i.test(text)) return true;
  if (mode === "tv" && /\b(?:personal finance|investment advice|stock picks|crypto(?:currency)? trading|financial freedom|passive income|millionaire mindset|make money online|side hustles?|day trading|preaching|sermons?|devotionals?|faith healing|testimony of faith|religious services?|bible study|scripture reading|quran recitation)\b/i.test(text)) return true;
  return false;
}

export function previewProgram(title: string) {
  const stem = title.split(/\s*[|:–—]\s*(?=(?:season\s+\d+\s+)?(?:official\s+)?(?:trailer|teaser|first look|sneak peek|preview|promo)\b)/i)[0];
  return normaliseTitle(stem.replace(/\b(?:(?:official|new|final|first|second)\s+)?(?:trailer|teaser|sneak peek|first look|preview|promo)(?:\s+\d+)?\b.*$/i, ""))
    .replace(/\s+20\d\d$/, "");
}
