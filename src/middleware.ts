import { defineMiddleware } from "astro:middleware";

export const onRequest = defineMiddleware(async (context, next) => {
	const hostname = context.request.headers.get("host") || "";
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
