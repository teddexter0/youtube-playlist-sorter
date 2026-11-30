import type { TvCandidate, TvProfile } from "./tv-profile";
import { lifeSkillsTopic } from "./station-rules";
import { normaliseTitle } from "./childhood";

// Search domains rotate independently of publisher names. Familiar creators are
// examples, never an allowlist for a whole subject.
export const practicalSearches = [
  "parenting child development everyday situations practical guide",
  "personal finance budgeting saving banking insurance practical explained",
  "personal hygiene grooming laundry practical guide",
  "first aid choking burns bleeding CPR Red Cross practical demonstration",
  "social etiquette manners hosting dining practical guide",
  "adulting renting moving out bills documents practical guide",
  "childhood development emotional regulation communication practical explained",
  "home repairs tools plumbing electrical safety beginner tutorial",
  "food safety leftovers storage cooking kitchen practical guide",
  "car maintenance roadside breakdown tyre change beginner guide",
  "digital safety scams privacy passwords practical guide",
  "conversation conflict boundaries friendship practical guide",
  "job interviews workplace etiquette salary negotiation practical guide",
  "travel airports packing transport safety practical guide",
  "cleaning stains laundry clothing care practical guide",
  "consumer rights contracts insurance claims practical guide",
  "swimming water safety emergency survival practical demonstration",
  "grief supporting a friend difficult conversations practical advice",
  "nutrition grocery shopping food labels practical explained",
  "sleep circadian rhythm everyday science explained",
  "critical thinking decisions cognitive biases practical explained",
  "how everyday things work surprising science TED Ed",
  "fitness posture stretching mobility practical guide",
  "time management studying learning memory practical techniques",
  "skin hair dental hygiene dermatologist dentist practical guide",
  "fire safety evacuation gas leak emergency preparedness guide",
  "sewing buttons repairing clothes practical beginner guide",
  "money fraud mobile money online shopping scams practical guide",
  "what to do if practical everyday situations locks tools waiting emergencies",
  "parents kids household chores age appropriate practical routines",
  "how everyday objects and materials work science short visual experiments",
  "practical hosting guests introductions phone etiquette examples"
];

export const cableDiscoverySearches = [
  "How Its Made factory manufacturing craftsmanship",
  "Top Gear car builds engineering inventions",
  "Shark Tank invention product demonstration pitch",
  "Americas Got Talent X Factor extraordinary audition performance",
  "National Geographic wildlife short documentary",
  "Bear Grylls outdoor adventure travel survival",
  "fashion luxury clothing craftsmanship how its made",
  "new technology gadgets hands on inventions demonstration",
  "basketball tennis rugby athletics latest highlights explained beginners",
  "travel unusual destinations local culture adventure",
  "science engineering spectacular experiment demonstration",
  "movie practical effects stunt behind the scenes",
  "car restoration supercar electric car build experiment",
  "architecture extraordinary homes restoration tour",
  "music dance live talent performance",
  "art restoration craftsmanship creative process",
  "space discoveries visual documentary",
  "street food cooking around the world",
  "chess brilliant games explained",
  "video game design making of games",
  "classic live action television cast reunion behind the scenes",
  "archive vintage television commercials design and storytelling",
  "World War Cold War history oral history documentary archives",
  "late night cast games celebrity impressions comedy",
  "family cooking show quick dinner recipes",
  "travel documentary filmmaking local culture unexpected destinations"
];

export function mixTopic(video: TvCandidate, profile: TvProfile, lane: string): string {
  if (profile.stationMode === "lifeskills") return lifeSkillsTopic(video);
  if (profile.stationMode === "childhood") {
    const title = ` ${normaliseTitle(video.title)} `;
    return "childhood:" + (profile.franchises.find(name => title.includes(` ${normaliseTitle(name)} `)) ?? "other");
  }
  if (profile.stationMode === "popculture") {
    const title = video.title.toLowerCase();
    for (const [name, pattern] of [
      ["craft", /craft|made|sew|atelier|design|couture/], ["style", /fashion|outfit|style|wardrobe|runway|looks/],
      ["awards", /award|oscar|emmy|grammy|gala/], ["music", /music|album|singer|concert|song/],
      ["career", /career|retrospective|timeline|looks back/], ["cast", /cast|reunion|roundtable/],
      ["film", /film|movie|cinema|behind the scenes/], ["interview", /interview|conversation/]
    ] as [string, RegExp][]) if (pattern.test(title)) return "pop:" + name;
    return "pop:news";
  }
  if (lane === "sports") {
    const text = `${video.title} ${video.channelTitle} ${video.topic}`;
    for (const [sport, pattern] of [
      ["basketball", /basketball|\bnba\b|\bwnba\b/i], ["wrestling", /wrestling|\bwwe\b/i],
      ["tennis", /tennis|wimbledon|\batp\b|\bwta\b/i], ["rugby", /rugby|sevens/i],
      ["athletics", /athletics|track and field|sprint/i], ["cricket", /cricket/i],
      ["golf", /golf|\bpga\b/i], ["baseball", /baseball|\bmlb\b/i],
      ["american-football", /\bnfl\b|super bowl|american football/i], ["swimming", /swimming/i]
    ] as [string, RegExp][]) if (pattern.test(text)) return `sports:${sport}`;
  }
  if (lane === "technology" && /\b(cars?|automotive|top gear|cybertruck|supercars?)\b/i.test(video.title)) return "automotive";
  if (/how it.s made|factory|manufacturing|production line/i.test(video.title)) return "manufacturing";
  return lane;
}

const stopWords = new Set('this that with from your what when where which about into their they them have has how why the and for you are was were who will can our its explained official latest new video full best'.split(' '));
export function tasteKeywords(titles: string[]) {
  return new Set(titles.flatMap(title => title.toLowerCase().match(/[a-z0-9]{4,}/g) ?? []).filter(word => !stopWords.has(word)));
}

export function tasteAffinity(video: TvCandidate, likedTitles: string[] | ReadonlySet<string>) {
  const tokens = Array.isArray(likedTitles) ? tasteKeywords(likedTitles) : likedTitles;
  const candidate = new Set((`${video.title} ${video.channelTitle} ${video.topic}`).toLowerCase().match(/[a-z0-9]{4,}/g) ?? []);
  const matches = [...candidate].filter(word => tokens.has(word)).length;
  return Math.min(0.15, matches * 0.035);
}

// Ranking sees representatives of every topic before further videos from the
// largest sources. Otherwise a 120-video AI window can erase whole interests.
export function diverseRankingWindow(videos: TvCandidate[], profile: TvProfile, category: (v: TvCandidate) => string, limit = 120) {
  const groups = new Map<string, TvCandidate[]>();
  for (const video of videos) {
    const topic = mixTopic(video, profile, category(video));
    groups.set(topic, [...(groups.get(topic) ?? []), video]);
  }
  const result: TvCandidate[] = [];
  for (let round = 0; result.length < limit; round++) {
    let added = false;
    for (const group of groups.values()) if (group[round] && result.length < limit) { result.push(group[round]); added = true; }
    if (!added) break;
  }
  return result;
}
