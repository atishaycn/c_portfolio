import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import { candidate, recordInquiry } from "../worker/sourcing.mjs";
import { prepare, publish } from "./source-postings.mjs";
import auth from "../api/_lib/auth.js";
import worker, { PostingBoard } from "../worker/index.mjs";

const origin = "https://example.test";
const api = "/api/admin/postings";
process.env.ADMIN_EMAIL = "admin@example.test";
process.env.ADMIN_SESSION_SECRET = "test-only-secret";
const cookie = "ct_admin=" + auth.createSession(process.env.ADMIN_EMAIL);
const session = auth.verifySession({ headers: { cookie } });
const headers = { cookie, origin, "Content-Type": "application/json", "X-CSRF-Token": session.csrf };
const request = (path, init = {}, env = {}) => worker.fetch(new Request(origin + path, init), env);

test("private postings page and data both require admin sign-in", async () => {
	const login = await request("/admin/postings");
	assert.equal(login.status, 302);
	assert.equal(login.headers.get("location"), "/admin.html");
	const anonymous = await request(api);
	assert.equal(anonymous.status, 401);
	assert.match(anonymous.headers.get("cache-control"), /no-store/);
	const page = await request("/admin/postings", { headers });
	assert.equal(page.status, 200);
	assert.match(page.headers.get("content-security-policy"), /frame-ancestors 'none'/);
	assert.match(await page.text(), /<h1>Postings/);
});

test("postings reject cross-origin and missing token writes before accessing storage", async () => {
	for (const bad of [{ cookie, origin }, { ...headers, origin: "https://other.test" }]) {
		const result = await request(api, { headers: bad, method: "POST", body: "{}" });
		assert.equal(result.status, 403);
	}
});

function storage(t) {
	const db = new DatabaseSync(":memory:");
	const sql = {
		exec(query, ...values) {
			const rows = db.prepare(query).all(...values);
			return { toArray: () => rows, one: () => rows[0] };
		},
	};
	// Recreate the object on each request while retaining the SQLite database.
	const env = { POSTINGS: { getByName: () => ({
		fetch: (url, init) => new PostingBoard({ storage: { sql } }).fetch(new Request(url, init)),
	}) } };
	t.after(() => db.close());
	return env;
}

test("save, deduplicate, edit and prevent stale status overwrites across restarts", async t => {
	const env = storage(t);
	const save = (post) => request(api, { headers, method: "POST", body: JSON.stringify(post) }, env);
	const post = { sf: true, title: "Test shoot", url: "https://www.reddit.com/r/AskSF/comments/abc/sample/" };
	for (const bad of [{ sf:false }, { title:" " }, { end:"2027-02-29" }, { url:"javascript:alert(1)" }]) {
		assert.equal((await save({ ...post, ...bad })).status, 400);
	}
	const created = await save(post);
	assert.equal(created.status, 200);
	const { changed:id } = await created.json();
	assert.equal((await save({ ...post, url:"https://redd.it/abc" })).status, 409);
	assert.equal((await save({ id, version:1, status:"Saved" })).status, 200);
	assert.equal((await save({ id, version:1, status:"Archived" })).status, 409);
	assert.equal((await save({ ...post, id, version:2, budget:"$500" })).status, 200);
	const { rows } = await (await request(api, { headers }, env)).json();
	assert.equal(rows.length, 1);
	assert.equal(rows[0].budget, "$500");
	assert.equal(rows[0].status, "Saved");
});

const now = Date.parse("2026-12-23T18:00:00Z");
const lead = { source:"craigslist", key:"cl:1", url:"https://www.craigslist.org/view/d/san-francisco-shoot/abc",
	title:"Event photographer needed", posted:now - 60000, text:"SF summit on January 15, 2027. 2 hours. person@example.test", pay:"$350" };

