import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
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

test("save, deduplicate, edit and prevent stale status overwrites across restarts", async () => {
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
	db.close();
});
