import { receiveScan } from "./sourcing.mjs";
import auth from "../api/_lib/auth.js";
import { page } from "./postings-page.mjs";

const privateHeaders = {
	"Cache-Control": "private, no-store, no-transform",
	"Referrer-Policy": "no-referrer",
	"X-Content-Type-Options": "nosniff",
	"X-Frame-Options": "DENY",
	"X-Robots-Tag": "noindex, nofollow",
	"Content-Security-Policy": "default-src 'self'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'; object-src 'none'",
};
const fail = (status, error) => Response.json({ error }, { status, headers: privateHeaders });
const invalid = (message) => { throw Object.assign(new Error(message), { statusCode: 400 }); };
const today = () => new Intl.DateTimeFormat("sv-SE", { timeZone: "America/Los_Angeles" }).format(new Date());
const states = ["Inbox", "Saved", "Contacted", "Booked", "Archived"];

function normalize(input) {
	if (!input || typeof input !== "object" || input.sf !== true) invalid("Confirm the shoot is in San Francisco.");
	const fields = {};
	for (const [name, limit] of Object.entries({ url: 2000, title: 100, notes: 650, budget: 45, end: 10, when: 60, age: 50 })) {
		const value = input[name] ?? "";
		if (typeof value !== "string" || value.length > limit) invalid("Invalid " + name);
		fields[name] = value.trim();
	}
	if (!fields.title) invalid("Enter a shoot title.");
	const { end } = fields;
	if (end && (!/^\d{4}-\d\d-\d\d$/.test(end) || !Number.isFinite(Date.parse(end)) ||
		new Date(end).toISOString().slice(0, 10) !== end)) invalid("Invalid date.");
	if (!URL.canParse(fields.url)) invalid("Enter a valid link.");
	const url = new URL(fields.url);
	if (url.protocol !== "https:" || url.username || url.password) invalid("Use an HTTPS link without credentials.");
	const host = url.hostname.replace(/^(www|old|m)\./, "");
	const reddit = host === "reddit.com" && url.pathname.match(/\/comments\/([a-z0-9]+)/i);
	const craigslist = /(^|\.)craigslist\.org$/.test(host);
	const clId = craigslist && url.pathname.match(/\/(\d+)\.html$/);
	fields.label = host === "reddit.com" || host === "redd.it" ? "Reddit" :
		craigslist ? "Craigslist" : host === "facebook.com" ? "Facebook" : host;
	url.hash = "";
	for (const key of [...url.searchParams.keys()]) {
		if (/^(utm_|fbclid$|gclid$|ref$|share$)/i.test(key)) url.searchParams.delete(key);
	}
	url.searchParams.sort();
	const key = reddit ? "reddit/" + reddit[1] : host === "redd.it" ? "reddit" + url.pathname :
		clId ? "craigslist/" + clId[1] : host + url.pathname.replace(/\/$/, "") + url.search;
	return { fields, key };
}

