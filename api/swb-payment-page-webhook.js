// Razorpay Payment Page webhook: Sales Warrior Blueprint + Bootcamp
// Event: payment.captured
// On a successful payment: registers the buyer on Zoom (unique link),
// emails them the confirmation, alerts the admin and saves a row to Google Sheet.

const crypto = require("crypto");
const nodemailer = require("nodemailer");

// One webhook serves both products. The payment amount decides which one it is.
// Each product has its own Zoom meeting, Sheet URL and session date/time.
function getProducts() {
  return [
    {
      name: "Sales Warrior Blueprint",
      amountPaise: Number(process.env.BP_AMOUNT_PAISE || 29900),
      sheetUrl: process.env.BLUEPRINT_SHEET_URL,
      meetingId: process.env.ZOOM_MEETING_ID,
      date: process.env.BP_SESSION_DATE,
      time: process.env.BP_SESSION_TIME,
    },
    {
      name: "Sales Warrior Bootcamp",
      amountPaise: Number(process.env.BOOTCAMP_AMOUNT_PAISE || 1599900),
      sheetUrl: process.env.BOOTCAMP_SHEET_URL,
      meetingId: process.env.BOOTCAMP_ZOOM_MEETING_ID,
      date: process.env.BOOTCAMP_SESSION_DATE,
      time: process.env.BOOTCAMP_SESSION_TIME,
    },
  ];
}

// Vercel must not parse the body: we need the raw bytes to verify the signature.
// (Defined at the bottom, after module.exports.)

function readRawBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    req.on("data", (c) => chunks.push(c));
    req.on("end", () => resolve(Buffer.concat(chunks)));
    req.on("error", reject);
  });
}

