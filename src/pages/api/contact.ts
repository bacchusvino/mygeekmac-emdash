import type { APIRoute } from "astro";
import { env } from "cloudflare:workers";

export const POST: APIRoute = async ({ request }) => {
	const data = await request.formData();
	const name = data.get("name")?.toString().trim() || "";
	const phone = data.get("phone")?.toString().trim() || "";
	const email = data.get("email")?.toString().trim() || "";
	const interest = data.get("interest")?.toString().trim() || "";
	const message = data.get("message")?.toString().trim() || "";
	const honeypot = data.get("bot-field")?.toString() || "";
	const site = data.get("site")?.toString() || "geekmac";

	const thankYou = new URL("/thank-you", request.url).toString();
	const brand = site === "geekpc" ? "MyGeekPC" : "MyGeekMac";

	// Spam check — honeypot. Pretend success.
	if (honeypot) {
		return new Response(null, { status: 303, headers: { Location: thankYou } });
	}

	// Basic validation
	if (!name || !phone) {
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

	// 2) Send notification. Prefer Resend (RESEND_API_KEY); otherwise use a
	//    Cloudflare Email Routing send binding (env.EMAIL) if configured.
	const fromAddr = env.LEAD_FROM_EMAIL || `${brand} Leads <leads@mygeekmac.com>`;
	const toAddr = env.LEAD_TO_EMAIL || "josh@mygeekmac.com";
	const subject = `New ${brand} Lead: ${name}${interest ? ` — ${interest}` : ""}`;
	const bodyText =
		`New lead from ${brand}\n\n` +
		`Name: ${name}\nPhone: ${phone}\nEmail: ${email || "(none)"}\n` +
		`Interest: ${interest || "(none)"}\n\nMessage:\n${message || "(none)"}\n\n` +
		`Submitted: ${submittedAt}\nStored in DB: ${stored ? "yes" : "NO — check logs"}`;

	let emailed = false;
	try {
		if (env.RESEND_API_KEY) {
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
		} else if (env.EMAIL) {
			await env.EMAIL.send({ to: toAddr, from: fromAddr, subject, text: bodyText });
			emailed = true;
		} else {
			console.error("contact: no email transport configured (set RESEND_API_KEY)");
		}
	} catch (e) {
		console.error("contact: email notification error:", e);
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
