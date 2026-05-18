import { defineMiddleware } from "astro:middleware";

export const onRequest = defineMiddleware(async (context, next) => {
	const hostname = context.request.headers.get("host") || "";

	// Permanent redirect: mygeekpc.com is consolidating into mygeekmac.com
	// (business decision 2026-05-18). Every request on the PC hostname
	// returns a 301 to the Mac homepage. Path is intentionally NOT preserved
	// per business decision. This fires before any other work so we never
	// render or query the database for redirected traffic.
	if (hostname.toLowerCase().includes("mygeekpc")) {
		return new Response(null, {
			status: 301,
			headers: {
				Location: "https://mygeekmac.com/",
				"Cache-Control": "public, max-age=3600",
			},
		});
	}

	const site = hostname.includes("mygeekpc") ? "geekpc" : "geekmac";
	context.locals.site = site;
	context.locals.ga4Id =
		site === "geekpc" ? "G-E4Q29203RC" : "G-9C8FX748QC";

	const response = await next();

	// Explicitly declare charset=utf-8 on HTML responses. Browsers fall back
	// to the <meta charset> in <head>, but well-behaved crawlers and older
	// scrapers prefer the HTTP header. Cheap SEO/correctness win.
	const contentType = response.headers.get("content-type") || "";
	if (
		contentType.toLowerCase().startsWith("text/html") &&
		!contentType.toLowerCase().includes("charset")
	) {
		const headers = new Headers(response.headers);
		headers.set("content-type", "text/html; charset=utf-8");
		return new Response(response.body, {
			status: response.status,
			statusText: response.statusText,
			headers,
		});
	}

	return response;
});