function verifySignature(raw, signature, secret) {
  const expected = crypto.createHmac("sha256", secret).update(raw).digest("hex");
  const a = Buffer.from(expected);
  const b = Buffer.from(String(signature || ""));
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

function esc(s) {
  return String(s == null ? "" : s)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

// Razorpay custom-field keys can come in different shapes ("Name", "full_name",
// "Others (Please Specify)"), so we match on a normalised key.
function normKey(k) {
  return String(k).toLowerCase().replace(/[^a-z0-9]/g, "");
}

function pickField(notes, names) {
  for (const [k, v] of Object.entries(notes)) {
    if (names.includes(normKey(k)) && v) return String(v).trim();
  }
  return "";
}

function pickOther(notes) {
  for (const [k, v] of Object.entries(notes)) {
    if (normKey(k).startsWith("other") && v) return String(v).trim();
  }
  return "";
}

async function registerOnZoom(name, email, meetingId) {
  const { ZOOM_ACCOUNT_ID, ZOOM_CLIENT_ID, ZOOM_CLIENT_SECRET } = process.env;
  const ZOOM_MEETING_ID = meetingId;
  if (!ZOOM_ACCOUNT_ID || !ZOOM_CLIENT_ID || !ZOOM_CLIENT_SECRET || !ZOOM_MEETING_ID) {
    throw new Error("Zoom env variables or meeting ID missing for this product");
  }

  const basic = Buffer.from(`${ZOOM_CLIENT_ID}:${ZOOM_CLIENT_SECRET}`).toString("base64");
  const tokenRes = await fetch(
    `https://zoom.us/oauth/token?grant_type=account_credentials&account_id=${ZOOM_ACCOUNT_ID}`,
    {
      method: "POST",
      headers: {
        Authorization: `Basic ${basic}`,
        "Content-Type": "application/x-www-form-urlencoded",
      },
    }
  );
  const tokenData = await tokenRes.json();
  if (!tokenData.access_token) {
    throw new Error("Zoom token failed: " + JSON.stringify(tokenData));
  }

  const parts = String(name || "").trim().split(/\s+/).filter(Boolean);
  const regRes = await fetch(
    `https://api.zoom.us/v2/meetings/${ZOOM_MEETING_ID}/registrants`,
    {
      method: "POST",
      headers: {
        Authorization: `Bearer ${tokenData.access_token}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        first_name: parts[0] || "Guest",
        last_name: parts.slice(1).join(" ") || ".",
        email,
      }),
    }
  );
  const reg = await regRes.json();
  if (!reg.join_url) {
    throw new Error("Zoom registrant failed: " + JSON.stringify(reg));
  }
  return reg.join_url;
}

function mailer() {
  return nodemailer.createTransport({
    service: "gmail",
    auth: { user: process.env.MAIL_USER, pass: process.env.MAIL_APP_PASSWORD },
  });
}

async function sendConfirmation({ product, name, email, paymentId, zoomLink, amountRupees }) {
  const date = product.date || "To be announced";
  const time = product.time || "To be announced";
  const wa = process.env.WHATSAPP_GROUP_LINK;

  const zoomBlock = zoomLink
    ? `<p style="margin:0 0 6px"><b>Your personal Zoom link:</b></p>
       <p style="margin:0 0 6px"><a href="${esc(zoomLink)}" style="color:#c8923a">${esc(zoomLink)}</a></p>
       <p style="margin:0;color:#b04040;font-size:12px">This link is unique to you. Please do not share it.</p>`
    : `<p style="margin:0">Your personal Zoom link will be emailed to you shortly.</p>`;

  const waBlock = wa
    ? `<p style="margin:24px 0 8px"><b>Join the WhatsApp community for updates and reminders:</b></p>
       <a href="${esc(wa)}" style="display:inline-block;background:#25D366;color:#fff;padding:12px 22px;border-radius:6px;text-decoration:none;font-weight:bold">Join WhatsApp Group</a>`
    : "";

  const html = `
  <div style="font-family:Arial,sans-serif;max-width:560px;margin:auto">
    <div style="background:#1c1c2e;padding:24px;text-align:center;border-radius:12px 12px 0 0">
      <h1 style="color:#f5a000;margin:0;font-size:22px">${esc(product.name)}</h1>
    </div>
    <div style="background:#fff;padding:28px;border:1px solid #eee;border-radius:0 0 12px 12px;color:#333;line-height:1.5">
      <h2 style="margin-top:0">Hi ${esc(name || "there")}, your seat is confirmed!</h2>
      <p>Thank you for registering. We are excited to have you with us.</p>
      <div style="background:#fdf0d4;border-left:4px solid #c8923a;padding:14px 16px;border-radius:4px;margin:18px 0">
        <b>Date:</b> ${esc(date)}<br>
        <b>Time:</b> ${esc(time)}<br>
        <b>Format:</b> Live on Zoom
      </div>
      ${zoomBlock}
      ${waBlock}
      <p style="color:#888;font-size:13px;margin-top:24px">Payment ID: ${esc(paymentId)} &middot; Amount paid: &#8377;${esc(amountRupees)}</p>
      <p style="color:#888;font-size:13px">Team Shruti Tiwari</p>
    </div>
  </div>`;

  await mailer().sendMail({
    from: `"Coach Shruti Tiwari" <${process.env.MAIL_USER}>`,
    to: email,
    subject: `Seat confirmed: ${product.name}`,
    html,
  });
}

async function sendAdminAlert(d, problems, product) {
  const to = process.env.ADMIN_EMAIL || process.env.MAIL_USER;
  const issues = problems.length
    ? `<p style="color:#b04040"><b>Needs attention:</b><br>${problems.map(esc).join("<br>")}</p>`
    : "";
  await mailer().sendMail({
    from: `"Registration Alert" <${process.env.MAIL_USER}>`,
    to,
    subject: `New registration: ${d.name || d.email} (${product.name})`,
    html: `${issues}
      <p><b>Name:</b> ${esc(d.name)}<br>
      <b>Email:</b> ${esc(d.email)}<br>
      <b>Phone:</b> ${esc(d.phone)}<br>
      <b>City:</b> ${esc(d.city)}<br>
      <b>Profession:</b> ${esc(d.profession)} ${d.other ? "(" + esc(d.other) + ")" : ""}<br>
      <b>Payment ID:</b> ${esc(d.paymentId)}<br>
      <b>Time:</b> ${esc(d.timestamp)}</p>`,
  });
}

// WhatsApp Cloud API (Meta). Sends the unique Zoom link using an approved template.
// Skipped automatically if the WA_* variables are not set.
function waNumber(raw) {
  const digits = String(raw || "").replace(/\D/g, "");
  if (digits.length === 10) return "91" + digits; // assume India if no country code
  return digits;
}

async function sendWhatsApp(d, zoomLink, product) {
  const { WA_PHONE_NUMBER_ID, WA_ACCESS_TOKEN, WA_TEMPLATE_NAME } = process.env;
  if (!WA_PHONE_NUMBER_ID || !WA_ACCESS_TOKEN || !WA_TEMPLATE_NAME) return false;

  const to = waNumber(d.phone);
  if (to.length < 11) throw new Error("Invalid phone for WhatsApp: " + d.phone);

  const version = process.env.WA_API_VERSION || "v23.0";
  const clean = (t) => String(t || "").replace(/[\n\t]+/g, " ").trim() || "-";

  const res = await fetch(`https://graph.facebook.com/${version}/${WA_PHONE_NUMBER_ID}/messages`, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${WA_ACCESS_TOKEN}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      messaging_product: "whatsapp",
      to,
      type: "template",
      template: {
        name: WA_TEMPLATE_NAME,
        language: { code: process.env.WA_TEMPLATE_LANG || "en" },
        components: [
          {
            type: "body",
            parameters: [
              { type: "text", text: clean(d.name || "there") },
              { type: "text", text: clean(product.date || "To be announced") },
              { type: "text", text: clean(product.time || "To be announced") },
              { type: "text", text: clean(zoomLink) },
            ],
          },
        ],
      },
    }),
  });
  const data = await res.json();
  if (!res.ok) throw new Error("WhatsApp failed: " + JSON.stringify(data));
  return true;
}

async function saveToSheet(d, product) {
  const url = product.sheetUrl;
  if (!url) throw new Error("Sheet URL missing for " + product.name);
  const res = await fetch(url, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      timestamp: d.timestamp,
      payment_id: d.paymentId,
      name: d.name,
      email: d.email,
      phone: d.phone,
      city: d.city,
      profession: d.profession,
      other_profession: d.other,
      amount: "₹" + d.amountRupees,
      source: product.name,
    }),
  });
  if (!res.ok) throw new Error("Sheet responded " + res.status);
}

