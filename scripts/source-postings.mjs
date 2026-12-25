// Runs on the search host. The collector's dry mode suppresses its notifications and state writes.
import { existsSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { parseEnv } from "node:util";
import { homedir } from "node:os";
import { candidate, feeds, screen } from "../worker/sourcing.mjs";
import { searchReddit } from "./reddit-search.mjs";

const day = 86400000;
// Clients do not always write "photographer". "photos" and "pictures" also match unrelated gigs, which screen() drops by title.
const craigslistSearches = [
	...["photographer", "photography", "photos", "pictures"].map(query => ({ path:"ggg", query })), { path:"jjj", query:"photographer" },
];

export function prepare(results, now, reddit) {
	const failed = feeds.filter(name => name === "reddit" ? !reddit.available : results.failed.includes(name));
	const items = [...reddit.items];
	const done = [];
	for (const { lead, status } of results.outcomes) {
		if (status === "post not read" || status === "not fetched (cap)") continue;
		if (!status.startsWith("drop:") && !status.startsWith("fake check")) {
			const item = candidate(lead, now);
			if (item) items.push(item);
		}
		done.push(lead.key);
	}
	return { done, batch:{ items, scanned:results.listings + reddit.found, failed } };
}

export async function publish(batch, token, send = fetch) {
	if (!token) throw Error("Missing import token");
	const response = await send("https://clairethomas.art/api/postings/import", {
		method:"POST", redirect:"error", signal:AbortSignal.timeout(30000),
		headers:{ Authorization:"Bearer " + token, "Content-Type":"application/json" },
		body:JSON.stringify(batch),
	});
	if (!response.ok) throw Error("Postings import failed: " + response.status);
	const { added } = await response.json();
	if (!Number.isInteger(added) || added < 0 || added > batch.items.length) throw Error("Invalid acknowledgement");
	return added;
}

async function main() {
	const root = resolve(process.env.PHOTO_WATCHER_DIR || join(homedir(), "Developer/pi-durable-bot"));
	const { isPaused } = await import(join(root, "src/responsibilities/store.ts"));
	if (isPaused("watcher:leads")) return console.log("Photo search paused");
	const { runOnce } = await import(join(root, "watchers/photo-leads.ts"));
	const { writeStatus, DEFAULT_STATUS_DIR } = await import(join(root, "watchers/status.ts"));
	const dry = process.argv.includes("--dry-run");
	const statePath = join(root, "data/watchers/sf-board-seen.json");
	const redditPath = join(root, "data/watchers/sf-board-reddit.json");
	const load = (path, empty) => existsSync(path) ? JSON.parse(readFileSync(path, "utf8")) : empty;
	const save = (path, state) => {
		const tmp = path + "." + process.pid;
		writeFileSync(tmp, JSON.stringify(state), { mode:0o600 });
		renameSync(tmp, path);
	};
	const now = Date.now();
	const report = note => {
		console.log(note.summary);
		if (!dry) writeStatus(DEFAULT_STATUS_DIR, { id:"leads", at:Date.now(), pushed:false, graceMs:20*3600000, ...note });
	};
	try {
		const exaKey = parseEnv(readFileSync(join(root, ".env"), "utf8")).EXA_API_KEY;
		const [results, reddit] = await Promise.all([runOnce({
			statePath, dryRun:true, notifyUrl:"", exaKey, log:()=>{},
			// The SF rules use the full candidate, including location and publication time.
			fit:async () => undefined,
			drop:screen, craigslistSearches,
		}), searchReddit({ state:load(redditPath, {}), now })]);
		const { done, batch } = prepare(results, now, reddit);
		if (dry) {
			for (const { lead, status } of results.outcomes) if (!status.startsWith("drop:")) console.log("read: " + lead.title + " | " + lead.url);
			for (const item of batch.items) console.log("accepted: " + item.title + " | " + item.url);
			return report({ summary:JSON.stringify({ ...batch, items:batch.items.length, reddit:reddit.note }) });
		}
		const token = readFileSync(join(import.meta.dirname, "../.env.postings-token"), "utf8").trim();
		const added = await publish(batch, token);
		// Never acknowledge a listing locally before the board has committed the batch.
		const { seen } = load(statePath, { seen:{} });
		for (const [key, time] of Object.entries(seen)) if (time < now - 7 * day) delete seen[key];
		for (const key of done) seen[key] = now;
		save(statePath, { seen });
		save(redditPath, reddit.state);
		// Reddit stays out of the health check: its quota outages are expected, and the board shows them.
		const sources = Object.fromEntries(feeds.filter(name => name !== "reddit").map(name => [name, !batch.failed.includes(name)]));
		report({ sources, summary:batch.scanned + " listings checked, " + added + " new SF postings, " +
			Object.values(sources).filter(ok => !ok).length + " feeds and " + results.failed.filter(name => name.startsWith("post ")).length +
			" detail pages unavailable" + (reddit.note ? "; " + reddit.note : "") });
	} catch (error) {
		report({ threw:true, summary:"SF posting sync failed" });
		throw error;
	}
}

if (import.meta.main) await main();
