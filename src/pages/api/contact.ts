import type { APIRoute } from "astro";
import { env } from "cloudflare:workers";

export const POST: APIRoute = async ({ request }) => {
	const requestUrl = new URL(request.url);
	const origin = request.headers.get("Origin");
	const contentType = request.headers.get("Content-Type") || "";
	const contentLength = Number(request.headers.get("Content-Length") || "0");

	if (origin) {
		try {
			if (new URL(origin).host !== requestUrl.host) {
				return new Response("Cross-site submissions are not accepted.", { status: 403 });
			}
		} catch {
			return new Response("Invalid request origin.", { status: 400 });
		}
	}
	if (!contentType.startsWith("multipart/form-data") && !contentType.startsWith("application/x-www-form-urlencoded")) {
		return new Response("Unsupported form submission.", { status: 415 });
	}
	if (!Number.isFinite(contentLength) || contentLength > 16_384) {
		return new Response("Form submission is too large.", { status: 413 });
	}

	const data = await request.formData();
	const name = data.get("name")?.toString().trim() || "";
	const phone = data.get("phone")?.toString().trim() || "";
	const email = data.get("email")?.toString().trim() || "";
	const interest = data.get("interest")?.toString().trim() || "";
	const message = data.get("message")?.toString().trim() || "";
	const honeypot = data.get("bot-field")?.toString() || "";
	const site = requestUrl.hostname === "mygeekpc.com" ? "geekpc" : "geekmac";

	const thankYou = new URL("/thank-you", request.url).toString();
	const brand = site === "geekpc" ? "MyGeekPC" : "MyGeekMac";

	// Spam check — honeypot. Pretend success.
	if (honeypot) {
		return new Response(null, { status: 303, headers: { Location: thankYou } });
	}

	// Keep public input bounded before it reaches D1, email, logs, or the AI desk.
	if (
		!name || !phone ||
		name.length > 100 || phone.length > 40 || email.length > 254 ||
		interest.length > 100 || message.length > 4_000 ||
		(email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email))
	) {
		return new Response("Name and phone are required.", { status: 400 });
	}

	const submittedAt = new Date().toISOString();
	let stored = false;

	// 1) ALWAYS persist the lead first so a submission is never lost,
	//    even if email delivery fails downstream.
	try {
		if (env.DB) {
			await env.DB.prepare(
				`CREATE TABLE IF NOT EXISTS leads (
					id INTEGER PRIMARY KEY AUTOINCREMENT,
					name TEXT, phone TEXT, email TEXT, interest TEXT, message TEXT,
					site TEXT, created_at TEXT, emailed INTEGER DEFAULT 0
				)`
			).run();

			await env.DB.prepare(
				"INSERT INTO leads (name, phone, email, interest, message, site, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)"
			)
				.bind(name, phone, email, interest, message, site, submittedAt)
				.run();
			stored = true;
		} else {
			console.error("contact: D1 binding (env.DB) missing — lead NOT stored");
		}
	} catch (e) {
		console.error("contact: D1 storage error:", e);
	}

	// 2) Send notification. Prefer the Cloudflare Email Service binding
	//    (env.EMAIL — same channel the email desk uses); Resend is the fallback.
	//    Resend's sandbox sender silently failed to reach josh@ (leads 6 and 7).
	const fromAddr = env.LEAD_FROM_EMAIL || `${brand} Leads <leads@mygeekmac.com>`;
	const toAddr = env.LEAD_TO_EMAIL || "josh@mygeekmac.com";
	const subject = `New ${brand} Lead: ${name}${interest ? ` — ${interest}` : ""}`;
	const bodyText =
		`New lead from ${brand}\n\n` +
		`Name: ${name}\nPhone: ${phone}\nEmail: ${email || "(none)"}\n` +
		`Interest: ${interest || "(none)"}\n\nMessage:\n${message || "(none)"}\n\n` +
		`Submitted: ${submittedAt}\nStored in DB: ${stored ? "yes" : "NO — check logs"}`;

	// Parse "Name <addr>" into the shape env.EMAIL.send expects.
	const fromMatch = fromAddr.match(/^(.*?)\s*<(.+)>$/);
	const fromParts = fromMatch
		? { name: fromMatch[1] || `${brand} Leads`, email: fromMatch[2] }
		: { name: `${brand} Leads`, email: fromAddr };

	let emailed = false;
	try {
		if (env.EMAIL) {
			await env.EMAIL.send({ to: toAddr, from: fromParts, subject, text: bodyText });
			emailed = true;
		} else if (env.RESEND_API_KEY) {
			const res = await fetch("https://api.resend.com/emails", {
				method: "POST",
				headers: {
					"Content-Type": "application/json",
					Authorization: `Bearer ${env.RESEND_API_KEY}`,
				},
				body: JSON.stringify({
					from: fromAddr,
					to: [toAddr],
					reply_to: email || undefined,
					subject,
					text: bodyText,
				}),
			});
			if (res.ok) {
				emailed = true;
			} else {
				console.error("contact: Resend failed", res.status, await res.text());
			}
		} else {
			console.error("contact: no email transport configured (EMAIL binding or RESEND_API_KEY)");
		}
	} catch (e) {
		console.error("contact: email notification error:", e);
	}

	// 3) Hand the question to the AI email desk so the visitor gets a reply.
	//    Email transport can't make this hop (Email Service rewrites the
	//    envelope to bounces@cf-bounce.*, which the desk's own bounce filter
	//    archives), so the form calls the desk's authenticated inject API.
	//    The desk applies its normal filters, rate limits, and escalation.
	if (env.DESK_URL && env.DESK_TOKEN && email && message) {
		try {
			const res = await fetch(`${env.DESK_URL}/api/inject`, {
				method: "POST",
				headers: {
					"Content-Type": "application/json",
					Authorization: `Bearer ${env.DESK_TOKEN}`,
				},
				body: JSON.stringify({
					from: email,
					subject: `Website question from ${name}`,
					text: message,
				}),
			});
			if (!res.ok) {
				console.error("contact: desk handoff failed", res.status, await res.text());
			}
		} catch (e) {
			console.error("contact: desk handoff failed:", e);
		}
	}

	// Mark the lead as emailed for later reconciliation.
	if (stored && emailed && env.DB) {
		try {
			await env.DB.prepare(
				"UPDATE leads SET emailed = 1 WHERE created_at = ? AND name = ?"
			)
				.bind(submittedAt, name)
				.run();
		} catch (e) {
			console.error("contact: emailed-flag update failed:", e);
		}
	}

	return new Response(null, { status: 303, headers: { Location: thankYou } });
};