export async function servePostings(request, env) {
	const url = new URL(request.url);
	if (url.pathname === "/api/postings/import") return receiveScan(request, env, normalize);
	const html = url.pathname === "/admin/postings";
	try {
		const session = auth.requireSession({ method: request.method, headers: Object.fromEntries(request.headers) });
		if (html) {
			if (request.method !== "GET") return fail(405, "Method not allowed");
			return new Response(page, { headers: { ...privateHeaders, "Content-Type": "text/html; charset=utf-8" } });
		}
		const write = request.method === "POST";
		if (!write && request.method !== "GET") return fail(405, "Method not allowed");
		let action;
		if (write) {
			if (request.headers.get("Origin") !== url.origin) return fail(403, "Invalid origin");
			if (!request.headers.get("Content-Type")?.startsWith("application/json")) return fail(415, "Expected JSON");
			if (Number(request.headers.get("Content-Length")) > 24000) return fail(413, "Posting too large");
			const raw = await request.text();
			if (raw.length > 24000) return fail(413, "Posting too large");
			let body;
			try { body = JSON.parse(raw); } catch { return fail(400, "Invalid JSON"); }
			const { id, version, status } = body || {};
			if (id !== undefined && (!Number.isSafeInteger(id) || id < 1 || !Number.isSafeInteger(version))) invalid("Invalid revision.");
			if (status !== undefined) {
				if (!id || !states.includes(status)) invalid("Invalid status.");
				action = { id, version, status };
			} else {
				action = { id, version, ...normalize(body) };
			}
		}
		const board = env.POSTINGS.getByName("san-francisco");
		const result = await board.fetch("https://internal/board", write ? { method: "POST", body: JSON.stringify(action) } : {});
		const payload = await result.json();
		return Response.json({ ...payload, csrf: session.csrf }, { status: result.status, headers: privateHeaders });
	} catch (error) {
		if (html && error.statusCode === 401) {
			return new Response(null, { status: 302, headers: { ...privateHeaders, Location: "/admin.html" } });
		}
		if ([400, 401, 403].includes(error.statusCode)) return fail(error.statusCode, error.message);
		return fail(503, "Postings unavailable. Reload to check before trying again.");
	}
}

// One private SQLite-backed Durable Object. No network awaits between checking and writing a revision.
export class PostingBoard {
	constructor(ctx) {
		this.sql = ctx.storage.sql;
		this.sql.exec("CREATE TABLE IF NOT EXISTS scan_status (id INTEGER PRIMARY KEY, details TEXT NOT NULL)");
		this.sql.exec("CREATE TABLE IF NOT EXISTS postings (id INTEGER PRIMARY KEY, source TEXT UNIQUE, version INTEGER DEFAULT 1, status TEXT DEFAULT 'Inbox', details TEXT NOT NULL)");
	}

	async fetch(request) {
		if (new URL(request.url).pathname === "/import") {
			const { items, scan } = await request.json();
			let added = 0;
			for (const { key, fields } of items) {
				const details = JSON.stringify({ ...fields, checked: today() });
				added += this.sql.exec("INSERT INTO postings (source, details) VALUES (?, ?) ON CONFLICT(source) DO NOTHING RETURNING id", key, details).toArray().length;
			}
			if (scan) this.sql.exec("INSERT OR REPLACE INTO scan_status VALUES (1, ?)", JSON.stringify({ ...scan, added }));
			return Response.json({ added }, { headers:privateHeaders });
		}
		let changed;
		if (request.method === "POST") {
			const { id, version, status, fields, key } = await request.json();
			if (id && !this.sql.exec("SELECT id FROM postings WHERE id=? AND version=?", id, version).toArray().length) {
				return fail(409, "This posting changed in another tab. Reload before editing.");
			}
			if (status) {
				this.sql.exec("UPDATE postings SET status=?, version=version+1 WHERE id=?", status, id);
			} else {
				const duplicate = this.sql.exec("SELECT id FROM postings WHERE source=? AND id<>?", key, id ?? 0).toArray();
				if (duplicate.length) return fail(409, "Already on the board. Check the other tabs.");
				const details = JSON.stringify({ ...fields, checked: today() });
				if (id) {
					this.sql.exec("UPDATE postings SET source=?, details=?, version=version+1 WHERE id=?", key, details, id);
				} else {
					changed = this.sql.exec("INSERT INTO postings (source, details) VALUES (?, ?) RETURNING id", key, details).one().id;
				}
			}
			changed ??= id;
		}
		const rows = this.sql.exec("SELECT id, version, status, details FROM postings ORDER BY id DESC").toArray();
		const latest = this.sql.exec("SELECT details FROM scan_status WHERE id=1").toArray()[0];
		return Response.json({ scan: latest ? JSON.parse(latest.details) : null, changed, rows: rows.map(({ details, ...row }) => ({ ...JSON.parse(details), ...row })) });
	}
}
