import { timingSafeEqual } from "node:crypto";

export const feeds = ["craigslist/ggg", "craigslist/jjj", "linkedin", "upwork"];
const paths = {
	craigslist: /^https:\/\/(?:www|sfbay)\.craigslist\.org\/(?:view|sfc)\//i,
	linkedin: /^https:\/\/(?:www\.)?linkedin\.com\/jobs\/view\//i,
	upwork: /^https:\/\/(?:www\.)?upwork\.com\/(?:jobs|freelance-jobs\/apply)\//i,
};
const DAY = 86400000;
const sf = /\b(?:san francisco|sf|s\.f|mission district|noe valley|pacific heights|castro district|hayes valley|baker beach|sf city hall|golden gate park|crissy field|mission dolores|alamo square|palace of fine arts|fort mason|ocean beach sf)\b/i;
const outside = /\b(?:south san francisco|oakland|east bay|south bay|berkeley|san jose|milpitas|san mateo|redwood city|palo alto|santa clara|daly city|marin county|sausalito|bodega bay|fremont|pacifica|mountain view)\b/i;
export const inCity = text => !outside.test(text) && sf.test(text.replace(/\b(?:greater )?(?:san francisco|sf) (?:bay )?area\b/gi, ""));
const personal = /\b(?:portrait|headshot|family|proposal|maternity|engagement|graduation|dating|couple|elopement|wedding)s?\b/i;
const event = /\b(?:event|conference|gala|concert|party|parties|reception|ceremony|birthday|meetup|reunion|convention|summit|festival|celebration|expo|performance)s?\b/i;
const excluded = /\b(?:unpaid|no pay|no compensation|volunteers?|tfp|staff photographer|full[- ]time|photographer for hire|booking now|offering|headshot services|photo editor|retouch\w*|photo booth|real estate|already hired|position filled|found (?:a |our )?photographer|applications closed|remote only|models? (?:wanted|needed))\b/i;
const pacific = new Intl.DateTimeFormat("sv-SE", { timeZone: "America/Los_Angeles" });
const clean = s => String(s || "").replace(/\s+/g, " ").trim();
const redact = s => s.replace(/https?:\/\/\S+|\S+@\S+|@\w+|(?:\+?\d[\s().-]*){10,}/gi, "").trim();

function shootDate(text) {
	const iso = text.match(/\b20\d\d-\d\d-\d\d\b/)?.[0];
	const written = text.match(/\b(?:Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)[a-z]*\.? \d{1,2}(?:st|nd|rd|th)?,? 20\d\d\b/i)?.[0];
	const date = iso || written?.replace(/(\d)(st|nd|rd|th)/i, "$1");
	if (!date) return "";
	const ms = Date.parse(date + (iso ? "T12:00:00Z" : " 12:00 UTC"));
	return Number.isFinite(ms) ? pacific.format(ms) : "";
}

// Only structured fields leave the collector. Do not send raw post bodies or contact info.
export function candidate(lead, now = Date.now()) {
	if (!Object.hasOwn(paths, lead?.source) || !paths[lead.source].test(lead.url) ||
		!Number.isFinite(lead.posted) || lead.posted > now || now - lead.posted > 3 * DAY) return null;
	const title = clean(lead.title).split(" - Freelance Job in ")[0];
	const body = clean(lead.text).slice(0, 6000);
	const text = title + " " + body;
	if (!title || !/\b(?:photo(?:s|shoot|grapher|graphers|graphy)?|headshots?|portraits?)\b/i.test(title) ||
		excluded.test(text) || (!personal.test(text) && !event.test(text))) return null;
	const slug = lead.source === "craigslist" && lead.url.includes("/d/san-francisco-") ? " San Francisco" : "";
	if (!inCity(text + slug)) return null;
	if (lead.source === "linkedin" && !/\b(?:freelance|contract|one.off|gig)\b/i.test(text)) return null;
	const end = shootDate(title) || shootDate(body.match(/\b(?:shoot|event|ceremony|session|wedding)(?: date| on| is)?[: ]+.{0,28}/i)?.[0] ?? "");
	if (end && end < pacific.format(now)) return null;
	const budget = clean(lead.pay || text).match(/\$\d[\d,]*(?:\.\d+)?(?:\s*[-–]\s*\$?\d[\d,]*)?(?:\s*(?:\/|per )\s*(?:hour|hr|day|shoot))?/i)?.[0] || "";
	const duration = text.match(/\b\d{1,2}(?:\.\d)?(?:\s*[-–]\s*\d{1,2})?\s*(?:hours?|hrs?)\b/i)?.[0];
	const subject = text.match(personal)?.[0] || text.match(event)[0];
	const summary = ["San Francisco", subject, duration].filter(Boolean).join(" · ");
	const safeTitle = redact(title).slice(0, 100);
	if (!safeTitle || lead.url.length > 1800) return null;
	return { sf: true, source: lead.source, title: safeTitle, url: lead.url, budget, end,
		age: "Posted " + pacific.format(lead.posted), notes: summary + ". Confirm availability and terms in the original post." };
}

export async function recordInquiry(env, inquiry, receipt) {
	if (!receipt?.id || !inCity(inquiry.location)) return;
	const end = shootDate(inquiry.date);
	if (end && end < pacific.format(Date.now())) return;
	const received = new Date().toLocaleString("en-US", { timeZone:"America/Los_Angeles", dateStyle:"medium", timeStyle:"short" });
	const fields = {
		label:"Booking form", title:(inquiry.projectType || "Photography") + " inquiry", end,
		notes:"SF booking request received " + received + " PT. See the inquiry email for details.",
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
			result.fields.label = { craigslist:"Craigslist", linkedin:"LinkedIn", upwork:"Upwork" }[item.source];
			return result;
		});
		return await store(env, { items:batch, scan:{ at:new Date().toISOString(), scanned, failed } });
	} catch (error) {
		return fail(error.statusCode === 400 || error instanceof SyntaxError || error instanceof TypeError ? 400 : 503);
	}
}
