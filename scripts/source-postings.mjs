// Runs on the search host. The collector's dry mode suppresses its notifications and state writes.
import { existsSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { parseEnv } from "node:util";
import { homedir } from "node:os";
import { candidate, feeds } from "../worker/sourcing.mjs";

const day = 86400000;
export function prepare(results, now) {
	const failed = feeds.filter(name => results.failed.includes(name));
	const items = [];
	const done = [];
	for (const { lead, status } of results.outcomes) {
		if (status === "post not read" || status === "not fetched (cap)") continue;
		if (!status.startsWith("drop:") && !status.startsWith("fake check")) {
			const item = candidate(lead, now);
			if (item) items.push(item);
		}
		done.push(lead.key);
	}
	return { done, batch:{ items, scanned:results.listings, failed } };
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
	const now = Date.now();
	const report = note => {
		console.log(note.summary);
		if (!dry) writeStatus(DEFAULT_STATUS_DIR, { id:"leads", at:Date.now(), pushed:false, graceMs:20*3600000, ...note });
	};
	try {
		const exaKey = parseEnv(readFileSync(join(root, ".env"), "utf8")).EXA_API_KEY;
		const results = await runOnce({
			statePath, dryRun:true, notifyUrl:"", exaKey, log:()=>{},
			// The SF rules use the full candidate, including location and publication time.
			fit:async () => undefined,
		});
		const { done, batch } = prepare(results, now);
		if (dry) return report({ summary:JSON.stringify({ ...batch, items:batch.items.length }) });
		const token = readFileSync(join(import.meta.dirname, "../.env.postings-token"), "utf8").trim();
		const added = await publish(batch, token);
		// Never acknowledge a listing locally before the board has committed the batch.
		const { seen } = existsSync(statePath) ? JSON.parse(readFileSync(statePath, "utf8")) : { seen:{} };
		for (const [key, time] of Object.entries(seen)) if (time < now - 7 * day) delete seen[key];
		for (const key of done) seen[key] = now;
		const tmp = statePath + "." + process.pid;
		writeFileSync(tmp, JSON.stringify({ seen }), { mode:0o600 });
		renameSync(tmp, statePath);
		const sources = Object.fromEntries(feeds.map(name => [name, !batch.failed.includes(name)]));
		report({ sources, summary:batch.scanned + " listings checked, " + added + " new SF postings, " +
			batch.failed.length + " feeds and " + (results.failed.length - batch.failed.length) + " detail pages unavailable" });
	} catch (error) {
		report({ threw:true, summary:"SF posting sync failed" });
		throw error;
	}
}

if (import.meta.main) await main();
