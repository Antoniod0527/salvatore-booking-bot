import express from "express";
import { google } from "googleapis";
import * as chrono from "chrono-node";
import dotenv from "dotenv";
import cors from "cors";
import crypto from "crypto";
import fs from "fs";
import path from "path";
import OpenAI from "openai";

dotenv.config();

const PORT = process.env.PORT || 5000;
const TOKENS_PATH = path.resolve("tokens.json");

const openai = new OpenAI({ apiKey: process.env.OPENAI_API_KEY });

// collapses extra spaces in what the user typed
function cleanText(text) {
  return text.replace(/\s+/g, " ").trim();
}

// ---------- google auth ----------

const oAuth2Client = new google.auth.OAuth2(
  process.env.GOOGLE_CLIENT_ID,
  process.env.GOOGLE_CLIENT_SECRET,
  process.env.GOOGLE_REDIRECT_URI || `http://localhost:${PORT}/auth/callback`
);

// tokens.json is created by the /auth flow and stays local (it's in .gitignore)
if (fs.existsSync(TOKENS_PATH)) {
  oAuth2Client.setCredentials(JSON.parse(fs.readFileSync(TOKENS_PATH, "utf8")));
  console.log("Loaded Google tokens");
} else {
  console.log(`No tokens.json yet. Visit http://localhost:${PORT}/auth to connect Google.`);
}

const calendar = google.calendar({ version: "v3", auth: oAuth2Client });
const sheets = google.sheets({ version: "v4", auth: oAuth2Client });

const app = express();
app.use(cors({ origin: process.env.FRONTEND_ORIGIN || "http://localhost:3000" }));
app.use(express.json());

app.get("/auth", (req, res) => {
  const url = oAuth2Client.generateAuthUrl({
    access_type: "offline",
    prompt: "consent",
    scope: [
      "https://www.googleapis.com/auth/calendar.events",
      "https://www.googleapis.com/auth/spreadsheets",
    ],
  });
  res.redirect(url);
});

app.get("/auth/callback", async (req, res) => {
  const code = req.query.code;
  if (!code) return res.status(400).send("Missing authorization code.");

  try {
    const { tokens } = await oAuth2Client.getToken(code);
    oAuth2Client.setCredentials(tokens);
    fs.writeFileSync(TOKENS_PATH, JSON.stringify(tokens, null, 2));
    console.log("Saved Google tokens");
    res.send("Google connected. You can close this tab.");
  } catch (err) {
    console.error("Error getting tokens:", err.message);
    res.status(500).send("Failed to connect Google.");
  }
});

// ---------- saving bookings ----------

function normalizeTime(str) {
  if (!str) return "00:00:00";
  let hour = 0;
  let minute = 0;
  const m = str.trim().toLowerCase().match(/(\d{1,2})(?::(\d{2}))?\s*(am|pm)?/);
  if (m) {
    hour = parseInt(m[1]);
    minute = parseInt(m[2] || "0");
    if (m[3] === "pm" && hour < 12) hour += 12;
    if (m[3] === "am" && hour === 12) hour = 0;
  }
  return `${String(hour).padStart(2, "0")}:${String(minute).padStart(2, "0")}:00`;
}

