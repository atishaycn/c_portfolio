import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import vm from "node:vm";

const source = readFileSync(new URL("../site.js", import.meta.url), "utf8");
const sliceFrom = (startMarker, endMarker) => {
	const start = source.indexOf(startMarker);
	const end = source.indexOf(endMarker, start);
	assert(start >= 0 && end > start, `site.js must define ${startMarker} before ${endMarker}`);
	return source.slice(start, end);
};

// The City Hall renderer only needs escapeHtml and the booking section of site.js; image helpers and
// galleryPages are stubbed because they depend on Cloudinary and the browser.
const escapeHtmlSource = sliceFrom("const escapeHtml =", "\n\n");
const bookingSource = sliceFrom("const bookingConfig = {", "const renderPrints =");

// The ten photos the page shows, from the live Content album special-occasion, in page order.
const CITY_HALL = [
	["special-occasion-bc5a0f09-b47b-4663-8c70-b5d5b518c796", "Groom dipping the bride for a kiss outside San Francisco City Hall"],
	["special-occasion-4ef65e3e-b68b-4b8e-a1eb-58546cf58d6f", "Newlyweds celebrating by a City Hall window"],
	["special-occasion-5e458d6d-ed3f-4105-a3c0-f16c8fb29813", "Bride and groom laughing together on marble steps"],
	["special-occasion-4626305c-1059-445d-9231-e41c48e5f57f", "Bride and groom holding hands by a City Hall window"],
	["special-occasion-2d8e8dbe-f8be-4e6d-a509-45cb6cbe3b95", "Newlyweds walking down a marble corridor"],
	["special-occasion-0bbb8348-f242-44ae-ae25-57130b3256a0", "Newlyweds at the City Hall doors"],
];
const PROPOSALS = [
	["special-occasion-2ce353d3-d7d0-4ffe-b4f6-0651ff1a0d6f", "Couple looking out at the ocean after a proposal"],
	["special-occasion-e78b67c4-1e53-42d2-9238-4a4515e976f1", "Close-up of an engagement ring"],
	["special-occasion-63274921-4cea-46ce-9081-7b2722e3bc55", "Couple kissing with champagne by the ocean"],
	["special-occasion-ba1d76b3-548f-4b6f-a9f5-5c9060f61fb9", "Couple laughing after a proposal"],
];

const SPECIAL_OCCASION_ALBUM = [...CITY_HALL, ...PROPOSALS].map(([id]) => ({ id, publicId: id, width: 1200, height: 800 }));
const extraSpecial = Array.from({ length: 4 }, (_, index) => ({ id: `special-extra-${index}`, publicId: `special-extra-${index}`, width: 800, height: 800 }));

const testimonial = (id, quote, context, photoId) => ({ id, quote, name: "", context, photoId });
const allTestimonials = [
	testimonial("testimonial-special-occasion", "Claire did such an amazing job capturing", "Special occasion", "special-extra-0"),
	testimonial("testimonial-rally", "Claire's eye for the critical moments of our rally", "Rally", "special-extra-1"),
	testimonial("testimonial-san-francisco", "Claire went out of her way", "Special occasion, San Francisco", "special-extra-2"),
];

const context = {
	homeConfig: { inquiryEmail: "hello@example.test", bookingUrl: "./booking.html" },
	portfolioContent: { testimonials: allTestimonials },
	galleryPages: [{ key: "special-occasion", label: "special occasion", items: [...SPECIAL_OCCASION_ALBUM, ...extraSpecial] }],
	resolveImageUrl: (item) => `https://img.test/${item.publicId}`,
	localImageUrl: (item) => `/local/${item.publicId}`,
	imageSrcSet: (item) => `https://img.test/${item.publicId} 400w`,
	URLSearchParams,
};
vm.runInNewContext(
	`${escapeHtmlSource}\n${bookingSource}\nglobalThis.renderCityHall = renderCityHall;\nglobalThis.renderBooking = renderBooking;\nglobalThis.bookingConfig = bookingConfig;`,
	context,
);

