// Free webinar registration (no payment).
// Form -> this endpoint -> Zoom unique link -> email to user -> Google Sheet -> admin alert.

const nodemailer = require("nodemailer");

const webinarName = () => process.env.FREE_WEBINAR_NAME || "Sales Mastery Live Webinar";

function esc(s) {
  return String(s == null ? "" : s)
    .replace(/&/g, "&amp;").replace(/</g, "&lt;")
    .replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}

function clean(v, max) {
  return String(v == null ? "" : v).replace(/[\r\n\t]+/g, " ").trim().slice(0, max);
}

async function registerOnZoom(name, email, meetingId) {
  const { ZOOM_ACCOUNT_ID, ZOOM_CLIENT_ID, ZOOM_CLIENT_SECRET } = process.env;
  if (!ZOOM_ACCOUNT_ID || !ZOOM_CLIENT_ID || !ZOOM_CLIENT_SECRET || !meetingId) {
    throw new Error("Zoom env variables or FREE_ZOOM_MEETING_ID missing");
  }
  const basic = Buffer.from(`${ZOOM_CLIENT_ID}:${ZOOM_CLIENT_SECRET}`).toString("base64");
  const tokenRes = await fetch(
    `https://zoom.us/oauth/token?grant_type=account_credentials&account_id=${ZOOM_ACCOUNT_ID}`,
    { method: "POST", headers: { Authorization: `Basic ${basic}`, "Content-Type": "application/x-www-form-urlencoded" } }
  );
  const tokenData = await tokenRes.json();
  if (!tokenData.access_token) throw new Error("Zoom token failed: " + JSON.stringify(tokenData));

  const parts = name.split(/\s+/).filter(Boolean);
  const regRes = await fetch(`https://api.zoom.us/v2/meetings/${meetingId}/registrants`, {
    method: "POST",
    headers: { Authorization: `Bearer ${tokenData.access_token}`, "Content-Type": "application/json" },
    body: JSON.stringify({ first_name: parts[0] || "Guest", last_name: parts.slice(1).join(" ") || ".", email }),
  });
  const reg = await regRes.json();
  if (!reg.join_url) throw new Error("Zoom registrant failed: " + JSON.stringify(reg));
  return reg.join_url;
}

function mailer() {
  return nodemailer.createTransport({
    service: "gmail",
    auth: { user: process.env.MAIL_USER, pass: process.env.MAIL_APP_PASSWORD },
  });
}

async function sendConfirmation(d, zoomLink) {
  const date = process.env.FREE_SESSION_DATE || "To be announced";
  const time = process.env.FREE_SESSION_TIME || "To be announced";
  const zoomBlock = zoomLink
    ? `<p style="margin:0 0 6px"><b>Your Zoom link:</b></p>
       <p style="margin:0 0 6px"><a href="${esc(zoomLink)}" style="color:#e11d48">${esc(zoomLink)}</a></p>
       `
    : `<p style="margin:0">Your Zoom link will be emailed to you shortly.</p>`;

  await mailer().sendMail({
    from: `"Coach Shruti Tiwari" <${process.env.MAIL_USER}>`,
    to: d.email,
    subject: `You're registered: ${webinarName()}`,
    html: `
    <div style="font-family:Arial,sans-serif;max-width:560px;margin:auto">
      <div style="background:#1c1c2e;padding:24px;text-align:center;border-radius:12px 12px 0 0">
        <h1 style="color:#fb7185;margin:0;font-size:22px">${esc(webinarName())}</h1>
      </div>
      <div style="background:#fff;padding:28px;border:1px solid #eee;border-radius:0 0 12px 12px;color:#333;line-height:1.5">
        <h2 style="margin-top:0">Hi ${esc(d.name)}, your seat is confirmed!</h2>
        <p>Thank you for registering. We are excited to have you with us.</p>
        <div style="background:#ffe4e8;border-left:4px solid #e11d48;padding:14px 16px;border-radius:4px;margin:18px 0">
          <b>Date:</b> ${esc(date)}<br><b>Time:</b> ${esc(time)}<br><b>Format:</b> Live on Zoom
        </div>
        ${zoomBlock}
        <p style="color:#888;font-size:13px;margin-top:24px">Team Shruti Tiwari</p>
      </div>
    </div>`,
  });
}

