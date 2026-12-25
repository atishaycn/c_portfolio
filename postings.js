const $ = selector => document.querySelector(selector);
const states = ["Inbox", "Saved", "Contacted", "Booked", "Archived"];
const editor = $("#editor");
const form = $("form");
const sourceNames = { craigslist:"Craigslist", linkedin:"LinkedIn", upwork:"Upwork", reddit:"Reddit" };
let rows = [], current = "Inbox", editing = null, csrf, pending = false;

const today = () => new Intl.DateTimeFormat("sv-SE", { timeZone: "America/Los_Angeles" }).format(new Date());
const displayDate = date => new Date(date+"T12:00:00Z").toLocaleDateString("en-US", {
	month:"short", day:"numeric", year:"numeric", timeZone:"UTC",
});
const daysOld = day => Math.floor((Date.parse(today())-Date.parse(day))/86400000);
const expired = post => post.end ? post.end < today() : daysOld(post.checked) > 30;
const group = post => expired(post) && ["Inbox", "Saved"].includes(post.status) ? "Archived" : post.status;

function el(tag, text, cls) {
	const node = document.createElement(tag);
	if (text) node.textContent = text;
	if (cls) node.className = cls;
	return node;
}

function posting(p) {
	const card = el("article");
	const date = el("div", p.when || (p.end ? displayDate(p.end) : "Date unknown"), "date");
	const age = expired(p) ? (p.end ? "Past shoot" : "Over 30 days old") :
		daysOld(p.checked) > 7 ? "Recheck source" : p.age || "Added " + displayDate(p.checked);
	date.append(el("small", age));
	const info = el("div");
	const source = el("a", "View original ↗");
	source.href = p.url;
	source.target = "_blank";
	source.rel = "noopener noreferrer";
	source.setAttribute("aria-label", "View original for " + p.title);
	const change = el("button", "Edit", "edit");
	change.onclick = () => openEditor(p);
	info.append(el("span", p.label, p.label === "Craigslist" ? "source cl" : "source"),
		el("h3", p.title), el("p", p.notes));
	if (p.url) info.append(source, change);
	const side = el("aside"), control = el("select");
	control.setAttribute("aria-label", "Status for " + p.title);
	for (const state of states) {
		const option = new Option(state, state, false, current === state);
		option.disabled = expired(p) && ["Inbox", "Saved"].includes(state);
		control.add(option);
	}
	control.onchange = async () => {
		const ok = await sync({ id:p.id, version:p.version, status:control.value });
		if (!ok) control.value = group(p);
	};
	side.append(p.budget ? el("strong", p.budget) : el("small", "Budget not listed"), el("br"), control);
	card.append(date, info, side);
	return card;
}

function render() {
	const groups = new Map(states.map(state => [state, []]));
	for (const p of rows) groups.get(group(p)).push(p);
	$("nav").replaceChildren(...states.map(state => {
		const tab = el("button", state);
		tab.append(el("span", String(groups.get(state).length)));
		tab.setAttribute("aria-pressed", current === state);
		tab.onclick = () => { current = state; render(); };
		return tab;
	}));
	const list = $("#list");
	list.replaceChildren(...groups.get(current).map(posting));
	if (!list.children.length) {
		const empty = el("p", current === "Archived" ? "Past shoots and undated leads over 30 days old move here from Inbox and Saved." :
			current === "Inbox" ? "No new postings. Find a request or add a link." : "No postings here yet. Change a posting’s status to move it here.");
		empty.id = "empty";
		list.append(empty);
	}
}

async function sync(action) {
	if (pending) return false;
	pending = true;
	$("#error").textContent = $("#notice").textContent = "";
	$("main").inert = true;
	form.inert = true;
	try {
		const response = await fetch("/api/admin/postings", action ? {
			method:"POST", headers:{"Content-Type":"application/json", "X-CSRF-Token":csrf},
			body:JSON.stringify(action),
		} : { cache:"no-store" });
		if (response.status === 401 || response.status === 403) {
			document.body.replaceChildren();
			location.replace("/admin.html");
			return false;
		}
		const result = await response.json();
		if (!response.ok) throw Error(result.error);
		rows = result.rows;
		if (result.scan) {
			const { at, scanned, failed, added } = result.scan;
			const time = new Date(at).toLocaleString("en-US", { day:"numeric", month:"short", hour:"numeric", minute:"2-digit", timeZone:"America/Los_Angeles" });
			const down = [...new Set(failed.map(feed => sourceNames[feed.split("/")[0]] || feed))];
			const status = scanned + " checked · " + added + " new" + (down.length ? " · Unavailable: " + down.join(", ") : "");
			const stale = Date.now() - Date.parse(at) > 16 * 3600000;
			$("#scan").textContent = (stale ? "Scan overdue · " : "Last scan · ") + time + " PT · " + status;
		}
		csrf = result.csrf;
		if (action && !action.status) current = group(rows.find(p => p.id === result.changed));
		$("#add").disabled = false;
		render();
		return true;
	} catch (error) {
		const message = editor.open ? $("#error") : $("#notice");
		message.textContent = error.message || "Unable to reach the board.";
		const reload = el("a", " Reload board");
		reload.href = "/admin/postings";
		message.append(reload);
		return false;
	} finally {
		pending = false;
		form.inert = false;
		$("main").inert = false;
	}
}

function openEditor(post) {
	editing = post;
	form.reset();
	$("#formTitle").textContent = post ? "Edit posting" : "Add posting";
	$("#error").textContent = "";
	if (post) {
		for (const field of ["title","url","budget","notes","end","when"]) form.elements[field].value = post[field];
		form.elements.sf.checked = true;
	}
	editor.showModal();
}
$("#find").onclick = () => $("#sources").showModal();
$("#add").onclick = () => openEditor(null);
document.querySelectorAll("[data-close]").forEach(button => button.onclick = () => button.closest("dialog").close());
editor.oncancel = event => { if (pending) event.preventDefault(); };
form.onsubmit = async event => {
	event.preventDefault();
	const post = Object.fromEntries(new FormData(form));
	post.sf = form.elements.sf.checked;
	if (editing) Object.assign(post, {id:editing.id, version:editing.version, age:editing.age});
	if (await sync(post)) editor.close();
};
window.addEventListener("pageshow", event => { if (event.persisted) location.reload(); });
window.addEventListener("pagehide", () => { document.body.hidden = true; });
sync();
