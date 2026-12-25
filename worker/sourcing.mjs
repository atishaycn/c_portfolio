import { timingSafeEqual } from "node:crypto";

export const feeds = ["craigslist/ggg", "craigslist/jjj", "linkedin", "upwork", "reddit"];
const labels = { craigslist:"Craigslist", linkedin:"LinkedIn", upwork:"Upwork", reddit:"Reddit" };
const paths = {
	craigslist: /^https:\/\/(?:www|sfbay)\.craigslist\.org\/(?:view|sfc)\//i,
	linkedin: /^https:\/\/(?:www\.)?linkedin\.com\/jobs\/view\//i,
	upwork: /^https:\/\/(?:www\.)?upwork\.com\/(?:jobs|freelance-jobs\/apply)\//i,
	reddit: /^https:\/\/www\.reddit\.com\/r\/\w+\/comments\/[a-z0-9]{5,10}\/$/i,
};
const DAY = 86400000;
const MAX_AGE = 14 * DAY;
const REDDIT_MAX_AGE = 45 * DAY;
const any = (...parts) => new RegExp(parts.join("|"), "gi");

// Places. An outside place is removed before looking for SF, so "South San Francisco" never counts as SF.
const outsidePlaces = any(
	String.raw`\b(?:(?:south|(?<!['’])s\.?|(?<=^|[\n,:(] ?|\b(?:in|at|near) )so\.) ?san francisco|(?:south|(?<=^|[\n,:(] ?|\b(?:in|at|near) )so\.) ?s\.?f|ssf|muir woods|stinson beach|point reyes|oakland|emeryville|alameda|piedmont|berkeley|albany|el cerrito|richmond, ca|walnut creek|concord|pleasant hill|lafayette(?! park)|orinda|moraga|danville|san ramon|dublin, ca|pleasanton|livermore|hayward|castro valley|san leandro|fremont|newark, ca|union city|milpitas|san jose|santa clara|sunnyvale|cupertino|campbell, ca|los gatos|saratoga|mountain view|los altos|palo alto|menlo park|atherton|redwood city|san carlos|belmont|foster city|san mateo|burlingame|millbrae|san bruno|daly city|colma|brisbane, ca|pacifica|half moon bay|marin county|sausalito|tiburon|mill valley|corte madera|larkspur|san rafael|novato|petaluma|santa rosa|sonoma|napa|healdsburg|bodega bay|vallejo|benicia|fairfield|vacaville|sacramento|santa cruz|monterey(?! bl)|carmel|salinas|gilroy|morgan hill|lake tahoe|stockton|modesto|los angeles|san diego|las vegas|new york|seattle|portland)\b`,
	String.raw`\b(?:east bay|south bay|north bay|the peninsula)\b`,
	String.raw`\b94[02-9]\d\d\b|\b95\d{3}\b`,
);
const region = /\b(?:greater )?(?:san francisco|sf)[- ]bay(?: area)?\b|\bsan francisco area\b|\b(?:sf )?bay area\b/gi;
const sfName = /\bsan francisco\b|\bs\.?f\b/i;
// "1200 sf" is a floor area. "Jan 10 SF", "2027 SF", "$400 SF" and "94103 SF" are the city.
const squareFeet = /(?<![\d,$])(?!20[23]\d\b|941\d\d\b)\d[\d,]{2,} ?s\.?f\b/gi;
// "Fremont St" and "Sacramento Street" are San Francisco addresses, not cities.
const streets = new RegExp("(?:" + outsidePlaces.source + String.raw`) (?:st|street|ave|avenue|blvd|boulevard|way)\b`, "gi");
const sfNearby = new RegExp(String.raw`\b(?:(?:north|south|east|west) of|outside(?: of)?|(?:minutes?|mins?|miles?|hours?)(?: \w+){0,2}? (?:of|from)) (?:${sfName.source})`, "gi");
const pastWedding = /\b(?:got|were) married (?:at|in) [^.!?\n]*/gi;
const sfCityHall = /\b(?:san francisco|s\.?f\.?)(?:['’]s)? city hall\b/i;
const sfPlace = /\b(?:soma|mission district|noe valley|pacific heights|castro district|hayes valley|baker beach|golden gate park|crissy field|mission dolores|dolores park|mission bay|alamo square|palace of fine arts|fort mason|lands end|sutro baths|ocean beach|north beach|nob hill|russian hill|potrero hill|bernal heights|cole valley|haight|dogpatch|embarcadero|ferry building|union square|twin peaks|the presidio|presidio|marina district|cow hollow|japantown|moscone|treasure island|financial district|fidi)\b|\b941\d\d\b/i;
const sfPlaceCased = /\b[Tt]he Mission\b(?! San\b)|\b(?:[Tt]he|SF) (?:Marina|Castro|Richmond|Sunset)\b/;
const cityHall = /\bcity hall\b/i;
// Where people come from is not where the shoot is.
const origin = String.raw`\b(?:from|live in|lives in|living in|based (?:in|out of)|visiting from|residents? of|moved to) (?:the )?`;
const originOf = ({ source }) => new RegExp(origin + `(?:${source})(?:(?:,| and| or| &)+ (?:the )?(?:${source}))*`, "gi");
const outsideOrigin = originOf(outsidePlaces);
const outsideOffice = new RegExp(String.raw`\b(?:headquartered|(?:main office|headquarters|hq) is) in (?:${outsidePlaces.source})`, "gi");
const sfOrigin = originOf(sfName);
const outsideBased = new RegExp("(?:" + outsidePlaces.source + String.raw`)[- ]based\b`, "gi");
const sfBased = /\b(?:san francisco|sf)[- ]based\b/gi;
const has = (pattern, text) => text.search(pattern) >= 0;
const located = text => {
	const outside = has(outsidePlaces, text);
	const rest = text.replace(outsidePlaces, " ");
	// Other cities have a City Hall too, so it counts only when no other city is named.
	const sf = has(sfName, rest) || has(sfPlace, rest) || has(sfPlaceCased, rest) || (!outside && has(cityHall, rest));
	return { sf, outside };
};

const venue = /\b(?:in|at|near|around|location|venue|address|where)\b:?[^.!?\n]{0,30}/gi;

/** Where the shoot is: "sf", "outside" or "unclear". When a text names both, the title decides, then "in" and "at" phrases. */
export function shootPlace(title, body = "") {
	const strip = text => String(text || "").replace(squareFeet, " ").replace(pastWedding, " ").replace(streets, " ").replace(sfNearby, " ").replace(region, " ").replace(outsideBased, " ").replace(sfBased, " ")
		.replace(outsideOffice, " ").replace(outsideOrigin, " ").replace(sfOrigin, " ");
	const all = strip(title + "\n" + body);
	for (const text of [strip(title), all, (all.match(venue) || []).join("\n")]) {
		const { sf, outside } = located(text);
		if (sf !== outside) return sf ? "sf" : "outside";
		if (sfCityHall.test(text)) return "sf";
	}
	return "unclear";
}

const personal = /\b(?:portrait|headshot|family|proposal|maternity|newborn|baby shower|bridal shower|engagement|graduation|dating|couple|elopement|wedding|anniversary)s?\b/i;
const event = /\b(?:event|conference|gala|concert|party|parties|reception|ceremony|birthday|meetup|reunion|convention|summit|festival|celebration|expo|performance|launch|fundraiser|mixer|happy hour|workshop)(?:s|es)?\b/i;
const commercial = /\b(?:brand(?:ing)?|product|corporate|company|business|team|office|commercial|lookbook|campaign|restaurant|editorial)s?\b/i;
const subjectOf = text => (text.match(personal) || text.match(event) || text.match(commercial))?.[0];
const photoTitle = /\b(?:photo(?:s|shoots?|graphers?|graphy)?|headshots?|portraits?|pictures?|pics|shooters?)\b/i;
const wantsPhotographer = /\b(?:need(?:ed|ing|s)?|look(?:ing)? for|seeking|hir(?:e|ing)|iso|in search of|want(?:ed|ing|s)?|recommend(?:ations?)?)\b[^.!?\n]{0,50}\bphotographers?\b|\bphotographers?\b[^.!?\n]{0,20}\b(?:need(?:ed)?|wanted)\b/i;
const titleOut = [
	[/\bphoto ?booths?\b/i, "photo booth"],
	[/\b(?:senior|sr\.?|lead|staff|chief|associate|in-house) (?:(?!portraits?|photos?)\w+ )?photographer\b|\bphotograph(?:y|er) (?:manager|director)\b|\bphoto (?:manager|director|editor|researcher)\b|\b(?:office|studio|store|account) manager\b|\bassistant\b/i, "staff role"],
	[/\bretouch\w*|\bphoto edit(?:or|ing)\b/i, "editing"],
	[/\breal[- ]?estate\b|\bpropert(?:y|ies)\b|\blistings?\b/i, "real estate"],
	[/\bphotographers? (?:for hire|available|here)\b|\bavailable for\b|\bbook (?:me|now)\b|\bhire me\b|\bbooking now\b|\bi(?:['’]m| am) (?:a|an)\b/i, "photographer advertising"],
];
const textOut = [
	[/\bunpaid\b|\bpro bono\b|\bno budget\b(?=\s*(?:but|for|so|sorry|[.!)]|$))|\b(?:can(?:no|['’])t|unable to) pay\b(?! (?:more|over|above|much|a lot|extra|\$|until))|\bgreat exposure\b(?! in)|\bnot a paid\b|\bno pay\b|\bnot paid\b|\bno compensation\b|\btfp\b|\btfcd\b|\btrade for\b|\bfor exposure\b|\bin exchange for (?:photos?|images?|credit|prints?)\b|\bvolunteer (?:photographers?|position|opportunity|basis|role|gig)\b|\b(?:seeking|looking for|need(?:ed)?|want(?:ed)?) (?:a |some )?volunteers?\b|\bvolunteers? (?:needed|wanted)\b|\bon a volunteer\b/i, "unpaid"],
	[/\bfull[- ]time\b|\bsalaried\b|\bw-?2\b|\b401\(?k\)?/i, "staff role"],
	[/\bphotographer for hire\b|\bheadshot services\b|\bbook me\b|\bhire me\b|\bbooking now\b|\b(?:my|our) (?:photography (?:services|business|packages)|rates start)\b|\bpackages (?:start|begin) (?:at|from) \$|\bi offer\b|\bi(?:['’]m| am) offering\b/i, "photographer advertising"],
	[/\breal[- ]?estate photo\w*|\b(?:property|listing) photo\w*/i, "real estate"],
	[/\b(?:models?|muses?) (?:wanted|needed)\b|\b(?:seeking|looking for|need) (?:\w+ ){0,3}models?\b|\bcasting call\b|\b(?:beginners?|amateurs?) (?:welcome|friendly)\b|\bno (?:modell?ing )?exp(?:erience)?\.? (?:is )?(?:needed|required|necessary)\b|\b(?:guys|girls|gals|women|men|males?|females?|faces|people|participants|subjects|couples) (?:wanted|needed)\b|\bnew faces\b/i, "model call"],
	[/\balready hired\b|\bposition (?:is |has been )?filled\b|\[ ?(?:found|filled|hired|closed) ?\]|\bedit:? found\b|\bno longer (?:needed|looking)\b|(?<!n['’]t |\b(?:not|never|yet|who|who has|anyone|you|once|after|if we|if i) )\b(?:found (?:a |our |my )?|(?:hired|booked) (?:a |our |my ))photographer\b(?![^]{0,100}\b(?:but|need|cancel\w*|flak\w*|fell through|backed out|bailed|emergency|sick|no longer|unfortunately)\b)|\bapplications closed\b/i, "filled"],
	[/\bremote only\b/i, "remote"],
];
const selfAd = /\b(?:i(?:['’]m| am)|we(?:['’]re| are)) (?:(?!looking|seeking|searching|hiring|needing|wanting|trying|for|to|in need)[\w-]+,? ){0,6}photographers?\b/i;
const secondShooter = /\bsecond (?:shooter|photographer)\b/i;

const pacific = new Intl.DateTimeFormat("sv-SE", { timeZone: "America/Los_Angeles" });
const clean = s => String(s || "").replace(/\s+/g, " ").trim();
const redact = s => s.replace(/https?:\/\/\S+|\S+@\S+|@\w+|\bu\/[\w-]+|(?:\+?\d[\s().-]*){10,}/gi, "").trim();
const budgetIn = text => clean(text).match(/\$\d[\d,]*(?:\.\d+)?(?:\s*[-–]\s*\$?\d[\d,]*)?(?:\s*(?:\/|per )\s*(?:hour|hr|day|shoot))?/i)?.[0] || "";

function shootDate(text) {
	const iso = text.match(/\b20\d\d-\d\d-\d\d\b/)?.[0];
	const written = text.match(/\b(?:Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)[a-z]*\.? \d{1,2}(?:st|nd|rd|th)?,? 20\d\d\b/i)?.[0];
	const date = iso || written?.replace(/(\d)(st|nd|rd|th)/i, "$1");
	if (!date) return "";
	const ms = Date.parse(date + (iso ? "T12:00:00Z" : " 12:00 UTC"));
	// Date.parse turns February 30 into March 2.
	return Number.isFinite(ms) && new Date(ms).getUTCDate() === Number(iso ? iso.slice(8) : date.match(/ (\d{1,2})/)[1]) ? pacific.format(ms) : "";
}

/** Why a listing is not a client hiring a photographer, or undefined. Works on a title alone, before the body is read. */
export function screen(lead, now = Date.now()) {
	if (!Number.isFinite(lead.posted) || lead.posted > now || now - lead.posted > MAX_AGE) return "too old or undated";
	const title = clean(lead.title).split(" - Freelance Job in ")[0];
	const text = title + "\n" + String(lead.text || "");
	if (!title || (!photoTitle.test(title) && !personal.test(title) && !event.test(title))) return "not a photography request";
	const hiring = wantsPhotographer.test(title);
	for (const [pattern, reason] of titleOut) if (pattern.test(title) && !(hiring && reason === "photo booth")) return reason;
	if (/\bmodels?\b/i.test(title) && !hiring) return "model call";
	for (const [pattern, reason] of textOut) if (pattern.test(text)) return reason;
	if (selfAd.test(text) && !secondShooter.test(text)) return "photographer advertising";
	return undefined;
}

// Only structured fields leave the collector. Do not send raw post bodies or contact info.
export function candidate(lead, now = Date.now()) {
	if (lead?.source === "reddit" || !Object.hasOwn(paths, lead?.source) || !paths[lead.source].test(lead.url) || screen(lead, now)) return null;
	const title = clean(lead.title).split(" - Freelance Job in ")[0];
	const body = String(lead.text || "").slice(0, 6000);
	const text = title + "\n" + body;
	const subject = subjectOf(text);
	if (!subject || (!photoTitle.test(title) && !wantsPhotographer.test(body))) return null;
	const listed = lead.source === "craigslist" ? lead.url.match(/\/d\/([a-z-]+)/i)?.[1] || "" : "";
	const listedCity = listed.startsWith("san-francisco-") ? "San Francisco" :
		listed.replace(/-/g, " ").match(new RegExp("^(?:" + outsidePlaces.source + ")", "i"))?.[0] || "";
	let place = shootPlace(title, body);
	// The city the poster chose for the listing settles it only when the post does not.
	if (place === "unclear") place = shootPlace(listedCity);
	if (place !== "sf") return null;
	if (lead.source === "linkedin" && !/\b(?:freelance|contract|one.off|gig)\b/i.test(text)) return null;
	const end = shootDate(title) || shootDate(body.match(/\b(?:shoot|event|ceremony|session|wedding)(?: date| on| is)?[: ]+.{0,28}/i)?.[0] ?? "");
	if (end && end < pacific.format(now)) return null;
	const budget = budgetIn(lead.pay || text).slice(0, 45);
	const duration = text.match(/\b\d{1,2}(?:\.\d)?(?:\s*[-–]\s*\d{1,2})?\s*(?:hours?|hrs?)\b/i)?.[0];
	const summary = ["San Francisco", subject, duration].filter(Boolean).join(" · ");
	const safeTitle = redact(title).slice(0, 100);
	if (!safeTitle || lead.url.length > 1800) return null;
	return { sf: true, source: lead.source, title: safeTitle, url: lead.url, budget, end,
		age: "Posted " + pacific.format(lead.posted), notes: summary + ". Confirm availability and terms in the original post." };
}

// One thread reported by the web search. Its text is untrusted, so every field is checked, cut and redacted.
const wantsPhotos = /\b(?:photo\w*|pictures|pics|portraits?|headshots?|shooters?)\b/i;
// Reddit numbers its threads in order, so the id dates a thread when the search shows no date. Measured on 7 threads
// from 2026-10-30 to 2026-12-22: right to within a day. Measure again if the dates drift.
const ID_MARK = { id:parseInt("1yr3adz", 36), at:Date.parse("2026-12-22T12:00:00Z"), perDay:1395094 };
const datedById = (id, now) => {
	const at = ID_MARK.at + (parseInt(id, 36) - ID_MARK.id) / ID_MARK.perDay * DAY;
	// An id far past today was invented by the search. A few days past is drift of the mark.
	return at > now + 30 * DAY ? NaN : Math.min(now, at);
};
export function redditLink(url) {
	const link = String(url || "").match(/^https:\/\/(?:www\.|old\.)?reddit\.com\/r\/(\w{2,30})\/comments\/([a-z0-9]{5,10})(?:[/?#]|$)/i);
	return link && { subreddit:link[1], id:link[2].toLowerCase() };
}
const sfSubreddits = /^(?:sanfrancisco|asksf|sanfranciscoweddings)$/i;
export function redditCandidate(post, now = Date.now()) {
	const link = redditLink(post?.url);
	const shown = Date.parse(/^\d{4}-\d\d-\d\d$/.test(post?.posted) ? post.posted + "T12:00:00Z" : "");
	const posted = link && !Number.isFinite(shown) ? datedById(link.id, now) : shown;
	if (!link || !["open", "unclear"].includes(post.status) || !Number.isFinite(posted) ||
		posted > now + DAY || now - posted > REDDIT_MAX_AGE) return null;
	const title = redact(clean(post.title)).slice(0, 100);
	const details = redact(clean(post.summary)).slice(0, 220);
	const text = [post.location, post.kind, details].map(clean).join("\n");
	// Thread titles are loose ("City Hall wedding recs"), so the title or the summary must ask for photos.
	if (!title || !wantsPhotos.test(title + " " + details) || /\bpassport\b|\b(?:places|spots) to\b/i.test(title) || screen({ title: title + " photographer needed", text, posted: now }, now)) return null;
	const place = shootPlace(clean(post.location)) === "unclear" ? shootPlace(title, text) : shootPlace(clean(post.location));
	if (place === "outside" || (place === "unclear" && !sfSubreddits.test(link.subreddit))) return null;
	const end = /^\d{4}-\d\d-\d\d$/.test(post.shoot_date) ? shootDate(post.shoot_date) : "";
	if (end && end < pacific.format(now)) return null;
	return { sf: true, source: "reddit", title, url: "https://www.reddit.com/r/" + link.subreddit + "/comments/" + link.id + "/",
		budget: budgetIn(post.budget).slice(0, 45), end, age: "Posted " + (Number.isFinite(shown) ? post.posted : "~" + pacific.format(posted)),
		notes: [details, place === "unclear" && "Confirm location.",
			"Found by web search. Check the thread is still open before replying."].filter(Boolean).join(" ") };
}

export async function recordInquiry(env, inquiry, receipt) {
	const place = shootPlace(inquiry.location);
	if (!receipt?.id || place === "outside") return;
	const date = shootDate(inquiry.date);
	// A past date is a typing slip. Saved as the shoot date, it would hide the inquiry under Archived.
	const past = date && date < pacific.format(Date.now());
	const received = new Date().toLocaleString("en-US", { timeZone:"America/Los_Angeles", dateStyle:"medium", timeStyle:"short" });
	const fields = {
		label:"Booking form", title:(inquiry.projectType || "Photography") + " inquiry", end:past ? "" : date,
		notes:[(place === "sf" ? "SF booking" : "Booking") + " request received " + received + " PT.",
			place === "unclear" && "Confirm location.", past && "Confirm date.",
			"See the inquiry email for details."].filter(Boolean).join(" "),
	};
	const response = await store(env, { items:[{ key:"inquiry/" + receipt.id, fields }] });
	if (!response.ok) throw Error("Unable to save booking");
}

function store(env, batch) {
	return env.POSTINGS.getByName("san-francisco").fetch("https://internal/import", {
		method:"POST", body:JSON.stringify(batch),
	});
}

export async function receiveScan(request, env, normalize) {
	const fail = status => new Response(null, { status, headers: { "Cache-Control":"no-store" } });
	if (request.method !== "POST") return fail(405);
	const token = env.POSTINGS_IMPORT_TOKEN;
	const provided = Buffer.from(request.headers.get("Authorization") || "");
	const expected = Buffer.from("Bearer " + token);
	if (!token || provided.length !== expected.length || !timingSafeEqual(provided, expected)) return fail(401);
	if (Number(request.headers.get("Content-Length")) > 256000) return fail(413);
	try {
		const { items, failed, scanned } = await request.json();
		if (!Array.isArray(items) || items.length > 50 || !Number.isSafeInteger(scanned) || scanned < items.length ||
			!Array.isArray(failed) || failed.some(f => !feeds.includes(f))) return fail(400);
		const batch = items.map(item => {
			if (!Object.hasOwn(paths, item?.source) || !paths[item.source].test(item.url)) throw new TypeError();
			const result = normalize(item);
			result.fields.label = labels[item.source];
			return result;
		});
		return await store(env, { items:batch, scan:{ at:new Date().toISOString(), scanned, failed } });
	} catch (error) {
		return fail(error.statusCode === 400 || error instanceof SyntaxError || error instanceof TypeError ? 400 : 503);
	}
}
