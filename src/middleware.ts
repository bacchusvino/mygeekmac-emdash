import { defineMiddleware } from "astro:middleware";

const CSP_REPORT_ONLY = [
	"default-src 'self'",
	"base-uri 'self'",
	"object-src 'none'",
	"frame-ancestors 'self'",
	"form-action 'self'",
	"img-src 'self' data: https:",
	"font-src 'self' data:",
	"style-src 'self' 'unsafe-inline'",
	"script-src 'self' 'unsafe-inline' https://www.googletagmanager.com",
	"connect-src 'self' https://www.google-analytics.com https://region1.google-analytics.com",
	"worker-src 'self' blob:",
	"upgrade-insecure-requests",
].join("; ");

function applySecurityHeaders(headers: Headers) {
	// Start CSP in report-only mode so unexpected dependencies are visible
	// before enforcement can break the public site or EmDash admin.
	headers.set("Content-Security-Policy-Report-Only", CSP_REPORT_ONLY);
	headers.set("Strict-Transport-Security", "max-age=2592000");
	headers.set("X-Content-Type-Options", "nosniff");
	headers.set("X-Frame-Options", "SAMEORIGIN");
	headers.set("Referrer-Policy", "strict-origin-when-cross-origin");
	headers.set("Permissions-Policy", "camera=(), microphone=(), geolocation=(), payment=()");
}

export const onRequest = defineMiddleware(async (context, next) => {
	const hostname = context.request.headers.get("host") || "";

	// Permanent redirect: mygeekpc.com is consolidating into mygeekmac.com
	// (business decision 2026-05-18). Every request on the PC hostname
	// returns a 301 to the Mac homepage. Path is intentionally NOT preserved.
	if (hostname.toLowerCase().includes("mygeekpc")) {
		const headers = new Headers({
			Location: "https://mygeekmac.com/",
			"Cache-Control": "public, max-age=3600",
		});
		applySecurityHeaders(headers);
		return new Response(null, { status: 301, headers });
	}

	const site = hostname.includes("mygeekpc") ? "geekpc" : "geekmac";
	context.locals.site = site;
	context.locals.ga4Id =
		site === "geekpc" ? "G-E4Q29203RC" : "G-9C8FX748QC";

	const response = await next();
	const headers = new Headers(response.headers);

	// Explicitly declare charset=utf-8 on HTML responses. Browsers fall back
	// to the meta tag, but crawlers prefer the HTTP header.
	const contentType = headers.get("content-type") || "";
	if (
		contentType.toLowerCase().startsWith("text/html") &&
		!contentType.toLowerCase().includes("charset")
	) {
		headers.set("content-type", "text/html; charset=utf-8");
	}

	applySecurityHeaders(headers);
	return new Response(response.body, {
		status: response.status,
		statusText: response.statusText,
		headers,
	});
});
