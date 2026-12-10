# Salvatore's Banquet Booking Bot

A chatbot I built for my family's restaurant, Salvatore's Italian Grill in Howland, Ohio. Instead of calling in, a customer can walk through a banquet booking in a chat. When they're done it puts the event on the restaurant's Google Calendar and logs it in a Google Sheet.

If someone just has a question instead of a booking, it hands off to GPT-4o mini and answers like a normal assistant.

## How it works

```
React chat  --->  Express server  --->  Google Calendar (event)
                       |          --->  Google Sheets (booking row)
                       |
                       +--> OpenAI (general questions)
```

- The server keeps a session for each chat and moves through the booking one question at a time: date, time, guest count, event type, food, email, phone, decor, extra requests.
- Dates are parsed with chrono, so "next friday" or "march 3rd" both work. If the date has already passed this year it rolls to next year.
- Replies stream back to the browser with server sent events so the text types out instead of showing up all at once.
- At the end it shows a summary, creates the calendar event and appends a row to the sheet.

## Running it

You need Node 18+, an OpenAI API key, and a Google Cloud project with the Calendar and Sheets APIs turned on.

**Backend**

```bash
cd backend
npm install
cp .env.example .env    # then fill it in
npm start
```

The first time, open http://localhost:5000/auth and sign in with the Google account that owns the calendar. That saves a `tokens.json` locally so the server can create events. It's in `.gitignore` and should never be committed.

For the sheet, make a tab called `Bookings` and put the sheet's ID in `SHEET_ID`.

**Frontend**

```bash
cd frontend
npm install
npm start
```

Opens on http://localhost:3000.

## Project layout

```
backend/
  server.js       booking flow, Google auth, OpenAI fallback
frontend/
  src/App.js      chat UI and streaming
  src/App.css
```

## Things I learned

- My first version had the Google credentials saved in files inside the repo. I moved everything to environment variables and added the token files to `.gitignore`. Lesson learned on keeping secrets out of git.
- Raw newlines break server sent events because a blank line ends the message. The server now escapes them and the frontend turns them back into line breaks.
- Free text dates are messy. chrono handles most of it, but I still had to deal with dates that land in the past.

## What I'd add next

- Check the calendar for conflicts before confirming a date
- Email the customer a confirmation
- Save sessions somewhere other than memory so a restart doesn't lose half finished chats