const render = () => context.renderCityHall();
const html = render();

const sectionOf = (page, id) => {
	const start = page.indexOf(`aria-labelledby="${id}"`);
	assert(start >= 0, `${id} section must render`);
	return page.slice(start, page.indexOf("</section>", start));
};
const imgTagFor = (page, id) => {
	const tag = page.match(/<img [^>]*>/g)?.find((candidate) => candidate.includes(`https://img.test/${id}`));
	assert(tag, `an img for ${id} must render`);
	return tag;
};
const altOf = (tag) => tag.match(/ alt="([^"]*)"/)[1];
const photoSources = (section) => [...section.matchAll(/<img [^>]*src="https:\/\/img\.test\/([^"]+)"/g)].map((match) => match[1]);

test("photos render by id, in order, with their alt text", () => {
	const cityHall = sectionOf(html, "city-hall-heading");
	const proposals = sectionOf(html, "proposals-heading");
	assert.deepEqual(
		photoSources(cityHall),
		CITY_HALL.map(([id]) => id),
	);
	assert.deepEqual(
		photoSources(proposals),
		PROPOSALS.map(([id]) => id),
	);
	for (const [id, alt] of [...CITY_HALL, ...PROPOSALS]) {
		assert.equal(altOf(imgTagFor(html, id)), alt, `${id} must have its alt text`);
	}
	assert.match(cityHall, /<h2 id="city-hall-heading" class="section-eyebrow">City Hall weddings<\/h2>/);
	assert.match(proposals, /<h2 id="proposals-heading" class="section-eyebrow">Proposals<\/h2>/);
	assert.match(cityHall, /<div class="photo-group-grid">/);
	assert.match(proposals, /<div class="photo-group-grid is-four">/);
});

test("the first photo loads eagerly with high priority and every other photo lazily, with no captions", () => {
	const photos = html.match(/<img [^>]*>/g).filter((tag) => tag.includes("https://img.test/special-occasion-"));
	assert.equal(photos.length, 10);
	assert.match(photos[0], /loading="eager" fetchpriority="high"/);
	for (const tag of photos.slice(1)) {
		assert.match(tag, /loading="lazy"/);
		assert.doesNotMatch(tag, /fetchpriority/);
	}
	for (const id of ["city-hall-heading", "proposals-heading"]) {
		assert.doesNotMatch(sectionOf(html, id), /<figcaption/);
	}
});

test("each photo carries the focus, sizes and dimensions the page needs", () => {
	assert.match(imgTagFor(html, "special-occasion-5e458d6d-ed3f-4105-a3c0-f16c8fb29813"), /data-focus-x="55"/);
	assert.match(imgTagFor(html, "special-occasion-2ce353d3-d7d0-4ffe-b4f6-0651ff1a0d6f"), /data-focus-x="70"/);
	assert.match(imgTagFor(html, "special-occasion-ba1d76b3-548f-4b6f-a9f5-5c9060f61fb9"), /data-focus-x="20"/);
	assert.match(imgTagFor(html, CITY_HALL[0][0]), /sizes="\(max-width: 1000px\) 50vw, 33vw"/);
	assert.match(imgTagFor(html, PROPOSALS[0][0]), /sizes="\(max-width: 1000px\) 50vw, 25vw"/);
	assert.match(imgTagFor(html, CITY_HALL[0][0]), /width="1200" height="800" loading="eager"/);
});