test("source rules limit scope to recent SF event and portrait shoots without importing raw bodies", () => {
	const p = candidate(lead, now);
	assert.equal(p.budget, "$350");
	assert.match(p.notes, /2 hours/);
	assert.doesNotMatch(JSON.stringify(p), /person@/);
	for (const change of [
		{ posted:now-4*86400000 }, { text:"unpaid portraits in SF" }, { text:"wedding in Oakland" },
		{ title:"Photographer for hire" }, { title:"Videographer only" }, { title:"Wedding photographer December 1, 2026" },
		{ url:"https://www.craigslist.org/view/d/shoot/abc", text:"San Francisco Bay Area" },
		{ url:"https://www.craigslist.org/view/d/shoot/abc", text:"South San Francisco" },
		{ url:"https://www.craigslist.org.example.test/view/d/fake" },
	]) assert.equal(candidate({ ...lead, ...change }, now), null);
	const upwork = { ...lead, source:"upwork", url:"https://www.upwork.com/jobs/example", title:"SF portrait photographer" };
	assert.ok(candidate(upwork, now));
	const linkedin = { ...lead, source:"linkedin", url:"https://www.linkedin.com/jobs/view/1" };
	assert.equal(candidate(linkedin, now), null);
	assert.ok(candidate({ ...linkedin, title:"Freelance event photographer" }, now));
});

test("a partial scan retries unread detail pages and does not count rejected posts as matches", async () => {
	const results = { listings:4, failed:["linkedin", "post cl:3"], outcomes:
		["no valid score", "drop: unpaid", "post not read", "not fetched (cap)"].map((status, i) =>
			({ status, lead:{ ...lead, key:"cl:"+(i+1) } })) };
	const { batch, done } = prepare(results, now);
	assert.deepEqual(done, ["cl:1","cl:2"]);
	assert.deepEqual(batch.failed, ["linkedin"]);
	assert.equal(batch.items.length, 1);
	await assert.rejects(publish(batch, "test", async () => new Response(null, { status:503 })), /503/);
});

test("import is write-only, authenticated, idempotent and leaves existing statuses alone", async t => {
	const env = { ...storage(t), POSTINGS_IMPORT_TOKEN:"test" };
	const send = (url, init) => worker.fetch(new Request(url, init), env);
	const batch = { scanned:10, failed:["linkedin"], items:[candidate(lead, now)] };
	await assert.rejects(publish(batch,"wrong",send), /401/);
	assert.equal((await request("/api/postings/import", { headers:{ Authorization:"Bearer test" } }, env)).status, 405);
	assert.equal((await request(api, { headers:{ Authorization:"Bearer test" } }, env)).status, 401);
	await assert.rejects(publish({ ...batch, items:[{...batch.items[0], url:"https://example.test"}] },"test",send), /400/);
	assert.equal(await publish(batch,"test",send), 1);
	const res = await request(api, { headers, method:"POST", body:JSON.stringify({ id:1, version:1, status:"Archived" }) }, env);
	assert.equal(res.status, 200);
	assert.equal(await publish(batch,"test",send), 0);
	const { rows, scan } = await (await request(api,{ headers },env)).json();
	assert.equal(rows.length, 1);
	assert.equal(rows[0].status,"Archived");
	assert.equal(scan.scanned,10);
	assert.equal(scan.added,0);
	assert.deepEqual(scan.failed,["linkedin"]);
});

test("SF booking summaries contain no contact details and a retried delivery stays unique", async t => {
	const env = storage(t);
	const details = { location:"Mission District", projectType:"Corporate", date:"2099-01-02", contact:"private@example.test", message:"Private" };
	for (const id of ["one","one"]) await recordInquiry(env, details, { id });
	await recordInquiry(env,{ ...details, location:"Oakland" },{ id:"two" });
	await recordInquiry(env,{ ...details, date:"2020-01-02" },{ id:"three" });
	const { rows } = await (await request(api, { headers }, env)).json();
	assert.equal(rows.length,1);
	assert.equal(rows[0].end,"2099-01-02");
	assert.doesNotMatch(JSON.stringify(rows),/private|Mission District/i);
});
