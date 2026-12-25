import assert from "node:assert/strict";
import { existsSync, writeFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import { candidate, recordInquiry, redditCandidate, shootPlace } from "../worker/sourcing.mjs";
import { codexSearch, searchReddit, searchThreads } from "./reddit-search.mjs";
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

// Regression: Reddit's search shows no results for several communities joined with "+".
test("each Reddit link in Find postings searches one community", async () => {
	const page = await (await request("/admin/postings", { headers })).text();
	const links = page.match(/https:\/\/www\.reddit\.com\/[^"]+/g);
	assert.equal(links.length, 3);
	for (const link of links) assert.match(link, /\/r\/\w+\/search\/\?q=photographer&amp;sort=new&amp;t=month$/);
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
		{ posted:now-15*86400000 }, { text:"unpaid portraits in SF" }, { text:"wedding in Oakland" },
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

// Regression: 4bce0ca
test("realistic SF requests pass the source rules", () => {
	for (const [title, text] of [
		["Photographer needed for birthday party", "SF, Mission. We will come from Oakland and San Jose"],
		["Photographer needed for birthday party", "Party at our flat in the Mission. Most guests are coming from Oakland."],
		["Need photographer Saturday", "brand shoot at our SF office, 2 hours, $400"],
		["Photographer needed for product launch", "SoMa, 6 to 9 PM"],
		["Event photographer needed", "Venue in SOMA, 94103"],
		["Looking for someone to take pictures at my party", "San Francisco, $300"],
		["Photographer for corporate event", "San Francisco. We have a photo booth already"],
		["Family photographer wanted", "Presidio, $400"],
		["City Hall wedding next month", "We are looking for a relaxed photographer for one hour."],
		["Wedding photographer needed", "San Francisco. I'm a bride looking for a photographer"],
		["Photographer for wedding", "San Francisco. We haven't found a photographer yet, retouched photos included please."],
		["Offering $300 for a birthday photographer", "Dolores Park, two hours"],
		["Senior portraits photographer wanted", "North Beach, $250"],
		["Film wedding photographer wanted", "Ceremony in San Francisco, reception in Oakland"],
		["Photographer for volunteer appreciation event", "Paid, San Francisco"],
		["Birthday photographer needed Jan 10 SF", "Two hours"],
		["Party photographer needed", "555 Fremont St, San Francisco"],
		["Party photographer needed", "Party in San Francisco. Our main office is in San Jose."],
		["Wedding photographer needed", "San Francisco City Hall, then dinner in Sausalito"],
		["Wedding photographer needed", "San Francisco. We found a photographer but she cancelled"],
		["Photographer needed for party", "San Francisco. We have not hired a photographer yet"],
		["Photographer needed for team party", "At Levi's San Francisco office"],
		["Photographer needed for party", "An hour or so. SF City Hall"],
		["Photographer needed for party", "San Francisco. We booked a photographer who flaked"],
		["Photographer needed for party", "San Francisco. We hired a photographer. She cancelled"],
		["Photographer needed for party", "San Francisco. The hired photographer will deliver 50 edits"],
		["Photographer needed for party", "San Francisco. We can't pay more than $500"],
		["Photographer needed for party", "San Francisco. No budget set yet, please quote"],
		["Photographer needed for party", "San Francisco. Must get good exposure in low light"],
		["Photographer needed for party", "San Francisco. Tell me what your packages start at"],
		["Photographer needed for brand shoot", "Our headquarters is in San Francisco"],
		["Photographer needed for party", "On the west side of San Francisco"],
		["Wedding photographer needed", "We are getting married at SF City Hall, then dinner in Sausalito"],
		["Wedding photographer needed", "S.F. City Hall, then dinner in Sausalito"],
	]) assert.ok(candidate({ ...lead, url:"https://www.craigslist.org/view/d/shoot/abc", title, text }, now), title + " | " + text);
});

test("shoots elsewhere, unpaid work, staff jobs and photographer ads stay out", () => {
	for (const [title, text] of [
		["Photographer needed for wedding", "Oakland. We live in San Francisco"],
		["Event photographer needed", "Party in South San Francisco"],
		["Oakland birthday photographer needed", "Near Lake Merritt, easy from SF"],
		["Photographer for conference", "San Jose City Hall"],
		["Event photographer needed", "Hayward 94541, 30 minutes from San Francisco"],
		["Event photographer needed", "SF Bay Area"],
		["Event photographer needed", "Hall is 1200 sf"],
		["Event photographer needed", "San Francisco. This is a volunteer position"],
		["Portrait session", "San Francisco. I'm a local portrait photographer building my portfolio"],
		["Event photographer", "We are experienced, friendly photographers in San Francisco"],
		["Wedding photographer available for bookings", "San Francisco"],
		["Senior Photographer", "Corporate team, San Francisco"],
		["Photo booth assistant", "Events in San Francisco"],
		["Models for portrait photos", "San Francisco, $100 per hour"],
		["Paid Portrait Sessions - Everyday Guys Wanted (No Experience Needed)", "San Francisco, 1-2 hours"],
		["Bartender needed, private party", "San Francisco. Bring your own tools"],
		["Real estate photographer", "Team in San Francisco"],
		["Office party photographer needed", "S. San Francisco, $300"],
		["Office party photographer needed", "So. San Francisco"],
		["Office party photographer needed", "South S.F."],
		["Elopement photographer needed", "Muir Woods, 40 minutes north of San Francisco"],
		["Wedding photographer needed", "Barn 20 miles north of San Francisco"],
		["Party photographer needed", "San Francisco. No budget but great exposure"],
		["Party photographer needed", "San Francisco. Pro bono"],
		["Party photographer needed", "San Francisco. Not a paid gig"],
		["Party photographer needed", "San Francisco. No longer needed"],
		["Party photographer needed", "San Francisco. EDIT: found one"],
		["Wedding photographer needed", "Reception in Oakland. We got married at SF City Hall last month"],
		["Affordable wedding photographer", "San Francisco. Packages start at $500, call me today"],
	]) assert.equal(candidate({ ...lead, url:"https://www.craigslist.org/view/d/shoot/abc", title, text }, now), null, title + " | " + text);
});

test("the city chosen for a listing counts only when the post names no place", () => {
	const at = (slug, text) => candidate({ ...lead, title:"Birthday photographer needed", text, url:"https://www.craigslist.org/view/d/" + slug + "/abc" }, now);
	assert.ok(at("san-francisco-birthday-photographer", "Two hours, $300"));
	assert.equal(at("oakland-birthday-photographer", "Two hours, $300"), null);
	assert.equal(at("san-francisco-birthday-photographer", "Party in Berkeley"), null);
	assert.ok(at("oakland-birthday-photographer", "Party in Hayes Valley"));
});

const thread = { url:"https://old.reddit.com/r/SanFranciscoWeddings/comments/1abcde/some_title/?share=1", title:"ISO City Hall photographer",
	posted:"2026-12-20", location:"San Francisco City Hall", kind:"wedding", status:"open", budget:"Up to $900 total", shoot_date:"2027-02-01",
	summary:"Couple needs one hour of photos. Contact u/someone or me@example.test" };

test("a Reddit result is reduced to a checked link and short facts", () => {
	const item = redditCandidate(thread, now);
	assert.equal(item.url, "https://www.reddit.com/r/SanFranciscoWeddings/comments/1abcde/");
	assert.equal(item.budget, "$900");
	assert.equal(item.end, "2027-02-01");
	assert.doesNotMatch(JSON.stringify(item), /someone|example\.test/);
	for (const change of [
		{ status:"filled" }, { posted:"", url:"https://www.reddit.com/r/AskSF/comments/1xj2hx4/" }, { posted:"2026-10-01" }, { posted:"2027-03-01" }, { shoot_date:"2026-12-01" },
		{ location:"Oakland" }, { summary:"Unpaid, for exposure" }, { title:"" }, { url:"https://www.reddit.com/r/AskSF/" },
		{ title:"[FOUND] ISO photographer" }, { status:"unclear", summary:"Couple has hired a photographer already" },
		{ title:"ISO florist for City Hall wedding", summary:"Couple needs flowers" }, { title:"Best restaurant near City Hall?", summary:"" },
		{ title:"Best places to take pictures in SF?", summary:"" }, { title:"Passport photos", summary:"" },
		{ url:"https://www.reddit.com.example.test/r/AskSF/comments/1abcde/" }, { url:"javascript:alert(1)" },
		{ url:"https://www.reddit.com/r/bayarea/comments/1abcde/x/", location:"", title:"ISO photographer", summary:"" },
	]) assert.equal(redditCandidate({ ...thread, ...change }, now), null, JSON.stringify(change));
	const vague = redditCandidate({ ...thread, location:"", title:"ISO wedding photographer", summary:"" }, now);
	assert.match(vague.notes, /Confirm location/);
	assert.equal(redditCandidate(null, now), null);
	const undated = redditCandidate({ ...thread, posted:"", url:"https://www.reddit.com/r/AskSF/comments/1yfd8v8/" }, now);
	assert.match(undated.age, /^Posted ~2026-12-0[678]$/);
	const byId = id => redditCandidate({ ...thread, posted:"", url:"https://www.reddit.com/r/AskSF/comments/" + id + "/" }, now);
	assert.equal(byId("1yzzzzz").age, "Posted ~2026-12-23");
	assert.equal(byId("zzzzzzzzzz"), null);
});

test("Reddit is searched once a day and its outage never blocks the other sources", async () => {
	let calls = 0;
	const search = async () => (calls++, { posts:[thread, { ...thread, url:"https://www.reddit.com/r/AskSF/comments/1abcdf/", status:"filled" }] });
	const first = await searchReddit({ now, search });
	assert.equal(first.items.length, 1);
	assert.equal(first.found, 2);
	const later = await searchReddit({ state:first.state, now:now + 10 * 3600000, search });
	assert.equal(calls, 3);
	assert.equal(later.available, true);
	const down = async () => { throw Error("quota used up"); };
	assert.equal((await searchReddit({ state:first.state, now:now + 24 * 3600000, search:down })).available, false);
	const outage = await searchReddit({ state:first.state, now:now + 48 * 3600000, search:down });
	assert.equal(outage.available, false);
	assert.deepEqual(outage.state, first.state);
	assert.equal((await searchReddit({ now, search:async () => ({}) })).available, false);
	const { batch } = prepare({ listings:3, failed:[], outcomes:[{ status:"no valid score", lead }] }, now, outage);
	assert.equal(batch.items.length, 1);
	assert.deepEqual(batch.failed, ["reddit"]);
});

test("a Codex search names why it failed, keeps found text out of the error and cleans up", async () => {
	let dir;
	const fake = (error, output, answer) => (command, args, options, done) => {
		dir = options.cwd;
		if (answer !== undefined) writeFileSync(args[args.indexOf("-o") + 1], answer);
		done(error, output, "");
		return {};
	};
	const fail = props => Object.assign(Error("Jane Doe"), props);
	await assert.rejects(codexSearch(fake(fail({ code:1 }), "You've hit your usage limit")), /^Error: quota used up$/);
	await assert.rejects(codexSearch(fake(fail({ code:"ENOENT" }), "Jane Doe")), /^Error: search failed \(exit ENOENT\)$/);
	await assert.rejects(codexSearch(fake(fail({ killed:true }), "")), /timed out/);
	await assert.rejects(codexSearch(fake(null, "", "Jane Doe wrote")), /^Error: invalid answer$/);
	assert.deepEqual(await codexSearch(fake(null, "", '{"posts":[]}')), { posts:[] });
	assert.equal(existsSync(dir), false);
});

test("the answers of several Reddit searches are joined by thread", async () => {
	const answers = [
		{ posts:[{ ...thread, url:"/comments/1abcde/" }, { ...thread, budget:"", posted:"Dec 20" }] },
		{ posts:[{ ...thread, url:"https://www.reddit.com/r/SanFranciscoWeddings/comments/1ABCDE/other-slug/" }, { url:"" }, null,
			{ ...thread, url:"https://www.reddit.com/r/AskSF/comments/1abcdf/" }] },
		{ posts:[{ ...thread, url:"https://www.reddit.com/r/AskSF/comments/1abcdf/", status:"filled" }] },
	];
	const joined = await searchThreads(async () => answers.shift());
	assert.deepEqual(joined.posts.map(p => [p.budget, p.posted, p.status]), [["Up to $900 total", "2026-12-20", "open"], ["Up to $900 total", "2026-12-20", "filled"]]);
	let calls = 0;
	const flaky = async () => { if (calls++ < 2) throw Error("quota used up"); return { posts:[thread] }; };
	const result = await searchReddit({ now, search:flaky });
	assert.equal(result.available, true);
	assert.match(result.note, /1 Reddit threads, 1 usable, 2 of 3 searches failed \(quota used up\)/);
	assert.deepEqual(result.state, {}, "a round that mostly failed is tried again");
	calls = 1;
	assert.deepEqual((await searchReddit({ now, search:flaky })).state, { okAt:now });
});

const noReddit = { items:[], found:0, available:true };
test("a partial scan retries unread detail pages and does not count rejected posts as matches", async () => {
	const results = { listings:4, failed:["linkedin", "post cl:3"], outcomes:
		["no valid score", "drop: unpaid", "post not read", "not fetched (cap)"].map((status, i) =>
			({ status, lead:{ ...lead, key:"cl:"+(i+1) } })) };
	const { batch, done } = prepare(results, now, noReddit);
	assert.deepEqual(done, ["cl:1","cl:2"]);
	assert.deepEqual(batch.failed, ["linkedin"]);
	assert.equal(batch.items.length, 1);
	await assert.rejects(publish(batch, "test", async () => new Response(null, { status:503 })), /503/);
});

test("import is write-only, authenticated, idempotent and leaves existing statuses alone", async t => {
	const env = { ...storage(t), POSTINGS_IMPORT_TOKEN:"test" };
	const send = (url, init) => worker.fetch(new Request(url, init), env);
	const batch = { scanned:10, failed:["linkedin", "reddit"], items:[candidate(lead, now), redditCandidate(thread, now)] };
	await assert.rejects(publish(batch,"wrong",send), /401/);
	assert.equal((await request("/api/postings/import", { headers:{ Authorization:"Bearer test" } }, env)).status, 405);
	assert.equal((await request(api, { headers:{ Authorization:"Bearer test" } }, env)).status, 401);
	await assert.rejects(publish({ ...batch, items:[{...batch.items[0], url:"https://example.test"}] },"test",send), /400/);
	assert.equal(await publish(batch,"test",send), 2);
	const res = await request(api, { headers, method:"POST", body:JSON.stringify({ id:1, version:1, status:"Archived" }) }, env);
	assert.equal(res.status, 200);
	assert.equal(await publish(batch,"test",send), 0);
	const { rows, scan } = await (await request(api,{ headers },env)).json();
	assert.equal(rows.length, 2);
	assert.equal(rows[0].label,"Reddit");
	assert.equal(rows[1].status,"Archived");
	assert.equal(scan.scanned,10);
	assert.equal(scan.added,0);
	assert.deepEqual(scan.failed,["linkedin", "reddit"]);
});

test("SF booking summaries contain no contact details and a retried delivery stays unique", async t => {
	const env = storage(t);
	const details = { location:"Mission District", projectType:"Corporate", date:"2099-01-02", contact:"private@example.test", message:"Private" };
	for (const id of ["one","one"]) await recordInquiry(env, details, { id });
	await recordInquiry(env,{ ...details, location:"Oakland" },{ id:"two" });
	await recordInquiry(env,{ ...details, location:"South San Francisco" },{ id:"two-b" });
	const { rows } = await (await request(api, { headers }, env)).json();
	assert.equal(rows.length,1);
	assert.equal(rows[0].end,"2099-01-02");
	assert.doesNotMatch(rows[0].notes,/Confirm/);
	assert.doesNotMatch(JSON.stringify(rows),/private|Mission District/i);
});

// Regression: 4bce0ca
test("a booking inquiry is saved unless its location is clearly outside SF", async t => {
	for (const place of ["SoMa", "Presidio", "City Hall", "94110", "Marina District", "San Francisco, CA"]) assert.equal(shootPlace(place), "sf", place);
	const env = storage(t);
	const locations = ["", undefined, "TBD", "Oakland or SF", "private address 12", "2100 Vallejo Street", "1200 Sacramento St", "Scoma's San Francisco"];
	for (const [i, location] of locations.entries()) await recordInquiry(env, { location, projectType:"Wedding or elopement", date:"" }, { id:"q" + i });
	await recordInquiry(env, { location:"SF", projectType:"", date:"2020-01-02" }, { id:"past" });
	const { rows } = await (await request(api, { headers }, env)).json();
	assert.equal(rows.length, 9);
	assert.equal(rows[0].end, "");
	assert.match(rows[0].notes, /Confirm date/);
	for (const row of rows.slice(2)) assert.match(row.notes, /Confirm location/);
	assert.doesNotMatch(JSON.stringify(rows), /private address/);
});
