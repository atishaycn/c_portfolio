export const page = `<!doctype html>
<html lang="en">
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="referrer" content="no-referrer">
<title>Postings · Claire Thomas</title>
<meta name="robots" content="noindex,nofollow">
<link rel="icon" href="/assets/claire-thomas-logo.png">
<link rel="stylesheet" href="/postings.css">
<script defer src="/postings.js"></script>
<body>
<header><div class="brand"><svg width="30" height="30" viewBox="0 0 32 32" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><circle cx="16" cy="16" r="15"/><path id="blade" d="M4 7h17"/><use href="#blade" transform="rotate(60 16 16)"/><use href="#blade" transform="rotate(120 16 16)"/><use href="#blade" transform="rotate(180 16 16)"/><use href="#blade" transform="rotate(240 16 16)"/><use href="#blade" transform="rotate(300 16 16)"/></svg>Claire Thomas</div><div class="actions"><a href="/admin.html">← Admin</a><a target="_blank" rel="noopener" href="https://clairethomas.art/">clairethomas.art ↗</a></div></header>
<main>
<div class="row intro"><div><div class="label">San Francisco · Private board</div><h1>Postings</h1><small id="scan">Check availability before replying.</small></div>
<div class="actions"><button id="find">Find postings ↗</button><button class="primary" id="add" disabled>＋ Add posting</button></div></div>
<nav aria-label="Posting status"></nav><p role="status" id="notice">Loading postings…</p>
<section id="list" aria-label="Shoot requests"></section>
</main>
<footer>Saved privately for portfolio admins. Dates use San Francisco time. Moving a posting never sends a message.</footer>
<dialog id="sources" aria-labelledby="sourceTitle">
<div class="row"><h2 id="sourceTitle">Find postings</h2><button type="button" data-close>Close</button></div>
<p>Craigslist, LinkedIn and Upwork are checked three times a day, and a web search looks for Reddit threads once a day. The scan line on the board says when a source is unavailable. Booking inquiries appear here too. Facebook is manual.</p>
<p>Look for someone hiring in San Francisco. Check the date and latest replies, then use Add posting to save the original link.</p>
<a target="_blank" rel="noopener" href="https://www.reddit.com/r/SanFranciscoWeddings/search/?q=photographer&amp;sort=new&amp;t=month">Reddit · r/SanFranciscoWeddings</a>
<a target="_blank" rel="noopener" href="https://www.reddit.com/r/AskSF/search/?q=photographer&amp;sort=new&amp;t=month">Reddit · r/AskSF</a>
<a target="_blank" rel="noopener" href="https://www.reddit.com/r/sanfrancisco/search/?q=photographer&amp;sort=new&amp;t=month">Reddit · r/sanfrancisco</a>
<a target="_blank" rel="noopener" href="https://www.craigslist.org/search/subarea/sfc?cat=ggg&amp;query=photographer">Craigslist · San Francisco gigs</a>
<a target="_blank" rel="noopener" href="https://www.facebook.com/search/posts/?q=looking%20for%20a%20photographer%20san%20francisco">Facebook · Posts and groups</a>
<a target="_blank" rel="noopener" href="https://www.facebook.com/marketplace/sanfrancisco/search/?query=photographer">Facebook Marketplace · San Francisco</a>
<p>Facebook may require sign-in. Respect group rules and keep private details off the board.</p>
</dialog>
<dialog id="editor" aria-labelledby="formTitle"><form>
<div class="row"><h2 id="formTitle">Add posting</h2><button type="button" data-close>Cancel</button></div>
<label>Original post URL<input name="url" type="url" required placeholder="https://" maxlength="2000"></label>
<label>Shoot title<input name="title" required maxlength="100"></label>
<label>Shoot date or last possible day<input name="end" type="date"></label>
<label>Approximate timing, if needed<input name="when" maxlength="60" placeholder="e.g. Early August"></label>
<label>Budget, if listed<input name="budget" maxlength="45"></label>
<label>Notes<textarea name="notes" rows="3" maxlength="650" placeholder="Neighborhood, timing, deliverables…"></textarea></label>
<label><input type="checkbox" name="sf" required>The shoot is in San Francisco.</label>
<p id="error" role="alert"></p><button class="primary">Save posting</button>
</form></dialog>
</body>
</html>`;