test("a missing photo is skipped, and a group with no photos is omitted", () => {
	const saved = context.galleryPages[0].items;
	try {
		context.galleryPages[0].items = saved.filter((item) => item.id !== CITY_HALL[2][0]);
		const page = render();
		assert.deepEqual(
			photoSources(sectionOf(page, "city-hall-heading")),
			CITY_HALL.filter(([id]) => id !== CITY_HALL[2][0]).map(([id]) => id),
		);
		assert.doesNotMatch(page, /Bride and groom laughing together on marble steps/);

		context.galleryPages[0].items = saved.filter((item) => !PROPOSALS.some(([id]) => id === item.id));
		const noProposals = render();
		assert.doesNotMatch(noProposals, /Proposals<\/h2>/);
		assert.doesNotMatch(noProposals, /aria-labelledby="proposals-heading"/);
		assert.match(noProposals, /aria-labelledby="city-hall-heading"/);
	} finally {
		context.galleryPages[0].items = saved;
	}
});

test("the first rendered photo is eager even when the first listed photo is missing", () => {
	const saved = context.galleryPages[0].items;
	try {
		context.galleryPages[0].items = saved.filter((item) => item.id !== CITY_HALL[0][0]);
		const page = render();
		assert.match(imgTagFor(page, CITY_HALL[1][0]), /loading="eager" fetchpriority="high"/);
	} finally {
		context.galleryPages[0].items = saved;
	}
});

test("only the two named testimonials show, in that order", () => {
	const section = sectionOf(html, "testimonials-heading");
	const first = section.indexOf("Claire did such an amazing job");
	const second = section.indexOf("Claire went out of her way");
	assert(first >= 0 && second > first, "both named testimonials must render in order");
	assert.doesNotMatch(html, /critical moments of our rally/);
	assert.match(html, /<h2 id="testimonials-heading" class="section-eyebrow">Kind words<\/h2>/);
});

test("Kind words is hidden when neither named testimonial exists", () => {
	const saved = context.portfolioContent;
	try {
		context.portfolioContent = { testimonials: [allTestimonials[1]] };
		const page = render();
		assert.doesNotMatch(page, /Kind words/);
		assert.doesNotMatch(page, /testimonials-heading/);
	} finally {
		context.portfolioContent = saved;
	}
});

test("the testimonials honour bookingConfig.showTestimonials", () => {
	const saved = context.bookingConfig.showTestimonials;
	try {
		context.bookingConfig.showTestimonials = false;
		assert.doesNotMatch(render(), /Kind words/);
	} finally {
		context.bookingConfig.showTestimonials = saved;
	}
});

test("the booking form is present and offers the new project types", () => {
	assert.match(html, /<form class="booking-form" id="booking-form" novalidate>/);
	assert.match(html, /<option>Wedding or elopement<\/option>/);
	assert.match(html, /<option>Proposal or engagement<\/option>/);
	assert.match(html, /<a class="brand-button" href="#booking-form">Request a quote<\/a>/);
});

test("the page shows no price", () => {
	assert.doesNotMatch(html, /\$/);
});

test("the page has the heading and intro copy", () => {
	assert.match(html, /<section class="detail-page booking-page city-hall-page">/);
	assert.match(html, /<h1>City Hall Weddings &amp; Proposals<\/h1>/);
	assert.match(html, /<p class="page-lead">Candid, documentary-style photos of City Hall weddings, elopements and proposals in San Francisco<\/p>/);
});

test("the Booking page links to the City Hall page after its intro", () => {
	const booking = context.renderBooking();
	assert.match(booking, /<a href="\.\/city-hall-weddings\.html">See photos and request a quote<\/a>\./);
	assert(booking.indexOf("city-hall-weddings.html") < booking.indexOf("price-switch"), "the link must sit in the header, above the prices");
});

test("the sitemap lists the City Hall page after the Booking page", () => {
	const sitemap = readFileSync(new URL("../sitemap.xml", import.meta.url), "utf8");
	const booking = sitemap.indexOf("<loc>https://clairethomas.art/booking.html</loc>");
	const cityHall = sitemap.indexOf("<loc>https://clairethomas.art/city-hall-weddings.html</loc>");
	assert(booking >= 0 && cityHall > booking, "city-hall-weddings.html must follow booking.html in the sitemap");
});