async function sendAdminAlert(d, problems) {
  const to = process.env.ADMIN_EMAIL || process.env.MAIL_USER;
  const issues = problems.length
    ? `<p style="color:#b04040"><b>Needs attention:</b><br>${problems.map(esc).join("<br>")}</p>` : "";
  await mailer().sendMail({
    from: `"Registration Alert" <${process.env.MAIL_USER}>`,
    to,
    subject: `New free registration: ${d.name} (${webinarName()})`,
    html: `${issues}<p><b>Name:</b> ${esc(d.name)}<br><b>Email:</b> ${esc(d.email)}<br>
      <b>Phone:</b> ${esc(d.phone)}<br><b>City:</b> ${esc(d.city)}<br>
      <b>Profession:</b> ${esc(d.profession)}<br><b>Time:</b> ${esc(d.timestamp)}</p>`,
  });
}

async function saveToSheet(d) {
  const url = process.env.FREE_SHEET_URL;
  if (!url) throw new Error("FREE_SHEET_URL missing");
  const res = await fetch(url, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      timestamp: d.timestamp,
      payment_id: "FREE-" + d.email.toLowerCase(), // unique per email, so the sheet skips repeats
      name: d.name, email: d.email, phone: d.phone, city: d.city,
      profession: d.profession, other_profession: "", amount: "FREE", source: webinarName(),
    }),
  });
  if (!res.ok) throw new Error("Sheet responded " + res.status);
}

module.exports = async function handler(req, res) {
  if (req.method !== "POST") return res.status(405).json({ error: "Method not allowed" });

  let body = req.body || {};
  if (typeof body === "string") { try { body = JSON.parse(body); } catch (e) { body = {}; } }

  // Honeypot: real users never fill this hidden field, bots usually do.
  if (body.website) return res.status(200).json({ success: true });

  const d = {
    name: clean(body.name, 80),
    email: clean(body.email, 120).toLowerCase(),
    phone: clean(body.phone, 20).replace(/[^\d+]/g, ""),
    city: clean(body.city, 60),
    profession: clean(body.profession, 80),
    timestamp: new Date().toLocaleString("en-IN", { timeZone: "Asia/Kolkata" }),
  };

  const phoneDigits = d.phone.replace(/\D/g, "");
  if (d.name.length < 2) return res.status(400).json({ error: "Please enter your full name." });
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(d.email)) return res.status(400).json({ error: "Please enter a valid email address." });
  if (phoneDigits.length < 10 || phoneDigits.length > 13) return res.status(400).json({ error: "Please enter a valid mobile number." });
  if (!d.city) return res.status(400).json({ error: "Please enter your city." });
  if (!d.profession) return res.status(400).json({ error: "Please select your profession." });

  const problems = [];

  // Everyone gets the same Zoom link (FREE_ZOOM_LINK). No Zoom API needed.
  // If FREE_ZOOM_LINK is not set, fall back to unique registration links.
  let zoomLink = (process.env.FREE_ZOOM_LINK || "").trim();
  if (!zoomLink) {
    try {
      zoomLink = await registerOnZoom(d.name, d.email, process.env.FREE_ZOOM_MEETING_ID);
    } catch (e) {
      console.error("Zoom error:", e.message);
      problems.push("Zoom link could not be created: " + e.message);
    }
  }

  try {
    await sendConfirmation(d, zoomLink);
  } catch (e) {
    console.error("Confirmation email error:", e.message);
    return res.status(500).json({ error: "We could not send your confirmation email. Please try again." });
  }

  try { await saveToSheet(d); } catch (e) { console.error("Sheet error:", e.message); problems.push("Google Sheet entry failed: " + e.message); }
  try { await sendAdminAlert(d, problems); } catch (e) { console.error("Admin alert error:", e.message); }

  return res.status(200).json({ success: true });
};