async function saveBooking(booking) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(booking.date)) {
    const parsed = chrono.parseDate(booking.date);
    if (parsed) booking.date = parsed.toISOString().split("T")[0];
  }

  const start = new Date(`${booking.date}T${normalizeTime(booking.startTime || "12:00")}`);
  let end = new Date(`${booking.date}T${normalizeTime(booking.endTime || "13:00")}`);
  // if the end time is missing or before the start, default to one hour
  if (end <= start) end = new Date(start.getTime() + 60 * 60 * 1000);

  const event = {
    summary: `Banquet: ${booking.eventType || "Event"}`,
    description: `Customer: ${booking.email}\nGuests: ${booking.partySize}\nFood: ${booking.food}`,
    start: { dateTime: start.toISOString(), timeZone: "America/New_York" },
    end: { dateTime: end.toISOString(), timeZone: "America/New_York" },
  };

  try {
    const result = await calendar.events.insert({
      calendarId: process.env.CALENDAR_ID || "primary",
      requestBody: event,
    });
    console.log("Calendar event created:", result.data.htmlLink);
  } catch (err) {
    console.error("Calendar insert failed:", err.message);
  }

  await sheets.spreadsheets.values.append({
    spreadsheetId: process.env.SHEET_ID,
    range: "Bookings!A1",
    valueInputOption: "RAW",
    requestBody: {
      values: [[
        booking.date,
        booking.startTime,
        booking.endTime,
        booking.eventType,
        booking.partySize,
        booking.food,
        booking.email,
        booking.phone,
        booking.decor || "None",
        booking.extras || "None",
      ]],
    },
  });
  console.log("Booking added to sheet");
}

// ---------- chat ----------

const SYSTEM_PROMPT =
  "You are Salvatore AI, a polite, friendly banquet booking assistant for Salvatore's Italian Grill. Ask one question at a time and keep answers short.";

const CONTACT = "For immediate help call 330.422.3304 or email salvatoresHowland@gmail.com.";

const stepPrompts = {
  0: "Hi there! I'm the Salvatore's assistant. I can help you book a banquet or answer questions. Would you like to book a banquet or ask a question?",
  2: "Wonderful, what date would you like to book your banquet for?",
  3: "Got it! What time would you like your event to start and end? For example '6pm' or '6pm-9pm'.",
  4: "Perfect. How many guests are you expecting?",
  5: `Noted. What type of event is this? Some options:
- Anniversary Party
- Bar/Bat Mitzvah
- Birthday Party
- Business Meeting
- Charity Event
- Corporate Event
- Engagement Party
- Wedding Reception
- Graduation Party
- Holiday Party`,
  6: "Sounds great! What kind of food or catering would you like?",
  7: "Could you give me a contact email so we can send a confirmation?",
  8: "Thanks! And a phone number for quick contact?",
  9: "Would you like any specific decor or theme for the event?",
  10: "Any other special requests you'd like noted?",
};

const sessions = {};

function newSession() {
  return {
    step: 0,
    booking: {
      date: null,
      startTime: null,
      endTime: null,
      partySize: null,
      eventType: null,
      food: null,
      email: null,
      phone: null,
      decor: null,
      extras: null,
    },
    history: [{ role: "system", content: SYSTEM_PROMPT }],
  };
}

function sendText(res, text) {
  for (let i = 0; i < text.length; i += 40) {
    res.write(`data: ${text.slice(i, i + 40).replace(/\n/g, "\\n")}\n\n`);
  }
  res.write("data: [DONE]\n\n");
  res.end();
}

function isBookingIntent(msg) {
  const lower = msg.toLowerCase();
  return ["book", "banquet", "reserve", "party", "event"].some((w) => lower.includes(w));
}

// pulls a date and time out of free text, like "next friday at 6"
function parseDateTime(message) {
  const results = chrono.parse(message, new Date(), { forwardDate: true });
  if (!results.length) return { date: null, time: null };

  let date = results[0].start.date();
  const now = new Date();
  if (!results[0].start.isCertain("year") && date < now) {
    date.setFullYear(now.getFullYear() + 1);
  }
  date = new Date(date.getTime() - date.getTimezoneOffset() * 60 * 1000);
  const iso = date.toISOString();
  return { date: iso.split("T")[0], time: iso.split("T")[1].slice(0, 5) };
}

function summaryText(b) {
  return [
    `Date: ${b.date || "TBD"}`,
    `Time: ${b.startTime || "TBD"}${b.endTime ? " - " + b.endTime : ""}`,
    `Guests: ${b.partySize || "TBD"}`,
    `Event: ${b.eventType || "TBD"}`,
    `Food: ${b.food || "TBD"}`,
    `Email: ${b.email || "TBD"}`,
    `Phone: ${b.phone || "TBD"}`,
    `Decor: ${b.decor || "None"}`,
    `Requests: ${b.extras || "None"}`,
  ].join("\n");
}