async function handler(req, res) {
  if (req.method !== "POST") return res.status(405).json({ error: "Method not allowed" });

  const secret = process.env.RAZORPAY_WEBHOOK_SECRET;
  if (!secret) {
    console.error("RAZORPAY_WEBHOOK_SECRET missing");
    return res.status(500).json({ error: "Server not configured" });
  }

  const raw = await readRawBody(req);
  if (!verifySignature(raw, req.headers["x-razorpay-signature"], secret)) {
    return res.status(400).json({ error: "Invalid signature" });
  }

  let event;
  try {
    event = JSON.parse(raw.toString("utf8"));
  } catch (e) {
    return res.status(400).json({ error: "Bad JSON" });
  }

  if (event.event !== "payment.captured") {
    return res.status(200).json({ ignored: event.event });
  }

  const p = (event.payload && event.payload.payment && event.payload.payment.entity) || {};

  // The amount tells us which product was bought. Anything else is ignored
  // (other pages / products on the same Razorpay account).
  const product = getProducts().find((x) => x.amountPaise === p.amount);
  if (!product) {
    return res.status(200).json({ ignored: "different amount" });
  }

  const notes = Array.isArray(p.notes) ? {} : p.notes || {};
  const d = {
    paymentId: p.id,
    email: p.email || pickField(notes, ["email"]),
    phone: p.contact || pickField(notes, ["phone", "mobile"]),
    name: pickField(notes, ["name", "fullname", "yourname"]),
    city: pickField(notes, ["city"]),
    profession: pickField(notes, ["profession"]),
    other: pickOther(notes),
    amountRupees: String(p.amount / 100),
    timestamp: new Date().toLocaleString("en-IN", { timeZone: "Asia/Kolkata" }),
  };

  if (!d.paymentId || !d.email) {
    console.error("Missing payment id or email", JSON.stringify({ id: p.id, hasEmail: !!d.email }));
    return res.status(200).json({ error: "Missing payment id or email" });
  }

  const problems = [];

  // 1. Zoom unique link (a failure must not block the confirmation email)
  let zoomLink = "";
  try {
    zoomLink = await registerOnZoom(d.name, d.email, product.meetingId);
  } catch (e) {
    console.error("Zoom error:", e.message);
    problems.push("Zoom link could not be created: " + e.message);
  }

  // 2. Confirmation email. If this fails we return 500 so Razorpay retries.
  try {
    await sendConfirmation({
      product,
      name: d.name,
      email: d.email,
      paymentId: d.paymentId,
      zoomLink,
      amountRupees: d.amountRupees,
    });
  } catch (e) {
    console.error("Confirmation email error:", e.message);
    return res.status(500).json({ error: "Email failed" });
  }

  // 2b. WhatsApp with the unique Zoom link (failure does not trigger a retry)
  if (zoomLink) {
    try {
      await sendWhatsApp(d, zoomLink, product);
    } catch (e) {
      console.error("WhatsApp error:", e.message);
      problems.push("WhatsApp message failed: " + e.message);
    }
  }

  // 3. Google Sheet (does not trigger a retry, to avoid duplicate emails)
  try {
    await saveToSheet(d, product);
  } catch (e) {
    console.error("Sheet error:", e.message);
    problems.push("Google Sheet entry failed: " + e.message);
  }

  // 4. Admin alert
  try {
    await sendAdminAlert(d, problems, product);
  } catch (e) {
    console.error("Admin alert error:", e.message);
  }

  return res.status(200).json({ success: true });
}

module.exports = handler;
module.exports.config = { api: { bodyParser: false } };