async function answerWithAI(res, session, message) {
  session.history.push({ role: "user", content: message });
  let reply = "";

  try {
    const stream = await openai.chat.completions.create({
      model: "gpt-4o-mini",
      messages: session.history,
      stream: true,
    });
    for await (const chunk of stream) {
      const content = chunk.choices?.[0]?.delta?.content;
      if (content) {
        reply += content;
        res.write(`data: ${content.replace(/\n/g, "\\n")}\n\n`);
      }
    }
  } catch (err) {
    console.error("OpenAI error:", err.message);
    res.write("data: Sorry, something went wrong on my end. Try again in a minute.\n\n");
  }

  session.history.push({ role: "assistant", content: reply });
  res.write("data: [DONE]\n\n");
  res.end();
}

app.post("/api/assistant", async (req, res) => {
  res.setHeader("Content-Type", "text/event-stream");
  res.setHeader("Cache-Control", "no-cache");
  res.setHeader("Connection", "keep-alive");

  let { sessionId, message } = req.body || {};
  message = cleanText(message || "");

  if (!message) {
    res.write("data: [DONE]\n\n");
    return res.end();
  }

  if (!sessionId || !sessions[sessionId]) {
    sessionId = crypto.randomUUID();
    sessions[sessionId] = newSession();
  }
  const session = sessions[sessionId];

  // frontend grabs the session id from the first event
  res.write(`data: ${JSON.stringify({ sessionId })}\n\n`);

  const ask = (step) => {
    session.step = step;
    return sendText(res, stepPrompts[step]);
  };

  // not booking yet, so either start the flow or answer the question with the AI
  if (session.step <= 1) {
    if (isBookingIntent(message)) return ask(2);
    if (session.step === 0) {
      session.step = 1;
      return sendText(res, stepPrompts[0]);
    }
    return answerWithAI(res, session, message);
  }

  const b = session.booking;
  const parsed = parseDateTime(message);

  switch (session.step) {
    case 2:
      b.date = parsed.date || message;
      return ask(3);

    case 3: {
      const range = message.match(
        /(\d{1,2}(?::\d{2})?\s*(?:am|pm)?)\s*(?:-|to)\s*(\d{1,2}(?::\d{2})?\s*(?:am|pm)?)/i
      );
      if (range) {
        b.startTime = range[1].trim();
        b.endTime = range[2].trim();
      } else {
        b.startTime = message;
      }
      return ask(4);
    }

    case 4: {
      const m = message.match(/\d{1,4}/);
      b.partySize = m ? m[0] : message;
      return ask(5);
    }

    case 5:
      b.eventType = message;
      return ask(6);

    case 6:
      b.food = message;
      return ask(7);

    case 7: {
      const email = message.match(/\b[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}\b/i);
      b.email = email ? email[0] : message;
      return ask(8);
    }

    case 8: {
      const phone = message.match(/(\+?\d[\d\-\s()]{6,}\d)/);
      b.phone = phone ? phone[0] : message;
      return ask(9);
    }

    case 9:
      b.decor = message;
      return ask(10);

    case 10: {
      const noExtras = /^(no|nope|none|nah)\b|that'?s it/i.test(message);
      if (!noExtras) b.extras = message;

      try {
        await saveBooking(b);
      } catch (err) {
        console.error("Error saving booking:", err.message);
      }

      sessions[sessionId] = newSession();
      return sendText(
        res,
        `Thanks! Here's a summary of your booking:\n\n${summaryText(b)}\n\nWe'll follow up to confirm. ${CONTACT}`
      );
    }

    default:
      return answerWithAI(res, session, message);
  }
});

app.listen(PORT, () => console.log(`Server running on http://localhost:${PORT}`));
